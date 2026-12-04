import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseCsv, stampNow } from './sample_traces.mjs';

export function failureTag(note) {
  const s = String(note || '').trim();
  if (!s) return '(none)';
  const tagged = s.match(/^([A-Za-z0-9_-]+:)/);
  if (tagged) return tagged[1];
  return s.split(/\s+/)[0];
}

export function countFailures(rows) {
  const labeled = rows.filter((r) => String(r.pass_fail || '').trim() !== '');
  const pass = labeled.filter((r) => /^pass$/i.test(String(r.pass_fail).trim())).length;
  const fail = labeled.filter((r) => /^fail$/i.test(String(r.pass_fail).trim())).length;
  const unclear = labeled.length - pass - fail;
  const counts = new Map();
  for (const r of labeled.filter((row) => /^fail$/i.test(String(row.pass_fail).trim()))) {
    const tag = failureTag(r.failure_note);
    counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  const table = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { labeled: labeled.length, pass, fail, unclear, table };
}

export function formatCountReport(stats, now = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const ts = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}.${p(now.getMilliseconds(), 3)}`;
  const lines = [
    `[${ts} | evals | DONE]: labeled ${stats.labeled}, pass ${stats.pass}, fail ${stats.fail}, unclear ${stats.unclear ?? 0}`,
  ];
  for (const [tag, n] of stats.table) {
    lines.push(`${String(n).padStart(4)}  ${tag}`);
  }
  return `${lines.join('\n')}\n`;
}

export function countFailuresFile(csvPath) {
  const rows = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  return countFailures(rows);
}

function isMain() {
  const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href;
  return entry === import.meta.url;
}

if (isMain()) {
  const csvPath = process.argv[2];
  if (!csvPath) {
    console.error('usage: node tests/evals/count_failures.mjs <labeled.csv>');
    process.exit(1);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const stats = countFailuresFile(csvPath);
  const text = formatCountReport(stats);
  process.stdout.write(text);
  const logs = path.join(root, 'tests', 'evals', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const out = path.join(logs, `failures_${stampNow()}.log`);
  fs.writeFileSync(out, text);
  console.log(`log ${out}`);
}
