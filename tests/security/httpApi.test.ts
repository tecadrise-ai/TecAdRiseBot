import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CANARY = `CANARY_HTTP_${Math.random().toString(36).slice(2)}`;

const electron = {
  app: { getPath: () => 'C:\\tmp-sec-http', getVersion: () => '0.0.0-test', isPackaged: false, setAppUserModelId() {} },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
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
const info = await api.startHttpApi(0);

after(async () => {
  await api.stopHttpApi();
});

function req(opts: { path: string; headers?: Record<string, string> }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1',
        port: info.port,
        path: opts.path,
        method: 'GET',
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    r.on('error', reject);
    r.end();
  });
}

test('security: Host evil.example is 403', async () => {
  const out = await req({ path: '/api/settings', headers: { Host: 'evil.example' } });
  assert.equal(out.status, 403);
});

test('security: Origin https://evil.example is 403', async () => {
  const out = await req({
    path: '/api/settings',
    headers: { Host: `127.0.0.1:${info.port}`, Origin: 'https://evil.example' },
  });
  assert.equal(out.status, 403);
});

test('security: Origin http://localhost:port is allowed and missing Origin is allowed', async () => {
  const withOrigin = await req({
    path: '/api/settings',
    headers: { Host: `127.0.0.1:${info.port}`, Origin: `http://localhost:${info.port}` },
  });
  const none = await req({ path: '/api/settings', headers: { Host: `127.0.0.1:${info.port}` } });
  assert.equal(withOrigin.status, 200);
  assert.equal(none.status, 200);
});

test('security: GET /api/settings never returns a raw key canary', async () => {
  const out = await req({ path: '/api/settings', headers: { Host: `127.0.0.1:${info.port}` } });
  assert.equal(out.status, 200);
  assert.equal(out.body.includes(CANARY), false);
  assert.equal(/apiKey|sk-/.test(out.body), false);
});
