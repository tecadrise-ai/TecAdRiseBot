import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dateFolder } from '../../src/lib/workflow/trace.ts';
import { runWithTrace, traceEnd, traceStart } from '../../src/lib/trace/runtime.ts';
import { startFakeLlm, textReply, toolCallReply, type FakeLlmStep } from './fakes/fakeLlm.ts';
import { startFakeMcp } from './fakes/fakeMcp.ts';

const electron = {
  app: { getPath: () => os.tmpdir(), isPackaged: false, setAppUserModelId() {} },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8'),
  },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

const { runByokCompletion } = await import('../../electron/byok/runner.ts');

const closers: Array<() => Promise<void>> = [];
const dirs: string[] = [];

after(async () => {
  while (closers.length) {
    const c = closers.pop();
    if (c) await c().catch(() => undefined);
  }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'byok-int-'));
  dirs.push(d);
  return d;
}

function provider(baseUrl: string, apiKey = 'test-key') {
  return { id: 'test', name: 'FakeLLM', baseUrl, apiKey, models: 'test-model' };
}

async function llm(script: FakeLlmStep[]) {
  const s = await startFakeLlm(script);
  closers.push(s.close);
  return s;
}

async function mcp() {
  const s = await startFakeMcp();
  closers.push(s.close);
  return s;
}

function jsonlPath(base: string, agentId: string, unitId: string, createdAt: number): string {
  return path.join(base, 'workspaces', agentId, 'trace', dateFolder(createdAt), unitId, 'run.jsonl');
}

function readKinds(file: string): Array<Record<string, unknown>> {
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test('plain answer matches fake text, usage, and onDelta', async () => {
  const fake = await llm([textReply('hello-plain', { prompt_tokens: 11, completion_tokens: 7 })]);
  const deltas: string[] = [];
  const out = await runByokCompletion({
    agentId: 'a1',
    providerId: 'test',
    provider: provider(fake.baseUrl),
    modelId: 'test-model',
    system: 'sys',
    user: 'hi',
    onDelta: (_t, a) => {
      deltas.push(a);
    },
    shouldStop: () => false,
  });
  assert.equal(out.error, undefined);
  assert.match(out.text, /hello-plain/);
  assert.equal(out.usage?.inputTokens, 11);
  assert.equal(out.usage?.outputTokens, 7);
  assert.ok(deltas.some((d) => d.includes('hello-plain')));
  assert.equal(fake.requests.length, 1);
});

test('tool round trip calls echo, sends the tool result, and sums usage', async () => {
  const fakeM = await mcp();
  const fake = await llm([
    toolCallReply('echo', { ping: 'pong' }, { prompt_tokens: 5, completion_tokens: 3 }),
    textReply('after-echo', { prompt_tokens: 20, completion_tokens: 6 }),
  ]);
  const out = await runByokCompletion({
    agentId: 'a2',
    providerId: 'test',
    provider: provider(fake.baseUrl),
    modelId: 'test-model',
    system: 'sys',
    user: 'use echo',
    mcpServers: { fake: { url: fakeM.url } },
    onDelta: () => undefined,
    shouldStop: () => false,
  });
  assert.equal(out.error, undefined);
  assert.match(out.text, /after-echo/);
  const echo = fakeM.calls.find((c) => c.method === 'tools/call' && c.name === 'echo');
  assert.deepEqual(echo?.arguments, { ping: 'pong' });
  assert.equal(fake.requests.length, 2);
  const msgs = fake.requests[1].body.messages as Array<{ role: string; content?: string }>;
  assert.ok(msgs.some((m) => m.role === 'tool' && String(m.content || '').includes('pong')));
  assert.equal(out.usage?.inputTokens, 25);
  assert.equal(out.usage?.outputTokens, 9);
});

test('boom tool error is sent back to the model and the turn still finishes', async () => {
  const fakeM = await mcp();
  const fake = await llm([
    toolCallReply('boom', {}, { prompt_tokens: 2, completion_tokens: 1 }),
    textReply('survived-boom', { prompt_tokens: 3, completion_tokens: 4 }),
  ]);
  const out = await runByokCompletion({
    agentId: 'a3',
    providerId: 'test',
    provider: provider(fake.baseUrl),
    modelId: 'test-model',
    system: 'sys',
    user: 'boom',
    mcpServers: { fake: { url: fakeM.url } },
    onDelta: () => undefined,
    shouldStop: () => false,
  });
  assert.equal(out.error, undefined);
  assert.match(out.text, /survived-boom/);
  const msgs = fake.requests[1].body.messages as Array<{ role: string; content?: string }>;
  const toolMsg = msgs.find((m) => m.role === 'tool');
  assert.ok(toolMsg);
  assert.match(String(toolMsg.content), /boom-tool/);
});

test('429 with retry-after 0 then success is two requests; three 500s return an error', async () => {
  const ok = await llm([
    { status: 429, headers: { 'retry-after': '0' } },
    textReply('after-429', { prompt_tokens: 1, completion_tokens: 1 }),
  ]);
  const a = await runByokCompletion({
    agentId: 'a4',
    providerId: 'test',
    provider: provider(ok.baseUrl),
    modelId: 'test-model',
    system: 'sys',
    user: 'go',
    onDelta: () => undefined,
    shouldStop: () => false,
  });
  assert.equal(a.error, undefined);
  assert.match(a.text, /after-429/);
  assert.equal(ok.requests.length, 2);

  const bad = await llm([{ status: 500 }, { status: 500 }, { status: 500 }]);
  const b = await runByokCompletion({
    agentId: 'a4b',
    providerId: 'test',
    provider: provider(bad.baseUrl),
    modelId: 'test-model',
    system: 'sys',
    user: 'go',
    onDelta: () => undefined,
    shouldStop: () => false,
  });
  assert.equal(b.text.includes('after-429'), false);
  assert.ok(b.error);
  assert.match(String(b.error), /500/);
  assert.equal(bad.requests.length, 3);
});

test('shouldStop after the first delta does not send a second request', async () => {
  const fake = await llm([textReply('chunk-one'), textReply('should-not-run')]);
  let n = 0;
  const out = await runByokCompletion({
    agentId: 'a5',
    providerId: 'test',
    provider: provider(fake.baseUrl),
    modelId: 'test-model',
    system: 'sys',
    user: 'go',
    onDelta: () => {
      n += 1;
    },
    shouldStop: () => n >= 1,
  });
  assert.ok(out.text);
  assert.equal(fake.requests.length, 1);
});

test('empty provider key returns No BYOK provider key and hits the fake 0 times', async () => {
  const fake = await llm([textReply('nope')]);
  const out = await runByokCompletion({
    agentId: 'a6',
    providerId: 'test',
    provider: provider(fake.baseUrl, ''),
    modelId: 'test-model',
    system: 'sys',
    user: 'go',
    onDelta: () => undefined,
    shouldStop: () => false,
  });
  assert.match(String(out.error), /No BYOK provider key/);
  assert.equal(fake.requests.length, 0);
});

test('Authorization uses Bearer test-key and the trace file does not contain test-key', async () => {
  const base = tmp();
  const createdAt = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
  const fake = await llm([textReply('secret-ok', { prompt_tokens: 1, completion_tokens: 1 })]);
  const scope = {
    agentId: 'runner',
    unitId: 'i7',
    createdAt,
    baseDir: base,
    secrets: ['test-key'],
  };
  await runWithTrace(scope, async () => {
    traceStart({ source: 'user' });
    const out = await runByokCompletion({
      agentId: 'runner',
      providerId: 'test',
      provider: provider(fake.baseUrl),
      modelId: 'test-model',
      system: 'sys',
      user: 'go',
      onDelta: () => undefined,
      shouldStop: () => false,
    });
    traceEnd({ status: out.error ? 'fail' : 'ok' });
    assert.equal(out.error, undefined);
  });
  const auth = String(fake.requests[0].headers.authorization || '');
  assert.equal(auth, 'Bearer test-key');
  const raw = fs.readFileSync(jsonlPath(base, 'runner', 'i7', createdAt), 'utf8');
  assert.equal(raw.includes('test-key'), false);
});

test('echo turn traces START, LLM, TOOL, LLM, END with schema version 1', async () => {
  const base = tmp();
  const createdAt = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
  const fakeM = await mcp();
  const fake = await llm([
    toolCallReply('echo', { ping: 't1' }, { prompt_tokens: 1, completion_tokens: 1 }),
    textReply('t1-done', { prompt_tokens: 1, completion_tokens: 1 }),
  ]);
  const scope = { agentId: 'runner', unitId: 't1', createdAt, baseDir: base, secrets: ['test-key'] };
  await runWithTrace(scope, async () => {
    traceStart({ source: 'user' });
    await runByokCompletion({
      agentId: 'runner',
      providerId: 'test',
      provider: provider(fake.baseUrl),
      modelId: 'test-model',
      system: 'sys',
      user: 'echo',
      mcpServers: { fake: { url: fakeM.url } },
      onDelta: () => undefined,
      shouldStop: () => false,
    });
    traceEnd({ status: 'ok' });
  });
  const rows = readKinds(jsonlPath(base, 'runner', 't1', createdAt));
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['START', 'LLM', 'TOOL', 'LLM', 'END']
  );
  assert.ok(rows.every((r) => r.trace_schema_version === 1));
});

test('boom TOOL line has ok false, an error, and numeric ms', async () => {
  const base = tmp();
  const createdAt = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
  const fakeM = await mcp();
  const fake = await llm([
    toolCallReply('boom', {}, { prompt_tokens: 1, completion_tokens: 1 }),
    textReply('done', { prompt_tokens: 1, completion_tokens: 1 }),
  ]);
  const scope = { agentId: 'runner', unitId: 't2', createdAt, baseDir: base };
  await runWithTrace(scope, async () => {
    traceStart({ source: 'user' });
    await runByokCompletion({
      agentId: 'runner',
      providerId: 'test',
      provider: provider(fake.baseUrl),
      modelId: 'test-model',
      system: 'sys',
      user: 'boom',
      mcpServers: { fake: { url: fakeM.url } },
      onDelta: () => undefined,
      shouldStop: () => false,
    });
    traceEnd({ status: 'ok' });
  });
  const rows = readKinds(jsonlPath(base, 'runner', 't2', createdAt));
  const tool = rows.find((r) => r.kind === 'TOOL') as { name?: string; ok?: boolean; error?: string; ms?: number };
  assert.ok(String(tool?.name || '').includes('boom'));
  assert.equal(tool.ok, false);
  assert.match(String(tool.error), /boom-tool/);
  assert.equal(typeof tool.ms, 'number');
});
