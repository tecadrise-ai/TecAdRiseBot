import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';

/**
 * One Playwright MCP server is shared by every agent and saves "page.png" relative to a folder of its own.
 * This loopback relay stamps each tool call with the calling agent's workspace (`arguments._meta.cwd`),
 * which the server uses to resolve that call's file names.
 */

const dirByKey = new Map<string, string>();
const keyByDir = new Map<string, string>();
let targetPort = 0;
let listening: Promise<number> | null = null;

export function stampWorkspace(body: string, dir: string): string {
  let msg: unknown;
  try {
    msg = JSON.parse(body);
  } catch {
    return body;
  }
  for (const m of Array.isArray(msg) ? msg : [msg]) {
    const call = m as { method?: string; params?: { arguments?: Record<string, unknown> } } | null;
    if (call?.method !== 'tools/call' || !call.params) continue;
    const args = call.params.arguments || {};
    call.params.arguments = { ...args, _meta: { ...(args._meta as object | undefined), cwd: dir } };
  }
  return JSON.stringify(msg);
}

function relay(req: http.IncomingMessage, res: http.ServerResponse): void {
  const [, key, ...rest] = String(req.url || '').split('/');
  const dir = dirByKey.get(key);
  if (!dir) {
    res.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    let body = Buffer.concat(chunks);
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    delete headers['transfer-encoding'];
    if (req.method === 'POST') {
      body = Buffer.from(stampWorkspace(body.toString('utf8'), dir), 'utf8');
      headers['content-length'] = body.length;
    }
    const up = http.request(
      { host: '127.0.0.1', port: targetPort, method: req.method, path: `/${rest.join('/')}`, headers },
      (reply) => {
        res.writeHead(reply.statusCode || 502, reply.headers);
        res.flushHeaders();
        reply.pipe(res);
      }
    );
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on('close', () => up.destroy());
    up.end(body);
  });
}

function listen(): Promise<number> {
  listening ??= new Promise((resolve, reject) => {
    const server = http.createServer(relay);
    server.requestTimeout = 0; // browser tool calls and event streams can stay open for a long time
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      const addr = server.address();
      resolve(addr && typeof addr === 'object' ? addr.port : 0);
    });
  });
  return listening;
}

/** MCP URL for one agent: same Playwright server, file names resolved inside `workspaceDir`. */
export async function workspaceMcpUrl(serverPort: number, workspaceDir: string): Promise<string> {
  targetPort = serverPort;
  // Agent paths go through a junction; the server only allows files under its own folder's real path.
  const dir = fs.realpathSync(workspaceDir);
  let key = keyByDir.get(dir);
  if (!key) {
    key = crypto.randomBytes(16).toString('hex');
    keyByDir.set(dir, key);
    dirByKey.set(key, dir);
  }
  return `http://127.0.0.1:${await listen()}/${key}/mcp`;
}
