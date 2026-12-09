import fs from 'node:fs';
import path from 'node:path';

/** Candidate roots that contain `skills/` and/or `mcp-servers.json`. */
export function bundledDefaultsCandidates(opts: { appRoot: string; resourcesPath?: string }): string[] {
  const out: string[] = [];
  if (opts.appRoot) out.push(path.join(opts.appRoot, 'defaults'));
  if (opts.resourcesPath) out.push(path.join(opts.resourcesPath, 'defaults'));
  return out;
}

export function resolveBundledDefaultsDir(candidates: string[]): string | null {
  for (const d of candidates) {
    if (!d) continue;
    try {
      if (fs.existsSync(path.join(d, 'skills')) || fs.existsSync(path.join(d, 'mcp-servers.json'))) {
        return d;
      }
    } catch {
      /* try next */
    }
  }
  return candidates[0] || null;
}

/** Copy a tree with read/write so it works from inside app.asar (fs.cpSync does not). */
export function copyTree(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  let names: string[] = [];
  try {
    names = fs.readdirSync(src);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const from = path.join(src, name);
    const to = path.join(dest, name);
    let st: fs.Stats;
    try {
      st = fs.statSync(from);
    } catch {
      continue;
    }
    if (st.isDirectory()) copyTree(from, to);
    else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, fs.readFileSync(from));
    }
  }
}

/**
 * Copy bundled skill folders that the user does not already have.
 * Detects skills by SKILL.md so asar Dirent.isDirectory() is not required.
 */
export function seedBundledSkills(srcSkillsDir: string, userSkillsDir: string): string[] {
  if (!srcSkillsDir || !fs.existsSync(srcSkillsDir)) return [];
  fs.mkdirSync(userSkillsDir, { recursive: true });
  let names: string[] = [];
  try {
    names = fs.readdirSync(srcSkillsDir);
  } catch {
    return [];
  }
  const seeded: string[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const from = path.join(srcSkillsDir, name);
    const skillMd = path.join(from, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    const dest = path.join(userSkillsDir, name);
    if (fs.existsSync(path.join(dest, 'SKILL.md'))) continue;
    copyTree(from, dest);
    seeded.push(name);
  }
  return seeded;
}
