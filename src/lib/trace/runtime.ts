import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import {
  TRACE_HEADER,
  TRACE_SCHEMA_VERSION,
  decodeTraceScope,
  encodeTraceScope,
  type AppTraceKind,
  type TraceScope,
} from './scope.ts';
import { TRACE_RETENTION_DAYS, dateFolder, prepareField } from '../workflow/trace.ts';
import { agentTraceDir as agentTraceDirAt, appendJsonl, pruneWorkspacesTraces } from './io.ts';

const als = new AsyncLocalStorage<TraceScope>();
let userDataFn: (() => string) | undefined;
let secretsFn: (() => string[]) | undefined;

export function setTraceUserDataFn(fn: () => string): void {
  userDataFn = fn;
}

export function setTraceSecretsFn(fn: () => string[]): void {
  secretsFn = fn;
}

export function currentTrace(): TraceScope | null {
  return als.getStore() ?? null;
}

export function runWithTrace<T>(scope: TraceScope, fn: () => T): T {
  return als.run(scope, fn);
}

export function traceHeaders(): Record<string, string> {
  const s = currentTrace();
  if (!s) return {};
  return { [TRACE_HEADER]: encodeTraceScope(s) };
}

export function scopeFromHeaders(headers: { [k: string]: string | string[] | undefined }): TraceScope | null {
  const raw = headers[TRACE_HEADER] || headers['X-Tec-Trace'];
  return decodeTraceScope(raw);
}

function resolveBase(baseDir?: string): string {
  const base = baseDir || currentTrace()?.baseDir || userDataFn?.();
  if (!base) throw new Error('trace baseDir missing');
  return base;
}

export function agentTraceDir(agentId: string, baseDir?: string): string {
  return agentTraceDirAt(agentId, resolveBase(baseDir));
}

export function traceUnitDir(scope: TraceScope): string {
  return path.join(agentTraceDir(scope.agentId, scope.baseDir), dateFolder(scope.createdAt), scope.unitId);
}

function jsonlPath(scope: TraceScope): string {
  return path.join(traceUnitDir(scope), 'run.jsonl');
}

function secretsList(): string[] {
  return currentTrace()?.secrets || secretsFn?.() || [];
}

export { appendJsonl };

function emit(kind: AppTraceKind, extra: Record<string, unknown>, scope = currentTrace()): void {
  if (!scope) return;
  try {
    const secrets = secretsList();
    const fields: Record<string, unknown> = {};
    let truncated = false;
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) continue;
      if (typeof v === 'string' || (v && typeof v === 'object')) {
        const p = prepareField(v, secrets);
        fields[k] = p.value;
        if (p.truncated) truncated = true;
      } else fields[k] = v;
    }
    appendJsonl(jsonlPath(scope), {
      trace_schema_version: TRACE_SCHEMA_VERSION,
      kind,
      agent_id: scope.agentId,
      turn_id: scope.unitId,
      ...(scope.workflowRunId ? { run_id: scope.workflowRunId } : {}),
      ...fields,
      ...(truncated ? { truncated: true } : {}),
    });
  } catch (e) {
    console.error('[TecAdRiseBot] trace write', e);
  }
}

export function traceStart(extra: Record<string, unknown>): void {
  emit('START', extra);
}

export function traceLlm(extra: Record<string, unknown>): void {
  emit('LLM', extra);
}

export function traceTool(extra: Record<string, unknown>): void {
  emit('TOOL', extra);
}

export function traceEnd(extra: Record<string, unknown>): void {
  emit('END', extra);
}

export async function timedTool<T>(name: string, args: unknown, fn: () => Promise<T>, now = Date.now): Promise<T> {
  if (!currentTrace()) return fn();
  const t0 = now();
  try {
    const result = await fn();
    const err =
      result && typeof result === 'object' && 'error' in (result as object)
        ? String((result as { error?: unknown }).error || '')
        : '';
    const ok = !err;
    traceTool({
      name,
      arguments: args,
      status: ok ? 'ok' : 'fail',
      ok,
      ms: Math.max(0, now() - t0),
      ...(err ? { error: err } : {}),
    });
    return result;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    traceTool({ name, arguments: args, status: 'fail', ok: false, ms: Math.max(0, now() - t0), error });
    throw e;
  }
}

export function pruneAgentTraces(now = Date.now(), days = TRACE_RETENTION_DAYS, baseDir?: string): void {
  pruneWorkspacesTraces(path.join(resolveBase(baseDir), 'workspaces'), now, days);
}

export function pruneWorkflowTraces(now = Date.now(), days = TRACE_RETENTION_DAYS, baseDir?: string): void {
  pruneAgentTraces(now, days, baseDir);
}
