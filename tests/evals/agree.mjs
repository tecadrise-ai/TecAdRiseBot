import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHECKS, CHECK_NAMES } from './checks.mjs';
import { parseCsv, stampNow } from './sample_traces.mjs';

export const NOTE_TO_CHECK = {
  'provider-limit:': 'providerLimit',
  'empty-answer:': 'emptyAnswer',
  'unfinished:': 'unfinished',
  'stalled:': 'stalledWorkflow',
};

export function expectedCheck(note) {
  const s = String(note || '').trim().toLowerCase();
  for (const [tag, name] of Object.entries(NOTE_TO_CHECK)) {
    if (s.startsWith(tag)) return name;
  }
  return null;
}

export function agreeOnRows(rows, checkName) {
  const fn = CHECKS[checkName];
  let tp = 0;
  let fp = 0;
  let fnNeg = 0;
  let tn = 0;
  const disagree = [];
  for (const row of rows) {
    const expectedFail = expectedCheck(row.failure_note) === checkName;
    const actualFail = fn(row).pass === false;
    if (expectedFail && actualFail) tp += 1;
    else if (!expectedFail && actualFail) {
      fp += 1;
      disagree.push(String(row.run_id || ''));
    } else if (expectedFail && !actualFail) {
      fnNeg += 1;
      disagree.push(String(row.run_id || ''));
    } else tn += 1;
  }
  const n = tp + fp + fnNeg + tn;
  const pct = n ? ((tp + tn) / n) * 100 : 100;
  return { check: checkName, tp, fp, fn: fnNeg, tn, n, agreement: pct, disagree };
}

function isMain() {
  const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href;
  return entry === import.meta.url;
}

if (isMain()) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const labels = path.join(root, 'tests', 'evals', 'labels');
  const files = [
    path.join(labels, 'labeled_chats_2026-12-04_v2.csv'),
    path.join(labels, 'labeled_workflows_2026-12-04.csv'),
  ];
  const lines = [];
  for (const file of files) {
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    lines.push(`# ${path.basename(file)}  n=${rows.length}`);
    for (const name of CHECK_NAMES) {
      const s = agreeOnRows(rows, name);
      const line = `${name}: TP ${s.tp} FP ${s.fp} FN ${s.fn} TN ${s.tn}  agreement ${s.agreement.toFixed(1)}%`;
      lines.push(line);
      if (s.agreement < 90 && s.disagree.length) {
        lines.push(`  disagree run_ids: ${s.disagree.join(', ')}`);
      }
    }
  }
  const text = `${lines.join('\n')}\n`;
  process.stdout.write(text);
  const logs = path.join(root, 'tests', 'evals', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const stamp = stampNow();
  const out = path.join(logs, `agree_${stamp}.log`);
  fs.writeFileSync(out, text);
  console.log(`log ${out}`);
}
