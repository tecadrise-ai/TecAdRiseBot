/** Path helpers that keep agent ids and file reads inside an expected root. */

import fs from 'node:fs';
import path from 'node:path';

export function normalizeAgentId(agentId: string): string | null {
  const id = String(agentId || '').trim();
  if (!id || id.length > 128) return null;
  if (id === '.' || id === '..') return null;
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return null;
  return id;
}

export function isPathInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function realpathOrResolve(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
