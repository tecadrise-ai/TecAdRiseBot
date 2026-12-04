import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { THINK_CLOSE, THINK_OPEN } from '../../src/lib/assistantBody.ts';
import {
  parseCsv,
  sampleList,
  sampleTraces,
  stripThink,
  summarizeRun,
  toCsv,
} from '../evals/sample_traces.mjs';
import { countFailures, failureTag, formatCountReport } from '../evals/count_failures.mjs';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'));
  dirs.push(d);
  return d;
}

function writeRun(userData: string, _agent: string, date: string, unit: string, lines: object[]): string {
  const dir = path.join(userData, 'workflow-runs', date, unit);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'run.jsonl');
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return file;
}

function writeFixtureDb(userData: string, now: number): string {
  const dbPath = path.join(userData, 'tecadrisebot.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      meta TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      runner_agent_id TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      state TEXT NOT NULL,
      run_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  db.prepare('INSERT INTO agents (id, name) VALUES (?, ?)').run('ag1', 'Alpha');
  db.prepare('INSERT INTO agents (id, name) VALUES (?, ?)').run('ag2', 'Beta');
  const ins = db.prepare(
    'INSERT INTO messages (id, agent_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const canary = 'sk-e2eCANARY-db99';
  ins.run('u1', 'ag1', 'user', `please use ${canary}`, null, now - 2 * 3600_000);
  ins.run('i1', 'ag1', 'interbot', 'secret ping', null, now - 2 * 3600_000 + 1);
  ins.run(
    'a1',
    'ag1',
    'assistant',
    `done ${canary}`,
    JSON.stringify({ used: ['host', 'echo'] }),
    now - 2 * 3600_000 + 2
  );
  ins.run('u2', 'ag1', 'user', 'old question', null, now - 40 * 24 * 3600_000);
  ins.run('a2', 'ag1', 'assistant', 'old answer', null, now - 40 * 24 * 3600_000 + 1);
  ins.run('u3', 'ag2', 'user', 'beta ask', null, now - 1000);
  ins.run('a3', 'ag2', 'assistant', 'Error: boom', JSON.stringify({ error: 'boom' }), now);
  db.prepare(
    'INSERT INTO workflow_runs (id, workflow_id, runner_agent_id, owner_agent_id, state, run_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'wr1',
    'wf1',
    'ag1',
    'ag2',
    'done',
    JSON.stringify({
      workflowName: 'Docs',
      currentIndex: 0,
      definition: { name: 'Docs', steps: [{ id: 's1', title: 'Publish README' }] },
      steps: [{ status: 'passed', result: 'published README' }],
    }),
    now - 5000,
    now
  );
  db.close();
  return dbPath;
}

test('evals: same seed picks the same N runs', () => {
  const userData = tmp();
  for (let i = 0; i < 8; i++) {
    writeRun(userData, 'ag', '2026-12-01', `u${i}`, [
      { kind: 'START', turn_id: `t${i}`, user: `ask ${i}` },
      { kind: 'END', status: 'ok', turn_id: `t${i}` },
    ]);
  }
  const a = sampleTraces({
    source: 'traces',
    userData,
    n: 3,
    seed: 42,
    days: 400,
    now: Date.parse('2026-12-04T12:00:00'),
  });
  const b = sampleTraces({
    source: 'traces',
    userData,
    n: 3,
    seed: 42,
    days: 400,
    now: Date.parse('2026-12-04T12:00:00'),
  });
  const c = sampleTraces({
    source: 'traces',
    userData,
    n: 3,
    seed: 99,
    days: 400,
    now: Date.parse('2026-12-04T12:00:00'),
  });
  assert.equal(a.length, 3);
  assert.deepEqual(
    a.map((r) => r.run_id),
    b.map((r) => r.run_id)
  );
  assert.notDeepEqual(
    a.map((r) => r.run_id),
    c.map((r) => r.run_id)
  );
});

test('evals: sampler masks a canary secret', () => {
  const userData = tmp();
  const canary = 'sk-e2eCANARY-secret99';
  const file = writeRun(userData, 'ag', '2026-12-02', 'msg1', [
    { kind: 'START', turn_id: 'msg1', user: `please use ${canary}` },
    { kind: 'LLM', content: `token ${canary}` },
    { kind: 'END', status: 'ok', answer: `done ${canary}` },
  ]);
  const row = summarizeRun(file, [canary]);
  assert.equal(row.user_message.includes(canary), false);
  assert.equal(row.final_answer.includes(canary), false);
  assert.match(row.user_message, /\[redacted\]/);
  assert.match(row.final_answer, /\[redacted\]/);
});

test('evals: CSV parses commas, quotes and newlines', () => {
  const rows = [
    {
      run_id: 'r1',
      agent: 'ag',
      date: '2026-12-01',
      user_message: 'say "hello", then\nnewline',
      final_answer: 'ok, done',
      tools_used: 'host|echo',
      status: 'ok',
      trace_path: 'C:\\tmp\\run.jsonl',
      pass_fail: '',
      failure_note: '',
    },
  ];
  const parsed = parseCsv(toCsv(rows));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].user_message, 'say "hello", then\nnewline');
  assert.equal(parsed[0].final_answer, 'ok, done');
  assert.equal(parsed[0].tools_used, 'host|echo');
});

test('evals: counter groups failure tags and sorts by count', () => {
  const stats = countFailures([
    { pass_fail: 'pass', failure_note: '' },
    { pass_fail: 'fail', failure_note: 'wrong-tool: used web instead of host' },
    { pass_fail: 'fail', failure_note: 'wrong-tool: again' },
    { pass_fail: 'fail', failure_note: 'hallucination: invented a file' },
    { pass_fail: '', failure_note: 'ignored' },
  ]);
  assert.equal(stats.labeled, 4);
  assert.equal(stats.pass, 1);
  assert.equal(stats.fail, 3);
  assert.equal(stats.unclear, 0);
  assert.deepEqual(stats.table, [
    ['wrong-tool:', 2],
    ['hallucination:', 1],
  ]);
  assert.equal(failureTag('ignored-instruction: skipped'), 'ignored-instruction:');
  const report = formatCountReport(stats, new Date('2026-12-04T10:11:12.345Z'));
  assert.match(report, /\| evals \| DONE\]: labeled 4, pass 1, fail 3, unclear 0/);
  assert.match(report, /wrong-tool:/);
});

test('evals: sampleList is stable for a fixed seed', () => {
  const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(sampleList(items, 4, 7), sampleList(items, 4, 7));
});

test('evals: chats pairs user to next assistant, skips interbot, respects days', () => {
  const userData = tmp();
  const now = Date.parse('2026-12-04T12:00:00');
  writeFixtureDb(userData, now);
  const rows = sampleTraces({ source: 'chats', userData, n: 30, seed: 1, days: 14, now });
  assert.equal(rows.length, 2);
  const byId = Object.fromEntries(rows.map((r) => [r.run_id, r]));
  assert.equal(byId.u1.agent, 'Alpha');
  assert.equal(byId.u1.final_answer.includes('done'), true);
  assert.equal(byId.u1.tools_used, 'host|echo');
  assert.equal(byId.u1.status, 'ok');
  assert.equal(byId.u2, undefined);
  assert.equal(byId.u3.agent, 'Beta');
  assert.equal(byId.u3.status, 'error');
  assert.equal(
    rows.some((r) => r.user_message === 'secret ping' || r.final_answer === 'secret ping'),
    false
  );
});

test('evals: chats masks a canary and leaves the sqlite file unchanged', () => {
  const userData = tmp();
  const now = Date.parse('2026-12-04T12:00:00');
  const dbPath = writeFixtureDb(userData, now);
  const before = fs.statSync(dbPath);
  const canary = 'sk-e2eCANARY-db99';
  const rows = sampleTraces({
    source: 'chats',
    userData,
    n: 30,
    seed: 1,
    days: 14,
    now,
    secrets: [canary],
  });
  const u1 = rows.find((r) => r.run_id === 'u1');
  assert.ok(u1);
  assert.equal(u1.user_message.includes(canary), false);
  assert.equal(u1.final_answer.includes(canary), false);
  assert.match(u1.user_message, /\[redacted\]/);
  const after = fs.statSync(dbPath);
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test('evals: workflows maps run state to status', () => {
  const userData = tmp();
  const now = Date.parse('2026-12-04T12:00:00');
  writeFixtureDb(userData, now);
  const rows = sampleTraces({ source: 'workflows', userData, n: 31, seed: 1, days: 14, now });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].run_id, 'wr1');
  assert.equal(rows[0].status, 'done');
  assert.equal(rows[0].user_message, 'Docs — Publish README');
  assert.equal(rows[0].final_answer, 'published README');
  assert.equal(rows[0].tools_used, '');
  assert.equal(rows[0].agent, 'Alpha');
  assert.equal(rows[0].steps, '1/1');
});

test('evals: stripThink handles closed, unclosed, and none', () => {
  const closed = stripThink(`${THINK_OPEN}plan${THINK_CLOSE}\n\nvisible`);
  assert.equal(closed.answer, 'visible');
  assert.equal(closed.thinkChars, 'plan'.length);
  const unclosed = stripThink(`${THINK_OPEN}still thinking`);
  assert.equal(unclosed.answer, '');
  assert.equal(unclosed.thinkChars, 'still thinking'.length);
  const none = stripThink('just the answer');
  assert.equal(none.answer, 'just the answer');
  assert.equal(none.thinkChars, 0);
});

test('evals: chats keep last 500 of the visible answer and empty think is status empty', () => {
  const userData = tmp();
  const now = Date.parse('2026-12-04T12:00:00');
  writeFixtureDb(userData, now);
  const db = new DatabaseSync(path.join(userData, 'tecadrisebot.db'));
  const ins = db.prepare(
    'INSERT INTO messages (id, agent_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const longAnswer = `${'a'.repeat(400)}ENDMARKER`;
  ins.run('u4', 'ag1', 'user', 'long please', null, now - 200);
  ins.run(
    'a4',
    'ag1',
    'assistant',
    `${THINK_OPEN}${'t'.repeat(80)}${THINK_CLOSE}\n${'x'.repeat(200)}${longAnswer}`,
    null,
    now - 199
  );
  ins.run('u5', 'ag1', 'user', 'think only', null, now - 100);
  ins.run('a5', 'ag1', 'assistant', `${THINK_OPEN}only thinking${THINK_CLOSE}`, null, now - 99);
  db.close();
  const rows = sampleTraces({ source: 'chats', userData, n: 30, seed: 1, days: 14, now });
  const byId = Object.fromEntries(rows.map((r) => [r.run_id, r]));
  assert.equal(byId.u4.final_answer.length, 500);
  assert.equal(byId.u4.final_answer.endsWith('ENDMARKER'), true);
  assert.equal(byId.u4.final_answer.includes('tec-think'), false);
  assert.equal(Number(byId.u4.think_chars), 80);
  assert.equal(byId.u4.status, 'ok');
  assert.equal(byId.u5.final_answer, '');
  assert.equal(byId.u5.status, 'empty');
  assert.equal(Number(byId.u5.think_chars) > 0, true);
});

test('evals: counter counts unclear pass_fail values', () => {
  const stats = countFailures([
    { pass_fail: 'pass' },
    { pass_fail: 'fail', failure_note: 'wrong-tool: x' },
    { pass_fail: 'unclear', failure_note: 'could not judge' },
    { pass_fail: 'skip' },
    { pass_fail: '' },
  ]);
  assert.equal(stats.labeled, 4);
  assert.equal(stats.pass, 1);
  assert.equal(stats.fail, 1);
  assert.equal(stats.unclear, 2);
  const report = formatCountReport(stats, new Date('2026-12-04T10:11:12.345Z'));
  assert.match(report, /labeled 4, pass 1, fail 1, unclear 2/);
});
