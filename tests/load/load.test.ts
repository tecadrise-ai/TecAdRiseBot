import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dateFolder } from '../../src/lib/workflow/trace.ts';
import { runWithTrace, traceEnd, traceStart } from '../../src/lib/trace/runtime.ts';
import { startFakeLlm, textReply } from '../integration/fakes/fakeLlm.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const logs = path.join(root, 'tests', 'load', 'logs');
fs.mkdirSync(logs, { recursive: true });

const electron = {
  app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false, setAppUserModelId() {} },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8'),
  },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

const cp = {
  getPublicSettings: () => ({ hasApiKey: true, accountName: 'Local', selectedModel: 'composer-2.5', apiPort: 0 }),
  getApiPort: () => 0,
  setApiPort: () => undefined,
  getBaseUrl: () => 'http://127.0.0.1:0',
  getCatalog: () => ({ name: 'TecAdRiseBot' }),
};
mock.module(pathToFileURL(path.join(root, 'electron/controlPlane.ts')).href, { namedExports: cp, defaultExport: cp });
const empty = { handleMcp: async () => null };
mock.module(pathToFileURL(path.join(root, 'electron/workflows/service.ts')).href, { namedExports: empty, defaultExport: empty });
mock.module(pathToFileURL(path.join(root, 'electron/hostMcp.ts')).href, { namedExports: { handleHostMcp: async () => null }, defaultExport: {} });
mock.module(pathToFileURL(path.join(root, 'electron/zohoMail.ts')).href, { namedExports: { handleZohoMcp: async () => null }, defaultExport: {} });
mock.module(pathToFileURL(path.join(root, 'electron/connectors.ts')).href, {
  namedExports: { handleFalMcp: async () => null, handleGithubMcp: async () => null },
  defaultExport: {},
});
mock.module(pathToFileURL(path.join(root, 'electron/trace/write.ts')).href, {
  namedExports: { runWithTrace: async (_s: unknown, fn: () => unknown) => fn(), scopeFromHeaders: () => null },
  defaultExport: {},
});

const api = await import('../../electron/httpApi.ts');
const { runByokCompletion } = await import('../../electron/byok/runner.ts');
const info = await api.startHttpApi(0);

const closers: Array<() => Promise<void>> = [];
const dirs: string[] = [];

after(async () => {
  await api.stopHttpApi();
  while (closers.length) {
    const c = closers.pop();
    if (c) await c().catch(() => undefined);
  }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function stampNow() {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

const metricsStamp = process.env.UNITY_TEST_STAMP || stampNow();

type Metrics = {
  test: string;
  requests: number;
  concurrency: number;
  errors: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  total_ms: number;
};

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

function writeMetrics(row: Metrics): void {
  const file = path.join(logs, `load_${metricsStamp}_metrics.json`);
  let rows: Metrics[] = [];
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (Array.isArray(parsed)) rows = parsed as Metrics[];
    } catch {
      rows = [];
    }
  }
  rows.push(row);
  fs.writeFileSync(file, `${JSON.stringify(rows, null, 2)}\n`);
}

function get(pathname: string): Promise<{ status: number; ms: number; err?: string }> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const r = http.request(
      {
        hostname: '127.0.0.1',
        port: info.port,
        path: pathname,
        method: 'GET',
        headers: { Host: `127.0.0.1:${info.port}` },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode || 0, ms: performance.now() - t0 }));
      }
    );
    r.on('error', (e) => resolve({ status: 0, ms: performance.now() - t0, err: String(e) }));
    r.end();
  });
}

async function pool<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, () => worker()));
  return out;
}

function jsonlPath(base: string, agentId: string, unitId: string, createdAt: number): string {
  return path.join(base, 'workspaces', agentId, 'trace', dateFolder(createdAt), unitId, 'run.jsonl');
}

function readKinds(file: string): string[] {
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => (JSON.parse(l) as { kind: string }).kind);
}

test('load: local HTTP API handles 200 requests at 20 concurrent', async () => {
  const n = 200;
  const concurrency = 20;
  const t0 = performance.now();
  const results = await pool([...Array(n).keys()], concurrency, () => get('/api/settings'));
  const total_ms = performance.now() - t0;
  const errors = results.filter((r) => r.err || r.status < 200 || r.status >= 300).length;
  const lat = results.map((r) => r.ms).sort((a, b) => a - b);
  const p50_ms = pct(lat, 50);
  const p95_ms = pct(lat, 95);
  const max_ms = lat[lat.length - 1] || 0;
  writeMetrics({ test: 'load: local HTTP API handles 200 requests at 20 concurrent', requests: n, concurrency, errors, p50_ms, p95_ms, max_ms, total_ms });
  assert.equal(errors, 0);
  assert.ok(p95_ms < 200, `p95 ${p95_ms} ms >= 200 ms`);
});

test("load: 10 parallel fake agent turns don't mix up results", async () => {
  const n = 10;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'load-byok-'));
  dirs.push(base);
  const createdAt = Date.now();
  const t0 = performance.now();
  const jobs = await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      const turn0 = performance.now();
      const answer = `load-answer-${i}`;
      const agentId = `load-a${i}`;
      const unitId = `u${i}`;
      const fake = await startFakeLlm([textReply(answer)]);
      closers.push(fake.close);
      const out = await runWithTrace({ agentId, unitId, createdAt, baseDir: base, secrets: ['test-key'] }, async () => {
        traceStart({ source: 'user' });
        const r = await runByokCompletion({
          agentId,
          providerId: `p${i}`,
          provider: { id: `p${i}`, name: 'FakeLLM', baseUrl: fake.baseUrl, apiKey: 'test-key', models: 'test-model' },
          modelId: 'test-model',
          system: 'sys',
          user: `say ${answer}`,
          onDelta: () => undefined,
          shouldStop: () => false,
        });
        traceEnd({ status: r.error ? 'fail' : 'ok' });
        return r;
      });
      return { i, answer, agentId, unitId, out, ms: performance.now() - turn0 };
    })
  );
  const total_ms = performance.now() - t0;
  const lat = jobs.map((j) => j.ms).sort((a, b) => a - b);
  writeMetrics({
    test: "load: 10 parallel fake agent turns don't mix up results",
    requests: n,
    concurrency: n,
    errors: jobs.filter((j) => j.out.error).length,
    p50_ms: pct(lat, 50),
    p95_ms: pct(lat, 95),
    max_ms: lat[lat.length - 1] || 0,
    total_ms,
  });
  assert.ok(total_ms < 5000, `wall ${total_ms} ms >= 5 s`);
  for (const j of jobs) {
    assert.equal(j.out.error, undefined);
    assert.match(j.out.text, new RegExp(`load-answer-${j.i}`));
    for (const other of jobs) {
      if (other.i === j.i) continue;
      assert.equal(j.out.text.includes(`load-answer-${other.i}`), false);
    }
    const file = jsonlPath(base, j.agentId, j.unitId, createdAt);
    assert.equal(fs.existsSync(file), true);
    assert.deepEqual(readKinds(file), ['START', 'LLM', 'END']);
  }
});
