import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import * as cp from './controlPlane.ts';
import { handleHttpToolCall, handleUnifiedMcp } from './mcpControlPlane.ts';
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

/** Unified Control Plane MCP endpoint: POST /mcp (Authorization: Bearer <token>). */
async function handleControlPlaneMcp(req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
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
  const scope = scopeFromHeaders(req.headers as Record<string, string | string[] | undefined>);
  const dispatch = () => handleUnifiedMcp(req.headers.authorization, body);
  const out = await (scope ? runWithTrace(scope, dispatch) : dispatch());
  if (!out) {
    send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: missing or invalid Bearer token' } });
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

/** Connector & microVM MCP proxies (/mcp/{zoho,github,fal,sandbox}/...). */
async function handleProxyMcpRoute(req: IncomingMessage, res: ServerResponse, method: string, path: string): Promise<void> {
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  let zohoToken: string | null = null;
  let githubToken: string | null = null;
  let falToken: string | null = null;
  let sandboxRoute: { agentId: string; token: string } | null = null;
  if (parts.length === 4 && parts[1] === 'sandbox') sandboxRoute = { agentId: parts[2], token: parts[3] };
  if (parts.length === 3 && parts[1] === 'zoho') zohoToken = parts[2];
  if (parts.length === 3 && parts[1] === 'github') githubToken = parts[2];
  if (parts.length === 3 && parts[1] === 'fal') falToken = parts[2];
  if (!zohoToken && !githubToken && !falToken && !sandboxRoute) {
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
          : handleSandboxMcp(sandboxRoute!.agentId, sandboxRoute!.token, body);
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
    if (path === '/mcp') {
      await handleControlPlaneMcp(req, res, method);
      return;
    }
    if (path.startsWith('/mcp/')) {
      await handleProxyMcpRoute(req, res, method, path);
      return;
    }
    if (method === 'GET' && path === '/api/health') {
      send(res, 200, { ok: true, app: cp.APP_NAME, port: cp.getApiPort(), mcpUrl: `${cp.getBaseUrl()}/mcp` });
      return;
    }
    if (method === 'POST' && path.startsWith('/api/tools/')) {
      const toolName = decodeURIComponent(path.slice('/api/tools/'.length));
      if (!toolName || toolName.includes('/')) {
        notFound(res);
        return;
      }
      let args: Record<string, unknown>;
      try {
        args = await parseJson(req);
      } catch (e) {
        badRequest(res, e instanceof Error ? e.message : 'Invalid JSON');
        return;
      }
      const scope = scopeFromHeaders(req.headers as Record<string, string | string[] | undefined>);
      const dispatch = () => handleHttpToolCall(req.headers.authorization, toolName, args);
      const out = await (scope ? runWithTrace(scope, dispatch) : dispatch());
      send(res, out.status, out.body);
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
