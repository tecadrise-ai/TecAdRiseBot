import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHECKS, CHECK_NAMES } from './checks.mjs';
import { parseCsv, stampNow } from './sample_traces.mjs';

function fmtTs(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function isWorkflowSample(rows) {
  if (!rows.length) return false;
  const n = rows.filter((r) => /^\d+\/\d+$/.test(String(r.steps || ''))).length;
  return n >= Math.ceil(rows.length / 2);
}

export function newestSamples(labelsDir) {
  if (!fs.existsSync(labelsDir)) return [];
  const files = fs
    .readdirSync(labelsDir)
    .filter((f) => /^sample_.*\.csv$/i.test(f))
    .map((f) => {
      const p = path.join(labelsDir, f);
      return { path: p, mtime: fs.statSync(p).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  let chats = null;
  let workflows = null;
  for (const f of files) {
    const rows = parseCsv(fs.readFileSync(f.path, 'utf8'));
    if (isWorkflowSample(rows)) {
      if (!workflows) workflows = f.path;
    } else if (!chats) chats = f.path;
    if (chats && workflows) break;
  }
  return [chats, workflows].filter(Boolean);
}

export function runEvals(rows) {
  const lines = [];
  const perCheck = {};
  const perAgent = {};
  for (const name of CHECK_NAMES) {
    perCheck[name] = { fail: 0, n: 0 };
  }
  const details = [];
  for (const row of rows) {
    const agent = String(row.agent || '(none)');
    if (!perAgent[agent]) perAgent[agent] = { fail: 0, n: 0 };
    for (const name of CHECK_NAMES) {
      const res = CHECKS[name](row);
      perCheck[name].n += 1;
      perAgent[agent].n += 1;
      const ok = res.pass !== false;
      if (!ok) {
        perCheck[name].fail += 1;
        perAgent[agent].fail += 1;
      }
      const verdict = ok ? 'PASS' : 'FAIL';
      lines.push(
        `[${fmtTs()} | evals | ${name} | ${verdict}]: ${row.run_id || ''} ${res.reason}`
      );
      details.push({ run_id: row.run_id, agent, check: name, pass: ok, reason: res.reason });
    }
  }
  for (const name of CHECK_NAMES) {
    const { fail, n } = perCheck[name];
    const pct = n ? ((fail / n) * 100).toFixed(1) : '0.0';
    lines.push(`fail ${fail} of ${n} (${pct}%)  ${name}`);
  }
  lines.push('per-agent:');
  const agents = Object.keys(perAgent).sort(
    (a, b) => perAgent[b].fail - perAgent[a].fail || a.localeCompare(b)
  );
  for (const a of agents) {
    const { fail, n } = perAgent[a];
    lines.push(`  ${a}: fail ${fail} of ${n}`);
  }
  return { text: `${lines.join('\n')}\n`, perCheck, perAgent, details };
}

function parseArgs(argv) {
  const out = { csv: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--csv') out.csv.push(argv[++i]);
  }
  return out;
}

function isMain() {
  const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href;
  return entry === import.meta.url;
}

if (isMain()) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const labels = path.join(root, 'tests', 'evals', 'labels');
  const args = parseArgs(process.argv.slice(2));
  const files = args.csv.length ? args.csv : newestSamples(labels);
  if (!files.length) {
    console.error('no sample csv found');
    process.exit(1);
  }
  const chunks = [];
  const json = { files: [], perCheck: {}, perAgent: {}, details: [] };
  for (const file of files) {
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    const result = runEvals(rows);
    chunks.push(`# ${file}\n${result.text}`);
    json.files.push(file);
    json.details.push(...result.details);
    for (const [k, v] of Object.entries(result.perCheck)) {
      if (!json.perCheck[k]) json.perCheck[k] = { fail: 0, n: 0 };
      json.perCheck[k].fail += v.fail;
      json.perCheck[k].n += v.n;
    }
    for (const [k, v] of Object.entries(result.perAgent)) {
      if (!json.perAgent[k]) json.perAgent[k] = { fail: 0, n: 0 };
      json.perAgent[k].fail += v.fail;
      json.perAgent[k].n += v.n;
    }
  }
  const text = chunks.join('\n');
  process.stdout.write(text);
  const logs = path.join(root, 'tests', 'evals', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const stamp = stampNow();
  fs.writeFileSync(path.join(logs, `evals_${stamp}.log`), text);
  fs.writeFileSync(path.join(logs, `evals_${stamp}.json`), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`log tests/evals/logs/evals_${stamp}.log`);
}
