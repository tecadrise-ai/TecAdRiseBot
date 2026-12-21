import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unreadBadgeLabel, unreadIncomingCount } from '../../src/lib/taskbarBadge.ts';

describe('unreadIncomingCount', () => {
  it('counts assistant and interbot after last read when the agent is unread', () => {
    const agents = [
      { id: 'a', lastIncomingAt: 50, lastReadAt: 10 },
      { id: 'b', lastIncomingAt: 5, lastReadAt: 10 },
    ];
    const messages = [
      { agentId: 'a', role: 'user', createdAt: 40 },
      { agentId: 'a', role: 'assistant', createdAt: 20 },
      { agentId: 'a', role: 'assistant', createdAt: 40 },
      { agentId: 'a', role: 'interbot', createdAt: 45 },
      { agentId: 'a', role: 'assistant', createdAt: 5 },
      { agentId: 'b', role: 'assistant', createdAt: 80 },
    ];
    assert.equal(unreadIncomingCount(messages, agents), 3);
    assert.equal(unreadIncomingCount(messages, agents, 'a'), 0);
  });

  it('still badges an unread agent when new rows are missing (inter-bot / in-place edits)', () => {
    const agents = [{ id: 'a', lastIncomingAt: 50, lastReadAt: 10 }];
    const messages = [{ agentId: 'a', role: 'assistant', createdAt: 5 }];
    assert.equal(unreadIncomingCount(messages, agents), 1);
    assert.equal(unreadIncomingCount([], agents), 1);
  });
});

describe('unreadBadgeLabel', () => {
  it('caps at 99+', () => {
    assert.equal(unreadBadgeLabel(0), '');
    assert.equal(unreadBadgeLabel(1), '1');
    assert.equal(unreadBadgeLabel(12), '12');
    assert.equal(unreadBadgeLabel(99), '99');
    assert.equal(unreadBadgeLabel(100), '99+');
  });
});
