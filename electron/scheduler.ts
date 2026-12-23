import { BrowserWindow } from 'electron';
import { CronExpressionParser } from 'cron-parser';
import * as db from './db';
import { isAgentBusy, runAgentTurn } from './agentRunner';
import * as workflows from './workflows/service';
import { isRoutineRunning, trackRoutineRun } from '../src/lib/schedule';
import { cronExpr, nextRunForRoutines, onceAt, parseInterval, type NextRun } from '../src/lib/nextRun';

let timer: NodeJS.Timeout | null = null;
let winRef: BrowserWindow | null = null;
let ticking = false;
// A routine due longer ago than this (app was closed, PC off) is skipped, not run late.
// Value comes from the app-wide setting (Settings > General), default 15 minutes.
function missedGraceMs(): number {
  // Floor of 15s so the 5s tick cannot miss a routine that is exactly due.
  return Math.max(15_000, db.getMissedGraceMinutes() * 60_000);
}

export function startScheduler(getWin: () => BrowserWindow | null): void {
  winRef = getWin();
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    winRef = getWin();
    tick().catch((e) => console.error('scheduler tick', e));
  }, 5_000);
  setTimeout(() => tick().catch(() => undefined), 2000);
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** A loop waits for its previous run (turn or whole workflow) to end before the delay counts. */
function stillRunning(r: db.RoutineRow): boolean {
  return isRoutineRunning(r.id) || (!!r.workflowId && workflows.isRoutineRunBusy(r.id));
}

export function nextRunForAgent(agentId: string): NextRun | null {
  const routines = db
    .listRoutines(agentId)
    .filter((r) => Number(r.enabled) !== 0)
    .map((r) => ({ cron: r.cron, lastRunAt: r.lastRunAt, running: stillRunning(r) }));
  return nextRunForRoutines(routines, Date.now());
}

function notifyFired(routineId: string, at: number): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    try {
      w.webContents.send('routines:fired', { routineId, at });
    } catch {
      /* window going away */
    }
  }
}

async function fire(r: db.RoutineRow, now: number): Promise<void> {
  if (r.workflowId) {
    // Step workflow: the workflow dispatcher runs the turns and waits for a busy agent itself.
    db.updateRoutine(r.id, { lastRunAt: now });
    const res = workflows.startFromRoutine(r);
    if (!res.ok) console.error('routine workflow start failed', r.id, res.note);
    notifyFired(r.id, now);
    return;
  }
  if (isAgentBusy(r.agentId)) return;
  db.updateRoutine(r.id, { lastRunAt: now });
  const prompt = db.formatRoutineUserText(r);
  // Do not await the whole turn: one slow routine must not block every other routine.
  void trackRoutineRun(
    r.id,
    () => runAgentTurn({ agentId: r.agentId, userText: prompt, win: winRef, source: 'routine' }),
    db.touchLoopRoutine
  )
    .catch((e) => console.error('routine turn failed', r.id, e))
    .finally(() => notifyFired(r.id, now));
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await tickInner();
    await workflows.pump();
  } finally {
    ticking = false;
  }
}

async function tickInner(): Promise<void> {
  const now = Date.now();
  const routines = db.listRoutines().filter((r) => Number(r.enabled) !== 0);
  for (const r of routines) {
    try {
      const stored = (r.cron || '').trim();
      const interval = parseInterval(stored);
      if (interval) {
        // Loop = "repeat with delay": the delay only starts once the previous run has ended.
        if (interval.loop && stillRunning(r)) continue;
        const last = r.lastRunAt ?? 0;
        if (!last) {
          if (interval.loop) {
            await fire(r, now);
          } else {
            db.updateRoutine(r.id, { lastRunAt: now });
          }
        } else if (now - last >= interval.ms) {
          // Missed slots (app closed, PC off) are skipped. Fire only if the latest slot is just due.
          const slot = last + Math.floor((now - last) / interval.ms) * interval.ms;
          if (now - slot < Math.min(missedGraceMs(), interval.ms)) {
            await fire(r, now);
          } else {
            db.updateRoutine(r.id, { lastRunAt: slot });
          }
        }
        continue;
      }

      const at = onceAt(stored);
      if (at !== null) {
        if (now >= at && !(r.lastRunAt && r.lastRunAt >= at)) {
          // One-time routine missed while the app was off: do not fire late.
          if (now - at < missedGraceMs()) await fire(r, now);
          db.updateRoutine(r.id, { enabled: 0 });
        }
        continue;
      }

      const exprStr = cronExpr(stored);
      if (!exprStr) continue;
      const expr = CronExpressionParser.parse(exprStr, { currentDate: new Date(now) });
      const prev = expr.prev().getTime();
      const last = r.lastRunAt ?? 0;
      if (prev > last && now - prev < missedGraceMs()) {
        await fire(r, now);
      }
    } catch (e) {
      console.error('routine check failed', r.id, e);
    }
  }
}
