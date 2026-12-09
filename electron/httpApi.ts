import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import * as cp from './controlPlane.ts';
import * as workflows from './workflows/service.ts';
import { handleHostMcp } from './hostMcp.ts';
import { handleSandboxMcp } from './sandboxProxy.ts';
import { handleZohoMcp } from './zohoMail.ts';
import { handleFalMcp, handleGithubMcp } from './connectors.ts';
import { runWithTrace, scopeFromHeaders } from './trace/write.ts';

let server: http.Server | null = null;
let boundPort = 0;

type Json = unknown;

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      size += buf.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function parseJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    throw new Error('JSON body must be an object');
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : 'Invalid JSON');
  }
}

function send(res: ServerResponse, status: number, body: Json): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function notFound(res: ServerResponse): void {
  send(res, 404, { error: 'Not found' });
}

function badRequest(res: ServerResponse, message: string): void {
  send(res, 400, { error: message });
}

function match(
  method: string,
  pathname: string,
  wantMethod: string,
  pattern: string
): Record<string, string> | null {
  if (method !== wantMethod) return null;
  const pParts = pattern.split('/').filter(Boolean);
  const aParts = pathname.split('/').filter(Boolean);
  if (pParts.length !== aParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pParts.length; i++) {
    const pp = pParts[i];
    const ap = aParts[i];
    if (pp.startsWith(':')) params[pp.slice(1)] = decodeURIComponent(ap);
    else if (pp !== ap) return null;
  }
  return params;
}

/** Built-in MCP servers (Streamable HTTP, JSON responses, no SSE). */
async function handleMcpRoute(req: IncomingMessage, res: ServerResponse, method: string, path: string): Promise<void> {
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  let route: workflows.McpRoute | null = null;
  let zohoToken: string | null = null;
  let githubToken: string | null = null;
  let falToken: string | null = null;
  let host: { agentId: string; token: string } | null = null;
  let sandboxRoute: { agentId: string; token: string } | null = null;
  if (parts.length === 4 && parts[1] === 'run') route = { kind: 'run', runId: parts[2], token: parts[3] };
  if (parts.length === 4 && parts[1] === 'owner') route = { kind: 'owner', agentId: parts[2], token: parts[3] };
  if (parts.length === 4 && parts[1] === 'host') host = { agentId: parts[2], token: parts[3] };
  if (parts.length === 4 && parts[1] === 'sandbox') sandboxRoute = { agentId: parts[2], token: parts[3] };
  if (parts.length === 3 && parts[1] === 'zoho') zohoToken = parts[2];
  if (parts.length === 3 && parts[1] === 'github') githubToken = parts[2];
  if (parts.length === 3 && parts[1] === 'fal') falToken = parts[2];
  if (!route && !zohoToken && !githubToken && !falToken && !host && !sandboxRoute) {
    notFound(res);
    return;
  }
  if (method === 'GET') {
    res.writeHead(405, { Allow: 'POST, DELETE' });
    res.end();
    return;
  }
  if (method === 'DELETE') {
    res.writeHead(200);
    res.end();
    return;
  }
  if (method !== 'POST') {
    res.writeHead(405, { Allow: 'POST, DELETE' });
    res.end();
    return;
  }
  const raw = await readBody(req);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const dispatch = async () =>
    zohoToken
      ? handleZohoMcp(zohoToken, body)
      : githubToken
        ? handleGithubMcp(githubToken, body)
        : falToken
          ? handleFalMcp(falToken, body)
          : host
            ? handleHostMcp(host.agentId, host.token, body)
            : sandboxRoute
              ? handleSandboxMcp(sandboxRoute.agentId, sandboxRoute.token, body)
              : workflows.handleMcp(route!, body);
  const scope = scopeFromHeaders(req.headers as Record<string, string | string[] | undefined>);
  const out = await (scope ? runWithTrace(scope, dispatch) : dispatch());
  if (!out) {
    notFound(res);
    return;
  }
  if (!out.replies.length) {
    res.writeHead(202);
    res.end();
    return;
  }
  const payload = JSON.stringify(Array.isArray(body) ? out.replies : out.replies[0]);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLocalHostHeader(value: string | undefined): boolean {
  if (!value) return true;
  try {
    return LOCAL_HOSTNAMES.has(new URL(`http://${value}`).hostname);
  } catch {
    return false;
  }
}

/**
 * Agents and scripts call this API without an Origin header. Browsers always send one on cross-site
 * requests, and a rebound DNS name shows up in Host, so both block web pages from driving the bot.
 */
function foreignRequestReason(req: IncomingMessage): string | null {
  if (!isLocalHostHeader(req.headers.host)) return 'Host not allowed';
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let ok = false;
    try {
      ok = LOCAL_HOSTNAMES.has(new URL(origin).hostname);
    } catch {
      ok = false;
    }
    if (!ok) return 'Cross-origin requests are not allowed';
  }
  const site = req.headers['sec-fetch-site'];
  if (site === 'cross-site' || site === 'same-site') return 'Cross-site requests are not allowed';
  return null;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  let url: URL;
  try {
    const foreign = foreignRequestReason(req);
    if (foreign) {
      send(res, 403, { error: foreign });
      return;
    }
    url = new URL(req.url || '/', `http://127.0.0.1:${boundPort || cp.getApiPort()}`);
  } catch {
    badRequest(res, 'Bad request');
    return;
  }
  const path = url.pathname.replace(/\/+$/, '') || '/';

  try {
    if (path.startsWith('/mcp/')) {
      await handleMcpRoute(req, res, method, path);
      return;
    }
    if (method === 'GET' && (path === '/api' || path === '/')) {
      send(res, 200, cp.getCatalog());
      return;
    }
    if (method === 'GET' && path === '/api/health') {
      send(res, 200, { ok: true, app: cp.APP_NAME, port: cp.getApiPort() });
      return;
    }

    if (method === 'GET' && path === '/api/awareness') {
      const agentId = url.searchParams.get('agentId') || cp.listAgents()[0]?.id || '';
      send(res, 200, cp.holdingsForAgent(agentId));
      return;
    }

    if (method === 'GET' && path === '/api/agents') {
      send(res, 200, { agents: cp.listAgents() });
      return;
    }

    {
      const m = match(method, path, 'POST', '/api/agents');
      if (m) {
        const body = await parseJson(req);
        if (typeof body.name !== 'string' || !body.name.trim()) {
          badRequest(res, 'name is required');
          return;
        }
        const agent = cp.createAgent({
          name: body.name,
          model: typeof body.model === 'string' ? body.model : undefined,
          instructions: typeof body.instructions === 'string' ? body.instructions : null,
          config:
            body.config && typeof body.config === 'object' && !Array.isArray(body.config)
              ? (body.config as Record<string, unknown>)
              : null,
          enabled: typeof body.enabled === 'number' ? body.enabled : undefined,
        });
        send(res, 201, { agent });
        return;
      }
    }

    {
      const m = match(method, path, 'GET', '/api/agents/:id');
      if (m) {
        const agent = cp.getAgent(m.id);
        if (!agent) {
          send(res, 404, { error: 'Agent not found' });
          return;
        }
        send(res, 200, { agent, status: cp.getRunStatus(m.id) });
        return;
      }
    }

    {
      const m = match(method, path, 'PATCH', '/api/agents/:id');
      if (m) {
        const body = await parseJson(req);
        const patch: Parameters<typeof cp.updateAgent>[1] = {};
        if (typeof body.name === 'string') patch.name = body.name;
        if (typeof body.color === 'string') patch.color = body.color;
        if (typeof body.model === 'string') patch.model = body.model;
        if (body.instructions === null || typeof body.instructions === 'string') {
          patch.instructions = body.instructions as string | null;
        }
        if (body.config === null) patch.config = null;
        else if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
          patch.config = body.config as Record<string, unknown>;
        }
        if (typeof body.enabled === 'number') patch.enabled = body.enabled;
        const agent = cp.updateAgent(m.id, patch);
        if (!agent) {
          send(res, 404, { error: 'Agent not found' });
          return;
        }
        send(res, 200, { agent });
        return;
      }
    }

    {
      const m = match(method, path, 'DELETE', '/api/agents/:id');
      if (m) {
        if (!cp.getAgent(m.id)) {
          send(res, 404, { error: 'Agent not found' });
          return;
        }
        send(res, 200, await cp.deleteAgent(m.id));
        return;
      }
    }

    {
      const m = match(method, path, 'GET', '/api/agents/:id/messages');
      if (m) {
        if (!cp.getAgent(m.id)) {
          send(res, 404, { error: 'Agent not found' });
          return;
        }
        const limit = Number(url.searchParams.get('limit') || 100);
        const beforeRaw = url.searchParams.get('before');
        const before = beforeRaw ? Number(beforeRaw) : undefined;
        const messages = cp.listMessages(m.id, {
          limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 1000) : 100,
          before: before != null && Number.isFinite(before) ? before : undefined,
        });
        send(res, 200, { agentId: m.id, messages, count: messages.length });
        return;
      }
    }

    {
      const m = match(method, path, 'POST', '/api/agents/:id/messages');
      if (m) {
        if (!cp.getAgent(m.id)) {
          send(res, 404, { error: 'Agent not found' });
          return;
        }
        const body = await parseJson(req);
        const text = typeof body.text === 'string' ? body.text : '';
        if (!text.trim()) {
          badRequest(res, 'text is required');
          return;
        }
        if (cp.getRunStatus(m.id).busy) {
          send(res, 409, { error: 'Agent is busy' });
          return;
        }
        try {
          const result = await cp.sendChat(m.id, text, { source: 'http' });
          send(res, 200, result);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes('busy')) {
            send(res, 409, { error: 'Agent is busy' });
            return;
          }
          send(res, 500, { error: msg });
        }
        return;
      }
    }

    {
      const m = match(method, path, 'GET', '/api/agents/:id/status');
      if (m) {
        if (!cp.getAgent(m.id)) {
          send(res, 404, { error: 'Agent not found' });
          return;
        }
        send(res, 200, cp.getRunStatus(m.id));
        return;
      }
    }

    {
      const m = match(method, path, 'POST', '/api/agents/:id/stop');
      if (m) {
        try {
          send(res, 200, await cp.stopAgent(m.id));
        } catch (e) {
          send(res, 404, { error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
    }

    {
      const m = match(method, path, 'GET', '/api/agents/:id/snapshot');
      if (m) {
        try {
          send(res, 200, cp.snapshotForAgent(m.id));
        } catch {
          send(res, 404, { error: 'Agent not found' });
        }
        return;
      }
    }

    {
      const m = match(method, path, 'POST', '/api/agents/:id/interbot');
      if (m) {
        const body = await parseJson(req);
        const toAgentId = typeof body.toAgentId === 'string' ? body.toAgentId : '';
        const text = typeof body.text === 'string' ? body.text : '';
        if (!toAgentId || !text.trim()) {
          badRequest(res, 'toAgentId and text are required');
          return;
        }
        try {
          const result = await cp.sendInterbot(m.id, toAgentId, text);
          send(res, 200, result);
        } catch (e) {
          send(res, 404, { error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
    }

    if (method === 'GET' && path === '/api/routines') {
      const agentId = url.searchParams.get('agentId') || undefined;
      send(res, 200, { routines: cp.listRoutines(agentId || undefined) });
      return;
    }

    if (method === 'POST' && path === '/api/routines') {
      const body = await parseJson(req);
      if (
        typeof body.agentId !== 'string' ||
        typeof body.name !== 'string' ||
        typeof body.cron !== 'string' ||
        typeof body.prompt !== 'string'
      ) {
        badRequest(res, 'agentId, name, cron, prompt are required');
        return;
      }
      try {
        const routine = cp.createRoutine({
          agentId: body.agentId,
          name: body.name,
          cron: body.cron,
          prompt: body.prompt,
          enabled: typeof body.enabled === 'number' ? body.enabled : undefined,
          forceTodos:
            typeof body.forceTodos === 'number' ? body.forceTodos : body.forceTodos === true ? 1 : undefined,
          workflowId: typeof body.workflowId === 'string' ? body.workflowId : undefined,
        });
        send(res, 201, { routine });
      } catch (e) {
        send(res, 400, { error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }

    {
      const m = match(method, path, 'PATCH', '/api/routines/:id');
      if (m) {
        const body = await parseJson(req);
        const patch: Parameters<typeof cp.updateRoutine>[1] = {};
        if (typeof body.name === 'string') patch.name = body.name;
        if (typeof body.cron === 'string') patch.cron = body.cron;
        if (typeof body.prompt === 'string') patch.prompt = body.prompt;
        if (typeof body.enabled === 'number') patch.enabled = body.enabled;
        if (typeof body.forceTodos === 'number') patch.forceTodos = body.forceTodos;
        else if (body.forceTodos === true) patch.forceTodos = 1;
        else if (body.forceTodos === false) patch.forceTodos = 0;
        if (typeof body.workflowId === 'string' || body.workflowId === null) {
          patch.workflowId = (body.workflowId as string | null) || null;
        }
        const routine = cp.updateRoutine(m.id, patch);
        if (!routine) {
          send(res, 404, { error: 'Routine not found' });
          return;
        }
        send(res, 200, { routine });
        return;
      }
    }

    {
      const m = match(method, path, 'DELETE', '/api/routines/:id');
      if (m) {
        const existing = cp.listRoutines().find((r) => r.id === m.id);
        if (!existing) {
          send(res, 404, { error: 'Routine not found' });
          return;
        }
        send(res, 200, cp.deleteRoutine(m.id));
        return;
      }
    }

    {
      const m = match(method, path, 'POST', '/api/routines/:id/run');
      if (m) {
        try {
          const result = await cp.runRoutineNow(m.id);
          send(res, 200, result);
        } catch (e) {
          send(res, 404, { error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
    }

    if (method === 'GET' && path === '/api/settings') {
      send(res, 200, cp.getPublicSettings());
      return;
    }

    if (method === 'PATCH' && path === '/api/settings') {
      const body = await parseJson(req);
      const settings = cp.patchPublicSettings({
        accountName: typeof body.accountName === 'string' ? body.accountName : undefined,
        selectedModel: typeof body.selectedModel === 'string' ? body.selectedModel : undefined,
        apiPort: typeof body.apiPort === 'number' ? body.apiPort : undefined,
        applyModelToAllAgents:
          typeof body.applyModelToAllAgents === 'boolean' ? body.applyModelToAllAgents : undefined,
      });
      send(res, 200, {
        settings,
        note:
          typeof body.apiPort === 'number'
            ? 'apiPort stored; restart the app (or HTTP server) for a new listen port to take effect'
            : undefined,
      });
      return;
    }

    if (method === 'GET' && path === '/api/secrets') {
      send(res, 200, cp.listSecrets());
      return;
    }

    {
      const m = match(method, path, 'GET', '/api/secrets/:name');
      if (m) {
        send(res, 403, {
          error:
            'Secret values stay in the host. List names with GET /api/secrets. Put ${env:NAME} in MCP JSON.',
        });
        return;
      }
    }

    if (method === 'POST' && path === '/api/settings/api-key') {
      const body = await parseJson(req);
      if (typeof body.apiKey !== 'string' || !body.apiKey.trim()) {
        badRequest(res, 'apiKey is required');
        return;
      }
      const result = cp.setApiKey(body.apiKey);
      send(res, result.ok ? 200 : 500, {
        ...result,
        warning:
          'API key stored locally via Electron safeStorage. Never commit or share this value. GET /api/settings never returns the raw key.',
      });
      return;
    }

    if (method === 'GET' && path === '/api/models') {
      const models = await cp.listModels();
      send(res, 200, { models });
      return;
    }

    notFound(res);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'Request body too large') {
      send(res, 413, { error: msg });
      return;
    }
    console.error('httpApi error', e);
    if (res.headersSent) res.end();
    else send(res, 500, { error: msg });
  }
}

export type HttpApiInfo = { port: number; baseUrl: string };

export function startHttpApi(preferredPort?: number, attemptsLeft = 20): Promise<HttpApiInfo> {
  return new Promise((resolve, reject) => {
    if (server) {
      resolve({ port: boundPort, baseUrl: cp.getBaseUrl() });
      return;
    }

    const port = preferredPort ?? cp.getApiPort();
    cp.setApiPort(port);

    const s = http.createServer((req, res) => {
      handle(req, res).catch((e) => {
        console.error('httpApi fatal', e);
        res.destroy();
      });
    });

    s.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && port > 0 && attemptsLeft > 0) {
        console.warn(`[TecAdRiseBot] Control plane port ${port} in use, trying ${port + 1}`);
        s.close();
        server = null;
        startHttpApi(port + 1, attemptsLeft - 1).then(resolve, reject);
        return;
      }
      reject(err);
    });

    s.listen(port, '127.0.0.1', () => {
      server = s;
      const addr = s.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : port;
      cp.setApiPort(boundPort);
      console.log(`[TecAdRiseBot] Control plane listening on ${cp.getBaseUrl()}`);
      resolve({ port: boundPort, baseUrl: cp.getBaseUrl() });
    });
  });
}

export function stopHttpApi(): Promise<void> {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => {
      server = null;
      boundPort = 0;
      resolve();
    });
  });
}

export function getHttpApiInfo(): HttpApiInfo | null {
  if (!server || !boundPort) return null;
  return { port: boundPort, baseUrl: `http://127.0.0.1:${boundPort}` };
}
