// JUnit XML reporter with the same per-test info as the .log lines:
// file, name, status (PASS/FAIL/SKIP/TODO), wall-clock start, duration, failure message and stack.
import path from 'node:path';

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

function fmtTs(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function esc(s) {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sec(ms) {
  const n = Number(ms);
  return Number.isFinite(n) ? (n / 1000).toFixed(6) : '0';
}

export default async function* junitReporter(source) {
  const stack = [];
  const started = new Map();
  const files = new Map();
  const t0 = Date.now();
  const runStarted = fmtTs();

  for await (const event of source) {
    const { type, data } = event;
    if (!data) continue;
    const key = `${data.file}|${data.nesting}|${data.name}`;
    if (type === 'test:start') {
      stack.length = data.nesting;
      stack[data.nesting] = data.name;
      started.set(key, fmtTs());
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite') continue;

    const file = data.file ? path.basename(data.file).replace(/\.ts$/i, '') : 'unknown';
    const suites = stack.slice(0, data.nesting).filter(Boolean);
    const status =
      data.skip !== undefined && data.skip !== false ? 'SKIP'
      : data.todo !== undefined && data.todo !== false ? 'TODO'
      : type === 'test:pass' ? 'PASS' : 'FAIL';
    const err = data.details?.error;
    const tc = {
      name: [...suites, data.name].join(' / '),
      status,
      started: started.get(key) || fmtTs(),
      ms: data.details?.duration_ms ?? 0,
      message: status === 'FAIL' ? String(err?.cause?.message || err?.message || err || 'failed') : '',
      stack: status === 'FAIL' ? String(err?.cause?.stack || err?.stack || '') : '',
    };
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(tc);
  }

  const all = [...files.values()].flat();
  const count = (list, s) => list.filter((t) => t.status === s).length;
  const sumMs = (list) => list.reduce((a, t) => a + Number(t.ms || 0), 0);

  let out = '<?xml version="1.0" encoding="utf-8"?>\n';
  out += `<testsuites name="tecadrisebot" started="${esc(runStarted)}" tests="${all.length}" failures="${count(all, 'FAIL')}" skipped="${count(all, 'SKIP') + count(all, 'TODO')}" time="${sec(Date.now() - t0)}">\n`;
  for (const [file, list] of files) {
    out += `  <testsuite name="${esc(file)}" tests="${list.length}" failures="${count(list, 'FAIL')}" skipped="${count(list, 'SKIP') + count(list, 'TODO')}" time="${sec(sumMs(list))}">\n`;
    for (const t of list) {
      const attrs = `classname="${esc(file)}" name="${esc(t.name)}" status="${t.status}" started="${esc(t.started)}" time="${sec(t.ms)}"`;
      if (t.status === 'PASS') {
        out += `    <testcase ${attrs}/>\n`;
      } else if (t.status === 'FAIL') {
        out += `    <testcase ${attrs}>\n      <failure message="${esc(t.message)}">${esc(t.stack)}</failure>\n    </testcase>\n`;
      } else {
        out += `    <testcase ${attrs}>\n      <skipped message="${t.status}"/>\n    </testcase>\n`;
      }
    }
    out += '  </testsuite>\n';
  }
  out += '</testsuites>\n';
  yield out;
}