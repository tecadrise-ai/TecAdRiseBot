import type { McpServerEntry, McpServers } from './mcpConfig.ts';

export function isPlaywrightMcpEntry(name: string, server?: McpServerEntry | null): boolean {
  // HTTP/SSE Playwright servers (e.g. the managed Playwright Extension Connector)
  // have no per-turn npx startup cost and should stay attached.
  if (server?.url || server?.type === 'http' || server?.type === 'sse') return false;
  if (/playwright/i.test(name)) return true;
  const blob = `${server?.command || ''} ${(server?.args || []).join(' ')}`;
  return /playwright/i.test(blob);
}

/** Interactive browser work only — not ordinary search, email, or image gen. */
export function turnNeedsPlaywright(text: string): boolean {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (/\bplaywright\b/i.test(s)) return true;
  if (/\b(headless(?: browser)?|browser automation|puppeteer|selenium)\b/i.test(s)) return true;
  if (/\b(fill (out |in )?(the )?form|log\s*in to|accept cookies|click the (button|link|submit))\b/i.test(s)) {
    return true;
  }
  if (/\b(open|go to|visit|navigate to)\b[\s\S]{0,120}\b(click|type|fill|login|log in|screenshot)\b/i.test(s)) {
    return true;
  }
  return false;
}

export function omitPlaywrightMcp(servers: McpServers, keepNames?: Iterable<string>): McpServers {
  const keep = new Set(keepNames || []);
  const out: McpServers = {};
  for (const [name, server] of Object.entries(servers)) {
    if (!keep.has(name) && isPlaywrightMcpEntry(name, server)) continue;
    out[name] = server;
  }
  return out;
}
