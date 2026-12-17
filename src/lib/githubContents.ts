/** Keep GitHub get_file on /repos/{owner}/{repo}/contents/... */

export function githubContentsApiPath(owner: string, repo: string, filePath: string): string | null {
  const o = String(owner || '').trim();
  const r = String(repo || '').trim();
  const raw = String(filePath || '').replace(/\\/g, '/').trim();
  if (!o || !r || !raw) return null;
  if (o.includes('/') || r.includes('/') || o === '..' || r === '..') return null;
  const parts = raw.replace(/^\/+/, '').split('/').filter((p) => p && p !== '.');
  if (!parts.length) return null;
  if (parts.some((p) => p === '..' || p.includes('?') || p.includes('#') || p.includes('\\'))) return null;
  const pathname = `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/contents/${parts.map(encodeURIComponent).join('/')}`;
  try {
    const u = new URL(`https://api.github.com${pathname}`);
    if (u.hostname !== 'api.github.com' || u.protocol !== 'https:') return null;
    const prefix = `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/contents/`;
    if (!u.pathname.startsWith(prefix)) return null;
    if (u.search || u.hash) return null;
    return u.pathname;
  } catch {
    return null;
  }
}
