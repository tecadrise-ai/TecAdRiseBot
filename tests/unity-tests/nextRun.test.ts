import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nextRunAt, nextRunForRoutines } from '../../src/lib/nextRun.ts';

const MIN = 60_000;
const now = new Date(2026, 11, 23, 11, 0, 0).getTime();

describe('next scheduled run', () => {
  it('follows each schedule type', () => {
    assert.equal(nextRunAt('interval:15m', now - 5 * MIN, now), now + 10 * MIN);
    assert.equal(nextRunAt('interval:15m', null, now), now + 15 * MIN);
    assert.equal(nextRunAt('loop:5m', null, now), now);
    assert.equal(nextRunAt('loop:5m', now - 9 * MIN, now), now);
    assert.equal(nextRunAt('cron:30 12 * * *', null, now), new Date(2026, 11, 23, 12, 30).getTime());
    assert.equal(nextRunAt('date:2026-12-24 08:00:00', null, now), new Date(2026, 11, 24, 8, 0).getTime());
    assert.equal(nextRunAt('date:2026-12-20 08:00:00', now - MIN, now), null);
    assert.equal(nextRunAt('cron:not a schedule', null, now), null);
  });

  it('picks the earliest routine, and reports a running loop as "after this run"', () => {
    const later = { cron: 'interval:1h', lastRunAt: now, running: false };
    const soon = { cron: 'interval:2m', lastRunAt: now, running: false };
    const loop = { cron: 'loop:5m', lastRunAt: now - 30 * MIN, running: true };
    assert.deepEqual(nextRunForRoutines([later, soon], now), { at: now + 2 * MIN, afterRunMs: null });
    assert.deepEqual(nextRunForRoutines([later, loop], now), { at: null, afterRunMs: 5 * MIN });
    assert.deepEqual(nextRunForRoutines([soon, loop], now), { at: now + 2 * MIN, afterRunMs: null });
    assert.equal(nextRunForRoutines([], now), null);
  });
});
