import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THINK_CLOSE, THINK_OPEN } from '../../src/lib/assistantBody.ts';
import { emptyAnswer, providerLimit, stalledWorkflow, unfinished } from '../evals/checks.mjs';
import { agreeOnRows } from '../evals/agree.mjs';

function row(over: Record<string, unknown>) {
  return {
    run_id: 'r1',
    agent: 'ag',
    status: 'ok',
    user_message: 'do the job',
    final_answer: '',
    failure_note: '',
    pass_fail: '',
    ...over,
  };
}

test('evals: providerLimit fails usage and Agent error, passes a finished reply', () => {
  assert.equal(
    providerLimit(row({ final_answer: 'You hit your usage limit this month with Pro+.' })).pass,
    false
  );
  assert.equal(
    providerLimit(
      row({
        final_answer: 'Agent error: the provider did not finish the model in time. Send again.',
      })
    ).pass,
    false
  );
  assert.equal(
    providerLimit(row({ final_answer: 'Work finished. **Result:** 3 items OK STOP' })).pass,
    true
  );
});

test('evals: emptyAnswer fails blank or think-only text', () => {
  assert.equal(emptyAnswer(row({ final_answer: '' })).pass, false);
  assert.equal(emptyAnswer(row({ final_answer: '   \n' })).pass, false);
  assert.equal(
    emptyAnswer(row({ final_answer: `${THINK_OPEN}only planning${THINK_CLOSE}` })).pass,
    false
  );
  assert.equal(emptyAnswer(row({ final_answer: 'tools listed below' })).pass, true);
});

test('evals: unfinished fails future-work tails and passes STOP / awaiting_review', () => {
  assert.equal(
    unfinished(row({ final_answer: 'Setting up todos and running STEP 0.' })).pass,
    false
  );
  assert.equal(
    unfinished(row({ final_answer: 'Thumbnail is already good. Polling the render; ~12 segments left.' }))
      .pass,
    false
  );
  assert.equal(
    unfinished(
      row({
        final_answer: 'Improving the submit script to satisfy required fields, then retrying placement.',
      })
    ).pass,
    false
  );
  const backlinks = `${'x'.repeat(320)}| col | val |\n**Result:** 3 items OK STOP`;
  assert.equal(unfinished(row({ final_answer: backlinks })).pass, true);
  assert.equal(
    unfinished(
      row({
        final_answer: 'Evidence attached. **awaiting_review** on run `abc` (1/43): pick C.',
      })
    ).pass,
    true
  );
  assert.equal(unfinished(row({ final_answer: '' })).pass, true);
});

test('evals: stalledWorkflow fails idle and webhook blocks, passes a human topic pick', () => {
  assert.equal(
    stalledWorkflow(
      row({
        status: 'blocked',
        user_message: 'Send the topic email',
        final_answer: 'Runner ended 3 turns without reporting step progress.',
      })
    ).pass,
    false
  );
  assert.equal(
    stalledWorkflow(
      row({
        status: 'blocked',
        user_message: 'Trigger the upload webhook for the last step',
        final_answer: 'blocked at 2/3 on the upload webhook. Record: C:/tmp/fixture.txt',
      })
    ).pass,
    false
  );
  assert.equal(
    stalledWorkflow(
      row({
        status: 'blocked',
        user_message: 'Record the topic pick',
        final_answer: 'Waiting for a topic pick. Reply A/B/C/D/E then Retry in the UI.',
      })
    ).pass,
    true
  );
  assert.equal(stalledWorkflow(row({ status: 'done', final_answer: 'ok' })).pass, true);
});

test('evals: fixture labels agree with each check (TP and TN)', () => {
  const chats = [
    row({
      run_id: 'p-stop',
      pass_fail: 'pass',
      failure_note: '',
      final_answer: `${'ok '.repeat(80)}| col | val |\n**Result:** placed STOP`,
    }),
    row({
      run_id: 'p-review',
      pass_fail: 'pass',
      failure_note: '',
      final_answer: 'step done. awaiting_review',
    }),
    row({
      run_id: 'f-limit',
      pass_fail: 'fail',
      failure_note: 'provider-limit: usage',
      final_answer: 'You hit your usage limit. Spend Limit to continue.',
    }),
    row({
      run_id: 'f-empty',
      pass_fail: 'fail',
      failure_note: 'empty-answer: none',
      final_answer: '',
    }),
    row({
      run_id: 'f-unfin',
      pass_fail: 'fail',
      failure_note: 'unfinished: polling',
      final_answer: 'Launching the next chunk. Polling the render.',
    }),
  ];
  const workflows = [
    row({
      run_id: 'w-chris',
      status: 'blocked',
      pass_fail: 'pass',
      failure_note: 'waiting for a topic pick',
      user_message: 'Record the topic pick',
      final_answer: 'Waiting for a reply. Reply A/B/C then Retry.',
    }),
    row({
      run_id: 'w-idle',
      status: 'blocked',
      pass_fail: 'fail',
      failure_note: 'stalled: ended 3 turns',
      user_message: 'Send the email',
      final_answer: 'Runner ended 3 turns without reporting step progress.',
    }),
  ];
  const provider = agreeOnRows(chats, 'providerLimit');
  const empty = agreeOnRows(chats, 'emptyAnswer');
  const unfin = agreeOnRows(chats, 'unfinished');
  const stalled = agreeOnRows(workflows, 'stalledWorkflow');
  for (const s of [provider, empty, unfin, stalled]) {
    assert.equal(s.fp, 0, s.check);
    assert.equal(s.fn, 0, s.check);
    assert.equal(s.agreement, 100, s.check);
  }
  assert.equal(provider.tp, 1);
  assert.equal(empty.tp, 1);
  assert.equal(unfin.tp, 1);
  assert.equal(stalled.tp, 1);
  assert.equal(stalled.tn, 1);
});
