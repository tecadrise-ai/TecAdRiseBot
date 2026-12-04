import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeTraceScope, encodeTraceScope } from '../../src/lib/trace/scope.ts';

test('encode/decode trace scope', () => {
  const s = { agentId: 'a1', unitId: 'm1', createdAt: 1700000000000, workflowRunId: 'r1' };
  assert.deepEqual(decodeTraceScope(encodeTraceScope(s)), s);
  assert.equal(decodeTraceScope('nope'), null);
  const chat = decodeTraceScope(encodeTraceScope({ agentId: 'a', unitId: 'm', createdAt: 1 }));
  assert.equal(chat?.workflowRunId, undefined);
});
