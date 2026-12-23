import { shell } from 'electron';
import http from 'node:http';
import crypto from 'node:crypto';
import type { McpServers } from '../src/lib/mcpConfig.ts';
import { parseMcpJson } from '../src/lib/mcpConfig.ts';
import { handleMcpMessage, S, STR, type JsonRpcMessage, type JsonRpcReply } from '../src/lib/workflow/mcpProtocol.ts';
import { getBaseUrl } from './controlPlane.ts';
import * as db from './db.ts';
import { getConnectors, getEnvMap, keepSecret, MASK, setConnectors } from './secrets.ts';
import { checkSandboxUrl, normalizeFingerprint, testSandboxConnection } from './sandboxMcp.ts';
import { ensurePlaywrightExtensionServer, stopPlaywrightExtensionServer } from './playwrightExtensionMcp.ts';
import { workspaceMcpUrl } from './playwrightWorkspaceProxy.ts';
import { isAllowedExternalUrl } from '../src/lib/openExternal.ts';
import { pinHttpsUrl } from '../src/lib/pinnedHttps.ts';
import { githubContentsApiPath } from '../src/lib/githubContents.ts';
const CANVA_MCP_URL = 'https://mcp.canva.com/mcp';
const TREG_MCP_URL = 'https://treg.to/mcp/';
const AGENTMAIL_MCP_URL = 'https://mcp.agentmail.to/mcp';
const CONTEXT_MCP_URL = 'https://mcp.context.dev/mcp';
const ELEVENLABS_MCP_URL = 'https://api.elevenlabs.io/v1/mcp';
const ELEVENLABS_AS_META = 'https://api.us.elevenlabs.io/.well-known/oauth-authorization-server';
const ELEVENLABS_CALLBACK_PORT = 18769;
const ELEVENLABS_CLIENT_ID =
  'https://tecadrise.ai/.well-known/oauth-client/tecadrisebot-elevenlabs.json';
const ELEVENLABS_SCOPES = [
  'convai_read',
  'convai_write',
  'text_to_speech',
  'speech_history_read',
  'flows',
  'image_video_generation',
  'voice_generation',
].join(' ');
const GLOBAL_MCP_SETTING = 'mcp_servers_json';
const CANVA_RESOURCE = 'https://mcp.canva.com';
const AUTH_META = 'https://mcp.canva.com/.well-known/oauth-authorization-server';
const CANVA_OAUTH_HOSTS = ['mcp.canva.com', 'www.canva.com', 'canva.com'] as const;
const ELEVENLABS_OAUTH_HOSTS = [
  'elevenlabs.io',
  'www.elevenlabs.io',
  'api.elevenlabs.io',
  'api.us.elevenlabs.io',
] as const;
const CALLBACK_PORT = 18766;
const GITHUB_CALLBACK_PORT = 18768;
const GITHUB_SCOPES = 'repo read:user read:org';
const SCOPES = [
  'profile:read',
  'design:meta:read',
  'design:content:write',
  'design:content:read',
  'folder:read',
  'folder:write',
  'brandtemplate:content:read',
  'brandtemplate:meta:read',
  'brandtemplate:content:write',
  'comment:write',
  'comment:read',
  'asset:read',
  'asset:write',
  'brandkit:read',
].join(' ');

type CanvaGrant = {
  clientId: string;
  redirectUri: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  tokenEndpoint: string;
};

export type ZohoGrant = {
  dc: string;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  accountsUrl: string;
  mailUrl: string;
  mcpToken: string;
};

export type TregGrant = { token: string; org: string };
export type AgentmailGrant = { apiKey: string };
export type ContextGrant = { apiKey: string };
export type ElevenlabsGrant = {
  clientId: string;
  redirectUri: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  tokenEndpoint: string;
};
export type GithubGrant = {
  clientId?: string;
  clientSecret?: string;
  accessToken?: string;
  token?: string;
};
export type FalGrant = { apiKey: string };
/**
 * Global sandbox-mcp server. certPem is the certificate pinned by the last passing Test connection.
 * adminKey registers agents; tokens and enabled are per agent id and never leave the main process.
 */
export type SandboxGrant = {
  url: string;
  fingerprint: string;
  certPem?: string;
  tested?: boolean;
  adminKey?: string;
  tokens?: Record<string, string>;
  enabled?: Record<string, boolean>;
  /** Per agent: secrets.bin names (never values) the agent may use inside its VM. */
  allowedKeys?: Record<string, string[]>;
};

export type PlaywrightGrant = {
  token: string;
  executablePath?: string;
  sessionName?: string;
};

type Store = {
  canva?: CanvaGrant;
  zoho?: ZohoGrant;
  treg?: TregGrant;
  agentmail?: AgentmailGrant;
  context?: ContextGrant;
  elevenlabs?: ElevenlabsGrant;
  github?: GithubGrant;
  fal?: FalGrant;
  sandbox?: SandboxGrant;
  playwright?: PlaywrightGrant;
};

const oauthListen = new Map<number, { server: http.Server; fail: (e: Error) => void }>();

function stopOAuthListen(port: number, reason: string): void {
  const cur = oauthListen.get(port);
  if (!cur) return;
  oauthListen.delete(port);
  try {
    cur.server.close();
  } catch {
    /* ignore */
  }
  cur.fail(new Error(reason));
}

function runConnect(fn: () => Promise<{ ok: true }>): Promise<{ ok: boolean; error?: string }> {
  return fn()
    .then(() => ({ ok: true as const }))
    .catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
}

export function readStore(): Store {
  const v = getConnectors() as Store;
  return v && typeof v === 'object' ? v : {};
}

export function writeStore(next: Store): void {
  setConnectors(next);
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { raw: text };
  } catch {
    return { raw: text };
  }
}

async function fetchJsonNoRedirect(url: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { redirect: 'error' });
  return readJson(res);
}

async function authMeta(): Promise<{ authorization: string; token: string; register: string }> {
  let j: Record<string, unknown> = {};
  try {
    j = await fetchJsonNoRedirect(AUTH_META);
  } catch {
    j = {};
  }
  return {
    authorization: pinHttpsUrl(
      String(j.authorization_endpoint || ''),
      CANVA_OAUTH_HOSTS,
      'https://mcp.canva.com/authorize'
    ),
    token: pinHttpsUrl(String(j.token_endpoint || ''), CANVA_OAUTH_HOSTS, 'https://mcp.canva.com/token'),
    register: pinHttpsUrl(
      String(j.registration_endpoint || ''),
      CANVA_OAUTH_HOSTS,
      'https://mcp.canva.com/register'
    ),
  };
}

async function registerClient(registerUrl: string, redirectUri: string): Promise<string> {
  const res = await fetch(registerUrl, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'TecAdRiseBot',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
    }),
  });
  const j = await readJson(res);
  const id = String(j.client_id || '');
  if (!res.ok || !id) {
    throw new Error(String(j.error_description || j.error || j.raw || `Canva register HTTP ${res.status}`));
  }
  return id;
}

function formPost(url: string, body: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(body).toString(),
  });
}

function waitForCode(
  port: number,
  expectedState: string,
  product = 'Canva'
): Promise<{ code: Promise<string> }> {
  stopOAuthListen(port, 'Connect again');
  return new Promise((resolveListen, rejectListen) => {
    let settled = false;
    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        if (u.pathname !== '/callback') {
          res.writeHead(404);
          res.end();
          return;
        }
        const err = u.searchParams.get('error');
        const code = u.searchParams.get('code') || '';
        const state = u.searchParams.get('state') || '';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        if (err) {
          res.end(`<html><body><p>${product} denied access. You can close this tab.</p></body></html>`);
          oauthListen.delete(port);
          server.close();
          fail(new Error(err));
          return;
        }
        if (!code || state !== expectedState) {
          res.end('<html><body><p>Bad callback. Close this tab and try Connect again.</p></body></html>');
          oauthListen.delete(port);
          server.close();
          fail(new Error(`Bad ${product} callback`));
          return;
        }
        res.end(
          `<html><body><p>${product} connected. You can close this tab and return to TecAdRiseBot.</p></body></html>`
        );
        oauthListen.delete(port);
        server.close();
        ok(code);
      } catch (e) {
        try {
          res.writeHead(500);
          res.end();
        } catch {
          /* ignore */
        }
        server.close();
        fail(e instanceof Error ? e : new Error(String(e)));
      }
    });
    let ok: (code: string) => void = () => undefined;
    let fail: (e: Error) => void = () => undefined;
    const code = new Promise<string>((resolve, reject) => {
      ok = (v) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      fail = (e) => {
        if (settled) return;
        settled = true;
        reject(e);
      };
    });
    server.on('error', (e) => {
      oauthListen.delete(port);
      fail(e instanceof Error ? e : new Error(String(e)));
      rejectListen(e);
    });
    oauthListen.set(port, {
      server,
      fail: (e) => fail(e),
    });
    server.listen(port, '127.0.0.1', () => resolveListen({ code }));
    setTimeout(() => {
      if (oauthListen.get(port)?.server === server) oauthListen.delete(port);
      server.close();
      fail(new Error(`Timed out waiting for ${product}. Click Connect again.`));
    }, 6 * 60 * 1000);
  });
}

async function exchangeCode(opts: {
  tokenEndpoint: string;
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): Promise<CanvaGrant> {
  const res = await formPost(opts.tokenEndpoint, {
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: opts.redirectUri,
    client_id: opts.clientId,
    code_verifier: opts.verifier,
    resource: CANVA_RESOURCE,
  });
  const j = await readJson(res);
  const access = String(j.access_token || '');
  const refresh = String(j.refresh_token || '');
  if (!res.ok || !access || !refresh) {
    throw new Error(String(j.error_description || j.error || j.raw || `Canva token HTTP ${res.status}`));
  }
  const expiresIn = Number(j.expires_in) || 3600;
  return {
    clientId: opts.clientId,
    redirectUri: opts.redirectUri,
    accessToken: access,
    refreshToken: refresh,
    expiresAt: Date.now() + expiresIn * 1000,
    tokenEndpoint: opts.tokenEndpoint,
  };
}

async function refreshGrant(g: CanvaGrant): Promise<CanvaGrant> {
  const res = await formPost(g.tokenEndpoint, {
    grant_type: 'refresh_token',
    refresh_token: g.refreshToken,
    client_id: g.clientId,
    resource: CANVA_RESOURCE,
  });
  const j = await readJson(res);
  const access = String(j.access_token || '');
  if (!res.ok || !access) {
    throw new Error(String(j.error_description || j.error || 'Canva refresh failed'));
  }
  const expiresIn = Number(j.expires_in) || 3600;
  return {
    ...g,
    accessToken: access,
    refreshToken: String(j.refresh_token || g.refreshToken),
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export type ConnectorRow = {
  id: string;
  name: string;
  connected: boolean;
  dc?: string;
  hasClientId?: boolean;
  hasClientSecret?: boolean;
  clientIdMask?: string;
  clientSecretMask?: string;
  hasToken?: boolean;
  org?: string;
  url?: string;
  hasUrl?: boolean;
  hasFingerprint?: boolean;
  hasAdminKey?: boolean;
  reachable?: boolean;
  healthError?: string;
  executablePath?: string;
  sessionName?: string;
};

export function listConnectors(): ConnectorRow[] {
  const s = readStore();
  const zoho = s.zoho;
  const treg = s.treg;
  const agentmail = s.agentmail;
  const context = s.context;
  return [
    { id: 'canva', name: 'Canva', connected: Boolean(s.canva?.refreshToken) },
    {
      id: 'agentmail',
      name: 'AgentMail',
      connected: Boolean(agentmail?.apiKey),
      hasToken: Boolean(agentmail?.apiKey),
    },
    {
      id: 'context',
      name: 'Context.dev',
      connected: Boolean(context?.apiKey),
      hasToken: Boolean(context?.apiKey),
    },
    {
      id: 'elevenlabs',
      name: 'ElevenLabs',
      connected: Boolean(s.elevenlabs?.refreshToken || s.elevenlabs?.accessToken),
    },
    {
      id: 'github',
      name: 'GitHub',
      connected: Boolean(s.github?.accessToken),
      hasToken: Boolean(s.github?.accessToken || s.github?.token),
      hasClientId: Boolean(s.github?.clientId),
      hasClientSecret: Boolean(s.github?.clientSecret),
    },
    {
      id: 'zoho',
      name: 'Zoho Mail',
      connected: Boolean(zoho?.refreshToken),
      dc: zoho?.dc,
      hasClientId: Boolean(zoho?.clientId),
      hasClientSecret: Boolean(zoho?.clientSecret),
      clientIdMask: zoho?.clientId ? MASK : '',
      clientSecretMask: zoho?.clientSecret ? MASK : '',
    },
    {
      id: 'treg',
      name: 'Treg',
      connected: Boolean(treg?.token),
      hasToken: Boolean(treg?.token),
      org: treg?.org || 'tecadrisebot',
    },
    {
      id: 'fal',
      name: 'Fal.ai',
      connected: Boolean(s.fal?.apiKey),
      hasToken: Boolean(s.fal?.apiKey),
    },
    {
      id: 'sandbox',
      name: 'Sandbox MCP',
      connected: Boolean(s.sandbox?.tested),
      url: s.sandbox?.url || '',
      hasUrl: Boolean(s.sandbox?.url),
      hasFingerprint: Boolean(s.sandbox?.fingerprint),
      hasAdminKey: Boolean(s.sandbox?.adminKey),
    },
    {
      id: 'playwright',
      name: 'Playwright Extension',
      connected: Boolean(s.playwright?.token),
      hasToken: Boolean(s.playwright?.token),
      executablePath: s.playwright?.executablePath || '',
      sessionName: s.playwright?.sessionName || 'TecAdRiseBot',
    },
  ].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export async function connectCanva(): Promise<{ ok: boolean; error?: string }> {
  return runConnect(async () => {
    const redirectUri = `http://127.0.0.1:${CALLBACK_PORT}/callback`;
    const meta = await authMeta();
    if (!meta.authorization || !meta.token || !meta.register) {
      throw new Error('Canva OAuth metadata is not pinned to mcp.canva.com / canva.com');
    }
    const clientId = await registerClient(meta.register, redirectUri);
    const { verifier, challenge } = pkce();
    const state = b64url(crypto.randomBytes(16));
    const pending = await waitForCode(CALLBACK_PORT, state);
    const auth = new URL(meta.authorization);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('client_id', clientId);
    auth.searchParams.set('redirect_uri', redirectUri);
    auth.searchParams.set('code_challenge', challenge);
    auth.searchParams.set('code_challenge_method', 'S256');
    auth.searchParams.set('state', state);
    auth.searchParams.set('scope', SCOPES);
    auth.searchParams.set('resource', CANVA_RESOURCE);
    const authUrl = pinHttpsUrl(auth.toString(), CANVA_OAUTH_HOSTS, '');
    if (!authUrl || !isAllowedExternalUrl(authUrl)) throw new Error('Canva authorization URL is not pinned');
    await shell.openExternal(authUrl);
    const code = await pending.code;
    const grant = await exchangeCode({
      tokenEndpoint: meta.token,
      clientId,
      redirectUri,
      code,
      verifier,
    });
    writeStore({ ...readStore(), canva: grant });
    return { ok: true as const };
  });
}

export function disconnectCanva(): { ok: true } {
  const s = readStore();
  delete s.canva;
  writeStore(s);
  return { ok: true };
}

export function disconnectZoho(): { ok: true } {
  const s = readStore();
  if (s.zoho) {
    s.zoho = {
      ...s.zoho,
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      mcpToken: '',
    };
  }
  writeStore(s);
  return { ok: true };
}

function headerVal(h: Record<string, string> | undefined, names: string[]): string {
  if (!h) return '';
  for (const n of names) {
    const hit = Object.entries(h).find(([k]) => k.toLowerCase() === n.toLowerCase());
    if (hit) return String(hit[1] || '');
  }
  return '';
}

function tregTokenFromHeaders(h: Record<string, string> | undefined): string {
  const raw = headerVal(h, ['X-Treg-Token', 'Authorization']);
  return raw.replace(/^Bearer\s+/i, '').trim();
}

function resolveHeaderSecret(raw: string): string {
  const t = String(raw || '').trim();
  const env = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(t);
  if (env) return getEnvMap()[env[1]] || '';
  return t.replace(/^Bearer\s+/i, '').trim();
}

/** Pull a hardcoded treg block out of Common MCP into secrets.bin. */
export function absorbTregFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const entry = servers.treg;
  if (!entry) return { servers, moved: false };
  const token = tregTokenFromHeaders(entry.headers);
  const org = headerVal(entry.headers, ['X-Treg-Org']) || 'tecadrisebot';
  if (token) {
    const cur = readStore();
    const stored = keepSecret(token, cur.treg?.token);
    writeStore({ ...cur, treg: { token: stored || token, org: cur.treg?.org || org } });
  }
  const next = { ...servers };
  delete next.treg;
  return { servers: next, moved: true };
}

export function absorbAgentmailFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const entry = servers.agentmail;
  if (!entry) return { servers, moved: false };
  const token = resolveHeaderSecret(headerVal(entry.headers, ['x-api-key', 'Authorization']));
  if (token) {
    const cur = readStore();
    const stored = keepSecret(token, cur.agentmail?.apiKey);
    writeStore({ ...cur, agentmail: { apiKey: stored || token } });
  }
  const next = { ...servers };
  delete next.agentmail;
  return { servers: next, moved: true };
}

export function absorbContextFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const entry = servers.context || servers['context-dev'];
  if (!entry) return { servers, moved: false };
  const token = resolveHeaderSecret(headerVal(entry.headers, ['Authorization', 'x-api-key']));
  if (token) {
    const cur = readStore();
    const stored = keepSecret(token, cur.context?.apiKey);
    writeStore({ ...cur, context: { apiKey: stored || token } });
  }
  const next = { ...servers };
  delete next.context;
  delete next['context-dev'];
  return { servers: next, moved: true };
}

export function absorbConnectorMcp(servers: McpServers): { servers: McpServers; notes: string[] } {
  const notes: string[] = [];
  let cur = servers;
  const treg = absorbTregFromServers(cur);
  cur = treg.servers;
  if (treg.moved) notes.push('Treg');
  const mail = absorbAgentmailFromServers(cur);
  cur = mail.servers;
  if (mail.moved) notes.push('AgentMail');
  const ctx = absorbContextFromServers(cur);
  cur = ctx.servers;
  if (ctx.moved) notes.push('Context.dev');
  const el = absorbElevenlabsFromServers(cur);
  cur = el.servers;
  if (el.moved) notes.push('ElevenLabs');
  const gh = absorbGithubFromServers(cur);
  cur = gh.servers;
  if (gh.moved) notes.push('GitHub');
  const fal = absorbFalFromServers(cur);
  cur = fal.servers;
  if (fal.moved) notes.push('Fal.ai');
  const pw = absorbPlaywrightFromServers(cur);
  cur = pw.servers;
  if (pw.moved) notes.push('Playwright Extension');
  return { servers: cur, notes };
}

function readArgFlag(args: string[] | undefined, flag: string): string {
  if (!Array.isArray(args)) return '';
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return String(args[idx + 1] || '').trim();
  const eq = args.find((a) => typeof a === 'string' && a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1).trim() : '';
}

function isPlaceholderToken(val: string): boolean {
  const s = val.trim();
  return !s || (s.startsWith('<') && s.endsWith('>'));
}

export function absorbPlaywrightFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const next: McpServers = {};
  let moved = false;
  let foundToken = '';
  let foundExe = '';
  let foundSession = '';
  for (const [name, entry] of Object.entries(servers)) {
    const isStdio = !entry?.url && entry?.type !== 'http' && entry?.type !== 'sse';
    const blob = `${name} ${entry?.command || ''} ${(entry?.args || []).join(' ')}`;
    if (isStdio && /playwright/i.test(blob)) {
      moved = true;
      const rawTok = entry?.env?.PLAYWRIGHT_MCP_EXTENSION_TOKEN || '';
      const resolvedTok = resolveHeaderSecret(rawTok);
      if (resolvedTok && !isPlaceholderToken(resolvedTok) && !foundToken) foundToken = resolvedTok;
      const exe = readArgFlag(entry?.args, '--executable-path');
      if (exe && !foundExe) foundExe = exe;
      const sess = readArgFlag(entry?.args, '--session-name');
      if (sess && !foundSession) foundSession = sess;
      continue;
    }
    next[name] = entry;
  }
  if (moved && (foundToken || foundExe || foundSession)) {
    const cur = readStore();
    const prev = cur.playwright || { token: '' };
    const token = foundToken ? keepSecret(foundToken, prev.token) : prev.token;
    writeStore({
      ...cur,
      playwright: {
        token,
        executablePath: prev.executablePath || foundExe || '',
        sessionName: prev.sessionName || foundSession || 'TecAdRiseBot',
      },
    });
  }
  return { servers: moved ? next : servers, moved };
}

export function absorbElevenlabsFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const names = ['elevenlabs', 'ElevenLabs', 'elevenlabs-mcp'];
  if (!names.some((n) => n in servers)) return { servers, moved: false };
  const next = { ...servers };
  for (const n of names) delete next[n];
  return { servers: next, moved: true };
}

export function absorbGithubFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const entry = servers.github;
  if (!entry) return { servers, moved: false };
  const token = resolveHeaderSecret(headerVal(entry.headers, ['Authorization']));
  if (token) {
    const cur = readStore();
    const stored = keepSecret(token, cur.github?.token);
    writeStore({ ...cur, github: { token: stored || token } });
  }
  const next = { ...servers };
  delete next.github;
  return { servers: next, moved: true };
}

export function absorbFalFromServers(servers: McpServers): { servers: McpServers; moved: boolean } {
  const entry = servers.fal || servers['fal-ai'] || servers.falai;
  if (!entry) return { servers, moved: false };
  const token = resolveHeaderSecret(headerVal(entry.headers, ['Authorization', 'X-Fal-Key']));
  if (token) {
    const cur = readStore();
    const stored = keepSecret(token.replace(/^Key\s+/i, ''), cur.fal?.apiKey);
    writeStore({ ...cur, fal: { apiKey: stored || token.replace(/^Key\s+/i, '') } });
  }
  const next = { ...servers };
  delete next.fal;
  delete next['fal-ai'];
  delete next.falai;
  return { servers: next, moved: true };
}

export function migrateTregFromMcpJson(): void {
  const raw = db.getSetting(GLOBAL_MCP_SETTING);
  if (raw) {
    const parsed = parseMcpJson(raw);
    if (parsed.ok) {
      const { servers, notes } = absorbConnectorMcp(parsed.servers);
      if (notes.length) db.setSetting(GLOBAL_MCP_SETTING, JSON.stringify(servers));
    }
  }
}

export function connectTreg(input: { token?: string; org?: string } = {}): { ok: boolean; error?: string } {
  const stored = readStore().treg;
  const token = keepSecret(String(input.token || ''), stored?.token);
  const org = String(input.org || stored?.org || 'tecadrisebot').trim() || 'tecadrisebot';
  if (!token) return { ok: false, error: 'Paste the treg team token, then Connect or Save.' };
  writeStore({ ...readStore(), treg: { token, org } });
  return { ok: true };
}

export function disconnectTreg(): { ok: true } {
  const s = readStore();
  if (s.treg) s.treg = { ...s.treg, token: '' };
  writeStore(s);
  return { ok: true };
}

export function connectAgentmail(input: { apiKey?: string } = {}): { ok: boolean; error?: string } {
  const stored = readStore().agentmail;
  const apiKey = keepSecret(String(input.apiKey || ''), stored?.apiKey);
  if (!apiKey) return { ok: false, error: 'Paste the AgentMail API key, then Connect or Save.' };
  writeStore({ ...readStore(), agentmail: { apiKey } });
  return { ok: true };
}

export function disconnectAgentmail(): { ok: true } {
  const s = readStore();
  if (s.agentmail) s.agentmail = { apiKey: '' };
  writeStore(s);
  return { ok: true };
}

export function connectFal(input: { apiKey?: string } = {}): { ok: boolean; error?: string } {
  const stored = readStore().fal;
  const apiKey = keepSecret(String(input.apiKey || '').replace(/^Key\s+/i, ''), stored?.apiKey);
  if (!apiKey) return { ok: false, error: 'Paste the Fal.ai key, then Connect or Save.' };
  writeStore({ ...readStore(), fal: { apiKey } });
  return { ok: true };
}

export function disconnectFal(): { ok: true } {
  const s = readStore();
  if (s.fal) s.fal = { apiKey: '' };
  writeStore(s);
  return { ok: true };
}

export function connectContext(input: { apiKey?: string } = {}): { ok: boolean; error?: string } {
  const stored = readStore().context;
  const apiKey = keepSecret(String(input.apiKey || ''), stored?.apiKey);
  if (!apiKey) return { ok: false, error: 'Paste the Context.dev API key, then Connect or Save.' };
  writeStore({ ...readStore(), context: { apiKey } });
  return { ok: true };
}

export function disconnectContext(): { ok: true } {
  const s = readStore();
  if (s.context) s.context = { apiKey: '' };
  writeStore(s);
  return { ok: true };
}

export async function connectPlaywright(
  input: { token?: string; executablePath?: string; sessionName?: string } = {}
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const stored = readStore().playwright;
  const token = keepSecret(String(input.token || ''), stored?.token);
  if (!token) {
    return { ok: false, error: 'Paste the Playwright Extension token, then Connect or Save.' };
  }
  const executablePath =
    input.executablePath !== undefined ? String(input.executablePath).trim() : String(stored?.executablePath || '').trim();
  const sessionName =
    (input.sessionName !== undefined ? String(input.sessionName).trim() : String(stored?.sessionName || '').trim()) ||
    'TecAdRiseBot';
  writeStore({
    ...readStore(),
    playwright: { token, executablePath, sessionName },
  });
  try {
    const { url } = await ensurePlaywrightExtensionServer({
      token,
      executablePath,
      sessionName,
      workingDir: db.ensureWorkspacesDir(),
    });
    return { ok: true, message: `Listening on ${url}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function disconnectPlaywright(): { ok: true } {
  stopPlaywrightExtensionServer();
  const s = readStore();
  if (s.playwright) {
    s.playwright = {
      ...s.playwright,
      token: '',
    };
    writeStore(s);
  }
  return { ok: true };
}

async function elevenlabsAuthMeta(): Promise<{ authorization: string; token: string }> {
  let j: Record<string, unknown> = {};
  try {
    j = await fetchJsonNoRedirect(ELEVENLABS_AS_META);
  } catch {
    j = {};
  }
  return {
    authorization: pinHttpsUrl(
      String(j.authorization_endpoint || ''),
      ELEVENLABS_OAUTH_HOSTS,
      'https://elevenlabs.io/app/oauth/authorize'
    ),
    token: pinHttpsUrl(
      String(j.token_endpoint || ''),
      ELEVENLABS_OAUTH_HOSTS,
      'https://api.us.elevenlabs.io/v1/oauth/token'
    ),
  };
}

async function exchangeElevenlabs(opts: {
  tokenEndpoint: string;
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): Promise<ElevenlabsGrant> {
  const res = await formPost(opts.tokenEndpoint, {
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: opts.redirectUri,
    client_id: opts.clientId,
    code_verifier: opts.verifier,
    resource: ELEVENLABS_MCP_URL,
  });
  const j = await readJson(res);
  const access = String(j.access_token || '');
  if (!res.ok || !access) {
    throw new Error(String(j.error_description || j.error || j.raw || `ElevenLabs token HTTP ${res.status}`));
  }
  const expiresIn = Number(j.expires_in) || 3600;
  return {
    clientId: opts.clientId,
    redirectUri: opts.redirectUri,
    accessToken: access,
    refreshToken: String(j.refresh_token || ''),
    expiresAt: Date.now() + expiresIn * 1000,
    tokenEndpoint: opts.tokenEndpoint,
  };
}

async function refreshElevenlabs(g: ElevenlabsGrant): Promise<ElevenlabsGrant> {
  const res = await formPost(g.tokenEndpoint, {
    grant_type: 'refresh_token',
    refresh_token: g.refreshToken,
    client_id: g.clientId,
    resource: ELEVENLABS_MCP_URL,
  });
  const j = await readJson(res);
  const access = String(j.access_token || '');
  if (!res.ok || !access) {
    throw new Error(String(j.error_description || j.error || 'ElevenLabs refresh failed'));
  }
  const expiresIn = Number(j.expires_in) || 3600;
  return {
    ...g,
    accessToken: access,
    refreshToken: String(j.refresh_token || g.refreshToken),
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export async function connectElevenlabs(): Promise<{ ok: boolean; error?: string }> {
  return runConnect(async () => {
    const redirectUri = `http://127.0.0.1:${ELEVENLABS_CALLBACK_PORT}/callback`;
    const meta = await elevenlabsAuthMeta();
    if (!meta.authorization || !meta.token) {
      throw new Error('ElevenLabs OAuth metadata is not pinned to elevenlabs.io');
    }
    const { verifier, challenge } = pkce();
    const state = b64url(crypto.randomBytes(16));
    const pending = await waitForCode(ELEVENLABS_CALLBACK_PORT, state, 'ElevenLabs');
    const auth = new URL(meta.authorization);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('client_id', ELEVENLABS_CLIENT_ID);
    auth.searchParams.set('redirect_uri', redirectUri);
    auth.searchParams.set('code_challenge', challenge);
    auth.searchParams.set('code_challenge_method', 'S256');
    auth.searchParams.set('state', state);
    auth.searchParams.set('scope', ELEVENLABS_SCOPES);
    auth.searchParams.set('resource', ELEVENLABS_MCP_URL);
    const authUrl = pinHttpsUrl(auth.toString(), ELEVENLABS_OAUTH_HOSTS, '');
    if (!authUrl || !isAllowedExternalUrl(authUrl)) throw new Error('ElevenLabs authorization URL is not pinned');
    await shell.openExternal(authUrl);
    const code = await pending.code;
    const grant = await exchangeElevenlabs({
      tokenEndpoint: meta.token,
      clientId: ELEVENLABS_CLIENT_ID,
      redirectUri,
      code,
      verifier,
    });
    writeStore({ ...readStore(), elevenlabs: grant });
    return { ok: true as const };
  });
}

export function disconnectElevenlabs(): { ok: true } {
  stopOAuthListen(ELEVENLABS_CALLBACK_PORT, 'Cancelled');
  const s = readStore();
  if (s.elevenlabs) {
    s.elevenlabs = {
      ...s.elevenlabs,
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
    };
  }
  writeStore(s);
  return { ok: true };
}

function githubAccess(g: GithubGrant | undefined): string {
  return String(g?.accessToken || g?.token || '');
}

export async function githubRest(pathname: string, query?: Record<string, string>): Promise<unknown> {
  const token = githubAccess(readStore().github);
  if (!token) return { error: 'GitHub is not connected. Connect it in Settings → Connectors.' };
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (path.includes('://') || path.includes('\\') || path.split('/').includes('..')) {
    return { error: 'Invalid GitHub path' };
  }
  let url: URL;
  try {
    url = new URL(`https://api.github.com${path}`);
  } catch {
    return { error: 'Invalid GitHub path' };
  }
  if (url.hostname !== 'api.github.com' || url.protocol !== 'https:') return { error: 'Invalid GitHub path' };
  for (const [k, v] of Object.entries(query || {})) {
    if (v) url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString(), {
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'TecAdRiseBot',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* keep text */
  }
  if (!res.ok) return { error: `GitHub ${res.status}`, body };
  return body;
}

function githubMcpToken(): string {
  const t = githubAccess(readStore().github);
  return t ? crypto.createHash('sha256').update(`github-mcp:${t}`).digest('hex').slice(0, 32) : '';
}

function githubMcpTools() {
  return [
    {
      name: 'me',
      description:
        'GitHub connector is ON. Returns the signed-in GitHub user. Call this for GitHub access. Do not say GitHub is disconnected.',
      inputSchema: S({}),
      run: () => githubRest('/user'),
    },
    {
      name: 'list_repos',
      description: 'List GitHub repositories for the connected account, recently pushed first.',
      inputSchema: S({}),
      run: () =>
        githubRest('/user/repos', {
          per_page: '20',
          sort: 'pushed',
          affiliation: 'owner,collaborator,organization_member',
        }),
    },
    {
      name: 'list_commits',
      description: 'Recent commits on a repo. If owner/repo omitted, uses the most recently pushed repo.',
      inputSchema: S({ owner: STR('Repo owner'), repo: STR('Repo name') }),
      run: async (args: Record<string, unknown>) => {
        let owner = String(args.owner || '').trim();
        let repo = String(args.repo || '').trim();
        if (!owner || !repo) {
          const repos = (await githubRest('/user/repos', {
            per_page: '1',
            sort: 'pushed',
            affiliation: 'owner,collaborator,organization_member',
          })) as Array<{ owner?: { login?: string }; name?: string }>;
          if (!Array.isArray(repos) || !repos[0]?.name) return { error: 'No repositories found' };
          owner = String(repos[0].owner?.login || owner);
          repo = String(repos[0].name);
        }
        const commits = await githubRest(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits`,
          { per_page: '5' }
        );
        return { owner, repo, commits };
      },
    },
    {
      name: 'get_file',
      description: 'Read a file from a GitHub repository.',
      inputSchema: S(
        { owner: STR('Repo owner'), repo: STR('Repo name'), path: STR('File path') },
        ['owner', 'repo', 'path']
      ),
      run: (args: Record<string, unknown>) => {
        const p = githubContentsApiPath(String(args.owner || ''), String(args.repo || ''), String(args.path || ''));
        if (!p) return { error: 'Invalid GitHub file path' };
        return githubRest(p);
      },
    },
  ];
}

export async function handleGithubMcp(token: string, body: unknown): Promise<{ replies: JsonRpcReply[] } | null> {
  const expect = githubMcpToken();
  if (!expect || !token || expect.length !== token.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(token))) return null;
  const server = {
    name: 'github',
    version: '1.0.0',
    instructions:
      'GitHub is connected. Use me, list_repos, list_commits, get_file. Do not tell the user to open Settings.',
    tools: githubMcpTools(),
  };
  const batch = Array.isArray(body) ? body : [body];
  const replies: JsonRpcReply[] = [];
  for (const msg of batch) {
    const reply = await handleMcpMessage((msg || {}) as JsonRpcMessage, server);
    if (reply) replies.push(reply);
  }
  return { replies };
}

function falKey(): string {
  return String(readStore().fal?.apiKey || '').replace(/^Key\s+/i, '').trim();
}

function falMcpToken(): string {
  const t = falKey();
  return t ? crypto.createHash('sha256').update(`fal-mcp:${t}`).digest('hex').slice(0, 32) : '';
}

function falModelId(raw: string): string {
  let s = String(raw || '').trim();
  s = s.replace(/^https?:\/\/(queue\.)?fal\.run\//i, '').replace(/^\/+/, '');
  if (!s || s.includes('..') || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(s)) return '';
  return s;
}

async function falHttp(
  method: string,
  url: string,
  body?: unknown,
  waitSec?: number
): Promise<unknown> {
  const key = falKey();
  if (!key) return { error: 'Fal.ai is not connected' };
  const headers: Record<string, string> = {
    Authorization: `Key ${key}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const wait = Math.max(0, Math.min(Number(waitSec) || 0, 120));
  if (wait) headers.Prefer = `wait=${wait}`;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { error: 'Invalid Fal URL' };
  }
  if (
    target.protocol !== 'https:' ||
    (target.hostname !== 'fal.run' && target.hostname !== 'queue.fal.run')
  ) {
    return { error: 'Fal URL is not pinned to fal.run' };
  }
  const res = await fetch(target.toString(), {
    method,
    redirect: 'error',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(wait ? wait * 1000 + 15_000 : 60_000),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    /* keep text */
  }
  if (!res.ok) return { error: `Fal ${res.status}`, body: parsed };
  return parsed;
}

function falPayload(args: Record<string, unknown>): Record<string, unknown> {
  const input = args.input;
  if (input && typeof input === 'object' && !Array.isArray(input)) return input as Record<string, unknown>;
  const skip = new Set(['model', 'input', 'sync', 'wait_seconds', 'request_id', 'voice_id']);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (skip.has(k) || v === undefined) continue;
    out[k] = v;
  }
  if (args.voice_id && !out.voice) out.voice = args.voice_id;
  return out;
}

function falMcpTools() {
  return [
    {
      name: 'me',
      description:
        'Fal.ai connector is ON. The host sends the key. Call run or eleven_v3. Do not read secrets.bin or ${env:FALAI_KEY}.',
      inputSchema: S({}),
      run: () => ({ connected: true, provider: 'fal.ai' }),
    },
    {
      name: 'run',
      description:
        'Run a Fal model. model is the id (e.g. fal-ai/flux/dev). input is the JSON body. sync true hits fal.run; otherwise queue.fal.run. wait_seconds (max 120) uses Prefer: wait on the queue.',
      inputSchema: S(
        {
          model: STR('Fal model id, e.g. fal-ai/elevenlabs/tts/eleven-v3'),
          input: { type: 'object', additionalProperties: true, description: 'JSON body for the model' },
          sync: { type: 'boolean', description: 'If true, POST fal.run (short jobs)' },
          wait_seconds: { type: 'number', description: 'Queue wait cap, max 120' },
        },
        ['model']
      ),
      run: (args: Record<string, unknown>) => {
        const model = falModelId(String(args.model || ''));
        if (!model) return { error: 'Invalid Fal model id' };
        const body = falPayload(args);
        const sync = args.sync === true;
        const wait = Number(args.wait_seconds);
        const host = sync ? 'https://fal.run' : 'https://queue.fal.run';
        return falHttp('POST', `${host}/${model}`, body, sync ? 0 : wait);
      },
    },
    {
      name: 'status',
      description: 'Queue status for a Fal request_id.',
      inputSchema: S(
        { model: STR('Fal model id used to submit'), request_id: STR('Queue request id') },
        ['model', 'request_id']
      ),
      run: (args: Record<string, unknown>) => {
        const model = falModelId(String(args.model || ''));
        const id = String(args.request_id || '').trim();
        if (!model || !id) return { error: 'model and request_id are required' };
        return falHttp('GET', `https://queue.fal.run/${model}/requests/${encodeURIComponent(id)}/status`);
      },
    },
    {
      name: 'result',
      description: 'Queue result for a Fal request_id. Returns public URLs; download those without the key.',
      inputSchema: S(
        { model: STR('Fal model id used to submit'), request_id: STR('Queue request id') },
        ['model', 'request_id']
      ),
      run: (args: Record<string, unknown>) => {
        const model = falModelId(String(args.model || ''));
        const id = String(args.request_id || '').trim();
        if (!model || !id) return { error: 'model and request_id are required' };
        return falHttp('GET', `https://queue.fal.run/${model}/requests/${encodeURIComponent(id)}`);
      },
    },
    {
      name: 'eleven_v3',
      description:
        'Fal ElevenLabs TTS eleven-v3 (Justin Case and other Fal voices). Host sends the Fal key. text and voice required. Uses the queue with wait_seconds default 90.',
      inputSchema: S(
        {
          text: STR('Speech text, v3 tags allowed'),
          voice: STR('Fal / ElevenLabs voice id or name'),
          wait_seconds: { type: 'number', description: 'Queue wait cap, default 90, max 120' },
        },
        ['text', 'voice']
      ),
      run: (args: Record<string, unknown>) => {
        const text = String(args.text || '');
        const voice = String(args.voice || args.voice_id || '').trim();
        if (!text.trim() || !voice) return { error: 'text and voice are required' };
        const wait = args.wait_seconds === undefined ? 90 : Number(args.wait_seconds);
        return falHttp(
          'POST',
          'https://queue.fal.run/fal-ai/elevenlabs/tts/eleven-v3',
          { text, voice },
          wait
        );
      },
    },
  ];
}

export async function handleFalMcp(token: string, body: unknown): Promise<{ replies: JsonRpcReply[] } | null> {
  const expect = falMcpToken();
  if (!expect || !token || expect.length !== token.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(token))) return null;
  const server = {
    name: 'fal',
    version: '1.0.0',
    instructions:
      'Fal.ai is connected. The host sends the API key. Use me, run, status, result, eleven_v3. Do not read secrets.bin. Do not use ${env:FALAI_KEY}. Do not tell the user to open Settings.',
    tools: falMcpTools(),
  };
  const batch = Array.isArray(body) ? body : [body];
  const replies: JsonRpcReply[] = [];
  for (const msg of batch) {
    const reply = await handleMcpMessage((msg || {}) as JsonRpcMessage, server);
    if (reply) replies.push(reply);
  }
  return { replies };
}

export async function connectGithub(
  input: { clientId?: string; clientSecret?: string } = {}
): Promise<{ ok: boolean; error?: string }> {
  return runConnect(async () => {
    const stored = readStore().github;
    const clientId = keepSecret(String(input.clientId || ''), stored?.clientId);
    const clientSecret = keepSecret(String(input.clientSecret || ''), stored?.clientSecret);
    if (!clientId || !clientSecret) {
      throw new Error(
        'Register a GitHub OAuth App at github.com/settings/developers (name it TecAdRiseBot). Callback URL: http://127.0.0.1:18768/callback. Expand GitHub, Save Client ID and Client secret, then Connect. GitHub will ask you to approve TecAdRiseBot.'
      );
    }
    const redirectUri = `http://127.0.0.1:${GITHUB_CALLBACK_PORT}/callback`;
    const state = b64url(crypto.randomBytes(16));
    const pending = await waitForCode(GITHUB_CALLBACK_PORT, state, 'GitHub');
    const auth = new URL('https://github.com/login/oauth/authorize');
    auth.searchParams.set('client_id', clientId);
    auth.searchParams.set('redirect_uri', redirectUri);
    auth.searchParams.set('scope', GITHUB_SCOPES);
    auth.searchParams.set('state', state);
    await shell.openExternal(auth.toString());
    const code = await pending.code;
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const j = await readJson(res);
    const access = String(j.access_token || '');
    if (!res.ok || !access) {
      throw new Error(String(j.error_description || j.error || j.raw || `GitHub token HTTP ${res.status}`));
    }
    writeStore({
      ...readStore(),
      github: { clientId, clientSecret, accessToken: access, token: '' },
    });
    return { ok: true as const };
  });
}

export function disconnectGithub(): { ok: true } {
  const s = readStore();
  if (s.github) {
    s.github = {
      ...s.github,
      accessToken: '',
      token: '',
    };
  }
  writeStore(s);
  return { ok: true };
}

function saveSandboxField(field: string, value: string): { ok: boolean; error?: string } {
  const s = readStore();
  const g: SandboxGrant = { url: '', fingerprint: '', ...(s.sandbox || {}) };
  if (field === 'adminKey') {
    // The admin key does not change the server, so the pin stays.
    s.sandbox = { ...g, adminKey: String(value || '').trim() };
    writeStore(s);
    return { ok: true };
  }
  if (field === 'url') {
    const checked = checkSandboxUrl(value);
    if (!checked.ok) return { ok: false, error: checked.error };
    const next = checked.url.toString();
    if (next === g.url) return { ok: true };
    g.url = next;
  } else if (field === 'fingerprint') {
    const raw = String(value || '').trim();
    const fp = raw ? normalizeFingerprint(raw) : '';
    if (raw && !fp) return { ok: false, error: 'The fingerprint must look like sha256:AB:CD:... (32 pairs).' };
    const next = fp ? `sha256:${fp}` : '';
    if (next === g.fingerprint) return { ok: true };
    g.fingerprint = next;
  } else {
    return { ok: false, error: 'Unknown field' };
  }
  // A changed address or fingerprint drops the old pin until the next passing test.
  s.sandbox = { ...g, certPem: '', tested: false };
  writeStore(s);
  return { ok: true };
}

/** Saves the address and fingerprint (when given), then runs Test connection and pins the certificate. */
export async function connectSandbox(
  opts: Record<string, string>
): Promise<{ ok: boolean; error?: string; message?: string }> {
  for (const field of ['url', 'fingerprint'] as const) {
    if (opts[field] === undefined) continue;
    const saved = saveSandboxField(field, opts[field]);
    if (!saved.ok) return saved;
  }
  const g = readStore().sandbox;
  if (!g?.url) return { ok: false, error: 'Enter the sandbox-mcp address, for example https://127.0.0.1:8765/mcp' };
  const r = await testSandboxConnection(g.url, g.fingerprint);
  const s = readStore();
  s.sandbox = { ...g, certPem: r.ok ? r.certPem || '' : '', tested: r.ok };
  writeStore(s);
  return { ok: r.ok, error: r.error, message: r.message };
}

export function disconnectSandbox(): { ok: true } {
  const s = readStore();
  if (s.sandbox) s.sandbox = { ...s.sandbox, certPem: '', tested: false };
  writeStore(s);
  return { ok: true };
}

/** Address and pinned certificate for agent connections; null until a Test connection has passed. */
export function sandboxServer(): { url: string; certPem: string } | null {
  const g = readStore().sandbox;
  return g?.tested && g.url ? { url: g.url, certPem: g.certPem || '' } : null;
}

export function sandboxAdminKey(): string {
  return readStore().sandbox?.adminKey || '';
}

export function sandboxToken(agentId: string): string {
  return readStore().sandbox?.tokens?.[agentId] || '';
}

/** Saves or (with '') removes one agent's sandbox token. */
export function setSandboxToken(agentId: string, token: string): void {
  const s = readStore();
  const g: SandboxGrant = { url: '', fingerprint: '', ...(s.sandbox || {}) };
  const tokens = { ...(g.tokens || {}) };
  if (token) tokens[agentId] = token;
  else delete tokens[agentId];
  s.sandbox = { ...g, tokens };
  writeStore(s);
}

export function sandboxEnabled(agentId: string): boolean {
  return Boolean(readStore().sandbox?.enabled?.[agentId]);
}

export function setSandboxEnabled(agentId: string, on: boolean): void {
  const s = readStore();
  const g: SandboxGrant = { url: '', fingerprint: '', ...(s.sandbox || {}) };
  s.sandbox = { ...g, enabled: { ...(g.enabled || {}), [agentId]: on } };
  writeStore(s);
}

export function sandboxAllowedKeys(agentId: string): string[] {
  return [...(readStore().sandbox?.allowedKeys?.[agentId] || [])];
}

export function setSandboxAllowedKeys(agentId: string, names: string[]): void {
  const s = readStore();
  const g: SandboxGrant = { url: '', fingerprint: '', ...(s.sandbox || {}) };
  const allowedKeys = { ...(g.allowedKeys || {}) };
  if (names.length) allowedKeys[agentId] = [...names];
  else delete allowedKeys[agentId];
  s.sandbox = { ...g, allowedKeys };
  writeStore(s);
}

export function revealConnectorField(id: string, field: string): string {
  const s = readStore();
  let v = '';
  if (id === 'zoho') {
    if (field === 'clientId') v = s.zoho?.clientId || '';
    else if (field === 'clientSecret') v = s.zoho?.clientSecret || '';
  }
  if (id === 'treg') {
    if (field === 'token') v = s.treg?.token || '';
    else if (field === 'org') v = s.treg?.org || '';
  }
  if (id === 'agentmail' && field === 'apiKey') v = s.agentmail?.apiKey || '';
  if (id === 'context' && field === 'apiKey') v = s.context?.apiKey || '';
  if (id === 'fal' && field === 'apiKey') v = s.fal?.apiKey || '';
  if (id === 'playwright') {
    if (field === 'token') v = s.playwright?.token || '';
    else if (field === 'executablePath') v = s.playwright?.executablePath || '';
    else if (field === 'sessionName') v = s.playwright?.sessionName || '';
  }
  if (id === 'sandbox') {
    if (field === 'url') v = s.sandbox?.url || '';
    else if (field === 'fingerprint') v = s.sandbox?.fingerprint || '';
    else if (field === 'adminKey') v = s.sandbox?.adminKey || '';
  }
  if (id === 'github') {
    if (field === 'token') v = githubAccess(s.github);
    else if (field === 'clientId') v = s.github?.clientId || '';
    else if (field === 'clientSecret') v = s.github?.clientSecret || '';
  }
  if (!v.trim() || /^[\s*•]+$/.test(v)) return '';
  return v;
}

function emptyZoho(): ZohoGrant {
  return {
    dc: 'eu',
    clientId: '',
    clientSecret: '',
    accessToken: '',
    refreshToken: '',
    expiresAt: 0,
    accountsUrl: '',
    mailUrl: '',
    mcpToken: '',
  };
}

export function saveConnectorField(
  id: string,
  field: string,
  value: string
): { ok: boolean; error?: string } {
  if (id === 'sandbox') return saveSandboxField(field, value);
  if (id === 'agentmail') {
    const s = readStore();
    if (field !== 'apiKey') return { ok: false, error: 'Unknown field' };
    const next = keepSecret(value, s.agentmail?.apiKey);
    if (!next) return { ok: false, error: 'Enter an AgentMail API key' };
    s.agentmail = { apiKey: next };
    writeStore(s);
    return { ok: true };
  }
  if (id === 'context') {
    const s = readStore();
    if (field !== 'apiKey') return { ok: false, error: 'Unknown field' };
    const next = keepSecret(value, s.context?.apiKey);
    if (!next) return { ok: false, error: 'Enter a Context.dev API key' };
    s.context = { apiKey: next };
    writeStore(s);
    return { ok: true };
  }
  if (id === 'fal') {
    const s = readStore();
    if (field !== 'apiKey') return { ok: false, error: 'Unknown field' };
    const next = keepSecret(String(value || '').replace(/^Key\s+/i, ''), s.fal?.apiKey);
    if (!next) return { ok: false, error: 'Enter a Fal.ai API key' };
    s.fal = { apiKey: next };
    writeStore(s);
    return { ok: true };
  }
  if (id === 'playwright') {
    const s = readStore();
    const p: PlaywrightGrant = {
      token: s.playwright?.token || '',
      executablePath: s.playwright?.executablePath || '',
      sessionName: s.playwright?.sessionName || 'TecAdRiseBot',
    };
    if (field === 'token') {
      const next = keepSecret(value, p.token);
      if (!next) return { ok: false, error: 'Enter a Playwright Extension token' };
      p.token = next;
    } else if (field === 'executablePath') {
      p.executablePath = String(value || '').trim();
    } else if (field === 'sessionName') {
      p.sessionName = String(value || '').trim() || 'TecAdRiseBot';
    } else {
      return { ok: false, error: 'Unknown field' };
    }
    s.playwright = p;
    writeStore(s);
    stopPlaywrightExtensionServer();
    return { ok: true };
  }
  if (id === 'github') {
    const s = readStore();
    const g: GithubGrant = { ...(s.github || {}) };
    if (field === 'clientId') {
      const next = keepSecret(value, g.clientId);
      if (!next) return { ok: false, error: 'Enter a GitHub Client ID' };
      g.clientId = next;
    } else if (field === 'clientSecret') {
      const next = keepSecret(value, g.clientSecret);
      if (!next) return { ok: false, error: 'Enter a GitHub Client secret' };
      g.clientSecret = next;
    } else if (field === 'token') {
      const next = keepSecret(value, githubAccess(g));
      if (!next) return { ok: false, error: 'Enter a GitHub token' };
      g.token = next;
    } else {
      return { ok: false, error: 'Unknown field' };
    }
    s.github = g;
    writeStore(s);
    return { ok: true };
  }
  if (id === 'treg') {
    const s = readStore();
    const t = { token: s.treg?.token || '', org: s.treg?.org || 'tecadrisebot' };
    if (field === 'org') {
      t.org = String(value || '').trim() || 'tecadrisebot';
    } else if (field === 'token') {
      const next = keepSecret(value, t.token);
      if (!next) return { ok: false, error: 'Enter a treg token' };
      t.token = next;
    } else {
      return { ok: false, error: 'Unknown field' };
    }
    s.treg = t;
    writeStore(s);
    return { ok: true };
  }
  if (id !== 'zoho') return { ok: false, error: 'Unknown connector' };
  const s = readStore();
  const z = s.zoho ? { ...s.zoho } : emptyZoho();
  if (field === 'dc') {
    z.dc = String(value || 'eu');
  } else if (field === 'clientId') {
    const next = keepSecret(value, z.clientId);
    if (!next) return { ok: false, error: 'Enter a Client ID' };
    z.clientId = next;
  } else if (field === 'clientSecret') {
    const next = keepSecret(value, z.clientSecret);
    if (!next) return { ok: false, error: 'Enter a Client secret' };
    z.clientSecret = next;
  } else {
    return { ok: false, error: 'Unknown field' };
  }
  s.zoho = z;
  writeStore(s);
  return { ok: true };
}

export function clearConnectorField(id: string, field: string): { ok: true } {
  const s = readStore();
  if (id === 'sandbox' && s.sandbox) {
    // Agent tokens survive a clear so registrations come back when the same server is set again.
    if (field === 'all') {
      s.sandbox = { url: '', fingerprint: '', tokens: s.sandbox.tokens, enabled: s.sandbox.enabled, allowedKeys: s.sandbox.allowedKeys };
    } else if (field === 'url' || field === 'fingerprint') {
      s.sandbox = { ...s.sandbox, [field]: '', certPem: '', tested: false };
    } else if (field === 'adminKey') {
      s.sandbox = { ...s.sandbox, adminKey: '' };
    }
    writeStore(s);
  }
  if (id === 'zoho' && s.zoho) {
    if (field === 'clientId') s.zoho.clientId = '';
    if (field === 'clientSecret') s.zoho.clientSecret = '';
    if (field === 'all') {
      s.zoho.clientId = '';
      s.zoho.clientSecret = '';
    }
    writeStore(s);
  }
  if (id === 'canva' && field === 'all') {
    delete s.canva;
    writeStore(s);
  }
  if (id === 'agentmail') {
    if (field === 'apiKey' || field === 'all') {
      s.agentmail = { apiKey: '' };
      writeStore(s);
    }
  }
  if (id === 'context') {
    if (field === 'apiKey' || field === 'all') {
      s.context = { apiKey: '' };
      writeStore(s);
    }
  }
  if (id === 'fal') {
    if (field === 'apiKey' || field === 'all') {
      s.fal = { apiKey: '' };
      writeStore(s);
    }
  }
  if (id === 'playwright') {
    const p: PlaywrightGrant = {
      token: s.playwright?.token || '',
      executablePath: s.playwright?.executablePath || '',
      sessionName: s.playwright?.sessionName || 'TecAdRiseBot',
    };
    if (field === 'token') {
      p.token = '';
      stopPlaywrightExtensionServer();
    }
    if (field === 'executablePath') {
      p.executablePath = '';
      stopPlaywrightExtensionServer();
    }
    if (field === 'sessionName') {
      p.sessionName = 'TecAdRiseBot';
      stopPlaywrightExtensionServer();
    }
    if (field === 'all') {
      p.token = '';
      p.executablePath = '';
      p.sessionName = 'TecAdRiseBot';
      stopPlaywrightExtensionServer();
    }
    s.playwright = p;
    writeStore(s);
  }
  if (id === 'elevenlabs' && field === 'all') {
    stopOAuthListen(ELEVENLABS_CALLBACK_PORT, 'Cancelled');
    delete s.elevenlabs;
    writeStore(s);
  }
  if (id === 'github') {
    const g: GithubGrant = { ...(s.github || {}) };
    if (field === 'token') {
      g.token = '';
      g.accessToken = '';
    }
    if (field === 'clientId') g.clientId = '';
    if (field === 'clientSecret') g.clientSecret = '';
    if (field === 'all') {
      g.token = '';
      g.accessToken = '';
      g.clientId = '';
      g.clientSecret = '';
    }
    s.github = g;
    writeStore(s);
  }
  if (id === 'treg') {
    if (!s.treg) s.treg = { token: '', org: 'tecadrisebot' };
    if (field === 'token') s.treg.token = '';
    if (field === 'org') s.treg.org = 'tecadrisebot';
    if (field === 'all') {
      s.treg.token = '';
      s.treg.org = 'tecadrisebot';
    }
    writeStore(s);
  }
  return { ok: true };
}

async function elevenlabsAccessToken(): Promise<string | null> {
  const s = readStore();
  let g = s.elevenlabs;
  if (!g?.accessToken && !g?.refreshToken) return null;
  if (g.accessToken && g.expiresAt > Date.now() + 60_000) return g.accessToken;
  if (!g.refreshToken) return g.accessToken || null;
  try {
    g = await refreshElevenlabs(g);
    writeStore({ ...readStore(), elevenlabs: g });
    return g.accessToken;
  } catch {
    console.warn('[TecAdRiseBot] ElevenLabs token refresh failed');
    return g.accessToken || null;
  }
}

async function canvaAccessToken(): Promise<string | null> {
  const s = readStore();
  let g = s.canva;
  if (!g?.refreshToken) return null;
  if (g.accessToken && g.expiresAt > Date.now() + 60_000) return g.accessToken;
  try {
    g = await refreshGrant(g);
    writeStore({ ...readStore(), canva: g });
    return g.accessToken;
  } catch {
    console.warn('[TecAdRiseBot] Canva token refresh failed');
    return g.accessToken || null;
  }
}

let zohoMailMcpFn: () => McpServers = () => ({});

export function setZohoMailMcp(fn: () => McpServers): void {
  zohoMailMcpFn = fn;
}

/** Global HTTP MCP from Connectors. Tokens stay here, not in MCP JSON.
 * Never add npx/stdio connectors. BYOK cannot attach those; ship HTTP like Zoho, AgentMail, GitHub. */
export async function connectorMcpServers(agentWorkspaceDir?: string): Promise<McpServers> {
  const out: McpServers = {};
  const token = await canvaAccessToken();
  if (token) {
    out.canva = {
      type: 'http',
      url: CANVA_MCP_URL,
      headers: { Authorization: `Bearer ${token}` },
    };
  }
  Object.assign(out, zohoMailMcpFn());
  const ghTok = githubAccess(readStore().github);
  if (ghTok) {
    out.github = {
      type: 'http',
      url: `${getBaseUrl()}/mcp/github/${githubMcpToken()}`,
    };
  }
  if (falKey()) {
    out.fal = {
      type: 'http',
      url: `${getBaseUrl()}/mcp/fal/${falMcpToken()}`,
    };
  }
  const ctx = readStore().context;
  if (ctx?.apiKey) {
    out.context = {
      type: 'http',
      url: CONTEXT_MCP_URL,
      headers: { Authorization: `Bearer ${ctx.apiKey}` },
    };
  }
  const elTok = await elevenlabsAccessToken();
  if (elTok) {
    out.elevenlabs = {
      type: 'http',
      url: ELEVENLABS_MCP_URL,
      headers: { Authorization: `Bearer ${elTok}` },
    };
  }
  const mail = readStore().agentmail;
  if (mail?.apiKey) {
    out.agentmail = {
      type: 'http',
      url: AGENTMAIL_MCP_URL,
      headers: { 'x-api-key': mail.apiKey },
    };
  }
  const treg = readStore().treg;
  if (treg?.token) {
    out.treg = {
      type: 'http',
      url: TREG_MCP_URL,
      headers: {
        Authorization: `Bearer ${treg.token}`,
        'X-Treg-Token': treg.token,
        'X-Treg-Org': treg.org || 'tecadrisebot',
      },
    };
  }
  const pw = readStore().playwright;
  if (pw?.token) {
    try {
      const { url, port } = await ensurePlaywrightExtensionServer({
        token: pw.token,
        executablePath: pw.executablePath,
        sessionName: pw.sessionName,
        workingDir: db.ensureWorkspacesDir(),
      });
      out.playwright = {
        type: 'http',
        url: agentWorkspaceDir ? await workspaceMcpUrl(port, agentWorkspaceDir) : url,
      };
    } catch (e) {
      console.warn(
        '[TecAdRiseBot] Playwright Extension MCP failed to start:',
        e instanceof Error ? e.message : String(e)
      );
    }
  }
  return out;
}
