export const TRACE_SCHEMA_VERSION = 1;
export const TRACE_FIELD_CAP = 16_000;
export const TRACE_RETENTION_DAYS = 30;

const KEYISH =
  /\b(sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,}|ghp_[A-Za-z0-9]{20,}|xox[abp]-\S{8,}|Bearer\s+\S{8,})\b/gi;

export type TraceKind = 'START' | 'ATTEMPT' | 'END';

export type TraceAttempt = {
  n: number;
  at: string;
  status: 'gate_failed' | 'owner_reject' | 'error';
  error?: string;
  checks?: unknown;
  owner_reason?: string;
  truncated?: boolean;
};

export type TraceLine = {
  trace_schema_version: typeof TRACE_SCHEMA_VERSION;
  kind: TraceKind;
  run_id: string;
  workflow: string;
  workflow_version: number;
  step_no: number;
  step: string;
  started: string;
  ended?: string;
  status?: string;
  input?: unknown;
  output?: unknown;
  model?: string | null;
  tokens_in?: number;
  tokens_out?: number;
  tool_calls?: string[];
  owner_verdict?: string | null;
  owner_reason?: string | null;
  error?: string | null;
  attempts?: TraceAttempt[];
  truncated?: boolean;
  n?: number;
  checks?: unknown;
};

export function fmtTraceTs(ms: number, now = new Date(ms)): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}.${p(now.getMilliseconds(), 3)}`;
}

export function dateFolder(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Replace secret values and key-shaped strings. Longer secrets first. */
export function redactText(raw: string, secrets: string[]): string {
  let s = String(raw || '');
  const extra = [...secrets]
    .map((x) => String(x || ''))
    .filter((x) => x.length >= 8)
    .sort((a, b) => b.length - a.length);
  for (const v of extra) {
    s = s.split(v).join('[redacted]');
  }
  return s.replace(KEYISH, '[redacted]');
}

export function redactUnknown(v: unknown, secrets: string[]): unknown {
  if (typeof v === 'string') return redactText(v, secrets);
  if (Array.isArray(v)) return v.map((x) => redactUnknown(x, secrets));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = redactUnknown(val, secrets);
    }
    return out;
  }
  return v;
}

export function capString(s: string, cap = TRACE_FIELD_CAP): { text: string; truncated: boolean } {
  const t = String(s || '');
  if (t.length <= cap) return { text: t, truncated: false };
  return { text: t.slice(0, cap), truncated: true };
}

/** Truncate string leaves in a JSON-able value. */
export function capValue(v: unknown, cap = TRACE_FIELD_CAP): { value: unknown; truncated: boolean } {
  let truncated = false;
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') {
      const c = capString(x, cap);
      if (c.truncated) truncated = true;
      return c.text;
    }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(x as Record<string, unknown>)) o[k] = walk(val);
      return o;
    }
    return x;
  };
  const value = walk(v);
  try {
    const json = JSON.stringify(value);
    if (json.length > cap * 2) {
      truncated = true;
      return { value: { preview: json.slice(0, cap), truncated: true }, truncated: true };
    }
  } catch {
    /* ignore */
  }
  return { value, truncated };
}

export function prepareField(
  v: unknown,
  secrets: string[],
  cap = TRACE_FIELD_CAP
): { value: unknown; truncated: boolean } {
  return capValue(redactUnknown(v, secrets), cap);
}

export function toJsonl(obj: unknown): string {
  return JSON.stringify(obj);
}

export function startLine(p: {
  runId: string;
  workflow: string;
  version: number;
  stepNo: number;
  stepId: string;
  startedMs: number;
}): TraceLine {
  return {
    trace_schema_version: TRACE_SCHEMA_VERSION,
    kind: 'START',
    run_id: p.runId,
    workflow: p.workflow,
    workflow_version: p.version,
    step_no: p.stepNo,
    step: p.stepId,
    started: fmtTraceTs(p.startedMs),
  };
}

export function attemptLine(
  base: ReturnType<typeof startLine>,
  attempt: TraceAttempt
): TraceLine {
  return {
    ...base,
    kind: 'ATTEMPT',
    n: attempt.n,
    status: attempt.status,
    error: attempt.error ?? null,
    checks: attempt.checks,
    owner_reason: attempt.owner_reason ?? null,
    truncated: attempt.truncated || undefined,
  };
}

export function endLine(p: {
  runId: string;
  workflow: string;
  version: number;
  stepNo: number;
  stepId: string;
  startedMs: number;
  endedMs: number;
  status: string;
  input: unknown;
  output: unknown;
  inputTrunc: boolean;
  outputTrunc: boolean;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  tools: string[];
  ownerVerdict: string | null;
  ownerReason: string | null;
  error: string | null;
  attempts: TraceAttempt[];
}): TraceLine {
  const truncated = p.inputTrunc || p.outputTrunc || p.attempts.some((a) => a.truncated);
  return {
    trace_schema_version: TRACE_SCHEMA_VERSION,
    kind: 'END',
    run_id: p.runId,
    workflow: p.workflow,
    workflow_version: p.version,
    step_no: p.stepNo,
    step: p.stepId,
    started: fmtTraceTs(p.startedMs),
    ended: fmtTraceTs(p.endedMs),
    status: p.status,
    input: p.input,
    output: p.output,
    model: p.model,
    tokens_in: p.tokensIn,
    tokens_out: p.tokensOut,
    tool_calls: p.tools,
    owner_verdict: p.ownerVerdict,
    owner_reason: p.ownerReason,
    error: p.error,
    attempts: p.attempts,
    ...(truncated ? { truncated: true } : {}),
  };
}
