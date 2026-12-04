import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

fs.mkdirSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'logs'), { recursive: true });

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

function fmtTs(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function fmtDur(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '0.0ms';
  if (n >= 1000) return `${(n / 1000).toFixed(2)}s`;
  return `${n.toFixed(1)}ms`;
}

function fileLabel(file) {
  if (!file) return '';
  return path.basename(file).replace(/\.ts$/i, '');
}

function isSuite(data) {
  return data?.details?.type === 'suite';
}

function firstTestFrame(err, data) {
  const stack = String(err?.stack || err?.cause?.stack || '');
  const lines = stack.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /\.test\.ts/.test(l));
  if (hit) return hit;
  const at = lines.find((l) => /\bat\s+/.test(l));
  if (at) return at;
  if (data?.file) {
    const loc = [data.file, data.line, data.column].filter((x) => x != null && x !== '').join(':');
    return loc;
  }
  return '';
}

function assertionMessage(err) {
  if (!err) return 'failed';
  return String(err.message || err).replace(/\s+/g, ' ').trim() || 'failed';
}

function line(name, status, ms) {
  return `[${fmtTs()} | ${name} | ${status}]: ${fmtDur(ms)}\n`;
}

export default async function* reporter(source) {
  const stack = [];
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let todo = 0;
  const t0 = Date.now();

  for await (const event of source) {
    const { type, data } = event;
    if (type === 'test:start' && data) {
      stack.length = data.nesting;
      stack[data.nesting] = data.name;
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (!data || isSuite(data)) continue;

    const file = fileLabel(data.file);
    const suites = stack.slice(0, data.nesting).filter(Boolean);
    const head = [file, ...suites].filter(Boolean).join('/');
    const name = `${head} > ${data.name}`;
    const ms = data.details?.duration_ms;

    if (data.skip !== undefined && data.skip !== false) {
      skipped += 1;
      yield line(name, 'SKIP', ms);
      continue;
    }
    if (data.todo !== undefined && data.todo !== false) {
      todo += 1;
      yield line(name, 'TODO', ms);
      continue;
    }
    if (type === 'test:pass') {
      pass += 1;
      yield line(name, 'PASS', ms);
      continue;
    }
    fail += 1;
    yield line(name, 'FAIL', ms);
    const err = data.details?.error;
    yield `  ${assertionMessage(err)}\n`;
    const frame = firstTestFrame(err, data);
    if (frame) yield `  ${frame}\n`;
  }

  const tests = pass + fail + skipped + todo;
  const extra = todo ? `, todo ${todo}` : '';
  yield `[${fmtTs()} | summary | DONE]: tests ${tests}, pass ${pass}, fail ${fail}, skipped ${skipped}${extra}, ${fmtDur(Date.now() - t0)}\n`;
}
