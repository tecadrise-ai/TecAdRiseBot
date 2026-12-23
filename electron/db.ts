import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';
import { AGENT_BADGE_COLORS } from '../src/lib/agentColors';
import { THINK_CLOSE, THINK_OPEN, unpackAssistantBody } from '../src/lib/assistantBody';
import { DEFAULT_AGENT_SOUL } from '../src/lib/soul';
import { parseMessageUsage } from '../src/lib/usage';
import {
  bundledDefaultsCandidates,
  resolveBundledDefaultsDir,
  seedBundledSkills as seedSkillFolders,
} from '../src/lib/seedSkills';
import { normalizeAgentId } from '../src/lib/safeFsPath';
import { unreadIncomingCount } from '../src/lib/taskbarBadge';
import { isLoopSchedule } from '../src/lib/schedule';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let SQL: SqlJsStatic | null = null;
let db: Database | null = null;
let dbPath = '';

const AVATAR_COLORS = AGENT_BADGE_COLORS;

export type AgentRow = {
  id: string;
  name: string;
  color: string;
  model: string;
  cursorAgentId: string | null;
  lastSnippet: string | null;
  instructions: string | null;
  config: Record<string, unknown> | null;
  enabled: number;
  hasUnread: boolean;
  createdAt: number;
  updatedAt: number;
};

export type MessageRow = {
  id: string;
  agentId: string;
  role: 'user' | 'assistant' | 'system' | 'interbot';
  content: string;
  meta: string | null;
  createdAt: number;
};

export type RoutineRow = {
  id: string;
  agentId: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: number;
  forceTodos: number;
  workflowId: string | null;
  lastRunAt: number | null;
  createdAt: number;
};

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistDirty = false;
let unreadListener: (() => void) | null = null;

export function setUnreadStateListener(fn: (() => void) | null): void {
  unreadListener = fn;
}

function emitUnreadState(): void {
  try {
    unreadListener?.();
  } catch {
    /* overlay must not break chat */
  }
}

function persist() {
  persistDirty = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushPersist();
  }, 1500);
}

export function flushPersist(): void {
  if (!db || !dbPath || !persistDirty) return;
  persistDirty = false;
  try {
    writeFileAtomic(dbPath, Buffer.from(db.export()));
  } catch (e) {
    persistDirty = true;
    console.error('[TecAdRiseBot] persist failed', e);
  }
}

/** Write to a temp file then rename, so a crash or power loss mid-write never truncates the database. */
function writeFileAtomic(file: string, data: Buffer): void {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch {
    // Antivirus or indexers can briefly lock the target on Windows.
    fs.copyFileSync(tmp, file);
    fs.rmSync(tmp, { force: true });
  }
}

function openDatabaseFile(SQLs: SqlJsStatic, file: string): Database | null {
  if (!fs.existsSync(file)) return null;
  try {
    const candidate = new SQLs.Database(fs.readFileSync(file));
    candidate.exec('SELECT count(*) FROM sqlite_master');
    return candidate;
  } catch (e) {
    console.error('[TecAdRiseBot] unreadable database file', file, e);
    return null;
  }
}

function wasmDir(): string {
  const candidates: string[] = [];
  try {
    // sql.js exports do not include ./package.json, so resolve the JS entry (dist/sql-wasm.js).
    candidates.push(path.dirname(require.resolve('sql.js')));
  } catch {
    /* fall through */
  }
  const appRoot = process.env.APP_ROOT || path.join(__dirname, '..');
  candidates.push(path.join(appRoot, 'node_modules', 'sql.js', 'dist'));
  candidates.push(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'sql.js', 'dist'));
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'sql-wasm.wasm'))) return dir;
  }
  throw new Error(
    'sql-wasm.wasm not found. Expected next to sql.js in node_modules/sql.js/dist.'
  );
}

function tableColumns(table: string): Set<string> {
  const stmt = mustDb().prepare(`PRAGMA table_info(${table})`);
  const cols = new Set<string>();
  while (stmt.step()) {
    const r = stmt.getAsObject();
    cols.add(String(r.name));
  }
  stmt.free();
  return cols;
}

function migrateAgentsSchema(): void {
  const cols = tableColumns('agents');
  if (!cols.has('instructions')) {
    mustDb().run(`ALTER TABLE agents ADD COLUMN instructions TEXT`);
  }
  if (!cols.has('config_json')) {
    mustDb().run(`ALTER TABLE agents ADD COLUMN config_json TEXT`);
  }
  if (!cols.has('enabled')) {
    mustDb().run(`ALTER TABLE agents ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`);
  }
  if (!cols.has('sort_order')) {
    mustDb().run(`ALTER TABLE agents ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
    const stmt = mustDb().prepare(`SELECT id FROM agents ORDER BY updated_at DESC`);
    const ids: string[] = [];
    while (stmt.step()) {
      const r = stmt.getAsObject() as Record<string, unknown>;
      ids.push(String(r.id));
    }
    stmt.free();
    ids.forEach((id, i) => {
      mustDb().run(`UPDATE agents SET sort_order=? WHERE id=?`, [i, id]);
    });
  }
  if (!cols.has('last_incoming_at')) {
    mustDb().run(`ALTER TABLE agents ADD COLUMN last_incoming_at INTEGER NOT NULL DEFAULT 0`);
  }
  if (!cols.has('last_read_at')) {
    mustDb().run(`ALTER TABLE agents ADD COLUMN last_read_at INTEGER NOT NULL DEFAULT 0`);
  }
}

function purgeOrphanWorkflows(): void {
  mustDb().run(
    `DELETE FROM workflow_runs WHERE owner_agent_id NOT IN (SELECT id FROM agents) OR runner_agent_id NOT IN (SELECT id FROM agents)`
  );
  mustDb().run(
    `DELETE FROM workflow_versions WHERE workflow_id IN (SELECT id FROM workflows WHERE owner_agent_id NOT IN (SELECT id FROM agents))`
  );
  mustDb().run(`DELETE FROM workflows WHERE owner_agent_id NOT IN (SELECT id FROM agents)`);
  mustDb().run(
    `UPDATE routines SET workflow_id=NULL WHERE workflow_id IS NOT NULL AND workflow_id NOT IN (SELECT id FROM workflows)`
  );
}

function migrateRoutinesSchema(): void {
  const cols = tableColumns('routines');
  if (!cols.has('force_todos')) {
    mustDb().run(`ALTER TABLE routines ADD COLUMN force_todos INTEGER NOT NULL DEFAULT 0`);
  }
  if (!cols.has('workflow_id')) {
    mustDb().run(`ALTER TABLE routines ADD COLUMN workflow_id TEXT`);
  }
}

/**
 * Fix legacy interbot message prefixes where outgoing used "→ " and incoming used "← ".
 * Outgoing messages should point left ("← ", leaving the chat) and incoming replies right ("→ ").
 * Idempotent: only touches rows whose content prefix disagrees with meta.direction.
 */
function migrateInterbotArrows(): void {
  const stmt = mustDb().prepare(
    `SELECT id, agent_id, content, meta FROM messages WHERE role='interbot' AND meta IS NOT NULL`
  );
  const updates: Array<{ id: string; agentId: string; content: string }> = [];
  while (stmt.step()) {
    const r = stmt.getAsObject() as Record<string, unknown>;
    const content = String(r.content ?? '');
    let dir: unknown;
    try {
      dir = (JSON.parse(String(r.meta)) as { direction?: unknown })?.direction;
    } catch {
      continue;
    }
    if (dir === 'out' && content.startsWith('→ ')) {
      updates.push({ id: String(r.id), agentId: String(r.agent_id), content: `← ${content.slice(2)}` });
    } else if (dir === 'in' && content.startsWith('← ')) {
      updates.push({ id: String(r.id), agentId: String(r.agent_id), content: `→ ${content.slice(2)}` });
    }
  }
  stmt.free();
  if (!updates.length) return;
  const touchedAgents = new Set<string>();
  for (const u of updates) {
    mustDb().run(`UPDATE messages SET content=? WHERE id=?`, [u.content, u.id]);
    touchedAgents.add(u.agentId);
  }
  for (const agentId of touchedAgents) {
    const last = mustDb().prepare(
      `SELECT content FROM messages WHERE agent_id=? ORDER BY created_at DESC LIMIT 1`
    );
    last.bind([agentId]);
    if (last.step()) {
      const row = last.getAsObject() as Record<string, unknown>;
      mustDb().run(`UPDATE agents SET last_snippet=? WHERE id=?`, [
        previewSnippet(String(row.content ?? '')),
        agentId,
      ]);
    }
    last.free();
  }
}

/**
 * Recompute agents.last_snippet for any agent whose stored snippet still has
 * raw <!--tec-think--> markers from earlier versions.
 */
function migrateThinkingSnippets(): void {
  const stmt = mustDb().prepare(
    `SELECT id FROM agents WHERE last_snippet LIKE '%tec-think%'`
  );
  const ids: string[] = [];
  while (stmt.step()) {
    const r = stmt.getAsObject() as Record<string, unknown>;
    ids.push(String(r.id));
  }
  stmt.free();
  for (const id of ids) {
    const snippet = lastContentSnippet(id);
    mustDb().run(`UPDATE agents SET last_snippet=? WHERE id=?`, [snippet, id]);
  }
}

/** Generic helpers for feature modules that own their tables (electron/workflows). */
export function dbAll(sql: string, params: Record<string, unknown> = {}): Record<string, unknown>[] {
  const stmt = mustDb().prepare(sql);
  if (Object.keys(params).length) stmt.bind(params as never);
  const rows: Record<string, unknown>[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as Record<string, unknown>);
  stmt.free();
  return rows;
}

export function dbRun(sql: string, params: unknown[] = []): void {
  mustDb().run(sql, params as never);
  persist();
}

function parseConfig(raw: unknown): Record<string, unknown> | null {
  if (raw == null || raw === '') return null;
  try {
    const v = JSON.parse(String(raw));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    return { value: v };
  } catch {
    return null;
  }
}

function mapAgentRow(r: Record<string, unknown>): AgentRow {
  const lastIncomingAt = Number(r.last_incoming_at ?? 0);
  const lastReadAt = Number(r.last_read_at ?? 0);
  return {
    id: String(r.id),
    name: String(r.name),
    color: String(r.color),
    model: String(r.model),
    cursorAgentId: r.cursor_agent_id != null ? String(r.cursor_agent_id) : null,
    lastSnippet: r.last_snippet != null ? String(r.last_snippet) : null,
    instructions: r.instructions != null ? String(r.instructions) : null,
    config: parseConfig(r.config_json),
    enabled: r.enabled == null ? 1 : Number(r.enabled),
    hasUnread: lastIncomingAt > lastReadAt,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export async function initDb(userDataPath?: string): Promise<void> {
  const base = userDataPath ?? app.getPath('userData');
  fs.mkdirSync(base, { recursive: true });
  dbPath = path.join(base, 'tecadrisebot.db');

  SQL = await initSqlJs({
    locateFile: (file) => path.join(wasmDir(), file),
  });

  const bakPath = `${dbPath}.bak`;
  if (fs.existsSync(dbPath)) {
    let opened: Database | null = openDatabaseFile(SQL, dbPath);
    if (opened) {
      try {
        fs.copyFileSync(dbPath, bakPath);
      } catch (e) {
        console.error('[TecAdRiseBot] database backup failed', e);
      }
    } else {
      let source = '';
      for (const f of [`${dbPath}.tmp`, bakPath]) {
        opened = openDatabaseFile(SQL, f);
        if (opened) {
          source = f;
          break;
        }
      }
      if (!opened) {
        throw new Error(`Database file is damaged and no usable backup was found: ${dbPath}`);
      }
      const aside = `${dbPath}.corrupt-${Date.now()}`;
      fs.renameSync(dbPath, aside);
      fs.copyFileSync(source, dbPath);
      console.error('[TecAdRiseBot] database restored from', source, 'damaged copy kept at', aside);
    }
    db = opened;
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'composer-2.5',
      cursor_agent_id TEXT,
      last_snippet TEXT,
      instructions TEXT,
      config_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      last_incoming_at INTEGER NOT NULL DEFAULT 0,
      last_read_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      meta TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at INTEGER,
      created_at INTEGER NOT NULL,
      force_todos INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_agent ON messages(agent_id, created_at);
    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      definition_json TEXT NOT NULL,
      settings_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_versions (
      workflow_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      definition_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (workflow_id, version)
    );
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      runner_agent_id TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      routine_id TEXT,
      state TEXT NOT NULL,
      run_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_state ON workflow_runs(state, updated_at);
  `);
  migrateAgentsSchema();
  migrateRoutinesSchema();
  migrateInterbotArrows();
  migrateThinkingSnippets();
  purgeOrphanWorkflows();
  persist();
  ensureMemoryDir(base);
  ensureSkillsDir(base);
  seedDefaultMcp();
  void __dirname;
}

function mustDb(): Database {
  if (!db) throw new Error('Database not initialized');
  return db;
}

function previewSnippet(text: string): string {
  const raw = String(text || '');
  const parts = unpackAssistantBody(raw);
  const body = (parts.answer || parts.thinking || raw)
    .replaceAll(THINK_OPEN, '')
    .replaceAll(THINK_CLOSE, '');
  return body
    .replace(/!\[[^\]]*]\((?:data|tecimg):[^)]+\)/g, '[image]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function lastContentSnippet(agentId: string): string | null {
  const stmt = mustDb().prepare(
    `SELECT content FROM messages WHERE agent_id=$aid AND TRIM(content) != '' ORDER BY created_at DESC LIMIT 1`
  );
  stmt.bind({ $aid: agentId });
  if (!stmt.step()) {
    stmt.free();
    return null;
  }
  const snippet = previewSnippet(String(stmt.getAsObject().content ?? ''));
  stmt.free();
  return snippet || null;
}

function nextSortOrder(): number {
  const stmt = mustDb().prepare(`SELECT MAX(sort_order) AS m FROM agents`);
  let m = -1;
  if (stmt.step()) {
    const r = stmt.getAsObject() as Record<string, unknown>;
    if (r.m != null && Number.isFinite(Number(r.m))) m = Number(r.m);
  }
  stmt.free();
  return m + 1;
}

export function listAgents(): AgentRow[] {
  const stmt = mustDb().prepare(
    `SELECT id, name, color, model, cursor_agent_id, last_snippet, instructions, config_json, enabled, last_incoming_at, last_read_at, created_at, updated_at
     FROM agents ORDER BY sort_order ASC, created_at ASC`
  );
  const rows: AgentRow[] = [];
  while (stmt.step()) {
    rows.push(mapAgentRow(stmt.getAsObject() as Record<string, unknown>));
  }
  stmt.free();
  for (const row of rows) {
    if (!row.lastSnippet) row.lastSnippet = lastContentSnippet(row.id);
  }
  return rows;
}

export function getAgent(id: string): AgentRow | null {
  const stmt = mustDb().prepare(
    `SELECT id, name, color, model, cursor_agent_id, last_snippet, instructions, config_json, enabled, last_incoming_at, last_read_at, created_at, updated_at
     FROM agents WHERE id=$id`
  );
  stmt.bind({ $id: id });
  if (!stmt.step()) {
    stmt.free();
    return null;
  }
  const row = mapAgentRow(stmt.getAsObject() as Record<string, unknown>);
  stmt.free();
  return row;
}

export function createAgent(input: {
  id: string;
  name: string;
  model?: string;
  instructions?: string | null;
  config?: Record<string, unknown> | null;
  enabled?: number;
}): AgentRow {
  const now = Date.now();
  const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  const model = input.model ?? 'composer-2.5';
  const instructions = input.instructions ?? DEFAULT_AGENT_SOUL;
  const configJson = input.config != null ? JSON.stringify(input.config) : null;
  const enabled = input.enabled ?? 1;
  const sortOrder = nextSortOrder();
  mustDb().run(
    `INSERT INTO agents (id, name, color, model, cursor_agent_id, last_snippet, instructions, config_json, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
    [input.id, input.name, color, model, instructions, configJson, enabled, sortOrder, now, now]
  );
  persist();
  return getAgent(input.id)!;
}

export function updateAgent(
  id: string,
  patch: Partial<{
    name: string;
    color: string;
    model: string;
    cursorAgentId: string | null;
    lastSnippet: string | null;
    instructions: string | null;
    config: Record<string, unknown> | null;
    enabled: number;
  }>
): AgentRow | null {
  const existing = getAgent(id);
  if (!existing) return null;
  const name = patch.name ?? existing.name;
  const color = patch.color ?? existing.color;
  const model = patch.model ?? existing.model;
  const cursorAgentId = patch.cursorAgentId !== undefined ? patch.cursorAgentId : existing.cursorAgentId;
  const lastSnippet =
    patch.lastSnippet !== undefined
      ? patch.lastSnippet === null
        ? null
        : previewSnippet(patch.lastSnippet)
      : existing.lastSnippet;
  const instructions = patch.instructions !== undefined ? patch.instructions : existing.instructions;
  const config = patch.config !== undefined ? patch.config : existing.config;
  const enabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
  const now = Date.now();
  mustDb().run(
    `UPDATE agents SET name=?, color=?, model=?, cursor_agent_id=?, last_snippet=?, instructions=?, config_json=?, enabled=?, updated_at=? WHERE id=?`,
    [
      name,
      color,
      model,
      cursorAgentId,
      lastSnippet,
      instructions,
      config != null ? JSON.stringify(config) : null,
      enabled,
      now,
      id,
    ]
  );
  persist();
  return getAgent(id);
}

export function reorderAgents(orderedIds: string[]): AgentRow[] {
  const current = listAgents();
  const known = new Set(current.map((a) => a.id));
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of orderedIds) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  for (const a of current) {
    if (!seen.has(a.id)) next.push(a.id);
  }
  const d = mustDb();
  next.forEach((id, i) => {
    d.run(`UPDATE agents SET sort_order=? WHERE id=?`, [i, id]);
  });
  persist();
  return listAgents();
}

export function deleteAgent(id: string): void {
  mustDb().run(`DELETE FROM messages WHERE agent_id=?`, [id]);
  mustDb().run(`DELETE FROM routines WHERE agent_id=?`, [id]);
  mustDb().run(`DELETE FROM workflow_runs WHERE runner_agent_id=? OR owner_agent_id=?`, [id, id]);
  mustDb().run(
    `DELETE FROM workflow_versions WHERE workflow_id IN (SELECT id FROM workflows WHERE owner_agent_id=?)`,
    [id]
  );
  mustDb().run(`DELETE FROM workflows WHERE owner_agent_id=?`, [id]);
  mustDb().run(`DELETE FROM agents WHERE id=?`, [id]);
  persist();
  emitUnreadState();
}

export function clearAgentMessages(id: string): void {
  mustDb().run(`DELETE FROM messages WHERE agent_id=?`, [id]);
  mustDb().run(
    `UPDATE agents SET last_snippet=NULL, cursor_agent_id=NULL, last_incoming_at=0, updated_at=? WHERE id=?`,
    [Date.now(), id]
  );
  persist();
  emitUnreadState();
}

export function markAgentRead(id: string): void {
  mustDb().run(
    `UPDATE agents SET last_read_at=MAX(last_incoming_at, ?) WHERE id=?`,
    [Date.now(), id]
  );
  persist();
  emitUnreadState();
}

/** Unread (sidebar dot + taskbar) — call when a turn is done, not when it starts. */
export function markAgentIncoming(id: string): void {
  const now = Date.now();
  mustDb().run(`UPDATE agents SET last_incoming_at=?, updated_at=? WHERE id=?`, [now, now, id]);
  persist();
  emitUnreadState();
}

export function countUnreadMessages(excludeAgentId?: string | null): number {
  const agents = dbAll(`SELECT id, last_incoming_at, last_read_at FROM agents`).map((r) => ({
    id: String(r.id),
    lastIncomingAt: Number(r.last_incoming_at ?? 0),
    lastReadAt: Number(r.last_read_at ?? 0),
  }));
  const messages = dbAll(
    `SELECT agent_id, role, created_at FROM messages WHERE role IN ('assistant', 'interbot')`
  ).map((r) => ({
    agentId: String(r.agent_id),
    role: String(r.role),
    createdAt: Number(r.created_at),
  }));
  return unreadIncomingCount(messages, agents, excludeAgentId);
}

export function listMessages(
  agentId: string,
  opts?: { limit?: number; before?: number }
): MessageRow[] {
  const limit = opts?.limit ?? 500;
  const before = opts?.before;
  let sql = `SELECT id, agent_id, role, content, meta, created_at FROM messages WHERE agent_id=$aid`;
  const bind: Record<string, string | number> = { $aid: agentId, $lim: limit };
  if (before != null) {
    sql += ` AND created_at < $before`;
    bind.$before = before;
  }
  sql += ` ORDER BY created_at DESC LIMIT $lim`;
  const stmt = mustDb().prepare(sql);
  stmt.bind(bind);
  const rows: MessageRow[] = [];
  while (stmt.step()) {
    const r = stmt.getAsObject();
    rows.push({
      id: String(r.id),
      agentId: String(r.agent_id),
      role: r.role as MessageRow['role'],
      content: String(r.content),
      meta: r.meta != null ? String(r.meta) : null,
      createdAt: Number(r.created_at),
    });
  }
  stmt.free();
  // Return chronological (oldest → newest) for chat UIs
  return rows.reverse();
}

export function getMessage(id: string): MessageRow | null {
  const stmt = mustDb().prepare(
    `SELECT id, agent_id, role, content, meta, created_at FROM messages WHERE id=$id`
  );
  stmt.bind({ $id: id });
  if (!stmt.step()) {
    stmt.free();
    return null;
  }
  const r = stmt.getAsObject();
  stmt.free();
  return {
    id: String(r.id),
    agentId: String(r.agent_id),
    role: r.role as MessageRow['role'],
    content: String(r.content),
    meta: r.meta != null ? String(r.meta) : null,
    createdAt: Number(r.created_at),
  };
}

export function addMessage(msg: Omit<MessageRow, 'createdAt'> & { createdAt?: number }): MessageRow {
  const createdAt = msg.createdAt ?? Date.now();
  mustDb().run(
    `INSERT INTO messages (id, agent_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [msg.id, msg.agentId, msg.role, msg.content, msg.meta, createdAt]
  );
  const snippet = previewSnippet(msg.content);
  if (snippet) {
    mustDb().run(`UPDATE agents SET last_snippet=?, updated_at=? WHERE id=?`, [snippet, createdAt, msg.agentId]);
  } else if (msg.role !== 'user') {
    mustDb().run(`UPDATE agents SET updated_at=? WHERE id=?`, [createdAt, msg.agentId]);
  }
  persist();
  return { ...msg, createdAt };
}

export function updateMessageContent(id: string, content: string): void {
  mustDb().run(`UPDATE messages SET content=? WHERE id=?`, [content, id]);
  const msg = getMessage(id);
  const snippet = msg ? previewSnippet(msg.content) : '';
  if (msg && snippet) {
    const now = Date.now();
    mustDb().run(`UPDATE agents SET last_snippet=?, updated_at=? WHERE id=?`, [
      snippet,
      now,
      msg.agentId,
    ]);
  }
  persist();
}

export function patchMessageMeta(id: string, patch: Record<string, unknown>): void {
  const msg = getMessage(id);
  if (!msg) return;
  let cur: Record<string, unknown> = {};
  if (msg.meta) {
    try {
      const parsed = JSON.parse(msg.meta);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        cur = parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  mustDb().run(`UPDATE messages SET meta=? WHERE id=?`, [JSON.stringify({ ...cur, ...patch }), id]);
  persist();
}

export function formatRoutineUserText(r: { name: string; prompt: string; forceTodos?: number }): string {
  const body = `[Scheduled routine: ${r.name}]\n\n${r.prompt}`;
  if (!r.forceTodos) return body;
  return (
    body +
    '\n\n# Mode: TRIGGER\n' +
    'Turn the tasks below into a todo list using your todo tool, then execute them in order, one step at a time. ' +
    'Report progress and the final result clearly. If a step fails, stop and explain.\n'
  );
}

export function listRoutines(agentId?: string): RoutineRow[] {
  let sql = `SELECT id, agent_id, name, cron, prompt, enabled, force_todos, workflow_id, last_run_at, created_at FROM routines`;
  if (agentId) sql += ` WHERE agent_id=$aid`;
  sql += ` ORDER BY created_at DESC`;
  const stmt = mustDb().prepare(sql);
  if (agentId) stmt.bind({ $aid: agentId });
  const rows: RoutineRow[] = [];
  while (stmt.step()) {
    const r = stmt.getAsObject();
    rows.push({
      id: String(r.id),
      agentId: String(r.agent_id),
      name: String(r.name),
      cron: String(r.cron),
      prompt: String(r.prompt),
      enabled: Number(r.enabled),
      forceTodos: r.force_todos == null ? 0 : Number(r.force_todos),
      workflowId: r.workflow_id ? String(r.workflow_id) : null,
      lastRunAt: r.last_run_at != null ? Number(r.last_run_at) : null,
      createdAt: Number(r.created_at),
    });
  }
  stmt.free();
  return rows;
}

export function getRoutine(id: string): RoutineRow | null {
  return listRoutines().find((r) => r.id === id) ?? null;
}

export function createRoutine(input: {
  id: string;
  agentId: string;
  name: string;
  cron: string;
  prompt: string;
  enabled?: number;
  forceTodos?: number;
  workflowId?: string | null;
}): RoutineRow {
  const now = Date.now();
  const enabled = input.enabled ?? 1;
  const workflowId = input.workflowId || null;
  const forceTodos = input.forceTodos && !workflowId ? 1 : 0;
  mustDb().run(
    `INSERT INTO routines (id, agent_id, name, cron, prompt, enabled, force_todos, workflow_id, last_run_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [input.id, input.agentId, input.name, input.cron, input.prompt, enabled, forceTodos, workflowId, now]
  );
  persist();
  return getRoutine(input.id)!;
}

export function updateRoutine(
  id: string,
  patch: Partial<{
    name: string;
    cron: string;
    prompt: string;
    enabled: number;
    forceTodos: number;
    workflowId: string | null;
    lastRunAt: number | null;
  }>
): RoutineRow | null {
  const existing = getRoutine(id);
  if (!existing) return null;
  const workflowId = patch.workflowId !== undefined ? patch.workflowId || null : existing.workflowId;
  const forceTodos = workflowId
    ? 0
    : patch.forceTodos !== undefined
      ? patch.forceTodos
        ? 1
        : 0
      : existing.forceTodos;
  const cron = patch.cron ?? existing.cron;
  const scheduleChanged =
    patch.cron !== undefined && String(patch.cron).trim() !== String(existing.cron || '').trim();
  const lastRunAt =
    patch.lastRunAt !== undefined
      ? patch.lastRunAt
      : scheduleChanged
        ? Date.now()
        : existing.lastRunAt;
  mustDb().run(
    `UPDATE routines SET name=?, cron=?, prompt=?, enabled=?, force_todos=?, workflow_id=?, last_run_at=? WHERE id=?`,
    [
      patch.name ?? existing.name,
      cron,
      patch.prompt ?? existing.prompt,
      patch.enabled ?? existing.enabled,
      forceTodos,
      workflowId,
      lastRunAt,
      id,
    ]
  );
  persist();
  return getRoutine(id);
}

/** A loop routine's run (or one of its workflow turns) just ended: count the delay from now. */
export function touchLoopRoutine(id: string): void {
  const r = getRoutine(id);
  if (r && isLoopSchedule(r.cron)) updateRoutine(id, { lastRunAt: Date.now() });
}

export function deleteRoutine(id: string): void {
  mustDb().run(`DELETE FROM routines WHERE id=?`, [id]);
  persist();
}

export function getSetting(key: string): string | null {
  const stmt = mustDb().prepare(`SELECT value FROM settings WHERE key=$k`);
  stmt.bind({ $k: key });
  if (stmt.step()) {
    const v = String(stmt.getAsObject().value);
    stmt.free();
    return v;
  }
  stmt.free();
  return null;
}

export function setSetting(key: string, value: string): void {
  mustDb().run(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`, [key, value]);
  persist();
}

export const DEFAULT_MISSED_GRACE_MIN = 15;

// App-wide: how late (minutes) a routine may still fire. Older missed slots are skipped.
export function getMissedGraceMinutes(): number {
  const n = Number(getSetting('routine_missed_grace_min'));
  return Number.isFinite(n) && n >= 0 && getSetting('routine_missed_grace_min') !== null
    ? n
    : DEFAULT_MISSED_GRACE_MIN;
}

export function setMissedGraceMinutes(min: number): number {
  const v = Math.min(1440, Math.max(0, Math.round(Number(min) || 0)));
  setSetting('routine_missed_grace_min', String(v));
  return v;
}

const SIDEBAR_SETTING = 'sidebar_layout_json';

export function getSidebarLayoutRaw(): string {
  return getSetting(SIDEBAR_SETTING) || '{"sections":[],"membership":{}}';
}

export function setSidebarLayoutRaw(json: string): string {
  setSetting(SIDEBAR_SETTING, json);
  return json;
}

export function ensureWorkspacesDir(userDataPath?: string): string {
  const base = userDataPath ?? app.getPath('userData');
  const dir = path.join(base, 'workspaces');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function ensureMemoryDir(userDataPath?: string): string {
  const base = userDataPath ?? app.getPath('userData');
  const dir = path.join(base, 'memory');
  fs.mkdirSync(dir, { recursive: true });
  const indexPath = path.join(dir, 'index.md');
  if (!fs.existsSync(indexPath)) {
    fs.writeFileSync(
      indexPath,
      '# Memory index\n\nShared host memory for all TecAdRiseBot agents. Start here.\n\n- People: (empty)\n- Preferences: (empty)\n- Decisions: (empty)\n',
      'utf8'
    );
  }
  const logPath = path.join(dir, 'log.md');
  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, '# Memory log\n\n', 'utf8');
  }
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
  return dir;
}

function bundledDefaultsDir(): string {
  const appRoot = process.env.APP_ROOT || path.join(__dirname, '..');
  const resourcesPath = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  const found = resolveBundledDefaultsDir(bundledDefaultsCandidates({ appRoot, resourcesPath }));
  return found || path.join(appRoot, 'defaults');
}

function seedBundledSkills(userSkillsDir: string): void {
  try {
    seedSkillFolders(path.join(bundledDefaultsDir(), 'skills'), userSkillsDir);
  } catch (e) {
    console.error('[TecAdRiseBot] failed to seed bundled skills', e);
  }
}

function seedDefaultMcp(): void {
  if (getSetting('mcp_servers_json') != null) return;
  const p = path.join(bundledDefaultsDir(), 'mcp-servers.json');
  if (!fs.existsSync(p)) return;
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    setSetting('mcp_servers_json', JSON.stringify(parsed));
  } catch {
    /* ignore */
  }
}

export function ensureSkillsDir(userDataPath?: string): string {
  const base = userDataPath ?? app.getPath('userData');
  const dir = path.join(base, 'skills');
  fs.mkdirSync(dir, { recursive: true });
  seedBundledSkills(dir);
  const readme = path.join(dir, 'README.md');
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(
      readme,
      '# Skills\n\nOne subfolder per skill. Required file: SKILL.md\n\nExample: skills/seo/SKILL.md\n\nAll agents see a catalog of these folders every turn. When the user says to use a named skill, the agent should read that SKILL.md and follow it.\n',
      'utf8'
    );
  }
  return dir;
}

function skillBlurb(text: string): string {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) {
    const d = fm[1].match(/^description:\s*(.+)$/m);
    if (d) return d[1].replace(/^["']|["']$/g, '').trim().slice(0, 160);
  }
  const line = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s && !s.startsWith('#') && s !== '---');
  return (line || 'Skill').slice(0, 160);
}

export function formatSkillsCatalog(): string {
  const root = ensureSkillsDir();
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const skills: string[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const skillFile = path.join(root, ent.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    let body = '';
    try {
      body = fs.readFileSync(skillFile, 'utf8');
    } catch {
      body = '';
    }
    skills.push(`- ${ent.name}: ${skillBlurb(body)}`);
  }
  return skills.join('\n');
}

export function agentWorkspaceDataPath(agentId: string, userDataPath?: string): string {
  const id = normalizeAgentId(agentId) || '__invalid__';
  const dir = path.join(ensureWorkspacesDir(userDataPath), id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function agentWorkspacePath(agentId: string, userDataPath?: string): string {
  const dir = agentWorkspaceDataPath(agentId, userDataPath);
  const id = normalizeAgentId(agentId) || '__invalid__';
  const base = userDataPath ?? app.getPath('userData');
  const shortRoot = path.join(base, 'w');
  try {
    fs.mkdirSync(shortRoot, { recursive: true });
    const short = path.join(shortRoot, id);
    if (!fs.existsSync(short)) {
      fs.symlinkSync(dir, short, 'junction');
    }
    return short;
  } catch {
    return dir;
  }
}

export type AgentUsageRow = {
  agentId: string;
  name: string;
  color: string;
  replies: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
};

export function listAgentUsage(): AgentUsageRow[] {
  const agents = listAgents();
  const rows = new Map<string, AgentUsageRow>();
  for (const a of agents) {
    rows.set(a.id, {
      agentId: a.id,
      name: a.name,
      color: a.color,
      replies: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
    });
  }
  const stmt = mustDb().prepare(
    `SELECT agent_id, meta FROM messages WHERE role='assistant' AND meta IS NOT NULL`
  );
  while (stmt.step()) {
    const r = stmt.getAsObject();
    const id = String(r.agent_id);
    const row = rows.get(id);
    if (!row) continue;
    const u = parseMessageUsage(r.meta != null ? String(r.meta) : null);
    if (!u) continue;
    row.replies += 1;
    row.inputTokens += Number(u.inputTokens) || 0;
    row.outputTokens += Number(u.outputTokens) || 0;
    row.cacheReadTokens += Number(u.cacheReadTokens) || 0;
    const piece =
      Number(u.totalTokens) ||
      (Number(u.inputTokens) || 0) +
        (Number(u.outputTokens) || 0) +
        (Number(u.cacheReadTokens) || 0) +
        (Number(u.cacheWriteTokens) || 0);
    row.totalTokens += piece;
  }
  stmt.free();
  return Array.from(rows.values()).sort((a, b) => b.totalTokens - a.totalTokens);
}
