import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendJsonl,
  currentTrace,
  pruneAgentTraces,
  pruneWorkflowTraces,
  runWithTrace,
  scopeFromHeaders,
  timedTool,
  traceHeaders,
} from '../../src/lib/trace/runtime.ts';
import { dateFolder } from '../../src/lib/workflow/trace.ts';
import { TRACE_HEADER } from '../../src/lib/trace/scope.ts';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'app-trace-'));
  dirs.push(d);
  return d;
}

test('appendJsonl writes two lines in order and ends with a newline', () => {
  const file = path.join(tmp(), 'a.jsonl');
  appendJsonl(file, { n: 1 });
  appendJsonl(file, { n: 2 });
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.endsWith('\n'));
  const lines = raw.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), { n: 1 });
  assert.deepEqual(JSON.parse(lines[1]), { n: 2 });
});

test('runWithTrace keeps scope across await and clears it afterwards', async () => {
  const scope = { agentId: 'a', unitId: 'm', createdAt: 1, baseDir: tmp() };
  assert.equal(currentTrace(), null);
  await runWithTrace(scope, async () => {
    await Promise.resolve();
    assert.equal(currentTrace()?.unitId, 'm');
    await Promise.resolve();
    assert.equal(currentTrace()?.agentId, 'a');
  });
  assert.equal(currentTrace(), null);
});

test('traceHeaders round-trips through scopeFromHeaders; garbage is null', () => {
  const scope = { agentId: 'ag', unitId: 'u1', createdAt: 99, workflowRunId: 'r9' };
  let decoded = null as ReturnType<typeof scopeFromHeaders>;
  runWithTrace(scope, () => {
    decoded = scopeFromHeaders(traceHeaders());
  });
  assert.equal(decoded?.agentId, 'ag');
  assert.equal(decoded?.unitId, 'u1');
  assert.equal(decoded?.createdAt, 99);
  assert.equal(decoded?.workflowRunId, 'r9');
  assert.equal(scopeFromHeaders({ [TRACE_HEADER]: 'nope' }), null);
  assert.equal(scopeFromHeaders({ [TRACE_HEADER]: undefined }), null);
});

test('timedTool success writes TOOL with name, ok true, ms >= 0, and redacts args', async () => {
  const base = tmp();
  const planted = 'sk-live-PLANTEDFAKEKEY99';
  const createdAt = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
  const scope = { agentId: 'runner', unitId: 'msg1', createdAt, baseDir: base, secrets: [planted] };
  await runWithTrace(scope, async () => {
    const out = await timedTool('mcp_search', { q: planted }, async () => ({ hits: 1 }), () => 1000);
    assert.deepEqual(out, { hits: 1 });
  });
  const file = path.join(base, 'workspaces', 'runner', 'trace', dateFolder(createdAt), 'msg1', 'run.jsonl');
  const row = JSON.parse(fs.readFileSync(file, 'utf8').trim()) as {
    kind: string;
    name: string;
    ok: boolean;
    ms: number;
    arguments: { q: string };
  };
  assert.equal(row.kind, 'TOOL');
  assert.equal(row.name, 'mcp_search');
  assert.equal(row.ok, true);
  assert.ok(row.ms >= 0);
  assert.equal(String(row.arguments.q).includes(planted), false);
});

test('timedTool failure writes ok false, records error, and rethrows', async () => {
  const base = tmp();
  const createdAt = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
  const scope = { agentId: 'runner', unitId: 'msg2', createdAt, baseDir: base };
  await assert.rejects(
    () =>
      runWithTrace(scope, () =>
        timedTool('shell', { command: 'x' }, async () => {
          throw new Error('boom-tool');
        })
      ),
    /boom-tool/
  );
  const file = path.join(base, 'workspaces', 'runner', 'trace', dateFolder(createdAt), 'msg2', 'run.jsonl');
  const row = JSON.parse(fs.readFileSync(file, 'utf8').trim()) as { ok: boolean; error: string };
  assert.equal(row.ok, false);
  assert.match(row.error, /boom-tool/);
});

function stampDays(now: number, daysAgo: number): string {
  return dateFolder(now - daysAgo * 24 * 60 * 60 * 1000);
}

test('pruneAgentTraces deletes a 31-day folder, keeps 29-day and non-date names', () => {
  const base = tmp();
  const now = new Date(2026, 6, 15, 12, 0, 0, 0).getTime();
  const root = path.join(base, 'workspaces', 'agent1', 'trace');
  const oldD = path.join(root, stampDays(now, 31));
  const keepD = path.join(root, stampDays(now, 29));
  const other = path.join(root, 'not-a-date');
  fs.mkdirSync(oldD, { recursive: true });
  fs.mkdirSync(keepD, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(oldD, 'x'), '1');
  pruneAgentTraces(now, 30, base);
  assert.equal(fs.existsSync(oldD), false);
  assert.equal(fs.existsSync(keepD), true);
  assert.equal(fs.existsSync(other), true);
});

test('pruneWorkflowTraces uses the same retention rules', () => {
  const base = tmp();
  const now = new Date(2026, 6, 15, 12, 0, 0, 0).getTime();
  const root = path.join(base, 'workspaces', 'agent2', 'trace');
  const oldD = path.join(root, stampDays(now, 31));
  const keepD = path.join(root, stampDays(now, 29));
  fs.mkdirSync(oldD, { recursive: true });
  fs.mkdirSync(keepD, { recursive: true });
  pruneWorkflowTraces(now, 30, base);
  assert.equal(fs.existsSync(oldD), false);
  assert.equal(fs.existsSync(keepD), true);
});
