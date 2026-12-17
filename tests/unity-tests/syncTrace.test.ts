import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyDone, applySkip, applyVerdict, createRun } from '../../src/lib/workflow/engine.ts';
import { normalizeDefinition } from '../../src/lib/workflow/definition.ts';
import { clearWorkflowTraceLive, noteWorkflowTurn, syncWorkflowTrace, workflowTraceDir } from '../../src/lib/workflow/syncTrace.ts';
import { dateFolder } from '../../src/lib/workflow/trace.ts';
import type { CheckResult, WorkflowRun } from '../../src/lib/workflow/types.ts';

const NOW = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
const PASS: CheckResult[] = [{ type: 'file_exists', ok: true, detail: 'ok' }];
const FAIL: CheckResult[] = [{ type: 'file_exists', ok: false, detail: 'missing a.txt' }];
const EVIDENCE = { result: 'Wrote a.txt with 12 lines', outputs: { count: '12' } };

let tmp = '';
const dirs: string[] = [];

function tmpDir(): string {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-trace-'));
  dirs.push(tmp);
  return tmp;
}

after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  clearWorkflowTraceLive();
});

function def(extra: Record<string, unknown> = {}) {
  return normalizeDefinition({
    name: 'briefing',
    steps: [{ id: 'summarize', title: 'Summarize', done_when: 'a.txt exists', outputs: ['count'], ...extra }],
  });
}

function seed(id: string, extra: Record<string, unknown> = {}): WorkflowRun {
  return createRun({
    id,
    token: 't',
    workflowId: 'w',
    workflowName: 'briefing',
    version: 1,
    definition: def(extra),
    runnerAgentId: 'runner',
    ownerAgentId: 'owner',
    routineId: null,
    input: '',
    now: NOW,
  });
}

function linesOf(run: WorkflowRun, base: string): Array<Record<string, unknown>> {
  const file = path.join(workflowTraceDir(run, base), `${dateFolder(run.createdAt)}_${run.id}.jsonl`);
  const raw = fs.readFileSync(file, 'utf8');
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test('happy path writes START then END with DONE and empty attempts', () => {
  const base = tmpDir();
  const a = seed('r-happy');
  syncWorkflowTrace(null, a, base);
  const t = applyDone(a, 'summarize', EVIDENCE, PASS, NOW + 1);
  syncWorkflowTrace(a, t.run, base);
  const lines = linesOf(t.run, base);
  assert.deepEqual(
    lines.map((l) => l.kind),
    ['START', 'END']
  );
  const end = lines[1];
  assert.equal(end.status, 'DONE');
  assert.deepEqual(end.attempts, []);
});

test('gate fail then pass writes START, ATTEMPT, END with one attempt', () => {
  const base = tmpDir();
  let r = seed('r-gate');
  syncWorkflowTrace(null, r, base);
  const fail = applyDone(r, 'summarize', EVIDENCE, FAIL, NOW + 1);
  syncWorkflowTrace(r, fail.run, base);
  r = fail.run;
  const ok = applyDone(r, 'summarize', EVIDENCE, PASS, NOW + 2);
  syncWorkflowTrace(r, ok.run, base);
  const lines = linesOf(ok.run, base);
  assert.deepEqual(
    lines.map((l) => l.kind),
    ['START', 'ATTEMPT', 'END']
  );
  assert.equal((lines[2].attempts as unknown[]).length, 1);
});

test('owner reject then pass records the reject reason and END owner_verdict pass', () => {
  const base = tmpDir();
  let r = seed('r-own', { validate: 'owner', outputs: [] });
  syncWorkflowTrace(null, r, base);
  const review = applyDone(r, 'summarize', { result: 'Wrote report.md with 3 sections' }, [], NOW + 1);
  syncWorkflowTrace(r, review.run, base);
  r = review.run;
  const rej = applyVerdict(r, 'summarize', false, 'Section 2 is empty', NOW + 2);
  assert.ok(rej.ok);
  r = rej.ok ? rej.run : r;
  syncWorkflowTrace(review.run, r, base);
  const again = applyDone(r, 'summarize', { result: 'Filled section 2 with 4 items' }, [], NOW + 3);
  syncWorkflowTrace(r, again.run, base);
  r = again.run;
  const pass = applyVerdict(r, 'summarize', true, 'All sections verified', NOW + 4);
  assert.ok(pass.ok);
  r = pass.ok ? pass.run : r;
  syncWorkflowTrace(again.run, r, base);
  const lines = linesOf(r, base);
  const attempt = lines.find((l) => l.kind === 'ATTEMPT');
  assert.equal(attempt?.status, 'owner_reject');
  assert.equal(attempt?.owner_reason, 'Section 2 is empty');
  const end = lines.find((l) => l.kind === 'END');
  assert.equal(end?.owner_verdict, 'pass');
});

test('skip writes END status SKIPPED', () => {
  const base = tmpDir();
  const a = seed('r-skip', { skippable: true, outputs: [] });
  syncWorkflowTrace(null, a, base);
  const t = applySkip(a, 'summarize', 'Not needed this run', NOW + 1);
  syncWorkflowTrace(a, t.run, base);
  const end = linesOf(t.run, base).find((l) => l.kind === 'END');
  assert.equal(String(end?.status).toLowerCase(), 'skipped');
});

test('END tokens equal the sum of every turn on the step', () => {
  const base = tmpDir();
  let r = seed('r-tok');
  syncWorkflowTrace(null, r, base);
  noteWorkflowTurn(r.id, { inputTokens: 10, outputTokens: 4 });
  const fail = applyDone(r, 'summarize', EVIDENCE, FAIL, NOW + 1);
  syncWorkflowTrace(r, fail.run, base);
  r = fail.run;
  noteWorkflowTurn(r.id, { inputTokens: 20, outputTokens: 6 });
  const ok = applyDone(r, 'summarize', EVIDENCE, PASS, NOW + 2);
  syncWorkflowTrace(r, ok.run, base);
  const end = linesOf(ok.run, base).find((l) => l.kind === 'END');
  assert.equal(end?.tokens_in, 30);
  assert.equal(end?.tokens_out, 10);
});

test('committing the same finished run twice does not duplicate jsonl lines', () => {
  const base = tmpDir();
  const a = seed('r-idemp');
  syncWorkflowTrace(null, a, base);
  const t = applyDone(a, 'summarize', EVIDENCE, PASS, NOW + 1);
  syncWorkflowTrace(a, t.run, base);
  const n1 = linesOf(t.run, base).length;
  syncWorkflowTrace(t.run, t.run, base);
  assert.equal(linesOf(t.run, base).length, n1);
});

test('run_summary.json exists after the run ends and leaves no temp file', () => {
  const base = tmpDir();
  const a = seed('r-sum');
  syncWorkflowTrace(null, a, base);
  const t = applyDone(a, 'summarize', EVIDENCE, PASS, NOW + 1);
  syncWorkflowTrace(a, t.run, base);
  const dir = workflowTraceDir(t.run, base);
  const summary = path.join(dir, `${dateFolder(t.run.createdAt)}_${t.run.id}.summary.json`);
  assert.equal(fs.existsSync(summary), true);
  JSON.parse(fs.readFileSync(summary, 'utf8'));
  assert.equal(fs.existsSync(`${summary}.tmp`), false);
});

test('END owner_reason, error, and summary blocked_reason are redacted', () => {
  const base = tmpDir();
  const secret = 'CANARY_TRACE_SECRET_99';
  let r = seed('r-redact', { validate: 'owner', outputs: [] });
  syncWorkflowTrace(null, r, base, [secret]);
  const review = applyDone(r, 'summarize', { result: 'Wrote report.md' }, [], NOW + 1);
  syncWorkflowTrace(r, review.run, base, [secret]);
  r = review.run;
  const rej = applyVerdict(r, 'summarize', false, `bad ${secret}`, NOW + 2);
  assert.ok(rej.ok);
  r = rej.ok ? rej.run : r;
  syncWorkflowTrace(review.run, r, base, [secret]);
  const again = applyDone(r, 'summarize', { result: 'Filled section 2' }, [], NOW + 3);
  syncWorkflowTrace(r, again.run, base, [secret]);
  r = again.run;
  const pass = applyVerdict(r, 'summarize', true, `ok ${secret}`, NOW + 4);
  assert.ok(pass.ok);
  r = pass.ok ? pass.run : r;
  r.blockedReason = `blocked ${secret}`;
  r.state = 'blocked';
  syncWorkflowTrace(again.run, r, base, [secret]);
  const blob = JSON.stringify(linesOf(r, base));
  assert.equal(blob.includes(secret), false);
  assert.match(blob, /\[redacted\]/);
  const summary = JSON.parse(
    fs.readFileSync(
      path.join(workflowTraceDir(r, base), `${dateFolder(r.createdAt)}_${r.id}.summary.json`),
      'utf8'
    )
  ) as { blocked_reason?: string };
  assert.equal(String(summary.blocked_reason || '').includes(secret), false);
});

test('every jsonl line parses and has trace_schema_version 1', () => {
  const base = tmpDir();
  let r = seed('r-schema');
  syncWorkflowTrace(null, r, base);
  const fail = applyDone(r, 'summarize', EVIDENCE, FAIL, NOW + 1);
  syncWorkflowTrace(r, fail.run, base);
  r = fail.run;
  const ok = applyDone(r, 'summarize', EVIDENCE, PASS, NOW + 2);
  syncWorkflowTrace(r, ok.run, base);
  const file = path.join(workflowTraceDir(ok.run, base), `${dateFolder(ok.run.createdAt)}_${ok.run.id}.jsonl`);
  for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) {
    const o = JSON.parse(line) as { trace_schema_version: number };
    assert.equal(o.trace_schema_version, 1);
  }
});
