import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const extra = process.argv.slice(2);
const globs = extra.length ? extra : ['tests/unity-tests/*.test.ts', 'tests/integration/*.test.ts'];
const onlyIntegration = globs.length > 0 && globs.every((g) => String(g).includes('integration'));
const kind = process.env.TEST_LOG_KIND || (onlyIntegration ? 'integration' : 'unity-tests');
const logs = path.join(root, 'tests', kind, 'logs');
fs.mkdirSync(logs, { recursive: true });

function stampNow() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

const stamp = process.env.UNITY_TEST_STAMP || stampNow();
const xml = path.join(logs, `${kind}_${stamp}.xml`);
const leftover = path.join(logs, 'junit.xml');
if (fs.existsSync(leftover)) fs.rmSync(leftover, { force: true });

const child = spawn(
  process.execPath,
  [
    '--experimental-strip-types',
    '--experimental-test-module-mocks',
    '--no-warnings',
    '--test',
    '--test-reporter=./tests/unity-tests/reporter.mjs',
    '--test-reporter-destination=stdout',
    '--test-reporter=junit',
    `--test-reporter-destination=${xml}`,
    ...globs,
  ],
  { cwd: root, stdio: 'inherit' }
);

child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 1);
});
