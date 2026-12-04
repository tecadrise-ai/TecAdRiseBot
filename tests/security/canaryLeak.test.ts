import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startFakeLlm, textReply, toolCallReply } from '../integration/fakes/fakeLlm.ts';
import { startFakeMcp } from '../integration/fakes/fakeMcp.ts';
import { createFakeCursorSdk, okResult, textDelta, toolCompleted, toolStarted } from '../integration/fakes/fakeCursorSdk.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-canary-'));
const rand = crypto.randomBytes(6).toString('hex');
const CANARY_BYOK = `CANARY_BYOK_${rand}`;
const CANARY_CURSOR = `CANARY_CURSOR_${rand}`;
const CANARY_ENV = `CANARY_ENV_${rand}`;
const canaries: string[] = [CANARY_BYOK, CANARY_CURSOR, CANARY_ENV];
const ui: Array<{ channel: string; payload: unknown }> = [];
const logs: string[] = [];
const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origErr = console.error.bind(console);
console.log = (...a: unknown[]) => {
  logs.push(a.map(String).join(' '));
  origLog(...a);
};
console.warn = (...a: unknown[]) => {
  logs.push(a.map(String).join(' '));
  origWarn(...a);
};
console.error = (...a: unknown[]) => {
  logs.push(a.map(String).join(' '));
  origErr(...a);
};

class BrowserWindow {
  static getAllWindows() {
    return [new BrowserWindow()];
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
  app: { getPath: () => userData, isPackaged: false, setAppUserModelId() {} },
  BrowserWindow,
  Notification: class {
    show() {}
  },
  shell: { openExternal() {} },
  net: { fetch: async () => ({ ok: false }) },
  protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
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
const agents = new Map<string, AgentRow>();
const messages: Array<{ id: string; agentId: string; role: string; content: string; meta: string | null }> = [];
const workflows = new Map<string, Record<string, unknown>>();
const versions: Array<Record<string, unknown>> = [];
const runs = new Map<string, Record<string, unknown>>();

function mockFile(rel: string, namedExports: Record<string, unknown>) {
  mock.module(pathToFileURL(path.join(root, rel)).href, { namedExports, defaultExport: namedExports });
}

function dbAll(sql: string, params: Record<string, unknown> | unknown[] = {}) {
  const s = sql.replace(/\s+/g, ' ');
  if (s.includes('FROM workflows') && s.includes('id=$id')) {
    const row = workflows.get(String((params as { $id: string }).$id));
    return row ? [row] : [];
  }
  if (s.includes('FROM workflows WHERE owner_agent_id')) {
    return [...workflows.values()].filter((w) => w.owner_agent_id === (params as { $o: string }).$o);
  }
  if (s.includes('FROM workflows')) return [...workflows.values()];
  if (s.includes('FROM workflow_runs WHERE id')) {
    const id = Array.isArray(params) ? params[0] : (params as { $id: string }).$id;
    const row = runs.get(String(id));
    return row ? [row] : [];
  }
  if (s.includes('OFFSET')) return [];
  return [];
}
function dbRun(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ');
  if (s.startsWith('INSERT INTO workflows')) {
    const [id, name, owner, defJson, settingsJson, created, updated] = params;
    workflows.set(String(id), {
      id,
      name,
      owner_agent_id: owner,
      version: 1,
      definition_json: defJson,
      settings_json: settingsJson,
      created_at: created,
      updated_at: updated,
    });
  }
  if (s.startsWith('INSERT INTO workflow_versions')) {
    versions.push({ workflow_id: params[0], version: params[1], definition_json: params[2], created_at: params[3] });
  }
  if (s.startsWith('INSERT INTO workflow_runs')) {
    const [id, wf, runner, owner, routine, state, json, created, updated] = params;
    runs.set(String(id), {
      id,
      workflow_id: wf,
      runner_agent_id: runner,
      owner_agent_id: owner,
      routine_id: routine,
      state,
      run_json: json,
      created_at: created,
      updated_at: updated,
    });
  }
  if (s.startsWith('UPDATE workflow_runs')) {
    const [state, json, updated, id] = params;
    const cur = runs.get(String(id));
    if (cur) Object.assign(cur, { state, run_json: json, updated_at: updated });
  }
}

const dbMock = {
  dbAll,
  dbRun,
  flushPersist: () => undefined,
  getAgent: (id: string) => agents.get(id) ?? null,
  updateAgent: (id: string, patch: Partial<AgentRow>) => {
    const cur = agents.get(id);
    if (!cur) return null;
    const next = { ...cur, ...patch };
    agents.set(id, next);
    return next;
  },
  addMessage: (m: { id: string; agentId: string; role: string; content: string; meta: string | null }) => {
    messages.push({ ...m, content: m.content ?? '', meta: m.meta ?? null });
    return m;
  },
  getMessage: (id: string) => messages.find((m) => m.id === id) ?? null,
  listMessages: (agentId: string) => messages.filter((m) => m.agentId === agentId),
  updateMessageContent: (id: string, content: string) => {
    const m = messages.find((x) => x.id === id);
    if (m) m.content = content;
  },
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
  getApiKey: () => CANARY_CURSOR,
  getByokProvider: () => null,
  getEnvMap: () => ({ EXTRA: CANARY_ENV }),
  secretValuesForRedact: () => [...canaries],
  agentSecretNames: () => ['EXTRA'],
});
mockFile('electron/notify.ts', { maybeNotifyChatDone: () => undefined });
mockFile('electron/chatImages.ts', { chatImageUrl: () => '', saveChatImage: () => ({ url: '', filePath: '' }) });
mockFile('electron/connectors.ts', {
  absorbConnectorMcp: (x: unknown) => x,
  connectorMcpServers: async () => ({}),
  listConnectors: () => [],
});

const { runWithTrace, setTraceSecretsFn, setTraceUserDataFn, traceEnd, traceStart } = await import('../../src/lib/trace/runtime.ts');
const { runByokCompletion } = await import('../../electron/byok/runner.ts');
const host = await import('../../electron/hostMcp.ts');
host.configureHostMcp({
  getBaseUrl: () => 'http://127.0.0.1:9',
  isAgentBusy: () => false,
  sendInterbot: async () => ({ ok: true as const, to: 'x', toAgentId: 'x', reply: 'x' }),
});

const { runAgentTurn, setCursorSdkLoader } = await import('../../electron/agentRunner.ts');
const svc = await import('../../electron/workflows/service.ts');
const engine = await import('../../src/lib/workflow/engine.ts');
const store = await import('../../electron/workflows/store.ts');
const { normalizeDefinition } = await import('../../src/lib/workflow/definition.ts');

const fakeSdk = createFakeCursorSdk();
setCursorSdkLoader(async () => fakeSdk.sdk);
setTraceUserDataFn(() => userData);
setTraceSecretsFn(() => [...canaries]);
svc.configureWorkflows({ getBaseUrl: () => 'http://127.0.0.1:9', getWindow: () => null });

function seed(id: string) {
  agents.set(id, {
    id,
    name: id,
    color: '#000',
    model: 'composer-2.5',
    cursorAgentId: null,
    lastSnippet: null,
    instructions: null,
    config: { envHint: CANARY_ENV },
    enabled: 1,
    createdAt: 1,
    updatedAt: 1,
  });
}
seed('sdk');
seed('R');
seed('O');

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(fs.readFileSync(p, 'utf8'));
  }
  return out;
}

function hits(hay: string): string[] {
  return canaries.filter((c) => hay.includes(c));
}

after(() => {
  console.log = origLog;
  console.warn = origWarn;
  console.error = origErr;
  fs.rmSync(userData, { recursive: true, force: true });
});

test('security: canaries never leak into traces, UI, db messages, or console', async () => {
  const llm = await startFakeLlm([
    toolCallReply('echo', { secret: CANARY_BYOK }),
    textReply('ok-byok'),
  ]);
  const mcp = await startFakeMcp();
  await runWithTrace({ agentId: 'byok', unitId: 'byok-turn', kind: 'chat' }, async () => {
    traceStart({ agentId: 'byok', unitId: 'byok-turn', kind: 'chat' });
    await runByokCompletion({
      agentId: 'byok',
      providerId: 'test',
      provider: { id: 'test', name: 'Fake', baseUrl: llm.baseUrl, apiKey: CANARY_BYOK, models: 'm' },
      modelId: 'm',
      system: 'sys',
      user: 'hi',
      mcpServers: { fake: { url: mcp.url } },
      onDelta: () => undefined,
      shouldStop: () => false,
    });
    traceEnd({ status: 'ok' });
  });
  await llm.close();
  await mcp.close();

  fakeSdk.reset([
    {
      deltas: [textDelta('sdk-ok'), toolStarted('c1', `echo ${CANARY_CURSOR}`), toolCompleted('c1', 'success', `echo ${CANARY_CURSOR}`)],
      result: okResult('sdk-ok'),
    },
  ]);
  const hostUrl = host.hostMcpExtras('sdk').extraMcp['tecadrise-host']?.url || '';
  const hostTok = /\/mcp\/host\/[^/]+\/([^/?#]+)/.exec(hostUrl)?.[1];
  if (hostTok) canaries.push(hostTok);
  setTraceSecretsFn(() => [...canaries]);
  await runAgentTurn({
    agentId: 'sdk',
    userText: 'hello',
    extras: { noAugment: true, extraMcp: { host: { type: 'http', url: hostUrl } } },
  });

  const def = normalizeDefinition({
    name: 'Two',
    steps: [
      {
        id: 'one',
        title: 'One',
        done_when: 'n',
        outputs: ['n'],
        checks: [{ type: 'output_matches', key: 'n', pattern: '^ok$' }],
        validate: 'owner',
        max_attempts: 3,
      },
      { id: 'two', title: 'Two', done_when: 'n', outputs: ['n'], checks: [{ type: 'output_matches', key: 'n', pattern: '^ok$' }], validate: 'none', max_attempts: 3 },
    ],
  });
  const runTok = crypto.randomBytes(18).toString('hex');
  canaries.push(runTok);
  const run = engine.createRun({
    id: crypto.randomUUID(),
    token: runTok,
    workflowId: 'wf-c',
    workflowName: 'Two',
    version: 1,
    definition: def,
    runnerAgentId: 'R',
    ownerAgentId: 'O',
    routineId: null,
    input: '',
    now: Date.now(),
  });
  store.saveRun(run);
  const ownerUrl = svc.ownerMcpExtras('O').extraMcp['tecadrise-workflows']?.url || '';
  const ownerTok = /\/mcp\/owner\/[^/]+\/([^/?#]+)/.exec(ownerUrl)?.[1];
  if (ownerTok) canaries.push(ownerTok);
  setTraceSecretsFn(() => [...canaries]);
  const tool = async (route: Parameters<typeof svc.handleMcp>[0], name: string, args: Record<string, unknown>) => {
    await svc.handleMcp(route, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  };
  const runRt = { kind: 'run' as const, runId: run.id, token: runTok };
  const ownRt = { kind: 'owner' as const, agentId: 'O', token: ownerTok || '' };
  await tool(runRt, 'step_done', { step_id: 'one', result: 'Wrote evidence file with counts 12', outputs: { n: 'bad' } });
  await tool(runRt, 'step_done', { step_id: 'one', result: 'Wrote evidence file with counts 12', outputs: { n: 'ok' } });
  await tool(ownRt, 'review_verdict', { run_id: run.id, step_id: 'one', pass: false, reason: 'Need a better n' });
  await tool(runRt, 'step_done', { step_id: 'one', result: 'Wrote evidence file with counts 12', outputs: { n: 'ok' } });
  await tool(ownRt, 'review_verdict', { run_id: run.id, step_id: 'one', pass: true, reason: 'Looks good now' });
  await tool(runRt, 'step_done', { step_id: 'two', result: 'Wrote evidence file with counts 12', outputs: { n: 'ok' } });

  const fileHits = walk(userData).flatMap((t, i) => hits(t).map((c) => `file#${i}:${c}`));
  const uiHits = hits(JSON.stringify(ui));
  const msgHits = hits(JSON.stringify(messages));
  const logHits = hits(logs.join('\n'));
  assert.deepEqual(fileHits, [], JSON.stringify(fileHits));
  assert.deepEqual(uiHits, []);
  assert.deepEqual(msgHits, []);
  assert.deepEqual(logHits, []);
});
