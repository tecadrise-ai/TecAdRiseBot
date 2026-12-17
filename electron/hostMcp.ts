import { BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { v4 as uuid } from 'uuid';
import * as db from './db.ts';
import * as secrets from './secrets.ts';
import { listConnectors } from './connectors.ts';
import { isSandboxActive } from './sandboxProxy.ts';
import {
  handleMcpMessage,
  S,
  STR,
  type JsonRpcMessage,
  type JsonRpcReply,
  type McpTool,
} from '../src/lib/workflow/mcpProtocol.ts';
import type { McpServers } from '../src/lib/mcpConfig.ts';

export const HOST_MCP_NAME = 'tecadrise-host';

type HostPlane = {
  getBaseUrl: () => string;
  isAgentBusy: (id: string) => boolean;
  sendInterbot: (
    fromId: string,
    toId: string,
    text: string
  ) => Promise<{ ok: true; to: string; toAgentId: string; reply: string }>;
  onAgentUpdated?: (id: string) => void;
};

let plane: HostPlane = {
  getBaseUrl: () => 'http://127.0.0.1:8787',
  isAgentBusy: () => false,
  sendInterbot: async () => {
    throw new Error('host MCP not configured');
  },
};
const tokens = new Map<string, string>();

export function configureHostMcp(opts: HostPlane): void {
  plane = opts;
}

function hostToken(agentId: string): string {
  let t = tokens.get(agentId);
  if (!t) {
    t = crypto.randomBytes(18).toString('hex');
    tokens.set(agentId, t);
  }
  return t;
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

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function hostMcpExtras(agentId: string): { extraMcp: McpServers } {
  return {
    extraMcp: {
      [HOST_MCP_NAME]: {
        type: 'http',
        url: `${plane.getBaseUrl()}/mcp/host/${agentId}/${hostToken(agentId)}`,
      },
    },
  };
}

function workspaceRoot(agentId: string): string {
  return path.resolve(db.agentWorkspacePath(agentId));
}

const SHELL_MS = 90_000;
const SHELL_OUT = 80_000;

function runWorkspaceShell(cwd: string, command: string): Promise<{
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}> {
  return new Promise((resolve) => {
    const child = exec(
      command,
      { cwd, timeout: SHELL_MS, maxBuffer: SHELL_OUT, windowsHide: true },
      (err, stdout, stderr) => {
        const timedOut = Boolean(err && /TIME(D)?OUT/i.test(String(err.message || err)));
        resolve({
          ok: !err,
          code: typeof err?.code === 'number' ? err.code : err ? 1 : 0,
          stdout: String(stdout || '').slice(0, SHELL_OUT),
          stderr: String(stderr || '').slice(0, SHELL_OUT),
          ...(timedOut ? { timedOut: true } : {}),
        });
      }
    );
    child.stdin?.end();
  });
}

function deepestExisting(p: string): string {
  let cur = p;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
  return cur;
}

function underRoot(rootReal: string, candidate: string): boolean {
  const root = path.resolve(rootReal);
  const abs = path.resolve(candidate);
  if (process.platform === 'win32') {
    const r = root.toLowerCase();
    const a = abs.toLowerCase();
    return a === r || a.startsWith(r + path.sep.toLowerCase());
  }
  return abs === root || abs.startsWith(root + path.sep);
}

/** Resolve a workspace-relative path. Rejects absolute, UNC, drive-letter, and junction escapes. */
export function resolveInWorkspace(agentId: string, rel: string): string | null {
  const root = workspaceRoot(agentId);
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch {
    return null;
  }
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(root);
  } catch {
    return null;
  }
  const trimmed = String(rel ?? '').trim() || '.';
  if (trimmed !== '.' && (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('//'))) {
    return null;
  }
  const abs = path.resolve(rootReal, trimmed === '.' ? '.' : trimmed);
  if (!underRoot(rootReal, abs)) return null;
  const existing = deepestExisting(abs);
  try {
    const realExisting = fs.realpathSync(existing);
    const rest = path.relative(existing, abs);
    const resolved = rest && rest !== '.' ? path.resolve(realExisting, rest) : realExisting;
    if (!underRoot(rootReal, resolved) || !underRoot(rootReal, realExisting)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function tools(fromAgentId: string, sandboxOn: boolean): McpTool[] {
  const base: McpTool[] = [
    {
      name: 'list_peers',
      description:
        'Other TecAdRiseBot agents on this PC. id, name, idle or busy. Call this, then message_agent. This is the agent directory. Do not curl.',
      inputSchema: S({}),
      run: () =>
        db
          .listAgents()
          .filter((a) => a.id !== fromAgentId && a.enabled)
          .map((a) => ({
            id: a.id,
            name: a.name,
            status: plane.isAgentBusy(a.id) ? ('busy' as const) : ('idle' as const),
          })),
    },
    {
      name: 'message_agent',
      description:
        'Ask another idle agent and wait. Returns { reply } with their answer. This is the interbot API. Do not curl. Do not poll. Do not guess from memory.',
      inputSchema: S({ toAgentId: STR('Peer id from list_peers'), text: STR('Question or task') }, [
        'toAgentId',
        'text',
      ]),
      run: async (args) => {
        const toAgentId = String(args.toAgentId || '').trim();
        const text = String(args.text || '').trim();
        if (!toAgentId || !text) return { ok: false, error: 'toAgentId and text are required' };
        if (/:(owner)$/i.test(toAgentId)) return { ok: false, error: 'Host MCP cannot message :owner targets' };
        if (toAgentId === fromAgentId) return { ok: false, error: 'Cannot message yourself' };
        if (plane.isAgentBusy(toAgentId)) return { ok: false, error: 'Target agent is busy' };
        try {
          const sent = await plane.sendInterbot(fromAgentId, toAgentId, text);
          return { ok: true, to: sent.to, reply: sent.reply };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
    {
      name: 'list_secret_names',
      description:
        'Names stored in secrets.bin. Values stay in the host. Use ${env:NAME} in MCP JSON. Never print values.',
      inputSchema: S({}),
      run: () => ({ store: 'secrets.bin', names: secrets.agentSecretNames() }),
    },
    {
      name: 'show_connector',
      description: 'Connector account state. Connect apps in Settings → Connectors. No secret values.',
      inputSchema: S({ id: STR('Optional connector id, e.g. github, fal, or zoho') }),
      run: (args) => {
        const rows = listConnectors().map((c) => ({
          id: c.id,
          name: c.name,
          connected: c.connected,
          state: c.connected ? ('ready' as const) : ('not_connected' as const),
          action: c.connected ? 'ready' : 'Connect this in Settings → Connectors',
        }));
        const id = String(args.id || '').trim().toLowerCase();
        if (!id) return rows;
        const hit = rows.find((r) => r.id === id);
        if (!hit) return { error: `Unknown connector ${id}`, connectors: rows };
        if (!hit.connected) emitUi('ui:show-connector', { id: hit.id, name: hit.name });
        return hit;
      },
    },
    {
      name: 'routine_list',
      description: 'List scheduled Routines belonging to this agent.',
      inputSchema: S({}),
      run: () => ({
        routines: db.listRoutines(fromAgentId).map((r) => ({
          routine_id: r.id,
          name: r.name,
          cron: r.cron,
          prompt: r.prompt,
          enabled: Boolean(r.enabled),
          workflow_id: r.workflowId || null,
          last_run_at: r.lastRunAt,
        })),
      }),
    },
    {
      name: 'routine_save',
      description:
        'Create a scheduled Routine on this agent (omit routine_id) or update an existing one. cron accepts "interval:1h", "interval:15m", "loop:30m", or 5-field cron like "0 * * * *". Pass workflow_id to run a step workflow on each tick.',
      inputSchema: S(
        {
          routine_id: STR('Existing routine id to update. Omit to create.'),
          name: STR('Short routine name'),
          cron: STR('Schedule: e.g. "interval:1h", "interval:15m", "loop:30m", or 5-field cron "0 * * * *"'),
          prompt: STR('Prompt or run input sent when the routine fires'),
          workflow_id: STR('Optional step workflow id to trigger (from workflow_save). Omit or empty for a plain chat routine.'),
          enabled: { type: 'boolean', description: 'Whether the routine is active (default true)' },
        },
        ['name', 'cron', 'prompt']
      ),
      run: (args) => {
        const id = String(args.routine_id ?? '').trim();
        const name = String(args.name ?? '').trim();
        const cron = String(args.cron ?? '').trim();
        const prompt = String(args.prompt ?? '').trim();
        const workflowId = String(args.workflow_id ?? '').trim() || null;
        const enabled = args.enabled === false ? 0 : 1;
        if (!name || !cron || !prompt) return { ok: false, error: 'name, cron, and prompt are required' };
        if (id) {
          const cur = db.getRoutine(id);
          if (!cur || cur.agentId !== fromAgentId) {
            return { ok: false, error: `Routine ${id} not found on this agent` };
          }
          const updated = db.updateRoutine(id, { name, cron, prompt, enabled, workflowId });
          emitUi('routines:changed', { agentId: fromAgentId });
          return {
            ok: true,
            routine_id: updated?.id ?? id,
            name: updated?.name ?? name,
            cron: updated?.cron ?? cron,
            enabled: Boolean(updated?.enabled ?? enabled),
            workflow_id: updated?.workflowId ?? workflowId,
          };
        }
        const created = db.createRoutine({
          id: uuid(),
          agentId: fromAgentId,
          name,
          cron,
          prompt,
          enabled,
          workflowId,
        });
        emitUi('routines:changed', { agentId: fromAgentId });
        return {
          ok: true,
          routine_id: created.id,
          name: created.name,
          cron: created.cron,
          enabled: Boolean(created.enabled),
          workflow_id: created.workflowId,
        };
      },
    },
    {
      name: 'routine_delete',
      description: 'Delete a Routine belonging to this agent.',
      inputSchema: S({ routine_id: STR('Routine id from routine_list') }, ['routine_id']),
      run: (args) => {
        const id = String(args.routine_id ?? '').trim();
        const cur = db.getRoutine(id);
        if (!cur || cur.agentId !== fromAgentId) {
          return { ok: false, error: `Routine ${id} not found on this agent` };
        }
        db.deleteRoutine(id);
        emitUi('routines:changed', { agentId: fromAgentId });
        return { ok: true, routine_id: id };
      },
    },
    {
      name: 'soul_get',
      description:
        'Read this agent’s sticky Soul instructions stored in TecAdRiseBot (Agent settings → General → Soul).',
      inputSchema: S({}),
      run: () => {
        const agent = db.getAgent(fromAgentId);
        if (!agent) return { ok: false, error: 'Agent not found' };
        return { ok: true, soul: agent.instructions ?? '' };
      },
    },
    {
      name: 'soul_set',
      description:
        'Replace this agent’s sticky Soul instructions stored in TecAdRiseBot (Agent settings → General → Soul). Call soul_get first so you keep existing rules when adding a new one. Never store secrets in Soul.',
      inputSchema: S(
        {
          soul: STR('Full Soul instructions text to save for this agent (up to 32000 chars)'),
        },
        ['soul']
      ),
      run: (args) => {
        const raw = args.soul ?? args.instructions;
        if (typeof raw !== 'string') {
          return { ok: false, error: 'soul must be a string' };
        }
        const text = raw.trim();
        if (text.length > 32000) {
          return { ok: false, error: 'soul exceeds 32000 characters' };
        }
        const updated = db.updateAgent(fromAgentId, { instructions: text });
        if (!updated) return { ok: false, error: 'Agent not found' };
        plane.onAgentUpdated?.(fromAgentId);
        return { ok: true, soul: updated.instructions ?? '' };
      },
    },
  ];
  if (sandboxOn) return base;
  return [
    ...base,
    {
      name: 'list_dir',
      description:
        'List files in this agent workspace. BYOK has no Cursor Read/Shell. path is relative, default .',
      inputSchema: S({ path: STR('Relative folder, default workspace root') }),
      run: (args) => {
        const rel = String(args.path || '.').trim() || '.';
        const abs = resolveInWorkspace(fromAgentId, rel);
        if (!abs) return { error: 'path must stay in the workspace' };
        if (!fs.existsSync(abs)) return { error: `not found: ${rel}` };
        const st = fs.statSync(abs);
        if (!st.isDirectory()) return { error: `not a folder: ${rel}` };
        const names = fs.readdirSync(abs).slice(0, 200);
        return {
          path: rel,
          entries: names.map((n) => {
            const p = path.join(abs, n);
            let kind = 'other';
            try {
              const s = fs.statSync(p);
              kind = s.isDirectory() ? 'dir' : 'file';
            } catch {
              /* ignore */
            }
            return { name: n, kind };
          }),
        };
      },
    },
    {
      name: 'read_file',
      description:
        'Read a text file in this agent workspace (PLAYBOOK.md, outreach.json, scripts). path is relative.',
      inputSchema: S({ path: STR('Relative file path') }, ['path']),
      run: (args) => {
        const rel = String(args.path || '').trim();
        const abs = resolveInWorkspace(fromAgentId, rel);
        if (!abs) return { error: 'path must stay in the workspace' };
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { error: `not a file: ${rel}` };
        const raw = fs.readFileSync(abs, 'utf8');
        const max = 80_000;
        return { path: rel, truncated: raw.length > max, content: raw.slice(0, max) };
      },
    },
    {
      name: 'write_file',
      description: 'Write a text file in this agent workspace. Overwrites. path is relative.',
      inputSchema: S({ path: STR('Relative file path'), content: STR('Full file text') }, ['path', 'content']),
      run: (args) => {
        const rel = String(args.path || '').trim();
        const abs = resolveInWorkspace(fromAgentId, rel);
        if (!abs) return { error: 'path must stay in the workspace' };
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const content = String(args.content ?? '');
        fs.writeFileSync(abs, content, 'utf8');
        return { ok: true, path: rel, bytes: Buffer.byteLength(content) };
      },
    },
    {
      name: 'shell',
      description:
        'Run one command in this agent workspace (cmd.exe on Windows). Timeout 90s. Use for python scripts when list_dir/read_file are not enough. Do not print secrets.bin.',
      inputSchema: S({ command: STR('Command line, cwd is the workspace') }, ['command']),
      run: async (args) => {
        const command = String(args.command || '').trim();
        if (!command) return { error: 'command is required' };
        if (command.length > 8000) return { error: 'command too long' };
        return runWorkspaceShell(workspaceRoot(fromAgentId), command);
      },
    },
  ];
}

export async function handleHostMcp(
  agentId: string,
  token: string,
  body: unknown
): Promise<{ replies: JsonRpcReply[] } | null> {
  if (!db.getAgent(agentId) || !safeEqual(hostToken(agentId), token)) return null;
  const sandboxOn = isSandboxActive(agentId);
  const server = {
    name: HOST_MCP_NAME,
    version: '1.0.0',
    instructions: sandboxOn
      ? 'TecAdRiseBot host (Sandbox mode ON: local Windows file/shell tools are disabled; use tecadrise-sandbox for file and command execution). routine_list, routine_save, routine_delete manage scheduled Routines. list_peers then message_agent waits and returns { reply }. list_secret_names is names only. show_connector for app accounts. Do not curl 127.0.0.1.'
      : 'TecAdRiseBot host. routine_list, routine_save, routine_delete manage scheduled Routines on this agent. list_dir, read_file, write_file, shell for this workspace. list_peers then message_agent waits and returns { reply }. list_secret_names is names only. show_connector for app accounts. Do not curl 127.0.0.1.',
    tools: tools(agentId, sandboxOn),
  };
  const batch = Array.isArray(body) ? body : [body];
  const replies: JsonRpcReply[] = [];
  for (const msg of batch) {
    const reply = await handleMcpMessage((msg || {}) as JsonRpcMessage, server);
    if (reply) replies.push(reply);
  }
  return { replies };
}
