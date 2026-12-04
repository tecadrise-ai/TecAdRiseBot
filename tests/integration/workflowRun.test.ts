import { after, afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dateFolder } from '../../src/lib/workflow/trace.ts';
import { createFakeAgentTurn, routeFromMcpUrl, type FakeTurnStep } from './fakes/fakeAgentTurn.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dirs: string[] = [];
const secretsPlanted: string[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-int-'));
  dirs.push(d);
  return d;
}
const userData = tmp();

class BrowserWindow {
  static getAllWindows() {
    return [];
  }
  id = 1;
  isDestroyed() {
    return false;
  }
  webContents = { send() {} };
}

const electron = {
  app: {
    getPath: () => userData,
    isPackaged: false,
    setAppUserModelId() {},
  },
  BrowserWindow,
  Notification: class {
    show() {}
  },
  shell: { openExternal() {}, openPath() {} },
  net: { fetch: async () => ({ ok: false }) },
  protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8'),
  },
};
mock.module('electron', { namedExports: electron, defaultExport: electron });

function mockFile(rel: string, namedExports: Record<string, unknown>) {
  mock.module(pathToFileURL(path.join(root, rel)).href, { namedExports, defaultExport: namedExports });
}

type AgentRow = {
  id: string;
  name: string;
  color: string;
  model: string;
  cursorAgentId: string | null;
  lastSnippet: string | null;
  instructions: string | null;
  config: Record<string, unknown> | null;
  enabled: number;
  createdAt: number;
  updatedAt: number;
};

const agents = new Map<string, AgentRow>();
const messages: Array<{ id: string; agentId: string; role: string; content: string; meta: string | null }> = [];
const workflows = new Map<string, Record<string, unknown>>();
const versions: Record<string, unknown>[] = [];
const runs = new Map<string, Record<string, unknown>>();

function dbAll(sql: string, params: Record<string, unknown> = {}): Record<string, unknown>[] {
  const s = sql.replace(/\s+/g, ' ');
  if (s.includes('FROM workflows WHERE id=')) {
    const row = workflows.get(String(params.$id));
    return row ? [row] : [];
  }
  if (s.includes('FROM workflows WHERE owner_agent_id=')) {
    return [...workflows.values()].filter((w) => w.owner_agent_id === params.$o);
  }
  if (s.includes('FROM workflows ORDER BY name')) return [...workflows.values()];
  if (s.includes('SELECT id FROM workflow_runs WHERE id=')) {
    return runs.has(String(params.$id)) ? [{ id: params.$id }] : [];
  }
  if (s.includes('SELECT run_json FROM workflow_runs WHERE id=')) {
    const row = runs.get(String(params.$id));
    return row ? [{ run_json: row.run_json }] : [];
  }
  if (s.includes('WHERE routine_id=')) {
    const list = [...runs.values()].filter((r) => r.routine_id === params.$r).sort((a, b) => Number(b.created_at) - Number(a.created_at));
    return list[0] ? [{ run_json: list[0].run_json }] : [];
  }
  if (s.includes('FROM workflow_runs WHERE state IN') && s.includes('ORDER BY created_at') && !s.includes('DESC')) {
    const active = new Set(['running', 'awaiting_review', 'needs_fix', 'blocked']);
    return [...runs.values()]
      .filter((r) => active.has(String(r.state)))
      .sort((a, b) => Number(a.created_at) - Number(b.created_at))
      .map((r) => ({ run_json: r.run_json }));
  }
  if (s.includes('FROM workflow_runs WHERE workflow_id=') && s.includes('state IN') && s.includes('OFFSET')) {
    return [];
  }
  if (s.includes('FROM workflow_runs WHERE workflow_id=')) {
    return [...runs.values()]
      .filter((r) => r.workflow_id === params.$w)
      .sort((a, b) => Number(b.created_at) - Number(a.created_at))
      .map((r) => ({ run_json: r.run_json }));
  }
  if (s.includes('runner_agent_id=$a OR owner_agent_id=$a')) {
    return [...runs.values()]
      .filter((r) => r.runner_agent_id === params.$a || r.owner_agent_id === params.$a)
      .map((r) => ({ run_json: r.run_json }));
  }
  if (s.includes('FROM workflow_runs ORDER BY created_at DESC')) {
    return [...runs.values()].sort((a, b) => Number(b.created_at) - Number(a.created_at)).map((r) => ({ run_json: r.run_json }));
  }
  return [];
}

function dbRun(sql: string, params: unknown[] = []): void {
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
    return;
  }
  if (s.startsWith('UPDATE workflows')) {
    const [name, owner, version, defJson, settingsJson, updated, id] = params;
    const cur = workflows.get(String(id));
    if (cur) {
      Object.assign(cur, {
        name,
        owner_agent_id: owner,
        version,
        definition_json: defJson,
        settings_json: settingsJson,
        updated_at: updated,
      });
    }
    return;
  }
  if (s.startsWith('INSERT INTO workflow_versions')) {
    versions.push({ workflow_id: params[0], version: params[1], definition_json: params[2], created_at: params[3] });
    return;
  }
  if (s.startsWith('DELETE FROM workflows')) {
    workflows.delete(String(params[0]));
    return;
  }
  if (s.startsWith('DELETE FROM workflow_versions')) {
    for (let i = versions.length - 1; i >= 0; i--) if (versions[i].workflow_id === params[0]) versions.splice(i, 1);
    return;
  }
  if (s.startsWith('UPDATE workflow_runs')) {
    const [state, json, updated, id] = params;
    const cur = runs.get(String(id));
    if (cur) Object.assign(cur, { state, run_json: json, updated_at: updated });
    return;
  }
  if (s.startsWith('INSERT INTO workflow_runs')) {
    const [id, wf, runner, owner, routine, state, json, created, updated] = params;
    runs.set(String(id), {
      id,
      workflow_id: wf,
      runner_agent_id: runner,
      owner_agent_id: owner,
      routine_id: routine,
      state,
      run_json: json,
      created_at: created,
      updated_at: updated,
    });
    return;
  }
  if (s.startsWith('DELETE FROM workflow_runs')) {
    runs.delete(String(params[0]));
  }
}

const dbMock = {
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
mockFile('electron/db.ts', dbMock);
mockFile('electron/secrets.ts', {
  secretValuesForRedact: () => [...secretsPlanted],
  getApiKey: () => null,
  getByokProvider: () => null,
  getEnvMap: () => ({}),
});

let augmenter: ((agent: { id: string }) => { extraMcp?: Record<string, { url?: string }> }) | null = null;
let runTurnImpl: (opts: {
  agentId: string;
  userText: string;
  extras?: { extraMcp?: Record<string, { url?: string }>; meta?: unknown };
}) => Promise<{ assistantMessageId: string; stopped?: boolean }> = async () => ({
  assistantMessageId: 'none',
});
const agentRunnerMock = {
  isAgentBusy: () => false,
  setTurnAugmenter: (fn: typeof augmenter) => {
    augmenter = fn;
  },
  runAgentTurn: (opts: Parameters<typeof runTurnImpl>[0]) => runTurnImpl(opts),
};
mockFile('electron/agentRunner.ts', agentRunnerMock);

const svc = await import('../../electron/workflows/service.ts');
const { clearWorkflowTraceLive: clearLiveHost } = await import('../../electron/workflows/traceFiles.ts');

const fake = createFakeAgentTurn({
  handleMcp: (route, body) => svc.handleMcp(route, body),
  addMessage: (m) => messages.push(m),
  secrets: secretsPlanted,
  ownerRoute: () => {
    const extras = augmenter?.({ id: 'O' });
    const url = extras?.extraMcp ? Object.values(extras.extraMcp)[0]?.url : undefined;
    return url ? routeFromMcpUrl(url) : null;
  },
});
runTurnImpl = (opts) => fake.runAgentTurn(opts);

svc.configureWorkflows({ getBaseUrl: () => 'http://127.0.0.1:8787', getWindow: () => null });

function seedAgents() {
  for (const id of ['R', 'O'] as const) {
    agents.set(id, {
      id,
      name: id === 'R' ? 'Runner' : 'Owner',
      color: '#000',
      model: 'composer-2.5',
      cursorAgentId: null,
      lastSnippet: null,
      instructions: null,
      config: null,
      enabled: 1,
      createdAt: 1,
      updatedAt: 1,
    });
  }
}

function twoStep(extra?: { validate1?: 'none' | 'owner'; skippable1?: boolean; checks1?: unknown[]; maxAttempts1?: number }) {
  return {
    name: 'Two',
    steps: [
      {
        id: 'one',
        title: 'One',
        instructions: 'do one',
        done_when: 'n is ok',
        outputs: ['n'],
        checks: extra?.checks1 ?? [{ type: 'output_matches', key: 'n', pattern: '^ok$' }],
        validate: extra?.validate1 ?? 'none',
        skippable: extra?.skippable1 ?? false,
        max_attempts: extra?.maxAttempts1 ?? 3,
      },
      {
        id: 'two',
        title: 'Two',
        instructions: 'do two',
        done_when: 'finished',
        outputs: ['n'],
        checks: [{ type: 'output_matches', key: 'n', pattern: '^ok$' }],
        validate: 'none',
        max_attempts: 3,
      },
    ],
  };
}

function doneArgs(stepId: string, n = 'ok') {
  return { step_id: stepId, result: 'Wrote evidence file with counts 12', outputs: { n } };
}

async function drainUntil(
  runId: string,
  pred: (v: NonNullable<ReturnType<typeof svc.getRunView>>) => boolean
) {
  const t0 = Date.now();
  while (Date.now() - t0 < 4000) {
    const cur = svc.getRunView(runId);
    if (cur && pred(cur)) return cur;
    await svc.pump();
    await new Promise((r) => setImmediate(r));
    const v = svc.getRunView(runId);
    if (v && pred(v)) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`run did not settle: ${JSON.stringify(svc.getRunView(runId))}`);
}

async function drain(runId: string) {
  return drainUntil(
    runId,
    (v) => !v.inFlight && (v.state === 'done' || v.state === 'blocked' || v.state === 'aborted')
  );
}

function jsonlFor(runId: string): string {
  const run = JSON.parse(String(runs.get(runId)?.run_json || '{}')) as { runnerAgentId: string; createdAt: number };
  return path.join(userData, 'workspaces', run.runnerAgentId, 'trace', dateFolder(run.createdAt), runId, 'run.jsonl');
}

function summaryFor(runId: string): string {
  return path.join(path.dirname(jsonlFor(runId)), 'run_summary.json');
}

beforeEach(() => {
  seedAgents();
});

afterEach(() => {
  fake.reset();
  agents.clear();
  messages.length = 0;
  workflows.clear();
  versions.length = 0;
  runs.clear();
  secretsPlanted.length = 0;
  clearLiveHost();
});

after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

seedAgents();

test('happy path two steps is runner only and ends done', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep() });
  const wf = svc.listWorkflowsView('O')[0];
  fake.reset([
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'step_done', args: doneArgs('two') },
  ]);
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  const done = await drain(view.id);
  assert.equal(done.state, 'done');
  assert.deepEqual(
    fake.turns.map((t) => t.role),
    ['runner', 'runner']
  );
  assert.ok(!fake.turns.some((t) => t.role === 'review' || t.role === 'fix'));
});

test('gate fail then a correct report finishes with one failed attempt on step 1', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep() });
  const wf = svc.listWorkflowsView('O')[0];
  fake.reset([
    { tool: 'step_done', args: doneArgs('one', 'bad') },
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'step_done', args: doneArgs('two') },
  ]);
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  const done = await drain(view.id);
  assert.equal(done.state, 'done');
  assert.equal(done.steps[0].attempts, 1);
  const lines = fs.readFileSync(jsonlFor(view.id), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const step1 = lines.filter((l) => l.step === 'one');
  assert.deepEqual(
    step1.map((l) => l.kind),
    ['START', 'ATTEMPT', 'END']
  );
  assert.equal((step1.find((l) => l.kind === 'END')?.attempts as unknown[]).length, 1);
  const summary = JSON.parse(fs.readFileSync(summaryFor(view.id), 'utf8')) as { state: string };
  assert.equal(summary.state, 'done');
  assert.equal(fs.existsSync(`${summaryFor(view.id)}.tmp`), false);
});

test('owner reject then approve: runner, owner, runner, owner, runner', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep({ validate1: 'owner' }) });
  const wf = svc.listWorkflowsView('O')[0];
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  fake.reset([
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'review_verdict', args: { run_id: view.id, step_id: 'one', pass: false, reason: 'Need a better n' } },
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'review_verdict', args: { run_id: view.id, step_id: 'one', pass: true, reason: 'Looks good now' } },
    { tool: 'step_done', args: doneArgs('two') },
  ]);
  const done = await drain(view.id);
  assert.equal(done.state, 'done');
  assert.deepEqual(
    fake.turns.map((t) => t.role),
    ['runner', 'review', 'runner', 'review', 'runner']
  );
  const lines = fs.readFileSync(jsonlFor(view.id), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const attempt = lines.find((l) => l.kind === 'ATTEMPT' && l.step === 'one');
  assert.equal(attempt?.owner_reason, 'Need a better n');
});

test('one owner reject with max_attempts 2 returns to the runner; two rejects fail the step', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep({ validate1: 'owner', maxAttempts1: 2 }) });
  const wf = svc.listWorkflowsView('O')[0];
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  fake.reset([
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'review_verdict', args: { run_id: view.id, step_id: 'one', pass: false, reason: 'Need a better n' } },
  ]);
  const mid = await drainUntil(
    view.id,
    (v) => !v.inFlight && v.state === 'running' && v.steps[0].attempts === 1 && v.steps[0].status === 'active'
  );
  assert.equal(mid.state, 'running');
  assert.equal(mid.steps[0].status, 'active');
  assert.equal(mid.steps[0].attempts, 1);
  assert.notEqual(mid.state, 'needs_fix');
  fake.queue([
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'review_verdict', args: { run_id: view.id, step_id: 'one', pass: false, reason: 'Still not enough' } },
  ]);
  const failed = await drainUntil(view.id, (v) => v.state === 'needs_fix' || v.steps[0].status === 'failed');
  assert.equal(failed.steps[0].status, 'failed');
  assert.match(String(failed.steps[0].error), /Owner rejected the step 2 times/);
});

test('step_fail then owner fix then runner passes; fixesUsed is 1', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep() });
  const wf = svc.listWorkflowsView('O')[0];
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  fake.reset([
    { tool: 'step_fail', args: { step_id: 'one', error: 'cannot write the file' } },
    { tool: 'fix_step', args: { run_id: view.id, step_id: 'one', patch: { instructions: 'try again' } } },
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'step_done', args: doneArgs('two') },
  ]);
  const done = await drain(view.id);
  assert.equal(done.state, 'done');
  assert.equal(done.fixesUsed, 1);
});

test('fix limit blocks after MAX_FIXES_PER_RUN owner fixes', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep() });
  const wf = svc.listWorkflowsView('O')[0];
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  const script: FakeTurnStep[] = [];
  for (let n = 0; n < 4; n++) {
    script.push({ tool: 'step_fail', args: { step_id: 'one', error: `blocked again ${n}` } });
    if (n < 3) script.push({ tool: 'fix_step', args: { run_id: view.id, step_id: 'one', patch: { instructions: `fix ${n}` } } });
  }
  fake.reset(script);
  const done = await drain(view.id);
  assert.equal(done.state, 'blocked');
  assert.match(String(done.blockedReason), /A human must retry, skip or abort/);
  const ownerFixes = fake.turns.filter((t) => t.role === 'fix').length;
  assert.equal(ownerFixes, 3);
});

test('idle runner and idle owner turns block the run', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep() });
  const wf = svc.listWorkflowsView('O')[0];
  fake.reset([{}, {}, {}]);
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  const blocked = await drain(view.id);
  assert.equal(blocked.state, 'blocked');
  assert.match(String(blocked.blockedReason), /Runner ended 3 turns/);

  fake.reset([
    { tool: 'step_done', args: doneArgs('one') },
    {},
    {},
  ]);
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep({ validate1: 'owner' }) });
  const wf2 = svc.listWorkflowsView('O').at(-1)!;
  const view2 = svc.startRun({ workflowId: wf2.id, runnerAgentId: 'R' });
  const blocked2 = await drain(view2.id);
  assert.equal(blocked2.state, 'blocked');
  assert.match(String(blocked2.blockedReason), /Owner ended 2 turns/);
});

test('runner cannot approve its own step; a wrong token is null', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep({ validate1: 'owner' }) });
  const wf = svc.listWorkflowsView('O')[0];
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  fake.reset([
    {
      tool: 'review_verdict',
      as: 'owner',
      args: { run_id: view.id, step_id: 'one', pass: true, reason: 'runner self-approve' },
    },
    {},
    {},
    {},
  ]);
  const blocked = await drain(view.id);
  const text = JSON.stringify(fake.lastReplies);
  assert.match(text, /NOT_YOUR_TURN|rejected/i);
  assert.equal(blocked.steps[0].status, 'active');
  const denied = await svc.handleMcp({ kind: 'run', runId: view.id, token: 'not-the-token' }, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'step_current', arguments: {} },
  });
  assert.equal(denied, null);
});

test('human retry resumes, skip needs skippable, abort sets aborted', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep({ skippable1: true }) });
  const wf = svc.listWorkflowsView('O')[0];
  fake.reset([{}, {}, {}]);
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  const blocked = await drain(view.id);
  assert.equal(blocked.state, 'blocked');

  fake.reset([{ tool: 'step_done', args: doneArgs('one') }, { tool: 'step_done', args: doneArgs('two') }]);
  const retried = await svc.humanAction(view.id, 'retry');
  assert.equal(retried.state, 'running');
  const done = await drain(view.id);
  assert.equal(done.state, 'done');

  fake.reset([{}, {}, {}]);
  const wfSkip = svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep({ skippable1: true }) });
  const vSkip = svc.startRun({ workflowId: wfSkip.id, runnerAgentId: 'R' });
  await drain(vSkip.id);
  fake.reset([{ tool: 'step_done', args: doneArgs('two') }]);
  const skipped = await svc.humanAction(vSkip.id, 'skip');
  assert.equal(skipped.steps[0].status, 'skipped');
  const afterSkip = await drain(vSkip.id);
  assert.equal(afterSkip.state, 'done');

  fake.reset([{}, {}, {}]);
  const vAbort = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  await drain(vAbort.id);
  const aborted = await svc.humanAction(vAbort.id, 'abort');
  assert.equal(aborted.state, 'aborted');
});

test('run and owner tokens never appear in workflow traces', async () => {
  svc.saveWorkflowFromUi({ ownerAgentId: 'O', definition: twoStep() });
  const wf = svc.listWorkflowsView('O')[0];
  fake.reset([
    { tool: 'step_done', args: doneArgs('one') },
    { tool: 'step_done', args: doneArgs('two') },
  ]);
  const view = svc.startRun({ workflowId: wf.id, runnerAgentId: 'R' });
  await drain(view.id);
  const dir = path.dirname(jsonlFor(view.id));
  const blob = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  for (const s of secretsPlanted) {
    if (s.length >= 8) assert.equal(blob.includes(s), false, 'token leaked');
  }
});
