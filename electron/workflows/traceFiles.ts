import path from 'node:path';
import { app } from 'electron';
import type { WorkflowRun } from '../../src/lib/workflow/types.ts';
import {
  clearWorkflowTraceLive,
  noteWorkflowTurn as noteAt,
  syncWorkflowTrace as syncAt,
  workflowTraceDir as dirAt,
} from '../../src/lib/workflow/syncTrace.ts';
import { pruneWorkflowTraces as pruneAt, setTraceSecretsFn, setTraceUserDataFn } from '../trace/write.ts';
import * as secrets from '../secrets.ts';

function userData(): string {
  return app.getPath('userData');
}

export function configureTraceHost(): void {
  setTraceUserDataFn(userData);
  setTraceSecretsFn(() => secrets.secretValuesForRedact());
}

/** Settings label only. Do not mkdir — `<agentId>` is a placeholder. */
export function workflowRunsDir(): string {
  return path.join(userData(), 'workspaces', '<agentId>', 'trace');
}

export function syncWorkflowTrace(prev: WorkflowRun | null, next: WorkflowRun): void {
  try {
    syncAt(prev, next, userData(), secrets.secretValuesForRedact());
  } catch (e) {
    console.error('[TecAdRiseBot] workflow trace', e);
  }
}

export function noteWorkflowTurn(
  runId: string,
  info: { model?: string; inputTokens?: number; outputTokens?: number; used?: string[] }
): void {
  noteAt(runId, info);
}

export function pruneWorkflowTraces(now = Date.now(), days?: number, baseDir?: string): void {
  pruneAt(now, days, baseDir);
}

export function workflowTraceDir(run: WorkflowRun): string {
  return dirAt(run, userData());
}

export { clearWorkflowTraceLive };
