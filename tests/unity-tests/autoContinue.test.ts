import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { continuePrompt, shouldResumeTurn } from '../../src/lib/autoContinue.ts';

const openTodo = { id: '1', content: 'Write scenes', status: 'inProgress' as const };

describe('shouldResumeTurn', () => {
  it('resumes chat that died in thinking with no answer', () => {
    assert.equal(
      shouldResumeTurn({ source: 'user', thinking: 'I will copy the script…', answer: '' }),
      true
    );
  });

  it('does not resume a normal chat reply', () => {
    assert.equal(
      shouldResumeTurn({ source: 'user', thinking: 'plan', answer: 'Done. Copied the script.', todos: [openTodo] }),
      false
    );
  });

  it('resumes routines with open todos', () => {
    assert.equal(shouldResumeTurn({ source: 'routine', answer: 'working', todos: [openTodo] }), true);
  });

  it('respects stop and noAutoContinue', () => {
    assert.equal(shouldResumeTurn({ thinking: 'x', stopped: true }), false);
    assert.equal(shouldResumeTurn({ thinking: 'x', noAutoContinue: true }), false);
  });

  it('resumes a stalled BYOK tool loop even without host todos', () => {
    assert.equal(
      shouldResumeTurn({ source: 'routine', stalled: true, answer: 'Let me check outreach.json' }),
      true
    );
  });
});

describe('continuePrompt', () => {
  it('asks to act when thinking stopped with no todos', () => {
    const p = continuePrompt(1, { thinking: 'plan' });
    assert.match(p, /stopped while thinking/);
    assert.match(p, /Do not repeat the plan/);
  });
});
