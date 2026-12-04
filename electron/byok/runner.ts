import { packAssistantBody } from '../../src/lib/assistantBody.ts';
import { addUsage, measureByokInput, type ByokInputBreak, type TokenUsage } from '../../src/lib/usage.ts';
import { labelsFromByokCall, mergeUsed } from '../../src/lib/usedHoldings.ts';
import { byokUsesStream, normalizeBaseUrl, pickByokModelId } from '../../src/lib/byok.ts';
import { openMcpBridge, type BridgedTool } from './mcpBridge.ts';
import { byokPost, formatByokFetchError, isByokRetryable, rateLimitWaitMs } from './http.ts';
import { traceLlm } from '../../src/lib/trace/runtime.ts';
import type { McpServers } from '../../src/lib/mcpConfig.ts';

export type ByokProvider = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models?: string;
};

async function lookupProvider(id: string): Promise<ByokProvider | null> {
  const { getByokProvider } = await import('../secrets');
  return getByokProvider(id);
}

const TOOL_RESULT_CHARS = 24_000;
const FETCH_MS = 90_000;
const FETCH_TRIES = 3;
/** Same idle window as SDK STALL_MS. No round cap; Stop or 15 min with no progress ends the loop. */
const STALL_MS = 15 * 60_000;
const aborts = new Map<string, AbortController>();

export function abortByokTurn(agentId: string): void {
  const c = aborts.get(agentId);
  if (c) c.abort();
}

type ChatMsg = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | Array<Record<string, unknown>>;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
  name?: string;
};

type ToolAcc = { id: string; name: string; args: string };

function toolsForOpenAI(tools: BridgedTool[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.openaiName,
      description: t.description,
      parameters: t.inputSchema?.type ? t.inputSchema : { type: 'object', properties: {} },
    },
  }));
}

function usageFrom(raw: unknown): TokenUsage | null {
  const u = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!u) return null;
  return addUsage(null, {
    inputTokens: Number(u.prompt_tokens) || 0,
    outputTokens: Number(u.completion_tokens) || 0,
  });
}

function userContent(text: string, images: Array<{ data: string; mimeType: string }>): ChatMsg {
  if (!images.length) return { role: 'user', content: text };
  return {
    role: 'user',
    content: [
      { type: 'text', text },
      ...images.map((img) => ({
        type: 'image_url',
        image_url: { url: `data:${img.mimeType};base64,${img.data}` },
      })),
    ],
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error('abort'), { name: 'AbortError' }));
      return;
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(Object.assign(new Error('abort'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function linkAbort(a: AbortSignal, b: AbortSignal): AbortSignal {
  const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === 'function') return any([a, b]);
  const c = new AbortController();
  const stop = () => c.abort();
  if (a.aborted || b.aborted) {
    c.abort();
    return c.signal;
  }
  a.addEventListener('abort', stop, { once: true });
  b.addEventListener('abort', stop, { once: true });
  return c.signal;
}

function pieceReasoning(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const o = obj as Record<string, unknown>;
  for (const k of ['reasoning_content', 'reasoning', 'thinking']) {
    const v = o[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

function appendThink(cur: string, add: string): string {
  const t = add.trim();
  if (!t) return cur;
  const next = cur ? `${cur}\n\n${t}` : t;
  return next.length > 100_000 ? next.slice(-100_000) : next;
}

async function readSse(
  res: Response,
  onText: (t: { content: string; reasoning: string }) => void,
  shouldStop: () => boolean
): Promise<{ content: string; reasoning: string; tools: ToolAcc[]; usage: unknown; error?: string }> {
  const reader = res.body?.getReader();
  if (!reader) {
    const raw = await res.text();
    return parseJsonCompletion(raw);
  }
  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  let reasoning = '';
  const tools = new Map<number, ToolAcc>();
  let usage: unknown;
  while (!shouldStop()) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split('\n');
    buf = parts.pop() || '';
    for (const line of parts) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const data = t.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let json: {
        usage?: unknown;
        error?: { message?: string };
        choices?: Array<{
          finish_reason?: string;
          delta?: {
            content?: string | null;
            reasoning?: string | null;
            reasoning_content?: string | null;
            thinking?: string | null;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          message?: {
            content?: string | null;
            reasoning?: string | null;
            reasoning_content?: string | null;
            thinking?: string | null;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.error?.message) return { content, reasoning, tools: [...tools.values()], usage, error: json.error.message };
      if (json.usage) usage = json.usage;
      const ch = json.choices?.[0];
      const rPiece = pieceReasoning(ch?.delta) || pieceReasoning(ch?.message);
      if (rPiece) reasoning += rPiece;
      const piece = String(ch?.delta?.content || ch?.message?.content || '');
      if (piece) content += piece;
      if (piece || rPiece) onText({ content, reasoning });
      for (const tc of ch?.delta?.tool_calls || []) {
        const i = Number(tc.index) || 0;
        const cur = tools.get(i) || { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        tools.set(i, cur);
      }
      for (const tc of ch?.message?.tool_calls || []) {
        const i = tools.size;
        tools.set(i, {
          id: String(tc.id || `call_${i}`),
          name: String(tc.function?.name || ''),
          args: String(tc.function?.arguments || '{}'),
        });
      }
    }
  }
  return { content, reasoning, tools: [...tools.values()].filter((t) => t.name), usage };
}

function parseJsonCompletion(raw: string): {
  content: string;
  reasoning: string;
  tools: ToolAcc[];
  usage: unknown;
  error?: string;
} {
  let parsed: {
    error?: { message?: string };
    usage?: unknown;
    choices?: Array<{
      message?: {
        content?: string | null;
        reasoning?: string | null;
        reasoning_content?: string | null;
        thinking?: string | null;
        tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
      };
    }>;
  };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { content: '', reasoning: '', tools: [], usage: null, error: `BYOK returned non-JSON: ${raw.slice(0, 240)}` };
  }
  if (parsed.error?.message) {
    return { content: '', reasoning: '', tools: [], usage: parsed.usage, error: parsed.error.message };
  }
  const msg = parsed.choices?.[0]?.message || {};
  return {
    content: String(msg.content || ''),
    reasoning: pieceReasoning(msg),
    tools: (msg.tool_calls || [])
      .filter((c) => c.function?.name)
      .map((c, i) => ({
        id: String(c.id || `call_${i}`),
        name: String(c.function?.name),
        args: String(c.function?.arguments || '{}'),
      })),
    usage: parsed.usage,
  };
}

export async function runByokCompletion(opts: {
  agentId: string;
  providerId: string;
  /** Test/seam: skip secrets.bin. Production omits this and loads the provider by id. */
  provider?: ByokProvider | null;
  modelId?: string;
  system: string;
  user: string;
  images?: Array<{ data: string; mimeType: string }>;
  mcpServers?: McpServers;
  onDelta: (thinking: string, answer: string) => void;
  onUsed?: (used: string[]) => void;
  shouldStop: () => boolean;
}): Promise<{
  text: string;
  usage: TokenUsage | null;
  error?: string;
  inputBreak?: ByokInputBreak;
  stalled?: boolean;
}> {
  const provider = opts.provider !== undefined ? opts.provider : await lookupProvider(opts.providerId);
  if (!provider?.apiKey) {
    return {
      text: '',
      usage: null,
      error:
        'No BYOK provider key. Open Settings → BYOK, paste the token (stored only in secrets.bin), then pick that provider on the agent.',
    };
  }
  const base = normalizeBaseUrl(provider.baseUrl);
  const apiKey = String(provider.apiKey || '').trim();
  const model = pickByokModelId(opts.modelId, provider.models);
  if (!model) {
    return {
      text: '',
      usage: null,
      error: `No model selected for ${provider.name}. Add model ids in Settings → BYOK, then pick one in agent settings.`,
    };
  }
  const ac = new AbortController();
  aborts.set(opts.agentId, ac);
  const bridge = await openMcpBridge(opts.mcpServers);
  const openaiTools = toolsForOpenAI(bridge.tools);
  const messages: ChatMsg[] = [
    { role: 'system', content: opts.system },
    userContent(opts.user, opts.images || []),
  ];
  const inputBreak = measureByokInput(opts.system, openaiTools, messages.slice(1));
  const done = (extra: { text: string; usage: TokenUsage | null; error?: string; stalled?: boolean }) => ({
    ...extra,
    inputBreak,
  });
  let thinking = '';
  let answer = '';
  const packed = () => packAssistantBody(thinking, answer);
  const emit = () => opts.onDelta(thinking, answer);
  let usage: TokenUsage | null = null;
  let used: string[] = [];
  let round = 0;
  let lastActivity = Date.now();
  const callCounts = new Map<string, number>();
  try {
    for (;;) {
      if (opts.shouldStop() || ac.signal.aborted) return done({ text: packed() || 'Stopped.', usage });
      if (Date.now() - lastActivity >= STALL_MS) {
        return done({ text: packed() || 'Stopped (idle).', usage, stalled: true });
      }
      lastActivity = Date.now();
      round += 1;
      const stream = byokUsesStream(base);
      const body: Record<string, unknown> = {
        model,
        messages,
        stream,
        temperature: 0.2,
      };
      if (openaiTools.length) {
        body.tools = openaiTools;
        body.tool_choice = 'auto';
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
      };
      if (!stream) {
        body.max_tokens = 4096;
        headers['NVCF-POLL-SECONDS'] = '55';
      }
      const tries = FETCH_TRIES;
      let res: Response | undefined;
      let rawText = '';
      for (let attempt = 1; attempt <= tries; attempt++) {
        if (opts.shouldStop() || ac.signal.aborted) return done({ text: packed() || 'Stopped.', usage });
        if (attempt > 1) {
          answer = `Contacting ${provider.name} (retry ${attempt}/${tries})…`;
          emit();
        }
        try {
          const init = {
            headers,
            body: JSON.stringify(body),
            signal: linkAbort(ac.signal, AbortSignal.timeout(FETCH_MS)),
          };
          res = stream
            ? await fetch(`${base}/chat/completions`, { method: 'POST', ...init })
            : await byokPost(`${base}/chat/completions`, init);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (/abort/i.test(msg)) {
            return done({
              text: packed(),
              usage,
              error: opts.shouldStop()
                ? undefined
                : `${provider.name} timed out after ${FETCH_MS / 1000}s. Try again.`,
            });
          }
          if (attempt < FETCH_TRIES && isByokRetryable(e)) continue;
          return done({ text: packed(), usage, error: formatByokFetchError(provider.name, e) });
        }
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        rawText = ctype.includes('json') && !ctype.includes('event-stream') ? await res.text() : '';
        if (!res.ok && !rawText) rawText = await res.text().catch(() => '');
        if (!res.ok && res.status === 429 && attempt < tries) {
          const wait = rateLimitWaitMs(res, rawText);
          answer = `${provider.name} rate limit, waiting ${Math.ceil(wait / 1000)}s…`;
          emit();
          lastActivity = Date.now();
          try {
            await sleep(wait, ac.signal);
          } catch {
            return done({ text: packed() || 'Stopped.', usage });
          }
          lastActivity = Date.now();
          continue;
        }
        if (!res.ok && attempt < FETCH_TRIES && isByokRetryable(null, res.status)) continue;
        break;
      }
      if (!res) return done({ text: packed(), usage, error: `${provider.name} request failed.` });
      if (!res.ok) {
        const errBody = rawText || (await res.text().catch(() => ''));
        if (res.status === 401 || res.status === 403) {
          return done({
            text: packed(),
            usage,
            error: `${provider.name} rejected the token. Paste a valid key in Settings → BYOK and Save.`,
          });
        }
        if (res.status === 404 && /not found for account/i.test(errBody)) {
          return done({
            text: packed(),
            usage,
            error: `${provider.name}: model ${model} is not enabled on this NVIDIA account. Open the model on build.nvidia.com, generate a key, and use that exact model id.`,
          });
        }
        if (res.status === 504) {
          return done({
            text: packed(),
            usage,
            error: `${provider.name} did not finish ${model} in time (the NVIDIA function is still starting). Send again.`,
          });
        }
        if (res.status === 429) {
          return done({
            text: packed(),
            usage,
            error: `${provider.name} rate limit (free-models-per-min). Wait a minute and send again, or use a paid model.`,
          });
        }
        return done({ text: packed(), usage, error: `BYOK ${provider.name} ${res.status}: ${errBody.slice(0, 400)}` });
      }
      const parsed = rawText
        ? parseJsonCompletion(rawText)
        : await readSse(
            res,
            (t) => {
              answer = t.content;
              opts.onDelta(appendThink(thinking, t.reasoning), answer);
            },
            () => opts.shouldStop() || ac.signal.aborted
          );
      if (parsed.error) return done({ text: packed() || parsed.content, usage, error: parsed.error });
      const part = usageFrom(parsed.usage);
      if (part && (part.inputTokens || part.outputTokens)) usage = addUsage(usage, part);
      traceLlm({
        model,
        tokens_in: part?.inputTokens || 0,
        tokens_out: part?.outputTokens || 0,
        has_tools: parsed.tools.some((t) => t.name),
      });
      thinking = appendThink(thinking, parsed.reasoning);
      answer = parsed.content;
      emit();
      const toolCalls = parsed.tools.filter((t) => t.name);
      if (!toolCalls.length) return done({ text: packed(), usage });
      thinking = appendThink(thinking, parsed.content);
      answer = '';
      emit();
      messages.push({
        role: 'assistant',
        content: parsed.content,
        tool_calls: toolCalls.map((c, i) => ({
          id: c.id || `call_${round}_${i}`,
          type: 'function',
          function: { name: c.name, arguments: c.args || '{}' },
        })),
      });
      for (let i = 0; i < toolCalls.length; i++) {
        if (opts.shouldStop() || ac.signal.aborted) return done({ text: packed() || 'Stopped.', usage });
        const c = toolCalls[i];
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(c.args || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }
        const nextUsed = mergeUsed(used, labelsFromByokCall(c.name, args));
        if (nextUsed.length !== used.length) {
          used = nextUsed;
          opts.onUsed?.(used);
        }
        const sig = `${c.name}:${JSON.stringify(args)}`;
        const nSame = (callCounts.get(sig) || 0) + 1;
        callCounts.set(sig, nSame);
        let result: string;
        if (nSame >= 3) {
          result = JSON.stringify({
            error:
              'Same tool call repeated 3 times. Stop looping. Workspace: mcp_search query host then list_dir, read_file, write_file, or shell.',
          });
        } else {
          try {
            result = await bridge.callTool(c.name, args);
          } catch (e) {
            result = JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
          }
        }
        messages.push({
          role: 'tool',
          tool_call_id: c.id || `call_${round}_${i}`,
          name: c.name,
          content: result.slice(0, TOOL_RESULT_CHARS),
        });
      }
      lastActivity = Date.now();
    }
  } catch (e) {
    if (ac.signal.aborted || opts.shouldStop()) return done({ text: packed() || 'Stopped.', usage });
    return done({ text: packed(), usage, error: e instanceof Error ? e.message : String(e) });
  } finally {
    aborts.delete(opts.agentId);
    bridge.close();
  }
}
