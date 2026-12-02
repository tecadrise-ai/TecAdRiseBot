export const MCP_SEARCH = 'mcp_search';
export const MCP_CALL = 'mcp_call';
export const SEARCH_HIT_CAP = 24;

export type SearchableTool = {
  server: string;
  name: string;
  openaiName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
};

function schemaKeys(schema: Record<string, unknown> | undefined): string[] {
  const props = schema && typeof schema.properties === 'object' && schema.properties && !Array.isArray(schema.properties)
    ? (schema.properties as Record<string, unknown>)
    : null;
  return props ? Object.keys(props).slice(0, 12) : [];
}

function hay(t: SearchableTool): string {
  return `${t.server} ${t.name} ${t.openaiName} ${t.description}`.toLowerCase();
}

function hitOf(t: SearchableTool) {
  return {
    name: t.openaiName,
    server: t.server,
    tool: t.name,
    description: t.description.slice(0, 180),
    args: schemaKeys(t.inputSchema),
  };
}

/** Rank MCP tools for BYOK mcp_search. Empty query lists servers then KEEP-ish names. */
export function searchBridgedTools(tools: SearchableTool[], query: string): {
  catalog: number;
  servers: string[];
  hits: ReturnType<typeof hitOf>[];
} {
  const list = Array.isArray(tools) ? tools : [];
  const servers = [...new Set(list.map((t) => t.server))];
  const q = String(query || '')
    .toLowerCase()
    .trim();
  const words = q.split(/[^a-z0-9_]+/i).filter((w) => w.length > 1);
  let ranked = list;
  if (words.length) {
    ranked = list
      .map((t) => {
        const h = hay(t);
        let n = 0;
        for (const w of words) {
          if (t.server.toLowerCase() === w || t.name.toLowerCase() === w) n += 5;
          else if (t.openaiName.toLowerCase().includes(w)) n += 3;
          else if (h.includes(w)) n += 1;
        }
        return { t, n };
      })
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)
      .map((x) => x.t);
  }
  return {
    catalog: list.length,
    servers,
    hits: ranked.slice(0, SEARCH_HIT_CAP).map(hitOf),
  };
}

export function resolveBridgedTool(tools: SearchableTool[], raw: string): SearchableTool | null {
  const id = String(raw || '').trim();
  if (!id) return null;
  const exact = tools.find((t) => t.openaiName === id);
  if (exact) return exact;
  const lower = id.toLowerCase();
  const byLower = tools.filter((t) => t.openaiName.toLowerCase() === lower);
  if (byLower.length === 1) return byLower[0];
  const byName = tools.filter((t) => t.name === id || t.name.toLowerCase() === lower);
  if (byName.length === 1) return byName[0];
  return null;
}
