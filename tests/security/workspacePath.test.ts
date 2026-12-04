import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-ws-'));
const workspaces: Record<string, string> = {};

function electronStub() {
  return {
    app: { getPath: () => userData, isPackaged: false, setAppUserModelId() {} },
    BrowserWindow: class {
      static getAllWindows() {
        return [];
      }
      isDestroyed() {
        return false;
      }
      webContents = { send() {} };
    },
    shell: { openExternal() {} },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  };
}
const electron = electronStub();
mock.module('electron', { namedExports: electron, defaultExport: electron });

const db = {
  agentWorkspacePath: (id: string) => {
    if (!workspaces[id]) {
      workspaces[id] = path.join(userData, 'w', id);
      fs.mkdirSync(workspaces[id], { recursive: true });
    }
    return workspaces[id];
  },
  getAgent: (id: string) => (id === 'A' || id === 'B' ? { id, name: id, enabled: 1 } : null),
  listAgents: () => [
    { id: 'A', name: 'A', enabled: 1 },
    { id: 'B', name: 'B', enabled: 1 },
  ],
};
mock.module(pathToFileURL(path.join(root, 'electron/db.ts')).href, { namedExports: db, defaultExport: db });
const secretNames = ['GITHUB_TOKEN'];
const secrets = {
  agentSecretNames: () => [...secretNames],
  getEnvMap: () => ({ GITHUB_TOKEN: 'CANARY_VALUE_MUST_NOT_APPEAR' }),
};
mock.module(pathToFileURL(path.join(root, 'electron/secrets.ts')).href, { namedExports: secrets, defaultExport: secrets });
const connectors = { listConnectors: () => [] };
mock.module(pathToFileURL(path.join(root, 'electron/connectors.ts')).href, { namedExports: connectors, defaultExport: connectors });

const host = await import('../../electron/hostMcp.ts');
host.configureHostMcp({
  getBaseUrl: () => 'http://127.0.0.1:9',
  isAgentBusy: () => false,
  sendInterbot: async () => ({ ok: true as const, to: 'B', toAgentId: 'B', reply: 'ok' }),
});

after(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

function extrasToken(id: string) {
  const url = host.hostMcpExtras(id).extraMcp['tecadrise-host']?.url || '';
  const m = /\/mcp\/host\/[^/]+\/([^/?#]+)/.exec(url);
  return m?.[1] || '';
}

async function call(agentId: string, token: string, name: string, args: Record<string, unknown>) {
  return host.handleHostMcp(agentId, token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
}

test('security: resolveInWorkspace rejects traversal absolute UNC and sibling prefix', () => {
  const ws = db.agentWorkspacePath('A');
  const ok = host.resolveInWorkspace('A', 'sub\\file.txt');
  assert.ok(ok && ok.startsWith(ws));
  const evil = path.join(path.dirname(ws), path.basename(ws) + '-evil');
  fs.mkdirSync(path.join(evil, 'x'), { recursive: true });
  const bad = [
    '..\\..\\x',
    '/etc/x',
    'C:\\Windows\\x',
    'D:\\x',
    '\\\\server\\share\\x',
    `..\\${path.basename(ws)}-evil\\x`,
  ];
  for (const rel of bad) {
    assert.equal(host.resolveInWorkspace('A', rel), null, rel);
  }
});

test('security: junction pointing outside the workspace is refused for read_file and write_file', async () => {
  const ws = db.agentWorkspacePath('A');
  const outside = path.join(userData, 'outside-A');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret', 'utf8');
  const link = path.join(ws, 'escape');
  fs.symlinkSync(outside, link, 'junction');
  const token = extrasToken('A');
  const read = await call('A', token, 'read_file', { path: 'escape/secret.txt' });
  const write = await call('A', token, 'write_file', { path: 'escape/pwn.txt', content: 'nope' });
  const blob = JSON.stringify({ read, write });
  assert.equal(blob.includes('outside-secret'), false);
  assert.match(blob, /path must stay in the workspace/);
  assert.equal(fs.existsSync(path.join(outside, 'pwn.txt')), false);
});

test('security: agent A host token cannot read agent B workspace', async () => {
  const b = db.agentWorkspacePath('B');
  fs.writeFileSync(path.join(b, 'private.txt'), 'B-ONLY', 'utf8');
  const tokenA = extrasToken('A');
  const tokenB = extrasToken('B');
  const cross = await host.handleHostMcp('B', tokenA, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'read_file', arguments: { path: 'private.txt' } },
  });
  assert.equal(cross, null);
  const asA = await call('A', tokenA, 'read_file', { path: 'private.txt' });
  assert.equal(JSON.stringify(asA).includes('B-ONLY'), false);
  const asB = await call('B', tokenB, 'read_file', { path: 'private.txt' });
  assert.match(JSON.stringify(asB), /B-ONLY/);
});

test('security: list_secret_names returns names only never values', async () => {
  const token = extrasToken('A');
  const out = await call('A', token, 'list_secret_names', {});
  const text = JSON.stringify(out);
  assert.match(text, /GITHUB_TOKEN/);
  assert.equal(text.includes('CANARY_VALUE_MUST_NOT_APPEAR'), false);
});
