/** Keep live chat text when a delta or DB reload arrives empty/shorter mid-turn. */
export function keepLiveContent(prev: string | null | undefined, next: string | null | undefined): string {
  const p = String(prev || '');
  if (next == null) return p;
  const n = String(next);
  if (!n && p) return p;
  if (p && n.length < p.length && p.startsWith(n)) return p;
  return n;
}

export function mergeLiveMessages<T extends { id: string; content: string; meta?: string | null }>(
  dbRows: T[],
  live: T[] | undefined,
  streaming: boolean
): T[] {
  if (!streaming || !live?.length) return dbRows;
  const liveById = new Map(live.map((m) => [m.id, m]));
  return dbRows.map((row) => {
    const prev = liveById.get(row.id);
    if (!prev) return row;
    const content = keepLiveContent(prev.content, row.content);
    return content === row.content ? row : { ...row, content, meta: prev.meta || row.meta };
  });
}
