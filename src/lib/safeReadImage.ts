/** Read generateImage filePath only when it stays inside the agent workspace. */

import fs from 'node:fs';
import path from 'node:path';
import { isPathInside, realpathOrResolve } from './safeFsPath.ts';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

export function mimeFromImagePath(p: string): string {
  const ext = path.extname(p).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  return 'image/png';
}

export function readImageFileIfInside(cwd: string, filePath: string): string | null {
  const raw = String(filePath || '').trim();
  if (!raw || !cwd) return null;
  if (raw.startsWith('\\\\') || raw.startsWith('//')) return null;
  const ext = path.extname(raw).toLowerCase();
  if (ext && !IMAGE_EXT.has(ext)) return null;
  const root = realpathOrResolve(cwd);
  const abs = path.resolve(root, raw);
  if (!isPathInside(root, abs)) return null;
  try {
    if (!fs.existsSync(abs)) return null;
    const real = fs.realpathSync(abs);
    if (!isPathInside(root, real)) return null;
    return fs.readFileSync(real).toString('base64');
  } catch {
    return null;
  }
}
