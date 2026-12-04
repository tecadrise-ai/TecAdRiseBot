import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SUITES = ['unity-tests', 'integration', 'security'];
const LOG_KINDS = [...SUITES, 'e2e', 'load'];
const extra = process.argv.slice(2);

function stampNow() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

// Every run writes into tests/<suite>/logs. A full run (no args) runs each suite in turn.
function suiteOf(globs) {
  if (process.env.TEST_LOG_KIND) return process.env.TEST_LOG_KIND;
  const hit = LOG_KINDS.find((s) => globs.every((g) => String(g).replace(/\\/g, '/').includes(`tests/${s}/`)));
  return hit || 'unity-tests';
}

function prune(logs, kind, keep = 30) {
  for (const ext of ['.log', '.xml']) {
    fs.readdirSync(logs)
      .filter((f) => f.startsWith(`${kind}_`) && f.endsWith(ext))
      .map((f) => ({ f, t: fs.statSync(path.join(logs, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(keep)
      .forEach(({ f }) => fs.rmSync(path.join(logs, f), { force: true }));
  }
  if (kind === 'e2e') {
    fs.readdirSync(logs)
      .filter((f) => f.endsWith('.png'))
      .map((f) => ({ f, t: fs.statSync(path.join(logs, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(keep)
      .forEach(({ f }) => fs.rmSync(path.join(logs, f), { force: true }));
  }
}

function runSuite(kind, globs, stamp) {
  const logs = path.join(root, 'tests', kind, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const log = path.join(logs, `${kind}_${stamp}.log`);
  const xml = path.join(logs, `${kind}_${stamp}.xml`);
  const leftover = path.join(logs, 'junit.xml');
  if (fs.existsSync(leftover)) fs.rmSync(leftover, { force: true });
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        '--experimental-strip-types',
        '--experimental-sqlite',
        '--experimental-test-module-mocks',
        '--no-warnings',
        '--test',
        '--test-reporter=./tests/unity-tests/reporter.mjs',
        '--test-reporter-destination=stdout',
        '--test-reporter=./tests/unity-tests/reporter.mjs',
        `--test-reporter-destination=${log}`,
        '--test-reporter=./tests/unity-tests/junitReporter.mjs',
        `--test-reporter-destination=${xml}`,
        ...globs,
      ],
      { cwd: root, stdio: 'inherit', env: { ...process.env, UNITY_TEST_STAMP: stamp } }
    );
    child.on('exit', (code, signal) => {
      prune(logs, kind);
      console.log(`Log: ${path.relative(root, log)}`);
      console.log(`Xml: ${path.relative(root, xml)}`);
      resolve(signal ? 1 : code ?? 1);
    });
  });
}

const stamp = process.env.UNITY_TEST_STAMP || stampNow();
let exitCode = 0;
if (extra.length) {
  exitCode = await runSuite(suiteOf(extra), extra, stamp);
} else {
  for (const kind of SUITES) {
    const code = await runSuite(kind, [`tests/${kind}/*.test.ts`], stamp);
    if (code !== 0) exitCode = code;
  }
}
process.exit(exitCode);