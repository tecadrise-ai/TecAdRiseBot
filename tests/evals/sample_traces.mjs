import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { THINK_CLOSE, THINK_OPEN } from '../../src/lib/assistantBody.ts';
import { dateFolder, redactText } from '../../src/lib/workflow/trace.ts';

export const SAMPLE_COLUMNS = [
  'run_id',
  'agent',
  'date',
  'user_message',
  'final_answer',
  'tools_used',
  'status',
  'trace_path',
  'think_chars',
  'steps',
  'pass_fail',
  'failure_note',
];

const TEXT_CAP = 500;

export function stampNow(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

export function appUserData(env = process.env) {
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const profile = String(env.TECADRISE_PROFILE || '').replace(/[^\w-]/g, '');
  return path.join(appData, profile ? `TecAdRiseBot-${profile}` : 'TecAdRiseBot');
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sampleList(items, n, seed) {
  const copy = [...items];
  const rand = mulberry32(seed >>> 0);
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, Math.max(0, Math.min(n, copy.length)));
}

export function csvEscape(v) {
  const s = v == null ? '' : String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows, columns = SAMPLE_COLUMNS) {
  const lines = [columns.join(',')];
  for (const row of rows) {
    lines.push(columns.map((c) => csvEscape(row[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function parseCsv(text) {
  const rows = [];
  let i = 0;
  const s = String(text || '').replace(/^\uFEFF/, '');
  function nextRow() {
    const cells = [];
    if (i >= s.length) return null;
    while (i < s.length) {
      if (s[i] === '"') {
        i += 1;
        let cell = '';
        while (i < s.length) {
          if (s[i] === '"') {
            if (s[i + 1] === '"') {
              cell += '"';
              i += 2;
              continue;
            }
            i += 1;
            break;
          }
          cell += s[i++];
        }
        cells.push(cell);
      } else {
        let cell = '';
        while (i < s.length && s[i] !== ',' && s[i] !== '\n' && s[i] !== '\r') cell += s[i++];
        cells.push(cell);
      }
      if (s[i] === ',') {
        i += 1;
        continue;
      }
      if (s[i] === '\r') i += 1;
      if (s[i] === '\n') i += 1;
      break;
    }
    return cells;
  }
  const header = nextRow();
  if (!header) return [];
  for (;;) {
    const cells = nextRow();
    if (!cells || (cells.length === 1 && cells[0] === '' && i >= s.length)) break;
    if (cells.every((c) => c === '')) continue;
    const row = {};
    header.forEach((h, idx) => {
      row[h] = cells[idx] ?? '';
    });
    rows.push(row);
  }
  return rows;
}

function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function clip(s, secrets) {
  return redactText(asText(s), secrets).slice(0, TEXT_CAP);
}

function clipTail(s, secrets) {
  const red = redactText(asText(s), secrets);
  if (red.length <= TEXT_CAP) return red;
  return red.slice(-TEXT_CAP);
}

/** Strip host think markers. think_chars is the length of removed thinking text. */
export function stripThink(raw) {
  let s = String(raw || '');
  let thinkChars = 0;
  const closed = new RegExp(
    `${THINK_OPEN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${THINK_CLOSE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
    'g'
  );
  s = s.replace(closed, (m) => {
    thinkChars += m.length - THINK_OPEN.length - THINK_CLOSE.length;
    return '';
  });
  const open = s.indexOf(THINK_OPEN);
  if (open >= 0) {
    thinkChars += s.length - open - THINK_OPEN.length;
    s = s.slice(0, open);
  }
  return { answer: s.trim(), thinkChars };
}

function parseJsonl(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const rows = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t));
    } catch {
      /* skip bad line */
    }
  }
  return rows;
}

export function summarizeRun(tracePath, secrets = []) {
  const rows = parseJsonl(tracePath);
  const start = rows.find((r) => r && r.kind === 'START') || {};
  const end = [...rows].reverse().find((r) => r && r.kind === 'END') || {};
  const tools = [];
  for (const r of rows) {
    if (r?.kind === 'TOOL' && r.name) tools.push(String(r.name));
  }
  if (Array.isArray(end.tool_calls)) {
    for (const t of end.tool_calls) {
      const n = typeof t === 'string' ? t : t && t.name;
      if (n && !tools.includes(String(n))) tools.push(String(n));
    }
  }
  const llm = [...rows].reverse().find((r) => r && r.kind === 'LLM');
  const parts = path.normalize(tracePath).split(path.sep);
  const unit = parts.length >= 2 ? parts[parts.length - 2] : '';
  const wrIdx = parts.lastIndexOf('workflow-runs');
  const date =
    wrIdx >= 0 && parts[wrIdx + 1] ? parts[wrIdx + 1] : parts.length >= 3 ? parts[parts.length - 3] : '';
  const agent = String(start.workflow || start.agent || end.workflow || end.agent || '');
  return {
    run_id: String(start.run_id || start.turn_id || end.run_id || end.turn_id || unit),
    agent,
    date,
    user_message: clip(start.user || start.prompt || start.input || end.input || '', secrets),
    final_answer: clip(end.output || end.answer || end.text || end.error || llm?.content || '', secrets),
    tools_used: clip(tools.join('|'), secrets),
    status: clip(end.status || '', secrets),
    trace_path: tracePath,
    think_chars: '0',
    steps: '',
    pass_fail: '',
    failure_note: '',
  };
}

export function listTraceRuns(userData, days = 14, now = Date.now()) {
  const root = path.join(userData, 'workflow-runs');
  const out = [];
  if (!fs.existsSync(root)) return out;
  const cutoff = dateFolder(now - days * 24 * 60 * 60 * 1000);
  for (const day of fs.readdirSync(root, { withFileTypes: true })) {
    if (!day.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(day.name)) continue;
    if (day.name < cutoff) continue;
    const dayDir = path.join(root, day.name);
    for (const unit of fs.readdirSync(dayDir, { withFileTypes: true })) {
      if (!unit.isDirectory()) continue;
      const file = path.join(dayDir, unit.name, 'run.jsonl');
      if (fs.existsSync(file)) out.push({ date: day.name, unit: unit.name, trace_path: file });
    }
  }
  return out;
}

export function dbPathFor(userData) {
  return path.join(userData, 'tecadrisebot.db');
}

function parseMeta(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return {};
  }
}

function toolsFromMeta(meta) {
  const o = parseMeta(meta);
  const used = o.used ?? o.tools ?? o.tools_used;
  if (Array.isArray(used)) return used.map((t) => (typeof t === 'string' ? t : t && t.name)).filter(Boolean);
  if (typeof used === 'string' && used) return used.split(/[|,]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function statusFromMeta(meta, content) {
  const o = parseMeta(meta);
  if (o.error || o.todoError || o.failed === true || o.status === 'error' || o.status === 'FAILED') return 'error';
  if (/^(Error:|Agent error:)/i.test(String(content || '').trim())) return 'error';
  return 'ok';
}

function lastStepReport(run) {
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s) continue;
    if (s.result) return s.result;
    if (s.error) return s.error;
    if (s.verdict && s.verdict.reason) return s.verdict.reason;
  }
  return run?.blockedReason || '';
}

function workflowUserMessage(run) {
  const name = String(run.workflowName || run.definition?.name || '').trim();
  const defs = Array.isArray(run.definition?.steps) ? run.definition.steps : [];
  const idx = Number.isInteger(run.currentIndex) ? run.currentIndex : 0;
  const title = String(defs[idx]?.title || defs[0]?.title || '').trim();
  if (name && title) return `${name} — ${title}`;
  return name || title || String(run.input || '');
}

function stepsSummary(run) {
  const states = Array.isArray(run.steps) ? run.steps : [];
  const defs = Array.isArray(run.definition?.steps) ? run.definition.steps : [];
  const total = defs.length || states.length;
  const done = states.filter((s) => s && (s.status === 'passed' || s.status === 'skipped')).length;
  return `${done}/${total}`;
}

function openDbReadOnly(dbPath) {
  return new DatabaseSync(dbPath, { readOnly: true });
}

function cutoffMs(days, now) {
  return now - days * 24 * 60 * 60 * 1000;
}

export function listChatRows(userData, days = 14, now = Date.now(), secrets = []) {
  const dbPath = dbPathFor(userData);
  const out = [];
  if (!fs.existsSync(dbPath)) return out;
  const db = openDbReadOnly(dbPath);
  try {
    const cutoff = cutoffMs(days, now);
    const messages = db
      .prepare(
        `SELECT m.id, m.agent_id, m.role, m.content, m.meta, m.created_at, a.name AS agent_name
         FROM messages m
         LEFT JOIN agents a ON a.id = m.agent_id
         WHERE m.role != 'interbot'
         ORDER BY m.agent_id, m.created_at, m.id`
      )
      .all();
    const byAgent = new Map();
    for (const m of messages) {
      const aid = String(m.agent_id);
      if (!byAgent.has(aid)) byAgent.set(aid, []);
      byAgent.get(aid).push(m);
    }
    for (const group of byAgent.values()) {
      for (let i = 0; i < group.length; i++) {
        const user = group[i];
        if (user.role !== 'user') continue;
        if (Number(user.created_at) < cutoff) continue;
        let assistant = null;
        for (let j = i + 1; j < group.length; j++) {
          if (group[j].role === 'assistant') {
            assistant = group[j];
            break;
          }
          if (group[j].role === 'user') break;
        }
        const meta = assistant?.meta;
        const rawAnswer = assistant ? assistant.content : '';
        const stripped = stripThink(rawAnswer);
        let status = statusFromMeta(meta, stripped.answer);
        if (!stripped.answer && status === 'ok') status = 'empty';
        out.push({
          run_id: String(user.id),
          agent: String(assistant?.agent_name || user.agent_name || ''),
          date: dateFolder(Number(user.created_at)),
          user_message: clip(user.content, secrets),
          final_answer: clipTail(stripped.answer, secrets),
          tools_used: clip(toolsFromMeta(meta).join('|'), secrets),
          status,
          trace_path: `${dbPath}#messages/${user.id}`,
          think_chars: String(stripped.thinkChars),
          steps: '',
          pass_fail: '',
          failure_note: '',
        });
      }
    }
  } finally {
    db.close();
  }
  return out;
}

export function listWorkflowRows(userData, days = 14, now = Date.now(), secrets = []) {
  const dbPath = dbPathFor(userData);
  const out = [];
  if (!fs.existsSync(dbPath)) return out;
  const db = openDbReadOnly(dbPath);
  try {
    const cutoff = cutoffMs(days, now);
    const rows = db
      .prepare(
        `SELECT wr.id, wr.state, wr.run_json, wr.created_at, wr.runner_agent_id, a.name AS agent_name
         FROM workflow_runs wr
         LEFT JOIN agents a ON a.id = wr.runner_agent_id
         WHERE wr.created_at >= ?
         ORDER BY wr.created_at, wr.id`
      )
      .all(cutoff);
    for (const r of rows) {
      let run = {};
      try {
        run = JSON.parse(String(r.run_json || '{}'));
      } catch {
        run = {};
      }
      out.push({
        run_id: String(r.id),
        agent: String(r.agent_name || run.workflowName || r.runner_agent_id || ''),
        date: dateFolder(Number(r.created_at)),
        user_message: clip(workflowUserMessage(run), secrets),
        final_answer: clipTail(lastStepReport(run), secrets),
        tools_used: '',
        status: String(r.state || run.state || ''),
        trace_path: `${dbPath}#workflow_runs/${r.id}`,
        think_chars: '0',
        steps: stepsSummary(run),
        pass_fail: '',
        failure_note: '',
      });
    }
  } finally {
    db.close();
  }
  return out;
}

export function listSampleRows(opts) {
  const days = opts.days ?? 14;
  const secrets = opts.secrets || [];
  const userData = opts.userData || appUserData();
  const now = opts.now ?? Date.now();
  const source = opts.source || 'chats';
  if (source === 'traces') {
    return listTraceRuns(userData, days, now).map((p) => summarizeRun(p.trace_path, secrets));
  }
  if (source === 'workflows') return listWorkflowRows(userData, days, now, secrets);
  if (source === 'chats') return listChatRows(userData, days, now, secrets);
  throw new Error(`unknown --source ${source} (use chats|workflows|traces)`);
}

export function sampleTraces(opts) {
  const n = opts.n ?? 30;
  const seed = opts.seed ?? 1;
  const found = listSampleRows(opts);
  return sampleList(found, n, seed);
}

export function writeSampleCsv(rows, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, toCsv(rows));
  return outPath;
}

function parseArgs(argv) {
  const out = { n: 30, seed: 1, days: 14, secrets: [], source: 'chats' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--n') out.n = Number(next());
    else if (a === '--seed') out.seed = Number(next());
    else if (a === '--days') out.days = Number(next());
    else if (a === '--source') out.source = String(next());
    else if (a === '--user-data') out.userData = next();
    else if (a === '--out') out.out = next();
    else if (a === '--secret') out.secrets.push(next());
  }
  return out;
}

function isMain() {
  const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href;
  return entry === import.meta.url;
}

if (isMain()) {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const stamp = stampNow();
  const out = args.out || path.join(root, 'tests', 'evals', 'labels', `sample_${stamp}.csv`);
  const found = listSampleRows(args);
  const rows = sampleList(found, args.n ?? 30, args.seed ?? 1);
  writeSampleCsv(rows, out);
  const dates = rows.map((r) => r.date).filter(Boolean).sort();
  console.log(`source ${args.source || 'chats'}`);
  console.log(`found ${found.length}`);
  console.log(`sampled ${rows.length}`);
  console.log(`date_range ${dates[0] || '-'} .. ${dates[dates.length - 1] || '-'}`);
  console.log(`csv ${out}`);
}
