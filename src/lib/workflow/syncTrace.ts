import path from 'node:path';
import type { StepState, WorkflowRun } from './types.ts';
import { attemptLine, dateFolder, endLine, prepareField, startLine, type TraceAttempt } from './trace.ts';
import { agentTraceDir, appendJsonl, writeJsonAtomic } from '../trace/io.ts';

type LiveStep = {
  stepNo: number;
  stepId: string;
  startedMs: number;
  attempts: TraceAttempt[];
  tokensIn: number;
  tokensOut: number;
  tools: string[];
  model: string | null;
  input: { instructions: string; done_when: string; run_input: string };
};

type LiveRun = {
  runId: string;
  workflow: string;
  version: number;
  createdAt: number;
  appVersion: string;
  baseDir: string;
  secrets: string[];
  step: LiveStep | null;
};

const live = new Map<string, LiveRun>();

export function clearWorkflowTraceLive(): void {
  live.clear();
}

function runDir(run: WorkflowRun, baseDir: string): string {
  return agentTraceDir(run.runnerAgentId, baseDir);
}

function jsonlPath(run: WorkflowRun, baseDir: string): string {
  return path.join(runDir(run, baseDir), `${dateFolder(run.createdAt)}_${run.id}.jsonl`);
}

function summaryPath(run: WorkflowRun, baseDir: string): string {
  return path.join(runDir(run, baseDir), `${dateFolder(run.createdAt)}_${run.id}.summary.json`);
}

function ensureLive(run: WorkflowRun, baseDir: string, secrets: string[]): LiveRun {
  let cur = live.get(run.id);
  if (!cur) {
    cur = {
      runId: run.id,
      workflow: run.workflowName,
      version: run.version,
      createdAt: run.createdAt,
      appVersion: '0',
      baseDir,
      secrets,
      step: null,
    };
    live.set(run.id, cur);
  }
  cur.version = run.version;
  cur.baseDir = baseDir;
  cur.secrets = secrets;
  return cur;
}

function writeSummary(run: WorkflowRun): void {
  const bag = live.get(run.id);
  if (!bag) return;
  const done = run.steps.filter((s) => s.status === 'passed' || s.status === 'skipped').length;
  writeJsonAtomic(summaryPath(run, bag.baseDir), {
    trace_schema_version: 1,
    run_id: run.id,
    workflow: run.workflowName,
    workflow_version: run.version,
    app_version: bag.appVersion,
    state: run.state,
    started: new Date(run.createdAt).toISOString(),
    updated: new Date(run.updatedAt).toISOString(),
    finished: run.finishedAt ? new Date(run.finishedAt).toISOString() : null,
    steps_done: done,
    steps_total: run.steps.length,
    tokens_in: bag.step ? bag.step.tokensIn : undefined,
    blocked_reason: run.blockedReason
      ? prepareField(run.blockedReason, bag.secrets).value
      : run.blockedReason,
  });
}

function openStep(run: WorkflowRun): void {
  const def = run.definition.steps[run.currentIndex];
  if (!def) return;
  const bag = live.get(run.id);
  if (!bag) return;
  const startedMs = run.steps[run.currentIndex]?.startedAt || run.createdAt;
  bag.step = {
    stepNo: run.currentIndex + 1,
    stepId: def.id,
    startedMs,
    attempts: [],
    tokensIn: 0,
    tokensOut: 0,
    tools: [],
    model: null,
    input: {
      instructions: def.instructions,
      done_when: def.done_when,
      run_input: run.input || '',
    },
  };
  appendJsonl(
    jsonlPath(run, bag.baseDir),
    startLine({
      runId: run.id,
      workflow: run.workflowName,
      version: run.version,
      stepNo: bag.step.stepNo,
      stepId: def.id,
      startedMs,
    })
  );
  writeSummary(run);
}

function fieldAttempt(st: StepState, n: number, secrets: string[], atMs: number): TraceAttempt {
  const checks = st.checks?.length ? prepareField(st.checks, secrets) : { value: undefined, truncated: false };
  const err = st.error ? prepareField(st.error, secrets) : { value: undefined, truncated: false };
  const reason = st.verdict && !st.verdict.pass ? prepareField(st.verdict.reason, secrets) : { value: undefined, truncated: false };
  let status: TraceAttempt['status'] = 'gate_failed';
  if (st.status === 'failed' && st.error && !(st.checks || []).some((c) => !c.ok)) status = 'error';
  if (st.verdict && !st.verdict.pass) status = 'owner_reject';
  return {
    n,
    at: new Date(st.finishedAt || atMs).toISOString(),
    status,
    ...(typeof err.value === 'string' ? { error: err.value } : {}),
    ...(checks.value !== undefined ? { checks: checks.value } : {}),
    ...(typeof reason.value === 'string' ? { owner_reason: reason.value } : {}),
    truncated: checks.truncated || err.truncated || reason.truncated || undefined,
  };
}

function recordAttempt(run: WorkflowRun, index: number): void {
  const bag = live.get(run.id);
  if (!bag?.step || bag.step.stepId !== run.definition.steps[index]?.id) return;
  const st = run.steps[index];
  const n = bag.step.attempts.length + 1;
  const attempt = fieldAttempt(st, n, bag.secrets, run.updatedAt);
  bag.step.attempts.push(attempt);
  appendJsonl(
    jsonlPath(run, bag.baseDir),
    attemptLine(
      startLine({
        runId: run.id,
        workflow: run.workflowName,
        version: run.version,
        stepNo: bag.step.stepNo,
        stepId: bag.step.stepId,
        startedMs: bag.step.startedMs,
      }),
      attempt
    )
  );
}

function endStep(run: WorkflowRun, index: number): void {
  const bag = live.get(run.id);
  const def = run.definition.steps[index];
  const st = run.steps[index];
  if (!bag?.step || !def || !st) return;
  const secrets = bag.secrets;
  const input = prepareField(bag.step.input, secrets);
  const output = prepareField(
    {
      result: st.result || '',
      outputs: st.outputs || {},
      checks: st.checks || [],
      artifacts: st.artifacts || [],
    },
    secrets
  );
  let status = 'DONE';
  if (st.status === 'skipped') status = 'SKIPPED';
  else if (st.status === 'failed') status = 'FAILED';
  const ownerVerdict = st.verdict ? (st.verdict.pass ? 'pass' : 'fail') : null;
  appendJsonl(
    jsonlPath(run, bag.baseDir),
    endLine({
      runId: run.id,
      workflow: run.workflowName,
      version: run.version,
      stepNo: bag.step.stepNo,
      stepId: def.id,
      startedMs: bag.step.startedMs,
      endedMs: st.finishedAt || run.updatedAt,
      status,
      input: input.value,
      output: output.value,
      inputTrunc: input.truncated,
      outputTrunc: output.truncated,
      model: bag.step.model,
      tokensIn: bag.step.tokensIn,
      tokensOut: bag.step.tokensOut,
      tools: bag.step.tools,
      ownerVerdict,
      ownerReason:
        st.verdict?.reason != null ? String(prepareField(st.verdict.reason, secrets).value ?? '') : null,
      error: st.error != null && st.error !== '' ? String(prepareField(st.error, secrets).value ?? '') : null,
      attempts: bag.step.attempts,
    })
  );
  bag.step = null;
  writeSummary(run);
}

export function syncWorkflowTrace(prev: WorkflowRun | null, next: WorkflowRun, baseDir: string, secrets: string[] = []): void {
  if (!prev) {
    ensureLive(next, baseDir, secrets);
    openStep(next);
    return;
  }
  ensureLive(next, baseDir, secrets);
  const i = prev.currentIndex;
  const pst = prev.steps[i];
  const nst = next.steps[i];
  if (pst && nst) {
    if (nst.attempts > pst.attempts && nst.status === 'active') recordAttempt(next, i);
    if (nst.status === 'failed' && pst.status !== 'failed') recordAttempt(next, i);
    if ((nst.status === 'passed' || nst.status === 'skipped') && pst.status !== nst.status) {
      endStep(next, i);
    }
  }
  if (next.state === 'running') {
    const j = next.currentIndex;
    const def = next.definition.steps[j];
    const st = next.steps[j];
    const bag = live.get(next.id)?.step;
    const already = bag && def && bag.stepId === def.id && bag.startedMs === (st?.startedAt || bag.startedMs);
    if (st?.status === 'active' && def && !already) openStep(next);
  }
  if (next.state === 'done' || next.state === 'aborted' || next.state === 'blocked') {
    writeSummary(next);
    if (next.state === 'done' || next.state === 'aborted') live.delete(next.id);
  }
}

export function noteWorkflowTurn(
  runId: string,
  info: { model?: string; inputTokens?: number; outputTokens?: number; used?: string[] }
): void {
  const bag = live.get(runId);
  if (!bag?.step) return;
  if (info.model) bag.step.model = info.model;
  bag.step.tokensIn += Number(info.inputTokens) || 0;
  bag.step.tokensOut += Number(info.outputTokens) || 0;
  for (const t of info.used || []) {
    if (t && !bag.step.tools.includes(t)) bag.step.tools.push(t);
  }
}

export function workflowTraceDir(run: WorkflowRun, baseDir: string): string {
  return runDir(run, baseDir);
}
