import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import * as db from './db';
import * as secrets from './secrets';
import { listModels as sdkListModels, runAgentTurn, isAgentBusy, cancelAgentRun, dropAgentHandle, broadcastUi } from './agentRunner';
import { unpackAssistantBody } from '../src/lib/assistantBody';
import { formatModelLabel, cheapDefaultConfig, shouldRecreateSdkAgent } from '../src/lib/modelOptions';
import { resolveAgentTargetFromList, type ResolvedAgentTarget } from '../src/lib/agentTarget';
import { trackRoutineRun } from '../src/lib/schedule';
import { ownerSettingsForRunner, startFromRoutine } from './workflows/service';
import { workflowRunsDir } from './workflows/traceFiles';
import {
  listConnectors,
  sandboxAdminKey,
  sandboxAllowedKeys,
  sandboxEnabled,
  sandboxServer,
  sandboxToken,
  setSandboxAllowedKeys,
  setSandboxEnabled,
  setSandboxToken,
} from './connectors';
import { sandboxAgents } from './sandboxAgent';
import { callSandboxTool } from './sandboxMcp';
import { clearSandboxKeyPushed } from './sandboxProxy';

export const DEFAULT_API_PORT = 8787;
export const APP_NAME = 'TecAdRiseBot';

let listenPort = DEFAULT_API_PORT;
let getMainWindow: (() => BrowserWindow | null) | null = null;

export function configureControlPlane(opts: {
  getWindow: () => BrowserWindow | null;
  port?: number;
}): void {
  getMainWindow = opts.getWindow;
  if (opts.port != null) listenPort = opts.port;
}

export function getApiPort(): number {
  return listenPort;
}

export function setApiPort(port: number): void {
  listenPort = port;
}

export function getBaseUrl(): string {
  return `http://127.0.0.1:${listenPort}`;
}

function win(): BrowserWindow | null {
  return getMainWindow?.() ?? null;
}

export type CatalogRoute = {
  method: string;
  path: string;
  summary: string;
  body?: string;
};

export function getCatalog() {
  const base = getBaseUrl();
  const routes: CatalogRoute[] = [
    { method: 'GET', path: '/api', summary: 'This catalog + how to use the control plane' },
    { method: 'GET', path: '/api/health', summary: 'Liveness check' },
    { method: 'GET', path: '/api/agents', summary: 'List all agents' },
    {
      method: 'POST',
      path: '/api/agents',
      summary: 'Create agent',
      body: '{ name, model?, instructions?, config?, enabled? }',
    },
    { method: 'GET', path: '/api/agents/:id', summary: 'Get one agent' },
    {
      method: 'PATCH',
      path: '/api/agents/:id',
      summary: 'Update agent (name, model, instructions, config, enabled)',
      body: 'partial agent fields',
    },
    { method: 'DELETE', path: '/api/agents/:id', summary: 'Delete agent + messages + routines' },
    {
      method: 'GET',
      path: '/api/agents/:id/messages?limit=100&before=',
      summary: 'Read chat history (all roles)',
    },
    {
      method: 'POST',
      path: '/api/agents/:id/messages',
      summary: 'Send chat, await turn, return user+assistant messages',
      body: '{ text }',
    },
    { method: 'GET', path: '/api/agents/:id/status', summary: 'busy | idle run status' },
    { method: 'POST', path: '/api/agents/:id/stop', summary: 'Cancel the in-flight turn' },
    { method: 'GET', path: '/api/agents/:id/snapshot', summary: 'Self-awareness blob for prompts' },
    {
      method: 'POST',
      path: '/api/agents/:id/interbot',
      summary: 'Send inter-bot message from this agent to another',
      body: '{ toAgentId, text }',
    },
    { method: 'GET', path: '/api/routines', summary: 'List routines' },
    {
      method: 'POST',
      path: '/api/routines',
      summary: 'Create routine',
      body: '{ agentId, name, cron, prompt, enabled?, forceTodos?, workflowId? }',
    },
    { method: 'PATCH', path: '/api/routines/:id', summary: 'Update routine', body: 'partial' },
    { method: 'DELETE', path: '/api/routines/:id', summary: 'Delete routine' },
    { method: 'POST', path: '/api/routines/:id/run', summary: 'Run routine now' },
    {
      method: 'GET',
      path: '/api/settings',
      summary: 'Public settings (never includes raw API key)',
    },
    {
      method: 'PATCH',
      path: '/api/settings',
      summary: 'Set non-secret settings',
      body: '{ accountName?, selectedModel?, apiPort? }',
    },
    {
      method: 'POST',
      path: '/api/settings/api-key',
      summary: 'Set Cursor API key (local-only; treat as secret)',
      body: '{ apiKey }',
    },
    {
      method: 'GET',
      path: '/api/secrets',
      summary: 'List API Key names from secrets.bin (no values, no Cursor key)',
    },
    {
      method: 'GET',
      path: '/api/secrets/:name',
      summary: 'Always 403. Secret values stay in the host (${env:NAME} in MCP JSON)',
    },
    { method: 'GET', path: '/api/models', summary: 'List available models' },
    {
      method: 'GET',
      path: '/api/awareness',
      summary: 'JSON holdings for humans/debug (not a prompt). Names only; no secret values',
    },
  ];

  return {
    app: APP_NAME,
    version: app.getVersion(),
    baseUrl: base,
    bind: '127.0.0.1',
    port: listenPort,
    auth: 'none (localhost only — do not expose this port)',
    features: [
      'multi-agent-chat',
      'cursor-sdk',
      'routines',
      'workflows',
      'interbot',
      'http-control-plane',
      'self-reconfigure',
      'secrets-bin',
      'connectors',
      'mcp',
      'skills',
      'shared-memory',
      'soul',
    ],
    howToUse: {
      listAgents: `curl -s ${base}/api/agents`,
      readHistory: `curl -s "${base}/api/agents/<id>/messages?limit=50"`,
      sendMessage: `curl -s -X POST ${base}/api/agents/<id>/messages -H "Content-Type: application/json" -d '{"text":"Hello"}'`,
      patchInstructions: `curl -s -X PATCH ${base}/api/agents/<id> -H "Content-Type: application/json" -d '{"instructions":"You are..."}'`,
      catalog: `curl -s ${base}/api`,
      awareness: `curl -s ${base}/api/awareness`,
      listSecrets: `curl -s ${base}/api/secrets`,
    },
    routes,
  };
}

export function listAgents() {
  return db.listAgents();
}

export function getAgent(id: string) {
  return db.getAgent(id);
}

export function createAgent(input: {
  name: string;
  model?: string;
  instructions?: string | null;
  config?: Record<string, unknown> | null;
  enabled?: number;
}) {
  const meta = secrets.readMeta();
  return db.createAgent({
    id: uuid(),
    name: (input.name || 'New Agent').trim() || 'New Agent',
    model: input.model ?? meta.selectedModel ?? 'composer-2.5',
    instructions: input.instructions ?? null,
    config: input.config ?? cheapDefaultConfig(),
    enabled: input.enabled ?? 1,
  });
}

export function updateAgent(
  id: string,
  patch: Partial<{
    name: string;
    color: string;
    model: string;
    instructions: string | null;
    config: Record<string, unknown> | null;
    enabled: number;
    cursorAgentId: string | null;
    lastSnippet: string | null;
  }>
) {
  const prev = db.getAgent(id);
  const next = db.updateAgent(id, patch);
  if (prev && shouldRecreateSdkAgent(prev, patch)) dropAgentHandle(id);
  if (prev && patch.cursorAgentId === null && prev.cursorAgentId) dropAgentHandle(id);
  return next;
}

export async function deleteAgent(id: string) {
  await cancelAgentRun(id);
  if (sandboxToken(id)) {
    const sbx = sandboxAgents({
      server: sandboxServer,
      adminKey: sandboxAdminKey,
      getToken: sandboxToken,
      setToken: setSandboxToken,
      getEnabled: sandboxEnabled,
      setEnabled: setSandboxEnabled,
      secretNames: secrets.agentSecretNames,
      secretValues: secrets.getEnvMap,
      getAllowed: sandboxAllowedKeys,
      setAllowed: setSandboxAllowedKeys,
      call: callSandboxTool,
    });
    try {
      await sbx.unregister(id);
    } catch {
      /* best-effort if server is unreachable */
    }
    setSandboxToken(id, '');
    setSandboxEnabled(id, false);
    setSandboxAllowedKeys(id, []);
    clearSandboxKeyPushed(id);
    broadcastUi('sandbox:changed', { agentId: id, active: false }, getMainWindow?.());
  }
  db.deleteAgent(id);
  return { ok: true };
}

export function listMessages(agentId: string, opts?: { limit?: number; before?: number }) {
  return db.listMessages(agentId, opts);
}

export function getMessage(id: string) {
  return db.getMessage(id);
}

export function resolveAgentTarget(raw: string): ResolvedAgentTarget<db.AgentRow> {
  return resolveAgentTargetFromList(raw, db.listAgents());
}

export async function sendChat(
  agentId: string,
  text: string,
  opts?: { source?: 'user' | 'routine' | 'interbot' | 'http'; ownerOfRunnerId?: string }
) {
  if (isAgentBusy(agentId)) {
    throw new Error('Agent is busy');
  }
  const source = opts?.source === 'http' || !opts?.source ? 'user' : opts.source;
  const modelOverride = opts?.ownerOfRunnerId ? ownerSettingsForRunner(opts.ownerOfRunnerId) : undefined;
  const ids = await runAgentTurn({
    agentId,
    userText: text,
    win: win(),
    source,
    ...(opts?.ownerOfRunnerId
      ? { extras: { ...(modelOverride ? { modelOverride } : {}), meta: { role: 'owner' } } }
      : {}),
  });
  const user = db.getMessage(ids.userMessageId);
  const assistant = db.getMessage(ids.assistantMessageId);
  return { ...ids, user, assistant };
}

export async function sendChatToTarget(
  target: string,
  text: string,
  opts?: { source?: 'user' | 'routine' | 'interbot' | 'http' }
) {
  const resolved = resolveAgentTarget(target);
  const body =
    resolved.role === 'owner' && resolved.targetAgent.id !== resolved.agent.id
      ? `[Message from the chat of runner agent ${resolved.agent.name}]\n\n${text}`
      : text;
  const sent = await sendChat(resolved.targetAgent.id, body, {
    source: opts?.source,
    ...(resolved.ownerOfRunnerId ? { ownerOfRunnerId: resolved.ownerOfRunnerId } : {}),
  });
  return {
    ...sent,
    agentId: resolved.targetAgent.id,
    addressedAgentId: resolved.agent.id,
    addressedAgentName: resolved.agent.name,
    role: resolved.role,
    target: resolved.label,
  };
}

export function getRunStatus(agentId: string) {
  return {
    agentId,
    busy: isAgentBusy(agentId),
    status: isAgentBusy(agentId) ? ('busy' as const) : ('idle' as const),
  };
}

export async function stopAgent(agentId: string) {
  if (!db.getAgent(agentId)) throw new Error('Agent not found');
  await cancelAgentRun(agentId);
  return getRunStatus(agentId);
}

export function listRoutines(agentId?: string) {
  return db.listRoutines(agentId);
}

export function createRoutine(input: {
  agentId: string;
  name: string;
  cron: string;
  prompt: string;
  enabled?: number;
  forceTodos?: number;
  workflowId?: string;
}) {
  if (!db.getAgent(input.agentId)) throw new Error('Agent not found');
  return db.createRoutine({
    id: uuid(),
    agentId: input.agentId,
    name: input.name,
    cron: input.cron,
    prompt: input.prompt,
    enabled: input.enabled,
    forceTodos: input.forceTodos,
    workflowId: input.workflowId,
  });
}

export function updateRoutine(
  id: string,
  patch: Partial<{ name: string; cron: string; prompt: string; enabled: number; forceTodos: number; workflowId: string | null }>
) {
  return db.updateRoutine(id, patch);
}

export function deleteRoutine(id: string) {
  db.deleteRoutine(id);
  return { ok: true };
}

export async function runRoutineNow(id: string) {
  const r = db.getRoutine(id);
  if (!r) throw new Error('Routine not found');
  db.updateRoutine(id, { lastRunAt: Date.now() });
  if (r.workflowId) return startFromRoutine(r);
  return trackRoutineRun(
    r.id,
    () => sendChat(r.agentId, db.formatRoutineUserText(r), { source: 'routine' }),
    db.touchLoopRoutine
  );
}

export async function sendInterbot(fromId: string, toTarget: string, text: string) {
  const from = db.getAgent(fromId);
  if (!from) throw new Error('Agent not found');
  const resolved = resolveAgentTarget(toTarget);
  if (resolved.targetAgent.id === fromId && resolved.role !== 'owner') {
    throw new Error('An agent cannot message its own runner');
  }
  const envelope = [
    `Message from agent "${from.name}"${resolved.role === 'owner' ? ` (addressed to ${resolved.label})` : ''}. Answer them in this turn.`,
    'The host returns your assistant reply to that agent. Do not message them back.',
    '',
    text,
  ].join('\n');
  const out = db.addMessage({
    id: uuid(),
    agentId: fromId,
    role: 'interbot',
    content: `← ${resolved.label}: ${text}`,
    meta: JSON.stringify({ toAgentId: resolved.targetAgent.id, toRole: resolved.role, direction: 'out' }),
  });
  broadcastUi('chat:message', { agentId: fromId, message: out }, win());
  const sent = await sendChat(resolved.targetAgent.id, envelope, {
    source: 'interbot',
    ...(resolved.ownerOfRunnerId ? { ownerOfRunnerId: resolved.ownerOfRunnerId } : {}),
  });
  const reply = unpackAssistantBody(String(sent.assistant?.content || '')).answer.trim();
  const back = db.addMessage({
    id: uuid(),
    agentId: fromId,
    role: 'interbot',
    content: `→ ${resolved.label}: ${reply || '(empty)'}`,
    meta: JSON.stringify({ toAgentId: resolved.targetAgent.id, toRole: resolved.role, direction: 'in' }),
  });
  if (!isAgentBusy(fromId)) db.markAgentIncoming(fromId);
  broadcastUi('chat:message', { agentId: fromId, message: back }, win());
  return {
    ...sent,
    ok: true as const,
    to: resolved.label,
    toAgentId: resolved.targetAgent.id,
    role: resolved.role,
    reply,
  };
}

// ------------------------------------------------ Path-safe Memory & Skills

function isInsideRoot(rootReal: string, candidate: string): boolean {
  const rel = path.relative(rootReal, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveUnderRoot(rootDir: string, rel: string, forWrite = false): string | null {
  const clean = String(rel || '').replace(/\\/g, '/').trim();
  if (path.isAbsolute(clean) || /^[a-zA-Z]:/.test(clean) || clean.startsWith('//')) return null;
  const rootReal = fs.realpathSync(rootDir);
  const abs = path.resolve(rootReal, clean || '.');
  if (!isInsideRoot(rootReal, abs)) return null;
  if (fs.existsSync(abs)) {
    try {
      const real = fs.realpathSync(abs);
      if (!isInsideRoot(rootReal, real)) return null;
    } catch {
      return null;
    }
  } else if (forWrite) {
    let cur = path.dirname(abs);
    while (cur && !fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    try {
      if (!isInsideRoot(rootReal, fs.realpathSync(cur))) return null;
    } catch {
      return null;
    }
  }
  return abs;
}

export type MemoryScope = 'shared' | 'local';
export type MemoryTarget = { scope?: MemoryScope; agentId?: string };

function resolveMemoryRoot(target?: MemoryTarget): { root: string; scope: MemoryScope; label: string } {
  const scope: MemoryScope = target?.scope === 'local' ? 'local' : 'shared';
  if (scope === 'local') {
    const agentId = String(target?.agentId || '').trim();
    if (!agentId) throw new Error('agentId is required for local memory scope');
    if (!db.getAgent(agentId)) throw new Error(`Agent not found: ${agentId}`);
    const root = path.join(db.agentWorkspacePath(agentId), 'memory');
    fs.mkdirSync(root, { recursive: true });
    return { root, scope: 'local', label: 'local agent memory/' };
  }
  return { root: db.ensureMemoryDir(), scope: 'shared', label: 'shared Memory directory' };
}

export function listMemory(
  relDir = '',
  target?: MemoryTarget
): { scope: MemoryScope; path: string; entries: Array<{ name: string; type: 'dir' | 'file'; size?: number }> } {
  const { root, scope, label } = resolveMemoryRoot(target);
  const abs = resolveUnderRoot(root, relDir);
  if (!abs) throw new Error(`Path must stay inside ${label}`);
  if (!fs.existsSync(abs)) throw new Error(`Not found: ${relDir || '.'}`);
  const st = fs.statSync(abs);
  if (!st.isDirectory()) throw new Error(`Not a directory: ${relDir || '.'}`);
  const entries = fs
    .readdirSync(abs)
    .slice(0, 200)
    .map((name) => {
      try {
        const s = fs.statSync(path.join(abs, name));
        return s.isDirectory()
          ? { name, type: 'dir' as const }
          : { name, type: 'file' as const, size: s.size };
      } catch {
        return { name, type: 'file' as const };
      }
    });
  return { scope, path: relDir || '.', entries };
}

export function readMemory(
  relPath: string,
  target?: MemoryTarget
): { scope: MemoryScope; path: string; content: string; truncated: boolean } {
  const { root, scope, label } = resolveMemoryRoot(target);
  const abs = resolveUnderRoot(root, relPath);
  if (!abs) throw new Error(`Path must stay inside ${label}`);
  if (!fs.existsSync(abs)) throw new Error(`Not found: ${relPath}`);
  if (fs.statSync(abs).isDirectory()) throw new Error(`Is a directory: ${relPath}`);
  const raw = fs.readFileSync(abs, 'utf8');
  return { scope, path: relPath, content: raw.slice(0, 64_000), truncated: raw.length > 64_000 };
}

export function writeMemory(
  relPath: string,
  content: string,
  target?: MemoryTarget
): { ok: true; scope: MemoryScope; path: string; bytes: number } {
  const { root, scope, label } = resolveMemoryRoot(target);
  const abs = resolveUnderRoot(root, relPath, true);
  if (!abs) throw new Error(`Path must stay inside ${label}`);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) throw new Error(`Is a directory: ${relPath}`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return { ok: true, scope, path: relPath, bytes: Buffer.byteLength(content, 'utf8') };
}

export function searchMemory(
  query: string,
  limit = 30,
  target?: MemoryTarget
): { scope: MemoryScope; query: string; matches: Array<{ path: string; line: number; text: string }> } {
  const q = String(query || '').trim();
  if (!q) throw new Error('query is required');
  const { root, scope } = resolveMemoryRoot(target);
  const needle = q.toLowerCase();
  const maxHits = Math.min(Math.max(1, Number(limit) || 30), 100);
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const walk = (dir: string, relBase: string) => {
    if (matches.length >= maxHits) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (matches.length >= maxHits) return;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.size > 512_000) continue;
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length && matches.length < maxHits; i++) {
            if (lines[i].toLowerCase().includes(needle)) {
              matches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 240) });
            }
          }
        } catch {
          /* skip unreadable */
        }
      }
    }
  };
  walk(root, '');
  return { scope, query: q, matches };
}

export function listSkills(): { skills: Array<{ name: string; description: string; files: string[] }> } {
  const root = db.ensureSkillsDir();
  const out: Array<{ name: string; description: string; files: string[] }> = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const files = fs.readdirSync(dir).slice(0, 50);
    let description = '';
    const skillMd = path.join(dir, 'SKILL.md');
    if (fs.existsSync(skillMd)) {
      try {
        const raw = fs.readFileSync(skillMd, 'utf8').slice(0, 2000);
        const m = /^description:\s*(.+)$/m.exec(raw);
        if (m) description = m[1].trim();
      } catch {
        /* ignore */
      }
    }
    out.push({ name: entry.name, description, files });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { skills: out };
}

export function readSkill(name: string, file = 'SKILL.md'): { name: string; file: string; content: string; truncated: boolean } {
  const cleanName = String(name || '').trim();
  if (!cleanName || /[\\/]/.test(cleanName) || cleanName === '.' || cleanName === '..') {
    throw new Error('Invalid skill name');
  }
  const rel = `${cleanName}/${String(file || 'SKILL.md').trim() || 'SKILL.md'}`;
  const root = db.ensureSkillsDir();
  const abs = resolveUnderRoot(root, rel);
  if (!abs || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    throw new Error(`Skill file not found: ${rel}`);
  }
  const raw = fs.readFileSync(abs, 'utf8');
  return { name: cleanName, file: String(file || 'SKILL.md'), content: raw.slice(0, 64_000), truncated: raw.length > 64_000 };
}

export function getPublicSettings() {
  const meta = secrets.readMeta();
  const storedPort = db.getSetting('api_port');
  return {
    hasApiKey: secrets.hasApiKey(),
    selectedModel: meta.selectedModel ?? 'composer-2.5',
    accountName: meta.accountName ?? 'Local user',
    userDataPath: app.getPath('userData'),
    memoryPath: db.ensureMemoryDir(),
    skillsPath: db.ensureSkillsDir(),
    workflowRunsPath: workflowRunsDir(),
    version: app.getVersion(),
    platform: process.platform,
    apiPort: listenPort,
    apiBaseUrl: getBaseUrl(),
    storedApiPort: storedPort ? Number(storedPort) : null,
  };
}

export function setAccountName(name: string) {
  secrets.writeMeta({ accountName: name.trim() || 'Local user' });
  return getPublicSettings();
}

export function setDefaultModel(model: string, applyToAllAgents = true) {
  secrets.writeMeta({ selectedModel: model });
  if (applyToAllAgents) {
    for (const a of db.listAgents()) {
      db.updateAgent(a.id, { model });
    }
  }
  return getPublicSettings();
}

export function setApiKey(apiKey: string) {
  return secrets.saveApiKey(apiKey.trim());
}

export function clearApiKey() {
  secrets.clearApiKey();
  return { ok: true };
}

export function patchPublicSettings(body: {
  accountName?: string;
  selectedModel?: string;
  apiPort?: number;
  applyModelToAllAgents?: boolean;
}) {
  if (typeof body.accountName === 'string') {
    secrets.writeMeta({ accountName: body.accountName.trim() || 'Local user' });
  }
  if (typeof body.selectedModel === 'string' && body.selectedModel.trim()) {
    setDefaultModel(body.selectedModel.trim(), body.applyModelToAllAgents !== false);
  }
  if (typeof body.apiPort === 'number' && body.apiPort > 0 && body.apiPort < 65536) {
    db.setSetting('api_port', String(body.apiPort));
    // Port change requires restart of HTTP server; caller may restart
  }
  return getPublicSettings();
}

export async function listModels() {
  return sdkListModels();
}

export function listSecrets() {
  return { store: 'secrets.bin' as const, names: secrets.agentSecretNames() };
}

export function getSecret(name: string) {
  return secrets.revealAgentSecret(name);
}

function mcpConfigNames(raw: unknown): string[] {
  if (!raw) return [];
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  const o = v as Record<string, unknown>;
  const servers =
    o.mcpServers && typeof o.mcpServers === 'object' && !Array.isArray(o.mcpServers)
      ? (o.mcpServers as Record<string, unknown>)
      : o;
  return Object.keys(servers).filter((k) => k && k !== 'mcpServers').sort();
}

/** JSON holdings for humans and scripts. Not a system prompt. Never includes secret values. */
export function holdingsForAgent(agentId: string) {
  const agent = db.getAgent(agentId);
  const settings = getPublicSettings();
  return {
    app: APP_NAME,
    version: settings.version,
    agent: agent
      ? {
          id: agent.id,
          name: agent.name,
          model: formatModelLabel(agent.model, agent.config),
          workspace: db.agentWorkspacePath(agentId),
        }
      : null,
    secrets: {
      store: 'secrets.bin',
      names: secrets.agentSecretNames(),
      values: 'host-only',
    },
    connectors: listConnectors().map((c) => ({ id: c.id, name: c.name, connected: c.connected })),
    mcpCatalog: {
      global: mcpConfigNames(db.getSetting('mcp_servers_json') || '{}'),
      agent: mcpConfigNames(agent?.config?.mcpServers),
    },
    attach:
      'Every turn binds connected apps, the MCP catalog, this agent’s JSON, and tecadrise-host. The model chooses whether to call a tool.',
    memoryDir: db.ensureMemoryDir(),
    skillsDir: db.ensureSkillsDir(),
  };
}

export type AgentSnapshot = {
  self: {
    id: string;
    name: string;
    model: string;
    instructions: string | null;
    config: Record<string, unknown> | null;
    enabled: number;
    lastSnippet: string | null;
    busy: boolean;
  };
  host: {
    app: string;
    version: string;
    features: string[];
    controlPlaneBaseUrl: string;
    platform: string;
    accountName: string;
  };
  peers: Array<{
    id: string;
    name: string;
    model: string;
    lastSnippet: string | null;
    enabled: number;
  }>;
  routines: Array<{
    id: string;
    name: string;
    cron: string;
    prompt: string;
    enabled: number;
    forceTodos?: number;
    lastRunAt: number | null;
  }>;
  curlExamples: Record<string, string>;
  secrets: { store: string; names: string[] };
  connectors: Array<{ id: string; name: string; connected: boolean }>;
  mcp: { global: string[]; agent: string[] };
};

export function snapshotForAgent(agentId: string): AgentSnapshot {
  const self = db.getAgent(agentId);
  if (!self) throw new Error('Agent not found');
  const base = getBaseUrl();
  const settings = getPublicSettings();
  const catalog = getCatalog();
  return {
    self: {
      id: self.id,
      name: self.name,
      model: self.model,
      instructions: self.instructions,
      config: self.config,
      enabled: self.enabled,
      lastSnippet: self.lastSnippet,
      busy: isAgentBusy(agentId),
    },
    host: {
      app: APP_NAME,
      version: settings.version,
      features: catalog.features,
      controlPlaneBaseUrl: base,
      platform: settings.platform,
      accountName: settings.accountName,
    },
    peers: db
      .listAgents()
      .filter((a) => a.id !== agentId)
      .map((a) => ({
        id: a.id,
        name: a.name,
        model: a.model,
        lastSnippet: a.lastSnippet,
        enabled: a.enabled,
        status: isAgentBusy(a.id) ? ('busy' as const) : ('idle' as const),
      })),
    routines: db.listRoutines(agentId).map((r) => ({
      id: r.id,
      name: r.name,
      cron: r.cron,
      prompt: r.prompt,
      enabled: r.enabled,
      forceTodos: r.forceTodos,
      lastRunAt: r.lastRunAt,
    })),
    curlExamples: {
      whoAmI: `curl -s ${base}/api/agents/${agentId}`,
      patchSelf: `curl -s -X PATCH ${base}/api/agents/${agentId} -H "Content-Type: application/json" -d '{"instructions":"...","model":"...","name":"..."}'`,
      readHistory: `curl -s "${base}/api/agents/${agentId}/messages?limit=50"`,
      listPeers: `curl -s ${base}/api/agents`,
      messagePeer: `curl -s -X POST ${base}/api/agents/${agentId}/interbot -H "Content-Type: application/json" -d '{"toAgentId":"<peerId>","text":"..."}'`,
      catalog: `curl -s ${base}/api`,
      awareness: `curl -s ${base}/api/awareness?agentId=${agentId}`,
      listSecrets: `curl -s ${base}/api/secrets`,
    },
    secrets: {
      store: 'secrets.bin',
      names: secrets.agentSecretNames(),
    },
    connectors: listConnectors().map((c) => ({ id: c.id, name: c.name, connected: c.connected })),
    mcp: {
      global: mcpConfigNames(db.getSetting('mcp_servers_json') || '{}'),
      agent: mcpConfigNames(self.config?.mcpServers),
    },
  };
}

export function formatRuntimeContext(agentId: string): string {
  const snap = snapshotForAgent(agentId);
  return [
    '[This turn]',
    `You are ${snap.self.name} inside TecAdRiseBot (id ${snap.self.id}).`,
    `Workspace (write files only here): ${db.agentWorkspacePath(agentId)}`,
    'Do not write into the TecAdRiseBot app/repo folder.',
    `Model: ${formatModelLabel(snap.self.model, snap.self.config)}`,
    '[/This turn]',
  ].join('\n');
}

export function controlPlaneMarkdown(): string {
  const cat = getCatalog();
  const lines = [
    `# ${APP_NAME} Control Plane`,
    '',
    `Base URL: \`${cat.baseUrl}\``,
    `Bind: \`${cat.bind}:${cat.port}\` (local only, no auth)`,
    '',
    '## How to use',
    '',
    '```bash',
    cat.howToUse.listAgents,
    cat.howToUse.readHistory,
    cat.howToUse.sendMessage,
    cat.howToUse.patchInstructions,
    '```',
    '',
    '## Routes',
    '',
    '| Method | Path | Summary |',
    '| --- | --- | --- |',
    ...cat.routes.map((r) => `| ${r.method} | \`${r.path}\` | ${r.summary} |`),
    '',
    'Never return or log the raw Cursor API key. Use `POST /api/settings/api-key` only when intentionally setting it.',
    '',
  ];
  return lines.join('\n');
}
