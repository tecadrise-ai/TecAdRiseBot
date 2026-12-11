// Local HTTP MCP proxy for per-agent Sandbox MCP tools.
// Keeps the pinned TLS cert and agent Bearer token inside the Electron main process,
// forwards tools/list and tools/call to sandbox-mcp, and pushes keys.env on first use.
import crypto from 'node:crypto';
import { forwardSandboxRpc } from './sandboxMcp.ts';
import type { JsonRpcMessage, JsonRpcReply } from '../src/lib/workflow/mcpProtocol.ts';
import type { McpServers } from '../src/lib/mcpConfig.ts';

export const SANDBOX_MCP_NAME = 'tecadrise-sandbox';

export type ProxyPlane = {
  getBaseUrl: () => string;
  hasAgent: (agentId: string) => boolean;
  server: () => { url: string; certPem: string } | null;
  getToken: (agentId: string) => string;
  getEnabled: (agentId: string) => boolean;
  getAllowed: (agentId: string) => string[];
  pushKeys: (agentId: string) => Promise<{ ok: boolean; error?: string }>;
  onHealth?: (reachable: boolean, error?: string) => void;
};

let plane: ProxyPlane = {
  getBaseUrl: () => 'http://127.0.0.1:8787',
  hasAgent: () => false,
  server: () => null,
  getToken: () => '',
  getEnabled: () => false,
  getAllowed: () => [],
  pushKeys: async () => ({ ok: true }),
};

const proxyTokens = new Map<string, string>();
const keysPushed = new Set<string>();
const keysPushing = new Map<string, Promise<void>>();

const SKIP_KEY_PUSH_TOOLS = new Set(['sandbox_stop', 'sandbox_status', 'sandbox_config']);

export function configureSandboxProxy(opts: ProxyPlane): void {
  plane = opts;
}

function proxyToken(agentId: string): string {
  let t = proxyTokens.get(agentId);
  if (!t) {
    t = crypto.randomBytes(18).toString('hex');
    proxyTokens.set(agentId, t);
  }
  return t;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** True when this agent has a configured sandbox server, saved agent token, and Sandbox switched ON. */
export function isSandboxActive(agentId: string): boolean {
  if (!agentId) return false;
  return Boolean(plane.server() && plane.getToken(agentId) && plane.getEnabled(agentId));
}

export function clearSandboxKeyPushed(agentId: string): void {
  keysPushed.delete(agentId);
}

export function sandboxMcpExtras(agentId: string): { extraMcp?: McpServers } {
  if (!isSandboxActive(agentId)) return {};
  return {
    extraMcp: {
      [SANDBOX_MCP_NAME]: {
        type: 'http',
        url: `${plane.getBaseUrl()}/mcp/sandbox/${agentId}/${proxyToken(agentId)}`,
      },
    },
  };
}

async function ensureKeysPushed(agentId: string): Promise<void> {
  if (keysPushed.has(agentId)) return;
  if (!plane.getAllowed(agentId).length) {
    keysPushed.add(agentId);
    return;
  }
  const pending = keysPushing.get(agentId);
  if (pending) return pending;
  const run = (async () => {
    try {
      const r = await plane.pushKeys(agentId);
      if (r.ok) keysPushed.add(agentId);
    } catch {
      /* non-fatal; agent tool call still proceeds */
    } finally {
      keysPushing.delete(agentId);
    }
  })();
  keysPushing.set(agentId, run);
  return run;
}

async function handleOne(agentId: string, msg: JsonRpcMessage): Promise<JsonRpcReply | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;
  const method = String(msg.method || '');

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }
  if (method === 'initialize') {
    if (isNotification) return null;
    const reqVersion = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: reqVersion,
        capabilities: { tools: {} },
        serverInfo: { name: SANDBOX_MCP_NAME, version: '1.0.0' },
        instructions:
          'Isolated Linux Cloud Hypervisor microVM for this agent. All file and command execution runs inside /workspace on the sandbox server. Allowed secrets (if configured) are in /workspace/.sbx/keys.env (source /workspace/.sbx/keys.env).',
      },
    };
  }
  if (method === 'ping') {
    return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
  }

  const server = plane.server();
  const agentToken = plane.getToken(agentId);
  if (!server || !agentToken || !plane.getEnabled(agentId)) {
    return isNotification
      ? null
      : { jsonrpc: '2.0', id, error: { code: -32000, message: 'Sandbox is not enabled for this agent.' } };
  }

  if (method === 'tools/call') {
    const toolName = String((msg.params as Record<string, unknown> | undefined)?.name || '');
    if (toolName && !SKIP_KEY_PUSH_TOOLS.has(toolName)) {
      await ensureKeysPushed(agentId);
    }
  }

  const forwarded = await forwardSandboxRpc(server, agentToken, {
    jsonrpc: '2.0',
    id: id ?? 1,
    method,
    ...(msg.params !== undefined ? { params: msg.params } : {}),
  });

  if (!forwarded.ok) {
    if (forwarded.error.startsWith('Could not reach ') || forwarded.error.startsWith('sandbox-mcp ')) {
      plane.onHealth?.(false, forwarded.error);
    }
    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: forwarded.error },
    };
  }
  plane.onHealth?.(true);
  if (isNotification) return null;
  const reply = forwarded.reply || {};
  if (reply.error) {
    return { jsonrpc: '2.0', id, error: reply.error };
  }
  return { jsonrpc: '2.0', id, result: reply.result };
}

export async function handleSandboxMcp(
  agentId: string,
  token: string,
  body: unknown
): Promise<{ replies: JsonRpcReply[] } | null> {
  if (!plane.hasAgent(agentId) || !safeEqual(proxyToken(agentId), token)) return null;
  const batch = Array.isArray(body) ? body : [body];
  const replies: JsonRpcReply[] = [];
  for (const msg of batch) {
    const reply = await handleOne(agentId, (msg || {}) as JsonRpcMessage);
    if (reply) replies.push(reply);
  }
  return { replies };
}
