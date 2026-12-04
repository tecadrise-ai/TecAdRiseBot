import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stamp = `l4-${Date.now()}`;
const logsDir = path.join(root, 'tests', 'unity-tests', 'logs');
const logFile = path.join(logsDir, `unity-tests_${stamp}.log`);
const xmlFile = path.join(logsDir, `unity-tests_${stamp}.xml`);

const LINE =
  /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) \| (.+) \| (PASS|FAIL|SKIP)\]: \d/;
const SUMMARY =
  /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \| summary \| DONE\]: tests (\d+), pass (\d+), fail (\d+), skipped (\d+)/;

after(() => {
  fs.rmSync(logFile, { force: true });
  fs.rmSync(xmlFile, { force: true });
});

function runMjs(): number {
  const files = [
    'tests/unity-tests/_runner_log_fixtures/pass.test.ts',
    'tests/unity-tests/_runner_log_fixtures/fail.test.ts',
    'tests/unity-tests/_runner_log_fixtures/skip.test.ts',
  ];
  const env = { ...process.env, UNITY_TEST_STAMP: stamp, TEST_LOG_KIND: 'unity-tests' };
  delete env.NODE_OPTIONS;
  for (const k of Object.keys(env)) {
    if (/^NODE_TEST/i.test(k) || k === 'TEST_WORKER_ID') delete env[k];
  }
  try {
    execFileSync(process.execPath, ['tests/unity-tests/run.mjs', ...files], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
    return 0;
  } catch (e) {
    const err = e as { status?: number | null };
    return err.status ?? 1;
  }
}

test('runner log and XML agree on pass, fail and skip', () => {
  const code = runMjs();
  assert.notEqual(code, 0, 'fixture fail must make run.mjs exit non-zero');
  assert.equal(fs.existsSync(logFile), true, logFile);
  assert.equal(fs.existsSync(xmlFile), true, xmlFile);

  const log = fs.readFileSync(logFile, 'utf8');
  const xml = fs.readFileSync(xmlFile, 'utf8');
  const testLines = log
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('Log:') && !l.startsWith('Xml:') && !l.includes('| summary |'));
  const resultLines = testLines.filter((l) => LINE.test(l) || l.startsWith('  '));
  const statusLines = resultLines.filter((l) => LINE.test(l));
  for (const l of statusLines) {
    assert.match(l, LINE);
  }
  assert.equal(statusLines.length, 3);
  const statuses = Object.fromEntries(
    statusLines.map((l) => {
      const m = l.match(LINE);
      return [String(m?.[2]), m?.[3]];
    })
  );
  assert.equal(Object.values(statuses).filter((s) => s === 'PASS').length, 1);
  assert.equal(Object.values(statuses).filter((s) => s === 'FAIL').length, 1);
  assert.equal(Object.values(statuses).filter((s) => s === 'SKIP').length, 1);

  const sum = log.split(/\r?\n/).find((l) => SUMMARY.test(l));
  assert.ok(sum, 'summary line');
  const sm = sum.match(SUMMARY);
  assert.equal(sm?.[1], '3');
  assert.equal(sm?.[2], '1');
  assert.equal(sm?.[3], '1');
  assert.equal(sm?.[4], '1');

  assert.match(xml, /<testsuites\b/);
  assert.match(xml, /<testcase\b[^>]*status="PASS"/);
  assert.match(xml, /<testcase\b[^>]*status="FAIL"/);
  assert.match(xml, /<testcase\b[^>]*status="SKIP"/);
  assert.match(xml, /<failure /);
  assert.match(xml, /<skipped\b/);

  const failName = Object.entries(statuses).find(([, s]) => s === 'FAIL')?.[0] || '';
  assert.match(failName, /fixture fail/);
  assert.match(log, /1 !== 2|Expected values to be strictly equal/);
  assert.match(xml, /1 !== 2|Expected values to be strictly equal/);
});
