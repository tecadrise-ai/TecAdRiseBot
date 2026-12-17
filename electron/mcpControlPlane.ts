/**
 * Unified Control Plane MCP server (POST /mcp) and generic tool HTTP bridge (POST /api/tools/:name).
 *
 * One Streamable HTTP MCP endpoint serves three capability-scoped Bearer tokens:
 *  - admin (`tcr_<hex>` stored in secrets.bin): external agents (Cursor IDE, Claude Code, scripts)
 *  - agent (`tcr_agent_<agentId>.<hex>` ephemeral): internal agent turns (chat, routines, sandbox)
 *  - run   (`tcr_run_<runId>.<run.token>` ephemeral): workflow runner step turns
 */
import { BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { v4 as uuid } from 'uuid';
import * as db from './db.ts';
import * as secrets from './secrets.ts';
import * as cp from './controlPlane.ts';
import { listConnectors } from './connectors.ts';
import { isSandboxActive } from './sandboxProxy.ts';
import { getOwnerTools, getRunnerTools, getRunRecord } from './workflows/service.ts';
import {
  handleMcpMessage,
  S,
  STR,
  type JsonRpcMessage,
  type JsonRpcReply,
  type McpTool,
} from '../src/lib/workflow/mcpProtocol.ts';
import type { McpServers } from '../src/lib/mcpConfig.ts';
import { parseAgentTarget } from '../src/lib/agentTarget.ts';

export const CONTROL_PLANE_MCP_NAME = 'tecadrise';

export type AuthIdentity =
  | { scope: 'external' }
  | { scope: 'owner'; agentId: string }
  | { scope: 'runner'; agentId: string }
  | { scope: 'run'; runId: string; runnerAgentId: string };

type ControlPlaneBridge = {
  getBaseUrl: () => string;
  isAgentBusy: (id: string) => boolean;
  onAgentUpdated?: (id: string) => void;
};

let bridge: ControlPlaneBridge = {
  getBaseUrl: () => cp.getBaseUrl(),
  isAgentBusy: () => false,
};

const runnerTokens = new Map<string, string>();
const ownerTokens = new Map<string, string>();

export function configureMcpControlPlane(opts: ControlPlaneBridge): void {
  bridge = opts;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function agentBearerToken(agentId: string, role: 'runner' | 'owner' = 'runner'): string {
  const map = role === 'owner' ? ownerTokens : runnerTokens;
  let tok = map.get(agentId);
  if (!tok) {
    tok = crypto.randomBytes(18).toString('hex');
    map.set(agentId, tok);
  }
  return `tcr_${role}_${agentId}.${tok}`;
}

export function runBearerToken(run: { id: string; token: string }): string {
  return `tcr_run_${run.id}.${run.token}`;
}

export function agentMcpExtras(agentId: string, role: 'runner' | 'owner' = 'runner'): { extraMcp: McpServers } {
  return {
    extraMcp: {
      [CONTROL_PLANE_MCP_NAME]: {
        type: 'http',
        url: `${bridge.getBaseUrl()}/mcp`,
        headers: { Authorization: `Bearer ${agentBearerToken(agentId, role)}` },
      },
    },
  };
}

export function runMcpExtras(run: { id: string; token: string }): { extraMcp: McpServers } {
  return {
    extraMcp: {
      [CONTROL_PLANE_MCP_NAME]: {
        type: 'http',
        url: `${bridge.getBaseUrl()}/mcp`,
        headers: { Authorization: `Bearer ${runBearerToken(run)}` },
      },
    },
  };
}

function extractBearer(authHeader: string | string[] | undefined): string {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw) return '';
  const m = /^Bearer\s+(.+)$/i.exec(String(raw).trim());
  return m ? m[1].trim() : '';
}

export function resolveBearerToken(authHeader: string | string[] | undefined): AuthIdentity | null {
  const token = extractBearer(authHeader);
  if (!token) return null;

  for (const role of ['runner', 'owner'] as const) {
    const prefix = `tcr_${role}_`;
    if (token.startsWith(prefix)) {
      const rest = token.slice(prefix.length);
      const dot = rest.lastIndexOf('.');
      if (dot <= 0) return null;
      const agentId = rest.slice(0, dot);
      const secret = rest.slice(dot + 1);
      const expected = (role === 'owner' ? ownerTokens : runnerTokens).get(agentId);
      if (!expected || !secret || !safeEqual(expected, secret)) return null;
      if (!db.getAgent(agentId)) return null;
      return { scope: role, agentId };
    }
  }

  if (token.startsWith('tcr_run_')) {
    const rest = token.slice('tcr_run_'.length);
    const dot = rest.lastIndexOf('.');
    if (dot <= 0) return null;
    const runId = rest.slice(0, dot);
    const secret = rest.slice(dot + 1);
    const run = getRunRecord(runId);
    if (!run || !secret || !safeEqual(run.token, secret)) return null;
    return { scope: 'run', runId: run.id, runnerAgentId: run.runnerAgentId };
  }

  const externalToken = secrets.getControlPlaneToken();
  if (externalToken && safeEqual(externalToken, token)) {
    return { scope: 'external' };
  }

  return null;
}

function emitUi(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    try {
      w.webContents.send(channel, payload);
    } catch {
      /* ignore */
    }
  }
}

// ------------------------------------------------ Workspace containment (Sandbox OFF only)

function insideWorkspace(wsReal: string, candidate: string): boolean {
  const rel = path.relative(wsReal, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveInWorkspace(agentId: string, rel: string, forWrite = false): string | null {
  const ws = db.agentWorkspacePath(agentId);
  const clean = String(rel || '').replace(/\\/g, '/').trim();
  if (path.isAbsolute(clean) || /^[a-zA-Z]:/.test(clean) || clean.startsWith('//')) return null;
  const wsReal = fs.realpathSync(ws);
  const abs = path.resolve(wsReal, clean || '.');
  if (!insideWorkspace(wsReal, abs)) return null;
  if (fs.existsSync(abs)) {
    try {
      if (!insideWorkspace(wsReal, fs.realpathSync(abs))) return null;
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
      if (!insideWorkspace(wsReal, fs.realpathSync(cur))) return null;
    } catch {
      return null;
    }
  }
  return abs;
}

function workspaceTools(agentId: string): McpTool[] {
  return [
    {
      name: 'list_dir',
      description: 'List files in this agent workspace. path is relative, default ".".',
      inputSchema: S({ path: STR('Relative folder, default workspace root') }),
      run: (args) => {
        const rel = String(args.path || '.').trim() || '.';
        const abs = resolveInWorkspace(agentId, rel);
        if (!abs) return { error: 'path must stay in the workspace' };
        if (!fs.existsSync(abs)) return { error: `not found: ${rel}` };
        const st = fs.statSync(abs);
        if (!st.isDirectory()) return { error: `not a folder: ${rel}` };
        const names = fs.readdirSync(abs).slice(0, 200);
        return {
          path: rel,
          entries: names.map((n) => {
            try {
              const s = fs.statSync(path.join(abs, n));
              return { name: n, type: s.isDirectory() ? 'dir' : 'file', ...(s.isFile() ? { size: s.size } : {}) };
            } catch {
              return { name: n, type: 'file' };
            }
          }),
        };
      },
    },
    {
      name: 'read_file',
      description: 'Read a text file in this agent workspace (first 64 KB).',
      inputSchema: S({ path: STR('Relative file path inside the workspace') }, ['path']),
      run: (args) => {
        const rel = String(args.path || '').trim();
        const abs = resolveInWorkspace(agentId, rel);
        if (!abs) return { error: 'path must stay in the workspace' };
        if (!fs.existsSync(abs)) return { error: `not found: ${rel}` };
        if (fs.statSync(abs).isDirectory()) return { error: `is a folder: ${rel}` };
        const raw = fs.readFileSync(abs, 'utf8');
        return { path: rel, content: raw.slice(0, 64_000), truncated: raw.length > 64_000 };
      },
    },
    {
      name: 'write_file',
      description: 'Create or overwrite a text file in this agent workspace.',
      inputSchema: S(
        { path: STR('Relative file path inside the workspace'), content: STR('Full UTF-8 file text') },
        ['path', 'content']
      ),
      run: (args) => {
        const rel = String(args.path || '').trim();
        const abs = resolveInWorkspace(agentId, rel, true);
        if (!abs) return { error: 'path must stay in the workspace' };
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const text = String(args.content ?? '');
        fs.writeFileSync(abs, text, 'utf8');
        return { ok: true, path: rel, bytes: Buffer.byteLength(text, 'utf8') };
      },
    },
    {
      name: 'shell',
      description: 'Run a shell command in this agent workspace on the host. Captures stdout and stderr.',
      inputSchema: S(
        {
          command: STR('Command to run in the workspace directory'),
          timeout_ms: { type: 'number', description: 'Optional timeout ms, default 30000, max 120000' },
        },
        ['command']
      ),
      run: (args) =>
        new Promise((resolve) => {
          const command = String(args.command || '').trim();
          if (!command) {
            resolve({ error: 'command is required' });
            return;
          }
          const timeout = Math.min(Math.max(1000, Number(args.timeout_ms) || 30_000), 120_000);
          exec(command, { cwd: db.agentWorkspacePath(agentId), timeout, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
            const code = err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? Number((err as NodeJS.ErrnoException & { code?: unknown }).code)
              : err
                ? 1
                : 0;
            resolve({
              ok: !err,
              exitCode: code,
              stdout: String(stdout || '').slice(0, 32_000),
              stderr: String(stderr || '').slice(0, 16_000),
              ...(err && (err as { killed?: boolean }).killed ? { timedOut: true } : {}),
            });
          });
        }),
    },
  ];
}

// ------------------------------------------------ Shared Memory, Skills, Secrets, Connectors

function memoryTargetFromArgs(id: AuthIdentity, a: Record<string, unknown>): cp.MemoryTarget {
  const scope = a.scope === 'local' ? 'local' : 'shared';
  if (scope === 'shared') return { scope: 'shared' };
  if (id.scope === 'runner' || id.scope === 'owner') return { scope: 'local', agentId: id.agentId };
  const rawAgent = String(a.agentId || '').trim();
  if (!rawAgent) throw new Error('agentId (name or id) is required when scope="local" with an external token');
  const resolved = cp.resolveAgentTarget(rawAgent);
  return { scope: 'local', agentId: resolved.agent.id };
}

function memoryAndSkillTools(id: AuthIdentity): McpTool[] {
  const scopeProp = {
    scope: {
      type: 'string',
      enum: ['shared', 'local'],
      description: 'Memory wiki scope: "shared" (app-level shared LLM wiki, default) or "local" (per-agent workspace memory/ wiki).',
    },
    ...(id.scope === 'external'
      ? { agentId: STR('Required for external tokens when scope="local" (agent id or name)') }
      : {}),
  };
  return [
    {
      name: 'memory_list',
      description: 'List files and folders in the long-term Memory wiki (scope="shared" app-level or scope="local" per-agent workspace memory/).',
      inputSchema: S({ path: STR('Optional relative subfolder inside memory/, default "."'), ...scopeProp }),
      run: (a) => cp.listMemory(String(a.path || ''), memoryTargetFromArgs(id, a)),
    },
    {
      name: 'memory_read',
      description: 'Read a file from the long-term Memory wiki (scope="shared" or scope="local").',
      inputSchema: S({ path: STR('Relative file path inside memory/'), ...scopeProp }, ['path']),
      run: (a) => cp.readMemory(String(a.path || ''), memoryTargetFromArgs(id, a)),
    },
    {
      name: 'memory_write',
      description: 'Create or overwrite a file in the long-term Memory wiki (scope="shared" or scope="local"). Never store secrets in Memory.',
      inputSchema: S(
        { path: STR('Relative file path inside memory/'), content: STR('Full UTF-8 text to write'), ...scopeProp },
        ['path', 'content']
      ),
      run: (a) => cp.writeMemory(String(a.path || ''), String(a.content ?? ''), memoryTargetFromArgs(id, a)),
    },
    {
      name: 'memory_search',
      description: 'Search text across files in the long-term Memory wiki (scope="shared" or scope="local").',
      inputSchema: S(
        {
          query: STR('Case-insensitive substring to search for'),
          limit: { type: 'number', description: 'Max matches (default 30, max 100)' },
          ...scopeProp,
        },
        ['query']
      ),
      run: (a) => cp.searchMemory(String(a.query || ''), Number(a.limit) || 30, memoryTargetFromArgs(id, a)),
    },
    {
      name: 'skill_list',
      description: 'List available user skills in the shared Skills directory.',
      inputSchema: S({}),
      run: () => cp.listSkills(),
    },
    {
      name: 'skill_read',
      description: 'Read a skill file (default SKILL.md) from the shared Skills directory.',
      inputSchema: S(
        {
          name: STR('Skill folder name from skill_list'),
          file: STR('Optional relative file inside that skill folder, default SKILL.md'),
        },
        ['name']
      ),
      run: (a) => cp.readSkill(String(a.name || ''), String(a.file || 'SKILL.md')),
    },
  ];
}

function connectorAndSecretTools(): McpTool[] {
  return [
    {
      name: 'list_secret_names',
      description: 'List secret names in secrets.bin. Names only, never values.',
      inputSchema: S({}),
      run: () => ({ names: secrets.agentSecretNames() }),
    },
    {
      name: 'show_connector',
      description: 'Check whether a TecAdRiseBot connector is connected; opens Settings → Connectors if off.',
      inputSchema: S(
        { id: STR('Connector id: canva, zoho, treg, agentmail, context, github, fal, sandbox, elevenlabs') },
        ['id']
      ),
      run: (args) => {
        const id = String(args.id || '').trim().toLowerCase();
        const row = listConnectors().find((c) => c.id === id);
        if (!row) return { error: `Unknown connector: ${id}` };
        if (!row.connected) emitUi('ui:show-connector', { id: row.id, name: row.name });
        return {
          id: row.id,
          name: row.name,
          connected: row.connected,
          message: row.connected ? `${row.name} is connected.` : `${row.name} is not connected. Connectors opened.`,
        };
      },
    },
  ];
}

// ------------------------------------------------ Routines tools (self or admin)

function routineTools(boundAgentId?: string): McpTool[] {
  const resolveOwner = (args: Record<string, unknown>): string => {
    if (boundAgentId) return boundAgentId;
    const raw = String(args.agent_id || args.target || '').trim();
    if (!raw) throw new Error('agent_id is required');
    return cp.resolveAgentTarget(raw).agent.id;
  };
  return [
    {
      name: 'routine_list',
      description: boundAgentId
        ? 'List Routines (scheduled jobs) belonging to this agent.'
        : 'List Routines (all agents, or filtered by agent_id).',
      inputSchema: boundAgentId ? S({}) : S({ agent_id: STR('Optional agent id or name filter') }),
      run: (args) => {
        const aid = boundAgentId ?? (args.agent_id ? cp.resolveAgentTarget(String(args.agent_id)).agent.id : undefined);
        const rows = db.listRoutines(aid);
        return {
          routines: rows.map((r) => ({
            id: r.id,
            agent_id: r.agentId,
            name: r.name,
            cron: r.cron,
            prompt: r.prompt,
            enabled: Boolean(r.enabled),
            workflow_id: r.workflowId,
            last_run_at: r.lastRunAt,
          })),
        };
      },
    },
    {
      name: 'routine_save',
      description:
        'Create or update a Routine. cron accepts "interval:1h", "interval:15m", "loop:30m", or 5-field cron "0 * * * *". Pass workflow_id to schedule a Step Workflow.',
      inputSchema: S(
        {
          ...(boundAgentId ? {} : { agent_id: STR('Agent id or name (required when creating)') }),
          routine_id: STR('Optional existing routine id to update'),
          name: STR('Short human name for the routine'),
          cron: STR('Schedule: "interval:1h", "interval:15m", "loop:30m", or 5-field cron "0 * * * *"'),
          prompt: STR('Prompt or kickoff note sent when the routine fires'),
          workflow_id: STR('Optional workflow id to trigger on each tick (empty string clears it)'),
          enabled: { type: 'boolean', description: 'Whether the schedule is active (default true)' },
        },
        ['name', 'cron', 'prompt']
      ),
      run: (args) => {
        const name = String(args.name ?? '').trim();
        const cron = String(args.cron ?? '').trim();
        const prompt = String(args.prompt ?? '').trim();
        if (!name || !cron || !prompt) return { ok: false, error: 'name, cron, and prompt are required' };
        const routineId = String(args.routine_id ?? '').trim();
        const enabled = args.enabled === undefined ? 1 : args.enabled ? 1 : 0;
        const workflowId =
          args.workflow_id !== undefined ? String(args.workflow_id ?? '').trim() || null : undefined;
        if (routineId) {
          const cur = db.getRoutine(routineId);
          if (!cur || (boundAgentId && cur.agentId !== boundAgentId)) {
            return { ok: false, error: `Routine ${routineId} not found` };
          }
          const updated = db.updateRoutine(routineId, {
            name,
            cron,
            prompt,
            enabled,
            ...(workflowId !== undefined ? { workflowId } : {}),
          });
          emitUi('routines:changed', { agentId: cur.agentId });
          return {
            ok: true,
            routine_id: updated?.id ?? routineId,
            name: updated?.name ?? name,
            cron: updated?.cron ?? cron,
            enabled: Boolean(updated?.enabled ?? enabled),
            workflow_id: updated?.workflowId ?? null,
          };
        }
        const agentId = resolveOwner(args);
        const created = db.createRoutine({
          id: uuid(),
          agentId,
          name,
          cron,
          prompt,
          enabled,
          workflowId: workflowId ?? null,
        });
        emitUi('routines:changed', { agentId });
        return {
          ok: true,
          routine_id: created.id,
          agent_id: created.agentId,
          name: created.name,
          cron: created.cron,
          enabled: Boolean(created.enabled),
          workflow_id: created.workflowId,
        };
      },
    },
    {
      name: 'routine_delete',
      description: 'Delete a Routine by routine_id.',
      inputSchema: S({ routine_id: STR('Routine id from routine_list') }, ['routine_id']),
      run: (args) => {
        const id = String(args.routine_id ?? '').trim();
        const cur = db.getRoutine(id);
        if (!cur || (boundAgentId && cur.agentId !== boundAgentId)) {
          return { ok: false, error: `Routine ${id} not found` };
        }
        db.deleteRoutine(id);
        emitUi('routines:changed', { agentId: cur.agentId });
        return { ok: true, routine_id: id };
      },
    },
    {
      name: 'routine_run',
      description: 'Run a Routine immediately.',
      inputSchema: S({ routine_id: STR('Routine id from routine_list') }, ['routine_id']),
      run: async (args) => {
        const id = String(args.routine_id ?? '').trim();
        const cur = db.getRoutine(id);
        if (!cur || (boundAgentId && cur.agentId !== boundAgentId)) {
          return { ok: false, error: `Routine ${id} not found` };
        }
        const result = await cp.runRoutineNow(id);
        return { ok: true, routine_id: id, result };
      },
    },
  ];
}

// ------------------------------------------------ Soul tools (self or admin)

function soulTools(boundAgentId?: string): McpTool[] {
  const resolveId = (args: Record<string, unknown>): string => {
    if (boundAgentId) return boundAgentId;
    const raw = String(args.target || args.agent_id || '').trim();
    if (!raw) throw new Error('target (agent name or id) is required');
    return cp.resolveAgentTarget(raw).agent.id;
  };
  return [
    {
      name: 'soul_get',
      description: boundAgentId
        ? 'Read this agent’s sticky Soul rules stored in TecAdRiseBot (Agent settings → General → Soul).'
        : 'Read an agent’s sticky Soul rules stored in TecAdRiseBot.',
      inputSchema: boundAgentId ? S({}) : S({ target: STR('Agent name or id') }, ['target']),
      run: (args) => {
        const id = resolveId(args);
        const agent = db.getAgent(id);
        if (!agent) return { ok: false, error: 'Agent not found' };
        return { ok: true, agent_id: agent.id, name: agent.name, soul: agent.instructions ?? '' };
      },
    },
    {
      name: 'soul_set',
      description: boundAgentId
        ? 'Replace this agent’s sticky Soul rules stored in TecAdRiseBot. Call soul_get first to preserve existing rules. Never store secrets in Soul.'
        : 'Replace an agent’s sticky Soul rules stored in TecAdRiseBot. Never store secrets in Soul.',
      inputSchema: S(
        {
          ...(boundAgentId ? {} : { target: STR('Agent name or id') }),
          soul: STR('Full Soul instructions text to save (up to 32000 chars)'),
        },
        boundAgentId ? ['soul'] : ['target', 'soul']
      ),
      run: (args) => {
        const id = resolveId(args);
        const raw = args.soul ?? args.instructions;
        if (typeof raw !== 'string') return { ok: false, error: 'soul must be a string' };
        const text = raw.trim();
        if (text.length > 32000) return { ok: false, error: 'soul exceeds 32000 characters' };
        const updated = db.updateAgent(id, { instructions: text });
        if (!updated) return { ok: false, error: 'Agent not found' };
        bridge.onAgentUpdated?.(id);
        return { ok: true, agent_id: updated.id, name: updated.name, soul: updated.instructions ?? '' };
      },
    },
  ];
}

// ------------------------------------------------ Peers tools

function peerTools(boundAgentId?: string, opts?: { allowOwnerTargets?: boolean }): McpTool[] {
  const allowOwnerTargets = opts?.allowOwnerTargets !== false;
  return [
    {
      name: 'list_peers',
      description: allowOwnerTargets
        ? 'List agents you can message. Address any peer as "<name>", "<name>:runner", or "<name>:owner" (case-insensitive).'
        : 'List agents you can message. Address a peer as "<name>" or "<name>:runner". Runner scope cannot message :owner.',
      inputSchema: S({}),
      run: () => ({
        peers: db
          .listAgents()
          .filter((a) => (!boundAgentId || a.id !== boundAgentId) && a.enabled !== 0)
          .map((a) => ({
            id: a.id,
            name: a.name,
            addresses: allowOwnerTargets
              ? [a.name, `${a.name}:runner`, `${a.name}:owner`]
              : [a.name, `${a.name}:runner`],
            model: a.model,
            busy: bridge.isAgentBusy(a.id),
          })),
      }),
    },
    {
      name: 'message_agent',
      description: allowOwnerTargets
        ? 'Send a message to a peer agent and wait for their reply. Supports agent:role addressing such as "videoBot:owner", "videobot:runner", or an agent id.'
        : 'Send a message to a peer agent and wait for their reply. Address as "<name>" or "<name>:runner". Cannot start owner turns.',
      inputSchema: S(
        {
          ...(boundAgentId ? {} : { from: STR('Sender agent name or id') }),
          to: allowOwnerTargets
            ? STR('Target agent name or id, optionally with :runner or :owner (e.g. "videoBot:owner")')
            : STR('Target agent name or id, optionally with :runner'),
          text: STR('Message to send'),
        },
        boundAgentId ? ['to', 'text'] : ['from', 'to', 'text']
      ),
      run: async (args) => {
        const fromId = boundAgentId ?? cp.resolveAgentTarget(String(args.from || '')).agent.id;
        const to = String(args.to || '').trim();
        const text = String(args.text || '').trim();
        if (!to || !text) return { error: 'to and text are required' };
        if (!allowOwnerTargets) {
          try {
            if (parseAgentTarget(to).role === 'owner') {
              return { ok: false, error: 'Runner scope cannot message :owner targets' };
            }
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }
        return cp.sendInterbot(fromId, to, text);
      },
    },
  ];
}

// ------------------------------------------------ Agent self tool

function agentSelfTool(agentId: string): McpTool {
  return {
    name: 'agent_self',
    description: 'Inspect this agent’s identity, model, sandbox state, and settings.',
    inputSchema: S({}),
    run: () => {
      const a = db.getAgent(agentId);
      if (!a) return { error: 'Agent not found' };
      return {
        id: a.id,
        name: a.name,
        model: a.model,
        sandbox_active: isSandboxActive(a.id),
        last_messages: Number(a.config?.historyMessages ?? 5),
        busy: bridge.isAgentBusy(a.id),
      };
    },
  };
}

// ------------------------------------------------ Admin-only tools

function adminAgentTools(): McpTool[] {
  return [
    {
      name: 'agent_list',
      description: 'List all TecAdRiseBot agents with status, model, sandbox state, and addresses.',
      inputSchema: S({}),
      run: () => ({
        agents: cp.listAgents().map((a) => ({
          id: a.id,
          name: a.name,
          addresses: [`${a.name}:runner`, `${a.name}:owner`],
          model: a.model,
          enabled: Boolean(a.enabled),
          busy: bridge.isAgentBusy(a.id),
          sandbox_active: isSandboxActive(a.id),
          has_unread: Boolean(a.hasUnread),
          last_snippet: a.lastSnippet,
        })),
      }),
    },
    {
      name: 'agent_get',
      description: 'Get details for one agent by name or id (accepts "videoBot", "videoBot:owner", or uuid).',
      inputSchema: S({ target: STR('Agent name or id') }, ['target']),
      run: (a) => {
        const res = cp.resolveAgentTarget(String(a.target || ''));
        return {
          agent: res.agent,
          role: res.role,
          target_agent_id: res.targetAgent.id,
          busy: bridge.isAgentBusy(res.targetAgent.id),
          sandbox_active: isSandboxActive(res.agent.id),
        };
      },
    },
    {
      name: 'agent_create',
      description: 'Create a new TecAdRiseBot agent.',
      inputSchema: S(
        {
          name: STR('Agent display name'),
          model: STR('Optional model id'),
          soul: STR('Optional initial Soul instructions'),
        },
        ['name']
      ),
      run: (a) => {
        const name = String(a.name || '').trim();
        if (!name) throw new Error('name is required');
        return cp.createAgent({
          name,
          model: typeof a.model === 'string' && a.model.trim() ? a.model.trim() : undefined,
          instructions: typeof a.soul === 'string' ? a.soul : undefined,
        });
      },
    },
    {
      name: 'agent_update',
      description: 'Update an agent’s name, model, soul, or enabled state.',
      inputSchema: S(
        {
          target: STR('Agent name or id'),
          name: STR('Optional new name'),
          model: STR('Optional new model id'),
          soul: STR('Optional new Soul instructions'),
          enabled: { type: 'boolean', description: 'Optional enabled flag' },
        },
        ['target']
      ),
      run: (a) => {
        const res = cp.resolveAgentTarget(String(a.target || ''));
        const patch: Parameters<typeof cp.updateAgent>[1] = {};
        if (typeof a.name === 'string' && a.name.trim()) patch.name = a.name.trim();
        if (typeof a.model === 'string' && a.model.trim()) patch.model = a.model.trim();
        if (typeof a.soul === 'string') patch.instructions = a.soul;
        if (typeof a.enabled === 'boolean') patch.enabled = a.enabled ? 1 : 0;
        const updated = cp.updateAgent(res.agent.id, patch);
        if (!updated) throw new Error('Agent not found');
        return updated;
      },
    },
    {
      name: 'agent_delete',
      description: 'Permanently delete an agent and its messages/routines/workflows.',
      inputSchema: S({ target: STR('Agent name or id') }, ['target']),
      run: async (a) => {
        const res = cp.resolveAgentTarget(String(a.target || ''));
        return cp.deleteAgent(res.agent.id);
      },
    },
    {
      name: 'agent_send',
      description:
        'Send a chat message to an agent and wait for its reply. Supports agent:role addressing: "videoBot:owner", "videobot:runner", "videoBot", or "<uuid>:owner".',
      inputSchema: S(
        {
          target: STR('Agent name or id with optional :runner or :owner suffix (default :runner)'),
          text: STR('Message text to send'),
        },
        ['target', 'text']
      ),
      run: async (a) => {
        const target = String(a.target || '').trim();
        const text = String(a.text || '').trim();
        if (!target || !text) throw new Error('target and text are required');
        return cp.sendChatToTarget(target, text, { source: 'http' });
      },
    },
    {
      name: 'agent_stop',
      description: 'Stop a currently running turn on an agent.',
      inputSchema: S({ target: STR('Agent name or id') }, ['target']),
      run: async (a) => {
        const res = cp.resolveAgentTarget(String(a.target || ''));
        return cp.stopAgent(res.targetAgent.id);
      },
    },
    {
      name: 'agent_messages',
      description: 'Read recent chat messages for an agent.',
      inputSchema: S(
        {
          target: STR('Agent name or id'),
          limit: { type: 'number', description: 'Max messages (default 50)' },
          before: { type: 'number', description: 'Optional timestamp cursor' },
        },
        ['target']
      ),
      run: (a) => {
        const res = cp.resolveAgentTarget(String(a.target || ''));
        const limit = Math.min(Math.max(1, Number(a.limit) || 50), 500);
        const before = a.before != null ? Number(a.before) : undefined;
        return {
          agent_id: res.targetAgent.id,
          name: res.targetAgent.name,
          messages: cp.listMessages(res.targetAgent.id, { limit, before }),
        };
      },
    },
    {
      name: 'settings_get',
      description: 'Read public TecAdRiseBot settings (never returns raw API keys or tokens).',
      inputSchema: S({}),
      run: () => cp.getPublicSettings(),
    },
    {
      name: 'models_list',
      description: 'List available LLM models configured in TecAdRiseBot.',
      inputSchema: S({}),
      run: async () => ({ models: await cp.listModels() }),
    },
  ];
}

function adminWorkflowTools(): McpTool[] {
  // Wrap owner workflow tools so admin can pass optional target/agent_id (defaulting to first agent).
  const pickAgent = (args: Record<string, unknown>): string => {
    const raw = String(args.target || args.agent_id || '').trim();
    if (raw) return cp.resolveAgentTarget(raw).agent.id;
    const first = db.listAgents()[0];
    if (!first) throw new Error('No agents exist');
    return first.id;
  };
  const sample = getOwnerTools('__schema__');
  return sample.map((t) => ({
    name: t.name,
    description: `${t.description} (Admin: optional "target" agent name/id.)`,
    inputSchema: {
      ...t.inputSchema,
      properties: {
        ...((t.inputSchema.properties as Record<string, unknown>) || {}),
        target: STR('Optional agent name or id that owns the workflow/run'),
      },
    },
    run: (args) => {
      const aid = pickAgent(args);
      const live = getOwnerTools(aid).find((x) => x.name === t.name);
      if (!live) throw new Error(`Tool ${t.name} unavailable`);
      return live.run(args);
    },
  }));
}

// ------------------------------------------------ Tool assembly per scope

const RUNNER_READ_WORKFLOW_TOOLS = new Set(['workflow_list', 'workflow_get', 'run_status']);

export function toolsForIdentity(id: AuthIdentity): { tools: McpTool[]; instructions: string } {
  if (id.scope === 'run') {
    return {
      tools: getRunnerTools(id.runId),
      instructions:
        'TecAdRiseBot step workflow turn (run scope). Call step_current, perform ONLY that step, then report via step_done / step_fail / step_skip. Never work ahead.',
    };
  }
  if (id.scope === 'runner') {
    const sandboxOn = isSandboxActive(id.agentId);
    const tools: McpTool[] = [
      agentSelfTool(id.agentId),
      ...soulTools(id.agentId).filter((t) => t.name === 'soul_get'),
      ...peerTools(id.agentId, { allowOwnerTargets: false }),
      ...routineTools(id.agentId).filter((t) => t.name === 'routine_list'),
      ...getOwnerTools(id.agentId).filter((t) => RUNNER_READ_WORKFLOW_TOOLS.has(t.name)),
      ...memoryAndSkillTools(id),
      ...connectorAndSecretTools(),
      ...(sandboxOn ? [] : workspaceTools(id.agentId)),
    ];
    return {
      tools,
      instructions:
        'TecAdRiseBot Control Plane MCP (runner scope). Work, read Soul/Routines/Workflows, use Memory/Skills/Peers/Connectors, and run workspace tools. Modifying Soul, Routines, or Workflows requires Owner or External scope.',
    };
  }
  if (id.scope === 'owner') {
    const sandboxOn = isSandboxActive(id.agentId);
    const tools: McpTool[] = [
      agentSelfTool(id.agentId),
      ...soulTools(id.agentId),
      ...peerTools(id.agentId),
      ...routineTools(id.agentId),
      ...getOwnerTools(id.agentId),
      ...memoryAndSkillTools(id),
      ...connectorAndSecretTools(),
      ...(sandboxOn ? [] : workspaceTools(id.agentId)),
    ];
    return {
      tools,
      instructions:
        'TecAdRiseBot Control Plane MCP (owner scope). Full control of this agent: Soul, Routines, Step Workflows (save, review, fix, retry, abort), Memory, Skills, Peers, Connectors, and Secret names.',
    };
  }
  // External scope (app-wide admin)
  const tools: McpTool[] = [
    ...adminAgentTools(),
    ...soulTools(),
    ...peerTools(),
    ...routineTools(),
    ...adminWorkflowTools(),
    ...memoryAndSkillTools(id),
    ...connectorAndSecretTools(),
  ];
  return {
    tools,
    instructions:
      'TecAdRiseBot External Control Plane MCP (external scope). Manage all agents, send messages with agent:owner / agent:runner addressing, manage Soul, Routines, Workflows, Memory, and Skills.',
  };
}

// ------------------------------------------------ HTTP / MCP entrypoints

/** Handles POST /mcp. Returns null when Authorization Bearer token is missing or invalid (caller sends 401). */
export async function handleUnifiedMcp(
  authHeader: string | string[] | undefined,
  body: unknown
): Promise<{ replies: JsonRpcReply[] } | null> {
  const identity = resolveBearerToken(authHeader);
  if (!identity) return null;
  const { tools, instructions } = toolsForIdentity(identity);
  const server = { name: CONTROL_PLANE_MCP_NAME, version: '1.0.0', instructions, tools };
  const batch = Array.isArray(body) ? body : [body];
  const replies: JsonRpcReply[] = [];
  for (const msg of batch) {
    const reply = await handleMcpMessage((msg || {}) as JsonRpcMessage, server);
    if (reply) replies.push(reply);
  }
  return { replies };
}

/** Handles POST /api/tools/:name with the same Bearer token auth and tool registry as POST /mcp. */
export async function handleHttpToolCall(
  authHeader: string | string[] | undefined,
  toolName: string,
  args: Record<string, unknown>
): Promise<{ status: number; body: unknown }> {
  const identity = resolveBearerToken(authHeader);
  if (!identity) return { status: 401, body: { ok: false, error: 'Unauthorized: missing or invalid Bearer token' } };
  const { tools } = toolsForIdentity(identity);
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) return { status: 404, body: { ok: false, error: `Tool not found or not permitted for token scope: ${toolName}` } };
  try {
    const result = await tool.run(args || {});
    return { status: 200, body: { ok: true, result } };
  } catch (e) {
    return { status: 400, body: { ok: false, error: e instanceof Error ? e.message : String(e) } };
  }
}
