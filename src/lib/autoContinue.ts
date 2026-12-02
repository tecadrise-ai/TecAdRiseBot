import type { TodoItem } from './todos.ts';

export const MAX_AUTO_CONTINUE = 3;

export function openTodos(todos: TodoItem[] | undefined): TodoItem[] {
  return (todos || []).filter((t) => t.status === 'pending' || t.status === 'inProgress');
}

/** Cursor often ends a turn after thinking with no user-visible answer. Resume those. */
export function shouldResumeTurn(opts: {
  source?: string;
  stopped?: boolean;
  failed?: boolean;
  stalled?: boolean;
  noAutoContinue?: boolean;
  todos?: TodoItem[];
  answer?: string;
  thinking?: string;
}): boolean {
  if (opts.noAutoContinue || opts.stopped || opts.failed) return false;
  const answer = String(opts.answer || '').trim();
  const thinking = String(opts.thinking || '').trim();
  const open = openTodos(opts.todos);
  if (thinking && !answer) return true;
  if (opts.stalled) return true;
  if (!open.length) return false;
  if (opts.source === 'routine' || !answer) return true;
  return false;
}

export function continuePrompt(n: number, r: { stalled?: boolean; todos?: TodoItem[]; thinking?: string; answer?: string }): string {
  const open = openTodos(r.todos);
  if (!open.length) {
    return [
      `[Auto-continue ${n}/${MAX_AUTO_CONTINUE}] The previous turn stopped while thinking and never wrote the result or did the work.`,
      'Do not repeat the plan. Continue the same job from where you left off and finish it in this turn.',
    ].join('\n');
  }
  const why = r.stalled
    ? 'A step hung with no output for 15 minutes and was cancelled.'
    : 'The previous turn ended before every todo item was finished.';
  return [
    `[Auto-continue ${n}/${MAX_AUTO_CONTINUE}] ${why}`,
    'Unfinished items:',
    ...open.map((t) => `- ${t.content} (${t.status})`),
    'Do not redo finished work. Continue with the first unfinished item and finish all of them in this turn.',
    'Wrap every browser, network, form send or script step in a hard timeout of about 90 seconds. If a step times out, hits a captcha, or fails twice, record it as failed or assist, skip it, and go on to the next item.',
    'Never end the turn while an item is pending or in progress. Mark each item completed or cancelled with a reason, then give the final one-line result.',
  ].join('\n');
}
