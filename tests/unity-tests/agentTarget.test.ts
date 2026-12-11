import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAgentTarget, resolveAgentTargetFromList, type AgentLike } from '../../src/lib/agentTarget.ts';

const AGENTS: AgentLike[] = [
  { id: 'id-video', name: 'VideoBot', config: null },
  { id: 'id-copy', name: 'CopyBot', config: { workflowOwnerAgentId: 'id-copy-owner' } },
  { id: 'id-copy-owner', name: 'CopyOwner', config: null },
  { id: 'id-dup-1', name: 'DupBot', config: null },
  { id: 'id-dup-2', name: 'dupbot', config: null },
];

test('parseAgentTarget handles bare name, :runner, :owner, and case-insensitive roles', () => {
  assert.deepEqual(parseAgentTarget('videoBot'), { ref: 'videoBot', role: 'runner' });
  assert.deepEqual(parseAgentTarget('videobot:runner'), { ref: 'videobot', role: 'runner' });
  assert.deepEqual(parseAgentTarget('videoBot:OWNER'), { ref: 'videoBot', role: 'owner' });
  assert.throws(() => parseAgentTarget(''), /required/i);
  assert.throws(() => parseAgentTarget(':owner'), /missing agent/i);
});

test('resolveAgentTargetFromList resolves self-owned :owner and :runner case-insensitively', () => {
  const owner = resolveAgentTargetFromList('videoBot:owner', AGENTS);
  assert.equal(owner.agent.id, 'id-video');
  assert.equal(owner.targetAgent.id, 'id-video');
  assert.equal(owner.role, 'owner');
  assert.equal(owner.ownerOfRunnerId, 'id-video');
  assert.equal(owner.label, 'VideoBot:owner');

  const runner = resolveAgentTargetFromList('videobot:runner', AGENTS);
  assert.equal(runner.agent.id, 'id-video');
  assert.equal(runner.targetAgent.id, 'id-video');
  assert.equal(runner.role, 'runner');
  assert.equal(runner.ownerOfRunnerId, undefined);
});

test('resolveAgentTargetFromList routes :owner to configured workflowOwnerAgentId when present', () => {
  const res = resolveAgentTargetFromList('copybot:owner', AGENTS);
  assert.equal(res.agent.id, 'id-copy');
  assert.equal(res.targetAgent.id, 'id-copy-owner');
  assert.equal(res.role, 'owner');
  assert.equal(res.ownerOfRunnerId, 'id-copy');
});

test('resolveAgentTargetFromList matches exact ID first and throws on missing or ambiguous names', () => {
  const byId = resolveAgentTargetFromList('id-dup-2:owner', AGENTS);
  assert.equal(byId.agent.id, 'id-dup-2');
  assert.equal(byId.role, 'owner');

  assert.throws(() => resolveAgentTargetFromList('DupBot', AGENTS), /Ambiguous/);
  assert.throws(() => resolveAgentTargetFromList('NoSuchBot:runner', AGENTS), /not found/);
});
