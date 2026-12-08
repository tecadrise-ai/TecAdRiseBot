import fs from 'node:fs';
import path from 'node:path';
import { TRACE_RETENTION_DAYS, dateFolder, toJsonl } from '../workflow/trace.ts';

export function appendJsonl(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = Buffer.from(`${toJsonl(obj)}\n`, 'utf8');
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function agentTraceDir(agentId: string, baseDir: string): string {
  const dir = path.join(baseDir, 'workspaces', agentId, 'trace');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Delete flat YYYY-MM-DD_* trace files and legacy YYYY-MM-DD folders older than `days` under each agent `trace` dir. Non-date names stay. */
export function pruneWorkspacesTraces(workspacesDir: string, now: number, days = TRACE_RETENTION_DAYS): void {
  if (!fs.existsSync(workspacesDir)) return;
  const cutoffDay = dateFolder(now - days * 24 * 60 * 60 * 1000);
  for (const agentId of fs.readdirSync(workspacesDir)) {
    const traceRoot = path.join(workspacesDir, agentId, 'trace');
    if (!fs.existsSync(traceRoot)) continue;
    for (const entry of fs.readdirSync(traceRoot)) {
      const full = path.join(traceRoot, entry);
      let st: fs.Stats;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(entry)) continue;
        if (entry < cutoffDay) fs.rmSync(full, { recursive: true, force: true });
      } else if (st.isFile()) {
        const m = /^(\d{4}-\d{2}-\d{2})_.*\.(jsonl|json)$/.exec(entry);
        if (m && m[1] < cutoffDay) fs.rmSync(full, { force: true });
      }
    }
  }
}

export function writeJsonAtomic(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const buf = Buffer.from(`${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    fs.rmSync(tmp, { force: true });
  }
}
