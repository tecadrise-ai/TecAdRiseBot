export const TRACE_HEADER = 'x-tec-trace';
export const TRACE_SCHEMA_VERSION = 1;

export type TraceScope = {
  agentId: string;
  unitId: string;
  createdAt: number;
  workflowRunId?: string;
  /** Tests and optional override. Not sent in the HTTP header. */
  baseDir?: string;
  secrets?: string[];
};

export type AppTraceKind = 'START' | 'LLM' | 'TOOL' | 'ATTEMPT' | 'END';

export function encodeTraceScope(s: TraceScope): string {
  return [s.agentId, s.unitId, String(s.createdAt), s.workflowRunId || ''].join('|');
}

export function decodeTraceScope(raw: string | string[] | undefined): TraceScope | null {
  const h = Array.isArray(raw) ? raw[0] : raw;
  if (!h || !h.includes('|')) return null;
  const [agentId, unitId, createdAt, workflowRunId] = h.split('|');
  const t = Number(createdAt);
  if (!agentId || !unitId || !Number.isFinite(t)) return null;
  return { agentId, unitId, createdAt: t, ...(workflowRunId ? { workflowRunId } : {}) };
}
