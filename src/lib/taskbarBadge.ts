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

/**
 * Unread volume for the taskbar: assistant + inter-bot rows newer than last read.
 * If the sidebar would show a blue dot (`lastIncomingAt > lastReadAt`) but those
 * rows are missing or older (inter-bot / in-place stream edits), still count 1.
 */
export function unreadIncomingCount(
  messages: UnreadMessage[],
  agents: UnreadAgent[],
  excludeAgentId?: string | null
): number {
  const exclude = excludeAgentId ? String(excludeAgentId) : '';
  const byId = new Map(agents.map((a) => [a.id, a]));
  const perAgent = new Map<string, number>();
  for (const m of messages) {
    if (exclude && m.agentId === exclude) continue;
    if (m.role !== 'assistant' && m.role !== 'interbot') continue;
    const a = byId.get(m.agentId);
    if (!a || a.lastIncomingAt <= a.lastReadAt) continue;
    if (m.createdAt > a.lastReadAt) perAgent.set(m.agentId, (perAgent.get(m.agentId) || 0) + 1);
  }
  for (const a of agents) {
    if (exclude && a.id === exclude) continue;
    if (a.lastIncomingAt <= a.lastReadAt) continue;
    if (!perAgent.has(a.id)) perAgent.set(a.id, 1);
  }
  let n = 0;
  for (const c of perAgent.values()) n += c;
  return n;
}

export function unreadBadgeLabel(count: number): string {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 0) return '';
  if (n > 99) return '99+';
  return String(n);
}
