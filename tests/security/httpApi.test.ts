import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CANARY = `CANARY_HTTP_${Math.random().toString(36).slice(2)}`;
const GOOD_TOKEN = 'tcr_test_admin_token_1234567890';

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
};
mock.module(pathToFileURL(path.join(root, 'electron/controlPlane.ts')).href, { namedExports: cp, defaultExport: cp });
mock.module(pathToFileURL(path.join(root, 'electron/mcpControlPlane.ts')).href, {
  namedExports: {
    handleUnifiedMcp: async (auth: string | undefined) =>
      auth === `Bearer ${GOOD_TOKEN}` ? { replies: [{ jsonrpc: '2.0', id: 1, result: { tools: [] } }] } : null,
    handleHttpToolCall: async (auth: string | undefined, name: string) => {
      if (auth !== `Bearer ${GOOD_TOKEN}`) return { status: 401, body: { error: 'Unauthorized' } };
      if (name === 'settings_get') return { status: 200, body: { ok: true, result: cp.getPublicSettings() } };
      return { status: 404, body: { ok: false, error: `Unknown tool: ${name}` } };
    },
  },
  defaultExport: {},
});
mock.module(pathToFileURL(path.join(root, 'electron/zohoMail.ts')).href, { namedExports: { handleZohoMcp: async () => null }, defaultExport: {} });
mock.module(pathToFileURL(path.join(root, 'electron/connectors.ts')).href, {
  namedExports: { handleFalMcp: async () => null, handleGithubMcp: async () => null },
  defaultExport: {},
});
mock.module(pathToFileURL(path.join(root, 'electron/sandboxAgent.ts')).href, {
  namedExports: { handleSandboxMcp: async () => null },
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

function req(opts: { path: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1',
        port: info.port,
        path: opts.path,
        method: opts.method || 'GET',
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

test('security: Host evil.example is 403', async () => {
  const out = await req({ path: '/api/health', headers: { Host: 'evil.example' } });
  assert.equal(out.status, 403);
});

test('security: Origin https://evil.example is 403', async () => {
  const out = await req({
    path: '/api/health',
    headers: { Host: `127.0.0.1:${info.port}`, Origin: 'https://evil.example' },
  });
  assert.equal(out.status, 403);
});

test('security: Origin http://localhost:port is allowed and missing Origin is allowed on /api/health', async () => {
  const withOrigin = await req({
    path: '/api/health',
    headers: { Host: `127.0.0.1:${info.port}`, Origin: `http://localhost:${info.port}` },
  });
  const none = await req({ path: '/api/health', headers: { Host: `127.0.0.1:${info.port}` } });
  assert.equal(withOrigin.status, 200);
  assert.equal(none.status, 200);
});

test('security: POST /mcp and POST /api/tools/:name require valid Bearer token (401 without)', async () => {
  const noAuthMcp = await req({
    path: '/mcp',
    method: 'POST',
    headers: { Host: `127.0.0.1:${info.port}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.equal(noAuthMcp.status, 401);

  const badAuthTool = await req({
    path: '/api/tools/settings_get',
    method: 'POST',
    headers: { Host: `127.0.0.1:${info.port}`, Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(badAuthTool.status, 401);

  const okMcp = await req({
    path: '/mcp',
    method: 'POST',
    headers: { Host: `127.0.0.1:${info.port}`, Authorization: `Bearer ${GOOD_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.equal(okMcp.status, 200);

  const okTool = await req({
    path: '/api/tools/settings_get',
    method: 'POST',
    headers: { Host: `127.0.0.1:${info.port}`, Authorization: `Bearer ${GOOD_TOKEN}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(okTool.status, 200);
  assert.equal(okTool.body.includes(CANARY), false);
  assert.equal(/apiKey|sk-/.test(okTool.body), false);
});

test('security: legacy unauthenticated /api/settings route is removed (404)', async () => {
  const out = await req({ path: '/api/settings', headers: { Host: `127.0.0.1:${info.port}` } });
  assert.equal(out.status, 404);
});
