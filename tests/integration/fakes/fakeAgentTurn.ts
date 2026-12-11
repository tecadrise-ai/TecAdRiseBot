import type { TurnExtras } from '../../../electron/agentRunner.ts';
import type { McpRoute } from '../../../electron/workflows/service.ts';
import type { JsonRpcReply } from '../../../src/lib/workflow/mcpProtocol.ts';

export type FakeTurnRecord = {
  role: string;
  agentId: string;
  userText: string;
  tool: string | null;
};

export type FakeTurnStep = {
  tool?: string;
  args?: Record<string, unknown>;
  /** Call owner MCP even during a runner turn (W7). */
  as?: 'run' | 'owner';
  /** Override token; `wrong` uses a garbage token. */
  token?: string | 'wrong';
};

export type HandleMcp = (route: McpRoute, body: unknown) => Promise<{ replies: JsonRpcReply[] } | null>;

function routeFromExtras(extras?: TurnExtras): McpRoute | null {
  const servers = extras?.extraMcp || {};
  for (const srv of Object.values(servers)) {
    const auth = typeof srv?.headers?.Authorization === 'string' ? srv.headers.Authorization : '';
    const mRun = /^Bearer\s+tcr_run_([^.]+)\.(.+)$/.exec(auth);
    if (mRun) return { kind: 'run', runId: mRun[1], token: mRun[2] };
    if (typeof srv?.url === 'string') {
      const r = routeFromMcpUrl(srv.url);
      if (r) return r;
    }
  }
  return null;
}

export function routeFromMcpUrl(url: string): McpRoute | null {
  const m = /\/mcp\/(run|owner)\/([^/]+)\/([^/?#]+)/.exec(url);
  if (!m) return null;
  if (m[1] === 'run') return { kind: 'run', runId: decodeURIComponent(m[2]), token: m[3] };
  return { kind: 'owner', agentId: decodeURIComponent(m[2]), token: m[3] };
}

export function createFakeAgentTurn(opts: {
  handleMcp: HandleMcp;
  addMessage: (m: { id: string; agentId: string; role: string; content: string; meta: string | null }) => void;
  secrets: string[];
  ownerRoute?: () => McpRoute | null;
}) {
  const turns: FakeTurnRecord[] = [];
  const lastReplies: JsonRpcReply[] = [];
  let script: FakeTurnStep[] = [];
  let i = 0;
  let seq = 0;

  function reset(next: FakeTurnStep[] = []) {
    script = next;
    i = 0;
    turns.length = 0;
    lastReplies.length = 0;
  }

  function queue(next: FakeTurnStep[]) {
    script.push(...next);
  }

  async function runAgentTurn(input: {
    agentId: string;
    userText: string;
    extras?: TurnExtras;
  }): Promise<{ assistantMessageId: string; stopped?: boolean }> {
    const role = String((input.extras?.meta as { workflow?: { role?: string } } | undefined)?.workflow?.role || 'unknown');
    const fromExtras = routeFromExtras(input.extras);
    if (fromExtras && 'token' in fromExtras) opts.secrets.push(fromExtras.token);

    const step = i < script.length ? script[i++] : undefined;
    const tool = step?.tool ?? null;
    turns.push({ role, agentId: input.agentId, userText: input.userText, tool });

    let route = fromExtras ?? (role !== 'runner' ? opts.ownerRoute?.() ?? null : null);
    if (step?.as === 'owner') {
      const ownerServer = Object.values(input.extras?.extraMcp || {}).find((s) => /\/mcp\/owner\//.test(String(s.url || '')));
      route = (ownerServer?.url ? routeFromMcpUrl(ownerServer.url) : null) || opts.ownerRoute?.() || route;
    }
    if (step?.as === 'run' && fromExtras) route = fromExtras;
    if (step?.token === 'wrong' && route) {
      route = route.kind === 'run' ? { ...route, token: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbe' } : { ...route, token: 'deadbeef' };
    } else if (step?.token && step.token !== 'wrong' && route) {
      route = route.kind === 'run' ? { ...route, token: step.token } : { ...route, token: step.token };
    }

    if (tool && route) {
      const body = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tool, arguments: step?.args || {} },
      };
      const out = await opts.handleMcp(route, body);
      lastReplies.length = 0;
      if (out?.replies) lastReplies.push(...out.replies);
    }

    seq += 1;
    const assistantMessageId = `m-${seq}`;
    opts.addMessage({
      id: assistantMessageId,
      agentId: input.agentId,
      role: 'assistant',
      content: tool ? `called ${tool}` : 'no tool',
      meta: JSON.stringify({ usage: { inputTokens: 1, outputTokens: 1 } }),
    });
    return { assistantMessageId };
  }

  return { runAgentTurn, reset, queue, turns, lastReplies, get remaining() { return script.length - i; } };
}
