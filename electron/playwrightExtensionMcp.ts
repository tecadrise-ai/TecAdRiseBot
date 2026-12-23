import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';

export type PlaywrightExtensionConfig = {
  token: string;
  executablePath?: string;
  sessionName?: string;
  /** Folder the server runs in. Without it, files land in the app's own folder. */
  workingDir: string;
};

type RunningServer = {
  child: ChildProcess;
  port: number;
  url: string;
  configHash: string;
};

let running: RunningServer | null = null;
let starting: { configHash: string; promise: Promise<{ url: string; port: number }> } | null = null;

const START_TIMEOUT_MS = 30_000;

export function buildPlaywrightExtensionArgs(cfg: {
  port: number;
  executablePath?: string;
  sessionName?: string;
}): string[] {
  const session = String(cfg.sessionName || '').trim() || 'TecAdRiseBot';
  const args = [
    '-y',
    '@playwright/mcp@latest',
    '--extension',
    '--host',
    '127.0.0.1',
    '--port',
    String(cfg.port),
    '--shared-browser-context',
    '--session-name',
    session,
    '--resume-session',
  ];
  const exe = String(cfg.executablePath || '').trim();
  if (exe) {
    args.push('--executable-path', exe);
  }
  return args;
}

function quoteWinArg(arg: string): string {
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function hashConfig(cfg: PlaywrightExtensionConfig): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        token: String(cfg.token || '').trim(),
        executablePath: String(cfg.executablePath || '').trim(),
        sessionName: String(cfg.sessionName || '').trim() || 'TecAdRiseBot',
      })
    )
    .digest('hex');
}

function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('Could not allocate a local port for Playwright Extension MCP'));
      });
    });
  });
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  try {
    child.kill();
  } catch {
    /* already exited */
  }
  if (process.platform === 'win32' && pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.unref();
    } catch {
      /* ignore */
    }
  }
}

export function stopPlaywrightExtensionServer(): void {
  const cur = running;
  running = null;
  starting = null;
  if (cur) killProcessTree(cur.child);
}

export function isPlaywrightExtensionRunning(): boolean {
  return Boolean(running && running.child.exitCode === null && !running.child.killed);
}

async function startServer(cfg: PlaywrightExtensionConfig, configHash: string): Promise<{ url: string; port: number }> {
  const token = String(cfg.token || '').trim();
  if (!token) throw new Error('Playwright Extension token is required.');

  const port = await findFreeLoopbackPort();
  const rawArgs = buildPlaywrightExtensionArgs({
    port,
    executablePath: cfg.executablePath,
    sessionName: cfg.sessionName,
  });
  const isWin = process.platform === 'win32';
  const command = isWin ? 'npx.cmd' : 'npx';
  const spawnArgs = isWin ? rawArgs.map(quoteWinArg) : rawArgs;

  const child = spawn(command, spawnArgs, {
    cwd: cfg.workingDir,
    shell: isWin,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      PLAYWRIGHT_MCP_EXTENSION_TOKEN: token,
    },
  });

  const url = `http://127.0.0.1:${port}/mcp`;
  let stderrTail = '';

  const ready = await new Promise<{ url: string; port: number }>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        killProcessTree(child);
        reject(err);
      } else {
        resolve({ url, port });
      }
    };

    const timer = setTimeout(() => {
      const detail = stderrTail.trim().slice(-300);
      finish(
        new Error(
          detail
            ? `Playwright Extension MCP timed out starting: ${detail}`
            : 'Playwright Extension MCP timed out starting (30s). Ensure Node.js/npx is on PATH.'
        )
      );
    }, START_TIMEOUT_MS);

    const onChunk = (buf: Buffer) => {
      const text = buf.toString('utf8');
      stderrTail = (stderrTail + text).slice(-2000);
      if (text.includes(`Listening on http://127.0.0.1:${port}`) || text.includes(`Listening on http://localhost:${port}`)) {
        finish();
      }
    };

    child.stderr?.on('data', onChunk);
    child.stdout?.on('data', onChunk);
    child.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    child.on('exit', (code, signal) => {
      if (!settled) {
        const detail = stderrTail.trim().slice(-300);
        finish(
          new Error(
            detail
              ? `Playwright Extension MCP exited (${code ?? signal ?? 'unknown'}): ${detail}`
              : `Playwright Extension MCP exited before listening (${code ?? signal ?? 'unknown'}).`
          )
        );
      } else if (running?.child === child) {
        running = null;
      }
    });
  });

  running = { child, port: ready.port, url: ready.url, configHash };
  return ready;
}

export async function ensurePlaywrightExtensionServer(
  cfg: PlaywrightExtensionConfig
): Promise<{ url: string; port: number }> {
  const configHash = hashConfig(cfg);
  if (running && running.configHash === configHash && running.child.exitCode === null && !running.child.killed) {
    return { url: running.url, port: running.port };
  }
  if (starting && starting.configHash === configHash) {
    return starting.promise;
  }
  stopPlaywrightExtensionServer();
  const promise = startServer(cfg, configHash).finally(() => {
    if (starting?.configHash === configHash) starting = null;
  });
  starting = { configHash, promise };
  return promise;
}
