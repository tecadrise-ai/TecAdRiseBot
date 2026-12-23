/** When routines fire. Shared by the scheduler and the chat header's "Next:" time. */

import { CronExpressionParser } from 'cron-parser';

function unitMs(unit: string, n: number): number {
  const v = Math.max(1, n);
  if (unit === 's') return v * 1000;
  if (unit === 'm') return v * 60_000;
  if (unit === 'h') return v * 3_600_000;
  if (unit === 'd') return v * 86_400_000;
  return v * 60_000;
}

export function parseInterval(raw: string): { ms: number; loop: boolean } | null {
  const s = raw.trim();
  if (s.startsWith('loop:')) {
    const v = s.slice(5);
    const unit = v.slice(-1);
    const n = parseInt(v.slice(0, -1), 10);
    if (!n || !['s', 'm', 'h', 'd'].includes(unit)) return null;
    return { ms: unitMs(unit, n), loop: true };
  }
  if (/^\d+[smhd]$/.test(s)) {
    const unit = s.slice(-1);
    const n = parseInt(s.slice(0, -1), 10);
    return { ms: unitMs(unit, n), loop: true };
  }
  if (s.startsWith('interval:')) {
    const v = s.slice(9);
    const unit = v.slice(-1);
    const n = parseInt(v.slice(0, -1), 10);
    if (!n || !['s', 'm', 'h', 'd'].includes(unit)) return null;
    return { ms: unitMs(unit, n), loop: false };
  }
  return null;
}

export function cronExpr(stored: string): string | null {
  const s = stored.trim();
  if (s.startsWith('cron:')) return s.slice(5).trim();
  if (/^[\d*,\-/]+\s+[\d*,\-/]+\s+[\d*,\-/]+\s+[\d*,\-/]+\s+[\d*,\-/]+$/.test(s)) return s;
  return null;
}

export function onceAt(stored: string): number | null {
  if (!stored.startsWith('date:')) return null;
  const raw = stored.slice(5).trim().replace(' ', 'T');
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

/** Next start time of an enabled routine. `now` means due; null means it will not fire again. */
export function nextRunAt(cron: string, lastRunAt: number | null, now: number): number | null {
  const stored = (cron || '').trim();
  const interval = parseInterval(stored);
  if (interval) {
    // A new loop fires at once; a new interval waits one period first.
    if (!lastRunAt) return interval.loop ? now : now + interval.ms;
    return Math.max(now, lastRunAt + interval.ms);
  }
  const at = onceAt(stored);
  if (at !== null) return lastRunAt && lastRunAt >= at ? null : Math.max(now, at);
  const expr = cronExpr(stored);
  if (!expr) return null;
  try {
    return CronExpressionParser.parse(expr, { currentDate: new Date(now) }).next().getTime();
  } catch {
    return null;
  }
}

/** `at`: a known time. `afterRunMs`: a loop is running now, so its next start is this long after it ends. */
export type NextRun = { at: number | null; afterRunMs: number | null };

export function nextRunForRoutines(
  routines: Array<{ cron: string; lastRunAt: number | null; running: boolean }>,
  now: number
): NextRun | null {
  let at: number | null = null;
  let afterRunMs: number | null = null;
  for (const r of routines) {
    const interval = parseInterval((r.cron || '').trim());
    if (interval?.loop && r.running) {
      afterRunMs = Math.min(interval.ms, afterRunMs ?? Infinity);
    } else {
      const next = nextRunAt(r.cron, r.lastRunAt, now);
      if (next !== null) at = Math.min(next, at ?? Infinity);
    }
  }
  // A running loop likely comes first unless another routine is due sooner than its delay.
  if (afterRunMs !== null && (at === null || at > now + afterRunMs)) return { at: null, afterRunMs };
  return at === null ? null : { at, afterRunMs: null };
}
