export type UnreadAgent = {
  id: string;
  lastIncomingAt: number;
  lastReadAt: number;
};

export type UnreadMessage = {
  agentId: string;
  role: string;
  createdAt: number;
};

/** Incoming chat/inter-bot turns newer than last read, matching sidebar unread. */
export function unreadIncomingCount(
  messages: UnreadMessage[],
  agents: UnreadAgent[],
  excludeAgentId?: string | null
): number {
  const exclude = excludeAgentId ? String(excludeAgentId) : '';
  const byId = new Map(agents.map((a) => [a.id, a]));
  let n = 0;
  for (const m of messages) {
    if (exclude && m.agentId === exclude) continue;
    if (m.role !== 'assistant' && m.role !== 'interbot') continue;
    const a = byId.get(m.agentId);
    if (!a || a.lastIncomingAt <= a.lastReadAt) continue;
    if (m.createdAt > a.lastReadAt) n += 1;
  }
  return n;
}

export function unreadBadgeLabel(count: number): string {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 0) return '';
  if (n > 99) return '99+';
  return String(n);
}
