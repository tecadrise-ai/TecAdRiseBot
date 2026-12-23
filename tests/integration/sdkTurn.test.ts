import { after, afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dateFolder } from '../../src/lib/workflow/trace.ts';
import { setTraceSecretsFn, setTraceUserDataFn } from '../../src/lib/trace/runtime.ts';
import {
  createFakeCursorSdk,
  errorResult,
  okResult,
  textDelta,
  thinkingDelta,
  toolCompleted,
  toolStarted,
  type FakeSdkStep,
} from './fakes/fakeCursorSdk.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dirs: string[] = [];
const ui: Array<{ channel: string; payload: unknown }> = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-int-'));
  dirs.push(d);
  fs.mkdirSync(path.join(d, 'workspaces'), { recursive: true });
  fs.mkdirSync(path.join(d, 'skills'), { recursive: true });
  fs.mkdirSync(path.join(d, 'memory'), { recursive: true });
  return d;
}

const userData = tmp();

class BrowserWindow {
  static getAllWindows() {
    return [];
  }
  id = 1;
  isDestroyed() {
    return false;
  }
  webContents = {
    send(channel: string, payload: unknown) {
      ui.push({ channel, payload });
    },
  };
}

const electron = {
  app: {
    getPath: () => userData,
    isPackaged: false,
    setAppUserModelId() {},
  },
  BrowserWindow,
  Notification: class {
    show() {}
  },
  shell: { openExternal() {}, openPath() {} },
  net: { fetch: async () => ({ ok: false }) },
  protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8'),
  },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

type AgentRow = {
  id: string;
  name: string;
  color: string;
  model: string;
  cursorAgentId: string | null;
  lastSnippet: string | null;
  instructions: string | null;
  config: Record<string, unknown> | null;
  enabled: number;
  createdAt: number;
  updatedAt: number;
};
type Msg = {
  id: string;
  agentId: string;
  role: string;
  content: string;
  meta: string | null;
};

const agents = new Map<string, AgentRow>();
const messages: Msg[] = [];

function mockFile(rel: string, namedExports: Record<string, unknown>) {
  mock.module(pathToFileURL(path.join(root, rel)).href, { namedExports, defaultExport: namedExports });
}

const dbMock = {
  getAgent: (id: string) => agents.get(id) ?? null,
  updateAgent: (id: string, patch: Partial<AgentRow>) => {
    const cur = agents.get(id);
    if (!cur) return null;
    const next = { ...cur, ...patch };
    agents.set(id, next);
    return next;
  },
  addMessage: (m: Msg) => {
    messages.push({ ...m, content: m.content ?? '', meta: m.meta ?? null });
    return m;
  },
  getMessage: (id: string) => messages.find((m) => m.id === id) ?? null,
  listMessages: (agentId: string) => messages.filter((m) => m.agentId === agentId),
  updateMessageContent: (id: string, content: string) => {
    const m = messages.find((x) => x.id === id);
    if (m) m.content = content;
  },
  markAgentIncoming: () => undefined,
  touchLoopRoutine: () => undefined,
  patchMessageMeta: (id: string, patch: Record<string, unknown>) => {
    const m = messages.find((x) => x.id === id);
    if (!m) return;
    const prev = m.meta ? (JSON.parse(m.meta) as Record<string, unknown>) : {};
    m.meta = JSON.stringify({ ...prev, ...patch });
  },
  getSetting: () => '{}',
  agentWorkspacePath: (id: string) => {
    const dir = path.join(userData, 'w', id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
  ensureWorkspacesDir: () => path.join(userData, 'workspaces'),
  ensureSkillsDir: () => path.join(userData, 'skills'),
  ensureMemoryDir: () => path.join(userData, 'memory'),
  formatSkillsCatalog: () => '',
};
mockFile('electron/db.ts', dbMock);
mockFile('electron/secrets.ts', {
  getApiKey: () => 'test-cursor-key',
  getByokProvider: () => null,
  getEnvMap: () => ({}),
  secretValuesForRedact: () => ['test-cursor-key'],
});
mockFile('electron/notify.ts', { maybeNotifyChatDone: () => undefined });
mockFile('electron/chatImages.ts', {
  chatImageUrl: () => '',
  saveChatImage: () => ({ url: '', filePath: '' }),
});
mockFile('electron/mcpControlPlane.ts', { agentMcpExtras: () => ({ extraMcp: {} }) });
mockFile('electron/connectors.ts', {
  absorbConnectorMcp: (x: unknown) => x,
  connectorMcpServers: async () => ({}),
});
mockFile('electron/byok/runner.ts', { abortByokTurn: () => undefined, runByokCompletion: async () => ({ text: '' }) });

const fake = createFakeCursorSdk();
const { cancelAgentRun, runAgentTurn, setCursorSdkLoader } = await import('../../electron/agentRunner.ts');

setCursorSdkLoader(async () => fake.sdk);
setTraceUserDataFn(() => userData);
setTraceSecretsFn(() => ['test-cursor-key']);

function seedAgent(id = 'a1', extra?: Partial<AgentRow>): AgentRow {
  const row: AgentRow = {
    id,
    name: 'Ada',
    color: '#000',
    model: 'composer-2.5',
    cursorAgentId: extra?.cursorAgentId ?? null,
    lastSnippet: null,
    instructions: 'Be brief.',
    config: extra?.config ?? null,
    enabled: 1,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
  agents.set(id, row);
  return row;
}

function assistantText(agentId = 'a1'): string {
  const last = [...messages].reverse().find((m) => m.agentId === agentId && m.role === 'assistant');
  return String(last?.content || '');
}

function assistantMeta(agentId = 'a1'): Record<string, unknown> {
  const last = [...messages].reverse().find((m) => m.agentId === agentId && m.role === 'assistant');
  return last?.meta ? (JSON.parse(last.meta) as Record<string, unknown>) : {};
}

function jsonlFile(agentId: string): string | null {
  const last = [...messages].reverse().find((m) => m.agentId === agentId && m.role === 'assistant');
  if (!last) return null;
  const createdAt = Date.now();
  const p = path.join(userData, 'workspaces', agentId, 'trace', `${dateFolder(createdAt)}_${last.id}.jsonl`);
  if (fs.existsSync(p)) return p;
  const rootTrace = path.join(userData, 'workspaces', agentId, 'trace');
  if (!fs.existsSync(rootTrace)) return null;
  for (const name of fs.readdirSync(rootTrace)) {
    if (name.endsWith(`_${last.id}.jsonl`)) return path.join(rootTrace, name);
  }
  return null;
}

function readLines(file: string): Array<Record<string, unknown>> {
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function extras(
  mcp?: Record<string, { type: 'http'; url: string }>,
  extra?: { sdkCustomSystemPrompt?: boolean }
) {
  return { noAugment: true as const, extraMcp: mcp, ...extra };
}

const fakeWin = {
  id: 1,
  isDestroyed: () => false,
  webContents: {
    send(channel: string, payload: unknown) {
      ui.push({ channel, payload });
    },
  },
} as never;

async function turn(text = 'hello', opts?: { steps?: FakeSdkStep[]; attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>; mcp?: Record<string, { type: 'http'; url: string }> }) {
  fake.reset(opts?.steps ?? [{ deltas: [textDelta('hello-sdk')], result: okResult('hello-sdk', { inputTokens: 4, outputTokens: 2 }) }]);
  seedAgent();
  return runAgentTurn({
    agentId: 'a1',
    userText: text,
    win: fakeWin,
    attachments: opts?.attachments,
    extras: extras(opts?.mcp),
  });
}

afterEach(async () => {
  await cancelAgentRun('a1').catch(() => undefined);
  mock.timers.reset();
  agents.clear();
  messages.length = 0;
  ui.length = 0;
  fake.reset();
});

after(() => {
  setCursorSdkLoader(null);
  mock.timers.reset();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('happy path saves the answer, emits stream-done once, and records usage', async () => {
  const out = await turn('hello');
  assert.match(assistantText(), /hello-sdk/);
  assert.equal(ui.filter((e) => e.channel === 'chat:stream-done').length, 1);
  const usage = assistantMeta().usage as { inputTokens?: number; outputTokens?: number } | undefined;
  assert.equal(usage?.inputTokens, 4);
  assert.equal(usage?.outputTokens, 2);
  assert.equal(out.failed, false);
  const file = jsonlFile('a1');
  assert.ok(file);
  const kinds = readLines(file!).map((l) => l.kind);
  assert.deepEqual(kinds.filter((k) => k === 'START' || k === 'LLM' || k === 'END'), ['START', 'LLM', 'END']);
  assert.ok(readLines(file!).every((l) => l.trace_schema_version === 1));
  assert.equal(readLines(file!).at(-1)?.status, 'DONE');
});

test('error result saves Error: text and never persists partial reasoning as the answer', async () => {
  await turn('hello', {
    steps: [
      {
        deltas: [
          thinkingDelta('secret plan'),
          {
            type: 'tool-call-started',
            callId: 'c1',
            toolCall: { type: 'shell', name: 'shell', args: { command: 'echo hi' } },
          } as never,
          textDelta('partial'),
        ],
        result: errorResult('model exploded', { inputTokens: 5, outputTokens: 1 }),
      },
    ],
  });
  const text = assistantText();
  assert.match(text, /^Error: /);
  assert.equal(text.includes('secret plan'), false);
  assert.equal(text.includes('partial'), false);
  assert.match(String(agents.get('a1')?.lastSnippet || ''), /^Error:/);
  const meta = assistantMeta();
  const usage = meta.usage as { inputTokens?: number; outputTokens?: number } | undefined;
  assert.equal(usage?.inputTokens, 5);
  assert.equal(usage?.outputTokens, 1);
  assert.ok('used' in meta);
  assert.ok(Array.isArray(meta.used));
  assert.ok((meta.used as unknown[]).includes('Shell'));
});

test('HTTP/2 ENHANCE_YOUR_CALM becomes the friendly message and is not swallowed', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  fake.reset([
    { result: errorResult('NGHTTP2_ENHANCE_YOUR_CALM') },
    { result: errorResult('NGHTTP2_ENHANCE_YOUR_CALM') },
  ]);
  seedAgent();
  const p = runAgentTurn({ agentId: 'a1', userText: 'hello', win: fakeWin, extras: extras() });
  for (let i = 0; i < 30; i++) {
    mock.timers.tick(2_000);
    await Promise.resolve();
  }
  await p;
  mock.timers.reset();
  assert.match(assistantText(), /HTTP\/2 ENHANCE_YOUR_CALM/);
  assert.match(assistantText(), /^Agent error:/);
});

test('HTTP/2 NGHTTP2_INTERNAL_ERROR becomes the friendly message and is not swallowed', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  fake.reset([
    { result: errorResult('Error: [unknown] [internal] Stream closed with error code NGHTTP2_INTERNAL_ERROR') },
    { result: errorResult('Error: [unknown] [internal] Stream closed with error code NGHTTP2_INTERNAL_ERROR') },
  ]);
  seedAgent();
  const p = runAgentTurn({ agentId: 'a1', userText: 'hello', win: fakeWin, extras: extras() });
  for (let i = 0; i < 30; i++) {
    mock.timers.tick(2_000);
    await Promise.resolve();
  }
  await p;
  mock.timers.reset();
  assert.match(assistantText(), /NGHTTP2_INTERNAL_ERROR/);
  assert.match(assistantText(), /^Agent error:/);
});

test('policy block retries exactly once on a fresh handle and clears cursorAgentId', async () => {
  fake.reset([
    { result: errorResult("Request blocked by Anthropic's Usage Policy") },
    { deltas: [textDelta('after-policy')], result: okResult('after-policy') },
  ]);
  seedAgent('a1', { cursorAgentId: 'old-sdk' });
  await runAgentTurn({ agentId: 'a1', userText: 'hello', win: fakeWin, extras: extras() });
  assert.equal(fake.createCount, 2);
  assert.match(assistantText(), /after-policy/);
  assert.equal(agents.get('a1')?.cursorAgentId, null);
});

test('rejected system prompt falls back once to the inline host prompt', async () => {
  fake.reset([
    { result: errorResult('system prompt argument is not enabled') },
    { deltas: [textDelta('fallback-ok')], result: okResult('fallback-ok') },
  ]);
  seedAgent();
  await runAgentTurn({
    agentId: 'a1',
    userText: 'hello',
    win: fakeWin,
    extras: extras(undefined, { sdkCustomSystemPrompt: true }),
  });
  assert.equal(fake.sendCount, 2);
  const second = String(typeof fake.sends[1]?.prompt === 'string' ? fake.sends[1].prompt : '');
  assert.match(second, /Ada/);
  assert.match(second, /TecAdRiseBot|You are/);
  assert.match(assistantText(), /fallback-ok/);
});

test('stop mid-run cancels the SDK run and saves partial text or Stopped', async () => {
  fake.reset([
    {
      hang: true,
      deltas: [textDelta('almost')],
      onWait: () => {
        void cancelAgentRun('a1');
      },
    },
  ]);
  seedAgent();
  await runAgentTurn({ agentId: 'a1', userText: 'hello', win: fakeWin, extras: extras() });
  const text = assistantText();
  assert.ok(/almost|Stopped/.test(text), text);
});

test('stall watchdog cancels a hung wait and auto-continues at most MAX_AUTO_CONTINUE times', { timeout: 3000 }, async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  fake.reset([{ hang: true }]);
  seedAgent();
  const p = runAgentTurn({ agentId: 'a1', userText: 'hello', win: fakeWin, extras: extras() });
  const tickUntil = async () => {
    for (let i = 0; i < 200; i++) {
      mock.timers.tick(30_000);
      await Promise.resolve();
    }
  };
  await Promise.race([p, tickUntil()]);
  await p;
  mock.timers.reset();
  assert.ok(fake.createCount <= 4, String(fake.createCount));
  assert.ok(fake.sendCount <= 4, String(fake.sendCount));
  assert.ok(fake.createCount >= 2, String(fake.createCount));
});

test('send gets toSdkModel, turn MCP servers, local.force, and images only when attached', async () => {
  await turn('hello', {
    mcp: { demo: { type: 'http', url: 'http://127.0.0.1/mcp' } },
  });
  const first = fake.sends[0];
  assert.equal(typeof first.prompt, 'string');
  assert.equal(first.opts?.local?.force, true);
  assert.equal(first.opts?.model && 'id' in first.opts.model ? first.opts.model.id : '', 'composer-2.5');
  assert.ok(first.opts?.mcpServers && 'demo' in first.opts.mcpServers);

  fake.reset([{ deltas: [textDelta('img')], result: okResult('img') }]);
  seedAgent('a1');
  await runAgentTurn({
    agentId: 'a1',
    userText: 'see',
    win: fakeWin,
    extras: extras(),
    attachments: [{ name: 'x.png', mimeType: 'image/png', dataBase64: 'aaaa' }],
  });
  const imgSend = fake.sends[0];
  assert.equal(typeof imgSend.prompt, 'object');
  assert.ok(imgSend.prompt && typeof imgSend.prompt === 'object' && Array.isArray((imgSend.prompt as { images?: unknown[] }).images));
});

test('cursor key never appears in trace lines or UI payloads', async () => {
  await turn('hello');
  const file = jsonlFile('a1');
  assert.ok(file);
  const blob = fs.readFileSync(file!, 'utf8') + JSON.stringify(ui);
  assert.equal(blob.includes('test-cursor-key'), false);
});

test('SDK tool events write TOOL lines; a failing tool is ok false; missing success is unknown', async () => {
  fake.reset([
    {
      deltas: [
        toolStarted('c1'),
        toolCompleted('c1', 'success'),
        toolStarted('c2', 'false'),
        toolCompleted('c2', 'error', 'false'),
        toolStarted('c3', 'who'),
        toolCompleted('c3', 'omit', 'who'),
        textDelta('done'),
      ],
      result: okResult('done'),
    },
  ]);
  seedAgent();
  await runAgentTurn({ agentId: 'a1', userText: 'hello', win: fakeWin, extras: extras() });
  const file = jsonlFile('a1');
  assert.ok(file);
  const lines = readLines(file!);
  const kinds = lines.map((l) => l.kind);
  assert.deepEqual(
    kinds.filter((k) => k === 'START' || k === 'LLM' || k === 'TOOL' || k === 'END'),
    ['START', 'LLM', 'TOOL', 'TOOL', 'TOOL', 'END']
  );
  const tools = lines.filter((l) => l.kind === 'TOOL');
  assert.equal(tools[0]?.ok, true);
  assert.equal(tools[1]?.ok, false);
  assert.equal(tools[2]?.ok, null);
  assert.equal(typeof tools[0]?.ms, 'number');
});
