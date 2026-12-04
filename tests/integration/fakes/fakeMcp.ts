import http from 'node:http';
import { handleMcpMessage, type McpTool } from '../../../src/lib/workflow/mcpProtocol.ts';

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const tools: McpTool[] = [
  {
    name: 'echo',
    description: 'Returns its arguments',
    inputSchema: { type: 'object', properties: { ping: { type: 'string' } } },
    run: (args) => args,
  },
  {
    name: 'boom',
    description: 'Throws',
    inputSchema: { type: 'object', properties: {} },
    run: () => {
      throw new Error('boom-tool');
    },
  },
];

export type FakeMcpCall = { method?: string; name?: string; arguments?: Record<string, unknown> };

export async function startFakeMcp(): Promise<{
  url: string;
  calls: FakeMcpCall[];
  close: () => Promise<void>;
}> {
  const calls: FakeMcpCall[] = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.statusCode = 404;
      res.end();
      return;
    }
    const raw = await readBody(req);
    let msg: { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } } = {};
    try {
      msg = raw ? (JSON.parse(raw) as typeof msg) : {};
    } catch {
      msg = {};
    }
    calls.push({
      method: msg.method,
      name: msg.params?.name,
      arguments: msg.params?.arguments,
    });
    const reply = await handleMcpMessage(msg, {
      name: 'fake',
      version: '0.0.1',
      instructions: 'test mcp',
      tools,
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () =>
      new Promise((resolve, reject) => {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
