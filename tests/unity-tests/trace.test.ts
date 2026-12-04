import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRACE_FIELD_CAP,
  TRACE_SCHEMA_VERSION,
  attemptLine,
  capString,
  capValue,
  dateFolder,
  endLine,
  fmtTraceTs,
  prepareField,
  redactText,
  redactUnknown,
  startLine,
  toJsonl,
} from '../../src/lib/workflow/trace.ts';

test('redact strips planted keys and secret values', () => {
  const planted = 'sk-live-PLANTEDFAKEKEY99';
  const env = 'super-secret-env-value-xyz';
  const s = redactText(`token ${planted} env=${env} ok`, [env]);
  assert.equal(s.includes(planted), false);
  assert.equal(s.includes(env), false);
  assert.match(s, /\[redacted\]/);
});

test('capValue sets truncated per field', () => {
  const big = 'x'.repeat(TRACE_FIELD_CAP + 50);
  const c = capValue({ a: big, b: 'short' });
  assert.equal(c.truncated, true);
  assert.equal(typeof (c.value as { a: string }).a, 'string');
  assert.ok(((c.value as { a: string }).a).length <= TRACE_FIELD_CAP);
});

test('START and END lines carry schema version 1 and are one JSONL row', () => {
  const start = startLine({
    runId: 'r1',
    workflow: 'briefing',
    version: 3,
    stepNo: 1,
    stepId: 'collect',
    startedMs: Date.UTC(2026, 11, 3, 15, 29, 1, 120),
  });
  assert.equal(start.trace_schema_version, TRACE_SCHEMA_VERSION);
  assert.equal(start.kind, 'START');
  const line = toJsonl(start);
  assert.equal(line.includes('\n'), false);
  const end = endLine({
    runId: 'r1',
    workflow: 'briefing',
    version: 3,
    stepNo: 1,
    stepId: 'collect',
    startedMs: 1,
    endedMs: 2,
    status: 'DONE',
    input: { instructions: 'go' },
    output: { result: 'wrote a.txt' },
    inputTrunc: false,
    outputTrunc: true,
    model: 'x',
    tokensIn: 10,
    tokensOut: 4,
    tools: ['Host'],
    ownerVerdict: 'pass',
    ownerReason: 'ok',
    error: null,
    attempts: [{ n: 1, at: 't', status: 'gate_failed', error: 'missing' }],
  });
  assert.equal(end.truncated, true);
  assert.equal(end.attempts?.length, 1);
});

test('prepareField redacts then caps', () => {
  const planted = 'sk-live-PLANTEDFAKEKEY99';
  const p = prepareField({ text: planted + 'x'.repeat(100) }, []);
  assert.equal(JSON.stringify(p.value).includes(planted), false);
});

test('redactUnknown removes a secret inside a nested object or array', () => {
  const secret = 'nested-secret-value-xx';
  const out = redactUnknown({ a: [{ token: `pre-${secret}-post` }] }, [secret]) as { a: Array<{ token: string }> };
  assert.equal(out.a[0].token.includes(secret), false);
  assert.match(out.a[0].token, /\[redacted\]/);
});

test('redactText redacts Bearer tokens and sk-or / sk-proj shapes', () => {
  const s = redactText('Authorization: Bearer abcdefghijklmnop  sk-or-v1-abcdefghijk  sk-proj-xyzxyzxyzxyz', []);
  assert.equal(/Bearer\s+\S{8,}/.test(s), false);
  assert.equal(s.includes('sk-or-v1-abcdefghijk'), false);
  assert.equal(s.includes('sk-proj-xyzxyzxyzxyz'), false);
});

test('redactText does not wipe normal text for empty or one-char secrets', () => {
  const raw = 'the agent wrote a file named a.txt';
  assert.equal(redactText(raw, ['', 'a']), raw);
});

test('capString is not truncated at TRACE_FIELD_CAP and is truncated at cap+1', () => {
  const exact = capString('x'.repeat(TRACE_FIELD_CAP));
  assert.equal(exact.truncated, false);
  assert.equal(exact.text.length, TRACE_FIELD_CAP);
  const over = capString('x'.repeat(TRACE_FIELD_CAP + 1));
  assert.equal(over.truncated, true);
  assert.equal(over.text.length, TRACE_FIELD_CAP);
});

test('capValue leaves a small object deep-equal with truncated false', () => {
  const input = { a: 1, b: 'ok', c: [true] };
  const out = capValue(input);
  assert.equal(out.truncated, false);
  assert.deepEqual(out.value, input);
});

test('fmtTraceTs matches YYYY-MM-DD HH:MM:SS.mmm for a fixed instant', () => {
  const d = new Date(2026, 0, 2, 3, 4, 5, 6);
  assert.match(fmtTraceTs(d.getTime(), d), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
  assert.equal(fmtTraceTs(d.getTime(), d), '2026-01-02 03:04:05.006');
});

test('dateFolder splits local midnight into two YYYY-MM-DD folders', () => {
  const midnight = new Date(2026, 5, 15, 0, 0, 0, 0).getTime();
  const before = dateFolder(midnight - 1);
  const after = dateFolder(midnight);
  assert.match(before, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(after, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(before, after);
});

test('attemptLine is ATTEMPT with schema version 1, number and reason', () => {
  const line = attemptLine(
    startLine({ runId: 'r', workflow: 'w', version: 1, stepNo: 2, stepId: 's', startedMs: 1 }),
    { n: 3, at: 't', status: 'owner_reject', owner_reason: 'empty section' }
  );
  assert.equal(line.kind, 'ATTEMPT');
  assert.equal(line.trace_schema_version, 1);
  assert.equal(line.n, 3);
  assert.equal(line.owner_reason, 'empty section');
});

test('toJsonl keeps newlines inside JSON as one parseable line', () => {
  const line = toJsonl({ text: 'say "hi"\nnext' });
  assert.equal(line.includes('\n'), false);
  assert.deepEqual(JSON.parse(line), { text: 'say "hi"\nnext' });
});
