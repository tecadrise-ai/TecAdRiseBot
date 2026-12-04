import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-tok-'));

const electron = {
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
mock.module('electron', { namedExports: electron, defaultExport: electron });

const githubPat = 'ghs_security_test_token_xxxxxxxx';
const falKey = 'fal_security_test_key_xxxxxxxx';
const zohoTok = crypto.randomBytes(18).toString('hex');
let connectorsBlob: Record<string, unknown> = {
  github: { accessToken: githubPat },
  fal: { apiKey: falKey },
  zoho: { mcpToken: zohoTok, dc: 'com', clientId: 'c', clientSecret: 's', accessToken: 'a', refreshToken: 'r', expiresAt: 9, accountsUrl: 'https://x', mailUrl: 'https://x' },
};

const runs = new Map<string, { id: string; run_json: string; [k: string]: unknown }>();
const db = {
  getAgent: (id: string) => (id === 'A' || id === 'R' || id === 'O' ? { id, name: id, enabled: 1 } : null),
  agentWorkspacePath: (id: string) => {
    const d = path.join(userData, 'w', id);
    fs.mkdirSync(d, { recursive: true });
    return d;
  },
  listAgents: () => [],
  dbAll: (sql: string, params: Record<string, unknown> | unknown[] = {}) => {
    const s = sql.replace(/\s+/g, ' ');
    if (s.includes('FROM workflow_runs WHERE id')) {
      const id = Array.isArray(params) ? params[0] : params.$id;
      const row = runs.get(String(id));
      return row ? [row] : [];
    }
    return [];
  },
  dbRun: (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ');
    if (s.startsWith('INSERT INTO workflow_runs')) {
      const [id, wf, runner, owner, routine, state, json, created, updated] = params;
      runs.set(String(id), { id, workflow_id: wf, runner_agent_id: runner, owner_agent_id: owner, routine_id: routine, state, run_json: String(json), created_at: created, updated_at: updated });
    }
    if (s.startsWith('UPDATE workflow_runs')) {
      const [state, json, updated, id] = params;
      const cur = runs.get(String(id));
      if (cur) Object.assign(cur, { state, run_json: json, updated_at: updated });
    }
  },
};
mock.module(pathToFileURL(path.join(root, 'electron/db.ts')).href, { namedExports: db, defaultExport: db });
const secrets = {
  getConnectors: () => connectorsBlob,
  setConnectors: (n: Record<string, unknown>) => {
    connectorsBlob = n;
  },
  getEnvMap: () => ({}),
  keepSecret: (input: string, stored?: string) => input || stored || '',
  MASK: '***',
  agentSecretNames: () => [],
};
mock.module(pathToFileURL(path.join(root, 'electron/secrets.ts')).href, { namedExports: secrets, defaultExport: secrets });
const cp = { getBaseUrl: () => 'http://127.0.0.1:9' };
mock.module(pathToFileURL(path.join(root, 'electron/controlPlane.ts')).href, { namedExports: cp, defaultExport: cp });
mock.module(pathToFileURL(path.join(root, 'electron/agentRunner.ts')).href, {
  namedExports: { isAgentBusy: () => false, setTurnAugmenter: () => undefined, runAgentTurn: async () => ({ assistantMessageId: 'x' }) },
  defaultExport: {},
});

const host = await import('../../electron/hostMcp.ts');
const connectors = await import('../../electron/connectors.ts');
const zoho = await import('../../electron/zohoMail.ts');
const svc = await import('../../electron/workflows/service.ts');

host.configureHostMcp({
  getBaseUrl: () => 'http://127.0.0.1:9',
  isAgentBusy: () => false,
  sendInterbot: async () => ({ ok: true as const, to: 'x', toAgentId: 'x', reply: 'x' }),
});
svc.configureWorkflows({ getBaseUrl: () => 'http://127.0.0.1:9', getWindow: () => null });

const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

function hostTok(id: string) {
  const url = host.hostMcpExtras(id).extraMcp['tecadrise-host']?.url || '';
  return /\/mcp\/host\/[^/]+\/([^/?#]+)/.exec(url)?.[1] || '';
}

async function assertNulls(label: string, fn: (tok: string) => Promise<unknown>, good: string) {
  const trials = ['', 'x', good.slice(0, Math.max(1, good.length - 2)), good.slice(1) + 'z', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbe'];
  for (const t of trials) {
    const out = await fn(t);
    assert.equal(out, null, `${label} token ${JSON.stringify(t)}`);
  }
}

test('security: host MCP rejects wrong empty short other-agent and unknown agent tokens', async () => {
  const a = hostTok('A');
  await assertNulls('host', (t) => host.handleHostMcp('A', t, ping), a);
  assert.equal(await host.handleHostMcp('A', hostTok('R'), ping), null);
  assert.equal(await host.handleHostMcp('no-such-agent', a, ping), null);
  const ok = await host.handleHostMcp('A', a, ping);
  assert.ok(ok && ok.replies.length >= 1);
});

test('security: github and fal MCP reject wrong empty and different-length tokens', async () => {
  const gh = crypto.createHash('sha256').update(`github-mcp:${githubPat}`).digest('hex').slice(0, 32);
  const fal = crypto.createHash('sha256').update(`fal-mcp:${falKey}`).digest('hex').slice(0, 32);
  await assertNulls('github', (t) => connectors.handleGithubMcp(t, ping), gh);
  await assertNulls('fal', (t) => connectors.handleFalMcp(t, ping), fal);
  const gOk = await connectors.handleGithubMcp(gh, ping);
  const fOk = await connectors.handleFalMcp(fal, ping);
  assert.ok(gOk);
  assert.ok(fOk);
});

test('security: zoho MCP rejects wrong empty and different-length tokens', async () => {
  await assertNulls('zoho', (t) => zoho.handleZohoMcp(t, ping), zohoTok);
  const ok = await zoho.handleZohoMcp(zohoTok, ping);
  assert.ok(ok);
});

test('security: workflow run and owner MCP reject wrong empty short and other-agent tokens', async () => {
  const engine = await import('../../src/lib/workflow/engine.ts');
  const store = await import('../../electron/workflows/store.ts');
  const def = (await import('../../src/lib/workflow/definition.ts')).normalizeDefinition({
    name: 'T',
    steps: [{ title: 'A', done_when: 'x' }],
  });
  const run2 = engine.createRun({
    id: 'run-sec-2',
    token: crypto.randomBytes(18).toString('hex'),
    workflowId: 'w',
    workflowName: 'T',
    version: 1,
    definition: def,
    runnerAgentId: 'R',
    ownerAgentId: 'O',
    routineId: null,
    input: '',
    now: 1,
  });
  store.saveRun(run2);
  await assertNulls('run', (t) => svc.handleMcp({ kind: 'run', runId: run2.id, token: t }, ping), run2.token);
  const ownerUrl = svc.ownerMcpExtras('O').extraMcp['tecadrise-workflows']?.url || '';
  const ownerTok = /\/mcp\/owner\/[^/]+\/([^/?#]+)/.exec(ownerUrl)?.[1] || '';
  await assertNulls('owner', (t) => svc.handleMcp({ kind: 'owner', agentId: 'O', token: t }, ping), ownerTok);
  assert.equal(await svc.handleMcp({ kind: 'owner', agentId: 'O', token: hostTok('A') }, ping), null);
  assert.equal(await svc.handleMcp({ kind: 'owner', agentId: 'missing', token: ownerTok }, ping), null);
  assert.ok(await svc.handleMcp({ kind: 'run', runId: run2.id, token: run2.token }, ping));
  assert.ok(await svc.handleMcp({ kind: 'owner', agentId: 'O', token: ownerTok }, ping));
});
