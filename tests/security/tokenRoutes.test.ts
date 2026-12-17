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

const adminTok = `tcr_${crypto.randomBytes(24).toString('hex')}`;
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
  getAgent: (id: string) => (id === 'A' || id === 'R' || id === 'O' ? { id, name: id, enabled: 1, model: '', sandbox_enabled: 0 } : null),
  agentWorkspacePath: (id: string) => {
    const d = path.join(userData, 'w', id);
    fs.mkdirSync(d, { recursive: true });
    return d;
  },
  listAgents: () => [{ id: 'A', name: 'A', enabled: 1 }, { id: 'R', name: 'R', enabled: 1 }, { id: 'O', name: 'O', enabled: 1 }],
  listMessages: () => [],
  listRoutines: () => [],
  getAgentSoul: () => '',
  setAgentSoul: () => undefined,
  saveRoutine: () => ({ id: 'rt1' }),
  deleteRoutine: () => true,
  getRoutine: () => null,
  createAgent: () => ({ id: 'new' }),
  updateAgent: () => ({ id: 'A' }),
  deleteAgent: () => true,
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
  getControlPlaneToken: () => adminTok,
};
mock.module(pathToFileURL(path.join(root, 'electron/secrets.ts')).href, { namedExports: secrets, defaultExport: secrets });
const interbotCalls: Array<{ from: string; to: string; text: string }> = [];
const cp = {
  getBaseUrl: () => 'http://127.0.0.1:9',
  getPublicSettings: () => ({ hasApiKey: true, accountName: 'Local', selectedModel: 'composer-2.5', apiPort: 9 }),
  sendChatToTarget: async () => ({ ok: true, agentId: 'A', role: 'runner', reply: 'ok' }),
  sendInterbot: async (from: string, to: string, text: string) => {
    interbotCalls.push({ from, to, text });
    return { ok: true, to, toAgentId: 'R', role: 'runner', reply: 'ok' };
  },
  stopChat: () => true,
  listMemory: () => [],
  readMemory: () => ({ path: 'a.md', content: '' }),
  writeMemory: () => ({ ok: true, path: 'a.md' }),
  searchMemory: () => [],
  listSkills: () => [],
  readSkill: () => ({ name: 's', content: '' }),
};
mock.module(pathToFileURL(path.join(root, 'electron/controlPlane.ts')).href, { namedExports: cp, defaultExport: cp });
mock.module(pathToFileURL(path.join(root, 'electron/agentRunner.ts')).href, {
  namedExports: { isAgentBusy: () => false, setTurnAugmenter: () => undefined, runAgentTurn: async () => ({ assistantMessageId: 'x' }) },
  defaultExport: {},
});
mock.module(pathToFileURL(path.join(root, 'electron/sandboxProxy.ts')).href, {
  namedExports: { isSandboxActive: () => false },
  defaultExport: {},
});

const mcpCp = await import('../../electron/mcpControlPlane.ts');
const connectors = await import('../../electron/connectors.ts');
const zoho = await import('../../electron/zohoMail.ts');
const svc = await import('../../electron/workflows/service.ts');

mcpCp.configureMcpControlPlane({ getBaseUrl: () => 'http://127.0.0.1:9', isAgentBusy: () => false });
svc.configureWorkflows({ getBaseUrl: () => 'http://127.0.0.1:9', getWindow: () => null });

const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

function agentBearer(id: string, role: 'runner' | 'owner' = 'runner') {
  return mcpCp.agentMcpExtras(id, role).extraMcp.tecadrise?.headers?.Authorization || '';
}

async function assertNulls(label: string, fn: (tok: string) => Promise<unknown>, good: string) {
  const trials = ['', 'x', good.slice(0, Math.max(1, good.length - 2)), good.slice(1) + 'z', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbe'];
  for (const t of trials) {
    const out = await fn(t);
    assert.equal(out, null, `${label} token ${JSON.stringify(t)}`);
  }
}

test('security: unified Control Plane MCP rejects bad/empty/short/wrong-prefix Bearer tokens', async () => {
  await assertNulls('external', (t) => mcpCp.handleUnifiedMcp(`Bearer ${t}`, ping), adminTok);
  assert.equal(await mcpCp.handleUnifiedMcp(undefined, ping), null);
  assert.equal(await mcpCp.handleUnifiedMcp(adminTok, ping), null);

  const ok = await mcpCp.handleUnifiedMcp(`Bearer ${adminTok}`, ping);
  assert.ok(ok && ok.replies.length === 1);
  const tools = ((ok.replies[0].result as { tools?: Array<{ name: string }> })?.tools || []).map((t) => t.name);
  assert.ok(tools.includes('agent_list'));
  assert.ok(tools.includes('agent_send'));
  assert.ok(tools.includes('soul_set'));
  assert.ok(!tools.includes('step_done'), 'external token must not expose runner-only step_done');
});

test('security: runner Bearer token cannot modify own Soul/Routines/Workflows or forge owner token', async () => {
  const authRunnerA = agentBearer('A', 'runner');
  const rawRunnerA = authRunnerA.replace(/^Bearer /, '');
  await assertNulls('runner', (t) => mcpCp.handleUnifiedMcp(`Bearer ${t}`, ping), rawRunnerA);

  // Swap agentId or upgrade prefix runner -> owner with A's runner secret -> must reject
  assert.equal(await mcpCp.handleUnifiedMcp(`Bearer ${rawRunnerA.replace('tcr_runner_A.', 'tcr_runner_R.')}`, ping), null);
  assert.equal(await mcpCp.handleUnifiedMcp(`Bearer ${rawRunnerA.replace('tcr_runner_A.', 'tcr_owner_A.')}`, ping), null);

  const res = await mcpCp.handleUnifiedMcp(authRunnerA, ping);
  assert.ok(res);
  const tools = ((res.replies[0].result as { tools?: Array<{ name: string }> })?.tools || []).map((t) => t.name);
  assert.ok(tools.includes('soul_get'));
  assert.ok(tools.includes('routine_list'));
  assert.ok(tools.includes('workflow_list'));
  assert.ok(!tools.includes('soul_set'), 'runner must not modify own Soul');
  assert.ok(!tools.includes('routine_save'), 'runner must not modify own Routines');
  assert.ok(!tools.includes('workflow_save'), 'runner must not modify own Workflows');
  assert.ok(!tools.includes('review_verdict'), 'runner must not approve reviews');
  assert.ok(!tools.includes('agent_create'), 'runner must not access external admin tools');

  for (const forbidden of ['soul_set', 'routine_save', 'workflow_save', 'review_verdict', 'agent_create']) {
    const denied = await mcpCp.handleHttpToolCall(authRunnerA, forbidden, {});
    assert.equal(denied.status, 404, `runner call to ${forbidden} should be denied`);
  }

  interbotCalls.length = 0;
  const ownerMsg = await mcpCp.handleHttpToolCall(authRunnerA, 'message_agent', { to: 'R:owner', text: 'hi' });
  assert.equal(ownerMsg.status, 200);
  assert.match(JSON.stringify(ownerMsg.body), /cannot message :owner/i);
  assert.equal(interbotCalls.length, 0);

  const runnerMsg = await mcpCp.handleHttpToolCall(authRunnerA, 'message_agent', { to: 'R:runner', text: 'hi' });
  assert.equal(runnerMsg.status, 200);
  assert.equal(interbotCalls.length, 1);
  assert.equal(interbotCalls[0].to, 'R:runner');

  const peers = await mcpCp.handleHttpToolCall(authRunnerA, 'list_peers', {});
  const addr = JSON.stringify((peers.body as { result?: { peers?: Array<{ addresses?: string[] }> } }).result);
  assert.equal(addr.includes(':owner'), false);
});

test('security: owner Bearer token can control own agent but cannot call external agent_create or step_done', async () => {
  const authOwnerA = agentBearer('A', 'owner');
  const rawOwnerA = authOwnerA.replace(/^Bearer /, '');
  await assertNulls('owner', (t) => mcpCp.handleUnifiedMcp(`Bearer ${t}`, ping), rawOwnerA);
  assert.equal(await mcpCp.handleUnifiedMcp(`Bearer ${rawOwnerA.replace('tcr_owner_A.', 'tcr_owner_R.')}`, ping), null);

  const res = await mcpCp.handleUnifiedMcp(authOwnerA, ping);
  assert.ok(res);
  const tools = ((res.replies[0].result as { tools?: Array<{ name: string }> })?.tools || []).map((t) => t.name);
  assert.ok(tools.includes('soul_set'));
  assert.ok(tools.includes('routine_save'));
  assert.ok(tools.includes('workflow_save'));
  assert.ok(tools.includes('review_verdict'));
  assert.ok(!tools.includes('agent_create'), 'owner token must not expose external agent_create');
  assert.ok(!tools.includes('step_done'), 'owner token must not expose run-only step_done');

  const denied = await mcpCp.handleHttpToolCall(authOwnerA, 'agent_create', { name: 'evil' });
  assert.equal(denied.status, 404);
  assert.equal((denied.body as { ok?: boolean }).ok, false);

  interbotCalls.length = 0;
  const ownerToOwner = await mcpCp.handleHttpToolCall(authOwnerA, 'message_agent', { to: 'R:owner', text: 'review' });
  assert.equal(ownerToOwner.status, 200);
  assert.equal(interbotCalls.length, 1);
  assert.equal(interbotCalls[0].to, 'R:owner');
});

test('security: workflow run Bearer token exposes only step_* tools and rejects bad tokens', async () => {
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
  const runBearer = `tcr_run_${run2.id}.${run2.token}`;
  await assertNulls('run', (t) => mcpCp.handleUnifiedMcp(`Bearer ${t}`, ping), runBearer);

  const ok = await mcpCp.handleUnifiedMcp(`Bearer ${runBearer}`, ping);
  assert.ok(ok);
  const tools = ((ok.replies[0].result as { tools?: Array<{ name: string }> })?.tools || []).map((t) => t.name);
  assert.deepEqual(tools.sort(), ['step_current', 'step_done', 'step_fail', 'step_skip']);
});

test('security: github and fal MCP reject wrong empty and different-length tokens', async () => {
  const gh = crypto.createHash('sha256').update(`github-mcp:${githubPat}`).digest('hex').slice(0, 32);
  const fal = crypto.createHash('sha256').update(`fal-mcp:${falKey}`).digest('hex').slice(0, 32);
  await assertNulls('github', (t) => connectors.handleGithubMcp(t, ping), gh);
  await assertNulls('fal', (t) => connectors.handleFalMcp(t, ping), fal);
  assert.ok(await connectors.handleGithubMcp(gh, ping));
  assert.ok(await connectors.handleFalMcp(fal, ping));
});

test('security: zoho MCP rejects wrong empty and different-length tokens', async () => {
  await assertNulls('zoho', (t) => zoho.handleZohoMcp(t, ping), zohoTok);
  assert.ok(await zoho.handleZohoMcp(zohoTok, ping));
});
