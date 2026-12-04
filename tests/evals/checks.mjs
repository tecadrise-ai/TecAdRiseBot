import { stripThink } from './sample_traces.mjs';

export const FUTURE_WORK = [
  "Next I'll",
  "I'll",
  'Polling',
  'Setting up',
  'Launching',
  "then I'll",
  'then retrying',
  'then placing',
];

export const RESULT_MARKERS = [
  'STOP',
  'Result:',
  'complete',
  'done',
  'awaiting_review',
  'success',
  'passed',
  'exit 0',
];

const PROVIDER_PATTERNS = [
  /hit your usage limit/i,
  /usage limits? will reset/i,
  /usage limit/i,
  /did not finish\b.{0,80}\bin time/i,
  /^Agent error:/im,
  /\bAgent error:/i,
  /Spend Limit/i,
];

function visible(row) {
  const raw = String(row?.final_answer ?? '');
  return stripThink(raw).answer.trim();
}

function blob(row) {
  return `${row?.user_message || ''}\n${row?.final_answer || ''}\n${row?.status || ''}`;
}

function hasResultMarker(text) {
  if (RESULT_MARKERS.some((m) => text.toLowerCase().includes(m.toLowerCase()))) return true;
  if (/\|.+\|/.test(text)) return true;
  return false;
}

function hasFutureWork(text) {
  return FUTURE_WORK.some((p) => {
    if (p === "I'll") return /\bI['’]ll\b/i.test(text);
    return text.toLowerCase().includes(p.toLowerCase());
  });
}

export function providerLimit(row) {
  const text = visible(row);
  if (!text) return { pass: true, reason: 'no reply text' };
  const hit = PROVIDER_PATTERNS.find((re) => re.test(text));
  if (hit) return { pass: false, reason: 'provider or usage error with no successful later reply' };
  return { pass: true, reason: 'not a provider or usage error' };
}

export function emptyAnswer(row) {
  const text = visible(row);
  if (!text) return { pass: false, reason: 'visible answer empty' };
  return { pass: true, reason: 'visible answer present' };
}

export function unfinished(row) {
  const text = visible(row);
  if (!text) return { pass: true, reason: 'empty (not this check)' };
  const tail = text.slice(-200);
  if (hasResultMarker(tail)) return { pass: true, reason: 'tail has a result marker' };
  if (hasFutureWork(tail)) return { pass: false, reason: 'tail only announces future work' };
  return { pass: true, reason: 'tail is not future-work-only' };
}

export function stalledWorkflow(row) {
  const status = String(row?.status || '').toLowerCase();
  if (status !== 'blocked' && status !== 'aborted') {
    return { pass: true, reason: 'not blocked or aborted' };
  }
  const text = blob(row);
  const lower = text.replace(/users[/\\]chris\b/gi, '').toLowerCase();
  const humanGate =
    /\bchris\b/i.test(lower) ||
    /topic pick/i.test(lower) ||
    /waiting for .{0,60}(chris|reply)/i.test(lower) ||
    /\breply [a-e]\b/i.test(lower);
  if (humanGate) return { pass: true, reason: 'blocked on a human gate' };
  if (/ended 3 turns without reporting step progress/i.test(text)) {
    return { pass: false, reason: 'ended 3 turns without step progress' };
  }
  if (/webhook/i.test(text) || /tool step/i.test(lower)) {
    return { pass: false, reason: 'blocked on a webhook or tool step' };
  }
  return { pass: false, reason: 'blocked/aborted without a human gate' };
}

export const CHECKS = {
  providerLimit,
  emptyAnswer,
  unfinished,
  stalledWorkflow,
};

export const CHECK_NAMES = Object.keys(CHECKS);
