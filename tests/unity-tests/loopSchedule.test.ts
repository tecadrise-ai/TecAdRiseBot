import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLoopSchedule, isRoutineRunning, trackRoutineRun } from '../../src/lib/schedule.ts';

describe('loop schedule', () => {
  it('treats only loop schedules as delay-after-end', () => {
    assert.equal(isLoopSchedule('loop:5m'), true);
    assert.equal(isLoopSchedule('5m'), true);
    assert.equal(isLoopSchedule('interval:5m'), false);
    assert.equal(isLoopSchedule('cron:0 * * * *'), false);
  });

  it('stays busy until the run ends, then reports the end once', async () => {
    const ended: string[] = [];
    let finish = () => {};
    const done = trackRoutineRun(
      'r1',
      () => new Promise<void>((resolve) => (finish = resolve)),
      (id) => ended.push(id)
    );
    assert.equal(isRoutineRunning('r1'), true);
    assert.deepEqual(ended, []);
    finish();
    await done;
    assert.equal(isRoutineRunning('r1'), false);
    assert.deepEqual(ended, ['r1']);
  });

  it('reports the end even when the run fails', async () => {
    const ended: string[] = [];
    await assert.rejects(
      trackRoutineRun('r2', () => Promise.reject(new Error('boom')), (id) => ended.push(id))
    );
    assert.equal(isRoutineRunning('r2'), false);
    assert.deepEqual(ended, ['r2']);
  });
});
