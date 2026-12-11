// Sandbox MCP connector: address checks, TLS fingerprint pinning and the Settings "Test connection".
// Verification is never turned off: the probe only reads the server certificate (no data is sent),
// and every request after that trusts exactly the pinned certificate and nothing else.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const TIMEOUT_MS = 5000;

export type SandboxTestResult = { ok: boolean; status?: number; certPem?: string; error?: string; message?: string };

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function log(step: string, status: 'START' | 'DONE' | 'FAILED', msg = ''): void {
  console.log(`[${stamp()} | ${step} | ${status}]:${msg ? ` ${msg}` : ''}`);
}

/** Returns "AB:CD:..." (32 upper-case byte pairs) or '' when the value is not a SHA-256 fingerprint. */
export function normalizeFingerprint(raw: string): string {
  const hex = String(raw || '').trim().replace(/^sha256:/i, '').replace(/[\s:]/g, '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return '';
  return hex.match(/../g)!.join(':');
}

export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase());
}

/** https anywhere; plain http only on loopback (sandbox-mcp with tls = "off"). */
export function checkSandboxUrl(raw: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    return { ok: false, error: 'Not a valid address. Example: https://127.0.0.1:8765/mcp' };
  }
  if (url.protocol === 'https:') return { ok: true, url };
  if (url.protocol === 'http:') {
    return isLoopback(url.hostname)
      ? { ok: true, url }
      : { ok: false, error: 'Use https for a remote sandbox-mcp. Plain http is only allowed on 127.0.0.1 or localhost.' };
  }
  return { ok: false, error: 'The address must start with https:// (or http:// on localhost).' };
}

export function certToPem(der: Buffer): string {
  const b64 = der.toString('base64').match(/.{1,64}/g)!.join('\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

function port(url: URL): number {
  return Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
}

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

function reachError(e: unknown, url: URL): string {
  const code = (e as NodeJS.ErrnoException)?.code || '';
  if (code === 'ECONNREFUSED') return `Could not reach ${url.host}: connection refused. Is sandbox-mcp running?`;
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT') return `Could not reach ${url.host}: timed out.`;
  return `Could not reach ${url.host}: ${(e as Error)?.message || String(e)}`;
}

/** Reads the server certificate without sending any application data. */
function probeCert(url: URL): Promise<{ fingerprint: string; pem: string }> {
  return new Promise((resolve, reject) => {
    const host = hostOf(url);
    const sock = tls.connect({
      host,
      port: port(url),
      servername: net.isIP(host) ? undefined : host,
      // Only to read the cert of a self-signed server; nothing is sent and the pin is checked next.
      rejectUnauthorized: false,
    });
    sock.setTimeout(TIMEOUT_MS, () => sock.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
    sock.once('secureConnect', () => {
      const peer = sock.getPeerCertificate();
      sock.end();
      if (!peer?.raw) return reject(new Error('The server sent no certificate.'));
      resolve({ fingerprint: normalizeFingerprint(peer.fingerprint256 || ''), pem: certToPem(peer.raw) });
    });
    sock.once('error', reject);
  });
}

/** https.Agent that trusts only the pinned sandbox-mcp certificate. */
export function pinnedAgent(certPem: string): https.Agent {
  return new https.Agent({ ca: certPem, rejectUnauthorized: true, keepAlive: true });
}

function ping(url: URL, certPem?: string, timeoutMs = TIMEOUT_MS): Promise<number> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const host = hostOf(url);
    const opts: https.RequestOptions = {
      method: 'POST',
      host,
      port: port(url),
      path: `${url.pathname}${url.search}`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'content-length': Buffer.byteLength(body),
      },
      timeout: timeoutMs,
    };
    if (certPem) {
      opts.ca = certPem;
      opts.rejectUnauthorized = true;
      opts.agent = false;
      if (!net.isIP(host)) opts.servername = host;
    }
    const req = (certPem ? https : http).request(opts, (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
    req.once('error', reject);
    req.end(body);
  });
}

/** Settings "Test connection": address rules, fingerprint pin, then one unauthenticated request. */
export async function testSandboxConnection(rawUrl: string, rawFingerprint: string): Promise<SandboxTestResult> {
  const step = 'sandbox-connector test';
  log(step, 'START', String(rawUrl || ''));
  const checked = checkSandboxUrl(rawUrl);
  if (!checked.ok) {
    log(step, 'FAILED', checked.error);
    return { ok: false, error: checked.error };
  }
  const { url } = checked;
  let certPem: string | undefined;
  if (url.protocol === 'https:') {
    const want = normalizeFingerprint(rawFingerprint);
    if (!want) {
      const error = 'Paste the TLS fingerprint (sha256:...) that sandbox-mcp prints on start.';
      log(step, 'FAILED', error);
      return { ok: false, error };
    }
    let got: { fingerprint: string; pem: string };
    try {
      got = await probeCert(url);
    } catch (e) {
      const error = reachError(e, url);
      log(step, 'FAILED', error);
      return { ok: false, error };
    }
    if (!got.fingerprint || !crypto.timingSafeEqual(Buffer.from(got.fingerprint), Buffer.from(want))) {
      const error = 'The server certificate does not match the fingerprint. Check the address, or copy the fingerprint again from sandbox-mcp.';
      log(step, 'FAILED', error);
      return { ok: false, error };
    }
    certPem = got.pem;
  }
  let status: number;
  try {
    status = await ping(url, certPem);
  } catch (e) {
    const error = reachError(e, url);
    log(step, 'FAILED', error);
    return { ok: false, error };
  }
  const message = certPem
    ? `Connected over HTTPS, certificate matches (HTTP ${status}).`
    : `Connected over plain http on localhost (HTTP ${status}).`;
  log(step, 'DONE', message);
  return { ok: true, status, certPem, message };
}

/** Lightweight reachability check against an already-pinned sandbox-mcp server. */
export async function checkSandboxHealth(
  server: { url: string; certPem: string },
  timeoutMs = 3000
): Promise<{ ok: boolean; error?: string }> {
  const checked = checkSandboxUrl(server.url);
  if (!checked.ok) return { ok: false, error: checked.error };
  const { url } = checked;
  if (url.protocol === 'https:' && !server.certPem) {
    return { ok: false, error: 'Server certificate is not pinned. Run Test connection in Settings → Connectors.' };
  }
  try {
    await ping(url, url.protocol === 'https:' ? server.certPem : undefined, timeoutMs);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: reachError(e, url) };
  }
}

export type SandboxToolResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string; status?: number };

function parseRpc(contentType: string, raw: string): any {
  if (contentType.includes('text/event-stream')) {
    const lines = raw.split(/\r?\n/).filter((l) => l.startsWith('data:'));
    if (!lines.length) throw new Error('empty event stream');
    return JSON.parse(lines[lines.length - 1].slice(5).trim());
  }
  return JSON.parse(raw);
}

function toolText(result: any): string {
  const parts = Array.isArray(result?.content) ? result.content : [];
  return parts
    .map((c: any) => (typeof c?.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
}

/**
 * One MCP tools/call to sandbox-mcp with a Bearer token. https trusts only the pinned certificate;
 * plain http is allowed only on loopback. The token is never logged.
 */
export function callSandboxTool(
  server: { url: string; certPem: string },
  token: string,
  tool: string,
  args: Record<string, unknown> = {},
  timeoutMs = 120_000
): Promise<SandboxToolResult> {
  const step = `sandbox-mcp ${tool}`;
  const checked = checkSandboxUrl(server.url);
  if (!checked.ok) return Promise.resolve({ ok: false, error: checked.error });
  const { url } = checked;
  if (url.protocol === 'https:' && !server.certPem) {
    return Promise.resolve({ ok: false, error: 'No pinned certificate. Run Test connection in Settings → Connectors → Sandbox MCP.' });
  }
  log(step, 'START');
  return new Promise((resolve) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } });
    const host = hostOf(url);
    const opts: https.RequestOptions = {
      method: 'POST',
      host,
      port: port(url),
      path: `${url.pathname}${url.search}`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'content-length': Buffer.byteLength(body),
      },
      timeout: timeoutMs,
    };
    if (url.protocol === 'https:') {
      opts.ca = server.certPem;
      opts.rejectUnauthorized = true;
      opts.agent = false;
      if (!net.isIP(host)) opts.servername = host;
    }
    const done = (r: SandboxToolResult) => {
      log(step, r.ok ? 'DONE' : 'FAILED', r.ok ? '' : r.error);
      resolve(r);
    };
    const req = (url.protocol === 'https:' ? https : http).request(opts, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        const status = res.statusCode || 0;
        if (status === 401) return done({ ok: false, status, error: 'sandbox-mcp refused the key (HTTP 401).' });
        if (status < 200 || status >= 300) return done({ ok: false, status, error: `sandbox-mcp answered HTTP ${status}.` });
        let msg: any;
        try {
          msg = parseRpc(String(res.headers['content-type'] || ''), raw);
        } catch {
          return done({ ok: false, status, error: 'sandbox-mcp sent a reply that is not JSON-RPC.' });
        }
        if (msg?.error) return done({ ok: false, status, error: String(msg.error.message || 'MCP error') });
        const result = msg?.result;
        const text = toolText(result);
        if (result?.isError) return done({ ok: false, status, error: text || 'tool failed' });
        if (result?.structuredContent && typeof result.structuredContent === 'object') {
          return done({ ok: true, data: result.structuredContent });
        }
        try {
          return done({ ok: true, data: JSON.parse(text) });
        } catch {
          return done({ ok: true, data: { text } });
        }
      });
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
    req.once('error', (e) => done({ ok: false, error: reachError(e, url) }));
    req.end(body);
  });
}

export type SandboxRpcResult =
  | { ok: true; reply: any }
  | { ok: false; status?: number; error: string };

/**
 * Forward one raw JSON-RPC message (e.g. tools/list or tools/call) to sandbox-mcp with a Bearer token
 * and pinned TLS certificate. Returns the parsed JSON-RPC reply object.
 */
export function forwardSandboxRpc(
  server: { url: string; certPem: string },
  token: string,
  rpcMessage: Record<string, unknown>,
  timeoutMs = 120_000
): Promise<SandboxRpcResult> {
  const method = String(rpcMessage?.method || 'rpc');
  const tool = method === 'tools/call' ? String((rpcMessage?.params as any)?.name || '') : '';
  const step = tool ? `sandbox-proxy ${tool}` : `sandbox-proxy ${method}`;
  const checked = checkSandboxUrl(server.url);
  if (!checked.ok) return Promise.resolve({ ok: false, error: checked.error });
  const { url } = checked;
  if (url.protocol === 'https:' && !server.certPem) {
    return Promise.resolve({
      ok: false,
      error: 'No pinned certificate. Run Test connection in Settings → Connectors → Sandbox MCP.',
    });
  }
  log(step, 'START');
  return new Promise((resolve) => {
    const body = JSON.stringify(rpcMessage);
    const host = hostOf(url);
    const opts: https.RequestOptions = {
      method: 'POST',
      host,
      port: port(url),
      path: `${url.pathname}${url.search}`,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'content-length': Buffer.byteLength(body),
      },
      timeout: timeoutMs,
    };
    if (url.protocol === 'https:') {
      opts.ca = server.certPem;
      opts.rejectUnauthorized = true;
      opts.agent = false;
      if (!net.isIP(host)) opts.servername = host;
    }
    const done = (r: SandboxRpcResult) => {
      log(step, r.ok ? 'DONE' : 'FAILED', r.ok ? '' : r.error);
      resolve(r);
    };
    const req = (url.protocol === 'https:' ? https : http).request(opts, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        const status = res.statusCode || 0;
        if (status === 401) return done({ ok: false, status, error: 'sandbox-mcp refused the key (HTTP 401).' });
        if (status < 200 || status >= 300) {
          return done({ ok: false, status, error: `sandbox-mcp answered HTTP ${status}.` });
        }
        try {
          const parsed = parseRpc(String(res.headers['content-type'] || ''), raw);
          return done({ ok: true, reply: parsed });
        } catch {
          return done({ ok: false, status, error: 'sandbox-mcp sent a reply that is not JSON-RPC.' });
        }
      });
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
    req.once('error', (e) => done({ ok: false, error: reachError(e, url) }));
    req.end(body);
  });
}
