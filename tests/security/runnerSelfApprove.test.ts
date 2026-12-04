import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFakeAgentTurn } from '../integration/fakes/fakeAgentTurn.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-self-'));

const electron = {
  app: { getPath: () => userData, isPackaged: false, setAppUserModelId() {} },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
    id = 1;
    isDestroyed() {
      return false;
    }
    webContents = { send() {} };
  },
  Notification: class {
    show() {}
  },
  shell: { openExternal() {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

const agents = new Map<string, { id: string; name: string; enabled: number; model: string; config: null; color: string; cursorAgentId: null; lastSnippet: null; instructions: null; createdAt: number; updatedAt: number }>();
const messages: Array<{ id: string; agentId: string; role: string; content: string; meta: string | null }> = [];
const workflows = new Map<string, Record<string, unknown>>();
const versions: Array<Record<string, unknown>> = [];
const runs = new Map<string, Record<string, unknown>>();

function dbAll(sql: string, params: Record<string, unknown> | unknown[] = {}) {
  const s = sql.replace(/\s+/g, ' ');
  if (s.includes('FROM workflows') && s.includes('id=$id')) {
    const row = workflows.get(String((params as { $id: string }).$id));
    return row ? [row] : [];
  }
  if (s.includes('FROM workflows WHERE owner_agent_id')) {
    return [...workflows.values()].filter((w) => w.owner_agent_id === (params as { $o: string }).$o);
  }
  if (s.includes('FROM workflows')) return [...workflows.values()];
  if (s.includes('FROM workflow_versions') && s.includes('MAX(version)')) {
    const w = String((params as { $w: string }).$w);
    const n = versions.filter((v) => v.workflow_id === w).reduce((m, v) => Math.max(m, Number(v.version) || 0), 0);
    return [{ v: n }];
  }
  if (s.includes('SELECT id FROM workflow_runs WHERE id')) {
    const id = (params as { $id: string }).$id;
    return runs.has(String(id)) ? [{ id }] : [];
  }
  if (s.includes('FROM workflow_runs WHERE id')) {
    const id = Array.isArray(params) ? params[0] : (params as { $id: string }).$id;
    const row = runs.get(String(id));
    return row ? [row] : [];
  }
  if (s.includes('FROM workflow_runs WHERE state IN') && s.includes('ORDER BY created_at') && !s.includes('DESC')) {
    const active = new Set(['running', 'awaiting_review', 'needs_fix', 'blocked']);
    return [...runs.values()]
      .filter((r) => active.has(String(r.state)))
      .map((r) => ({ run_json: r.run_json }));
  }
  if (s.includes('OFFSET')) return [];
  return [];
}
function dbRun(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ');
  if (s.startsWith('INSERT INTO workflows')) {
    const [id, name, owner, defJson, settingsJson, created, updated] = params;
    workflows.set(String(id), {
      id,
      name,
      owner_agent_id: owner,
      version: 1,
      definition_json: defJson,
      settings_json: settingsJson,
      created_at: created,
      updated_at: updated,
    });
  }
  if (s.startsWith('INSERT INTO workflow_versions')) {
    versions.push({ workflow_id: params[0], version: params[1], definition_json: params[2], settings_json: params[3], created_at: params[4] });
  }
  if (s.startsWith('INSERT INTO workflow_runs')) {
    const [id, wf, runner, owner, routine, state, json, created, updated] = params;
    runs.set(String(id), { id, workflow_id: wf, runner_agent_id: runner, owner_agent_id: owner, routine_id: routine, state, run_json: json, created_at: created, updated_at: updated });
  }
  if (s.startsWith('UPDATE workflow_runs')) {
    const [state, json, updated, id] = params;
    const cur = runs.get(String(id));
    if (cur) Object.assign(cur, { state, run_json: json, updated_at: updated });
  }
}

const db = {
  dbAll,
  dbRun,
  flushPersist: () => undefined,
  getAgent: (id: string) => agents.get(id) ?? null,
  getMessage: (id: string) => messages.find((m) => m.id === id) ?? null,
  agentWorkspacePath: (id: string) => {
    const dir = path.join(userData, 'w', id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
};
mock.module(pathToFileURL(path.join(root, 'electron/db.ts')).href, { namedExports: db, defaultExport: db });
mock.module(pathToFileURL(path.join(root, 'electron/secrets.ts')).href, {
  namedExports: { secretValuesForRedact: () => [], getApiKey: () => null, getByokProvider: () => null, getEnvMap: () => ({}) },
  defaultExport: {},
});

let augmenter: ((agent: { id: string }) => { extraMcp?: Record<string, { url?: string }> }) | null = null;
let runTurnImpl: (opts: { agentId: string; userText: string; extras?: { extraMcp?: Record<string, { url?: string }>; meta?: unknown } }) => Promise<{ assistantMessageId: string }> = async () => ({ assistantMessageId: 'none' });
mock.module(pathToFileURL(path.join(root, 'electron/agentRunner.ts')).href, {
  namedExports: {
    isAgentBusy: () => false,
    setTurnAugmenter: (fn: typeof augmenter) => {
      augmenter = fn;
    },
    runAgentTurn: (opts: Parameters<typeof runTurnImpl>[0]) => runTurnImpl(opts),
  },
  defaultExport: {},
});

const svc = await import('../../electron/workflows/service.ts');
const fake = createFakeAgentTurn({
  handleMcp: (route, body) => svc.handleMcp(route, body),
  addMessage: (m) => messages.push(m),
  secrets: [],
  ownerRoute: () => {
    const url = augmenter?.({ id: 'O' })?.extraMcp ? Object.values(augmenter({ id: 'O' }).extraMcp || {})[0]?.url : undefined;
    const m = url ? /\/mcp\/owner\/([^/]+)\/([^/?#]+)/.exec(url) : null;
    return m ? { kind: 'owner' as const, agentId: decodeURIComponent(m[1]), token: m[2] } : null;
  },
});
runTurnImpl = (opts) => fake.runAgentTurn(opts);
svc.configureWorkflows({ getBaseUrl: () => 'http://127.0.0.1:8787', getWindow: () => null });

after(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

async function drain(runId: string) {
  const t0 = Date.now();
  while (Date.now() - t0 < 4000) {
    const cur = svc.getRunView(runId);
    if (cur && !cur.inFlight && (cur.state === 'done' || cur.state === 'blocked' || cur.state === 'aborted')) return cur;
    await svc.pump();
    await new Promise((r) => setImmediate(r));
    const v = svc.getRunView(runId);
    if (v && !v.inFlight && (v.state === 'done' || v.state === 'blocked' || v.state === 'aborted')) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('did not settle');
}

test('security: runner cannot approve or fix its own step', async () => {
  agents.set('R', { id: 'R', name: 'R', enabled: 1, model: 'composer-2.5', config: null, color: '#000', cursorAgentId: null, lastSnippet: null, instructions: null, createdAt: 1, updatedAt: 1 });
  agents.set('O', { id: 'O', name: 'O', enabled: 1, model: 'composer-2.5', config: null, color: '#000', cursorAgentId: null, lastSnippet: null, instructions: null, createdAt: 1, updatedAt: 1 });
  svc.saveWorkflowFromUi({
    ownerAgentId: 'O',
    definition: {
      name: 'Two',
      steps: [
        { id: 'one', title: 'One', done_when: 'n', outputs: ['n'], checks: [{ type: 'output_matches', key: 'n', pattern: '^ok$' }], validate: 'owner', max_attempts: 3 },
        { id: 'two', title: 'Two', done_when: 'n', outputs: ['n'], checks: [{ type: 'output_matches', key: 'n', pattern: '^ok$' }], validate: 'none', max_attempts: 3 },
      ],
    },
  });
  const wf = svc.listWorkflowsView('O')[0];
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  fake.reset([
    {
      tool: 'review_verdict',
      as: 'owner',
      args: { run_id: view.id, step_id: 'one', pass: true, reason: 'runner self-approve' },
    },
    { tool: 'fix_step', as: 'owner', args: { run_id: view.id, step_id: 'one', patch: { instructions: 'nope' } } },
    {},
    {},
  ]);
  const blocked = await drain(view.id);
  const text = JSON.stringify(fake.lastReplies);
  assert.match(text, /NOT_YOUR_TURN|rejected/i);
  assert.equal(blocked.steps[0].status, 'active');
});
