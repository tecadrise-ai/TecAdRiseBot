export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  turns: number;
  reasoningTokens?: number;
};

export function addUsage(sum: TokenUsage | null, part: unknown): TokenUsage {
  const p = part && typeof part === 'object' ? (part as Record<string, unknown>) : {};
  const next: TokenUsage = sum || {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    turns: 0,
  };
  next.inputTokens += Number(p.inputTokens) || 0;
  next.outputTokens += Number(p.outputTokens) || 0;
  next.cacheReadTokens += Number(p.cacheReadTokens) || 0;
  next.cacheWriteTokens += Number(p.cacheWriteTokens) || 0;
  const r = Number(p.reasoningTokens);
  if (Number.isFinite(r) && r > 0) next.reasoningTokens = (next.reasoningTokens || 0) + r;
  next.turns += 1;
  next.totalTokens =
    next.inputTokens + next.outputTokens + next.cacheReadTokens + next.cacheWriteTokens;
  return next;
}

export function fmtTok(n: number): string {
  const v = Number(n) || 0;
  if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (v >= 10000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(v));
}

export function fmtUsage(u: TokenUsage | null | undefined): string {
  if (!u || typeof u !== 'object') return '';
  const bits = [`${fmtTok(u.inputTokens)} in`, `${fmtTok(u.outputTokens)} out`, `${fmtTok(u.totalTokens)} tot`];
  if (u.cacheReadTokens) bits.push(`${fmtTok(u.cacheReadTokens)} cache`);
  if (u.turns > 1) bits.push(`${u.turns} LLM`);
  return bits.join(' / ');
}

export function fmtTs(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function parseMessageUsage(meta: string | null): TokenUsage | null {
  if (!meta) return null;
  try {
    const o = JSON.parse(meta) as { usage?: TokenUsage };
    return o && o.usage && typeof o.usage === 'object' ? o.usage : null;
  } catch {
    return null;
  }
}

export type TurnMeter = {
  hostChars: number;
  mcp: string[];
};

export function parseTurnMeter(meta: string | null): TurnMeter | null {
  if (!meta) return null;
  try {
    const o = JSON.parse(meta) as { hostChars?: unknown; mcp?: unknown };
    const hostChars = Number(o.hostChars) || 0;
    const mcp = Array.isArray(o.mcp) ? o.mcp.map((n) => String(n)).filter(Boolean) : [];
    if (!hostChars && !mcp.length) return null;
    return { hostChars, mcp };
  } catch {
    return null;
  }
}

export function fmtTurnMeter(m: TurnMeter | null | undefined): string {
  if (!m) return '';
  const bits: string[] = [];
  if (m.hostChars) bits.push(`sys ~${fmtTok(estimateTokens(m.hostChars))}`);
  bits.push(m.mcp.length ? `mcp ${m.mcp.join(',')}` : 'mcp none');
  return bits.join(' · ');
}

/** OpenAI-style char/4. Not a tokenizer; close enough to split billed input. */
export function estimateTokens(chars: number): number {
  return Math.max(0, Math.round(Number(chars) / 4));
}

export type ByokInputBreak = {
  system: number;
  tools: number;
  user: number;
  toolCount: number;
};

function jsonChars(v: unknown): number {
  try {
    return JSON.stringify(v).length;
  } catch {
    return 0;
  }
}

export function measureByokInput(system: string, tools: unknown, userMessages: unknown): ByokInputBreak {
  return {
    system: estimateTokens(String(system || '').length),
    tools: estimateTokens(jsonChars(tools)),
    user: estimateTokens(jsonChars(userMessages)),
    toolCount: Array.isArray(tools) ? tools.length : 0,
  };
}

export function parseByokInputBreak(meta: string | null): ByokInputBreak | null {
  if (!meta) return null;
  try {
    const o = JSON.parse(meta) as { byokInput?: ByokInputBreak };
    const b = o.byokInput;
    if (!b || typeof b !== 'object') return null;
    return {
      system: Number(b.system) || 0,
      tools: Number(b.tools) || 0,
      user: Number(b.user) || 0,
      toolCount: Number(b.toolCount) || 0,
    };
  } catch {
    return null;
  }
}

export function fmtByokInputBreak(b: ByokInputBreak | null | undefined): string {
  if (!b) return '';
  const tools = b.toolCount ? `tools ${fmtTok(b.tools)} ×${b.toolCount}` : `tools ${fmtTok(b.tools)}`;
  return `est sys ${fmtTok(b.system)} / ${tools} / chat ${fmtTok(b.user)}`;
}
