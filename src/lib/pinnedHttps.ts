/** Keep OAuth metadata endpoints on https and an allowlisted hostname. */

export function isPinnedHttpsUrl(raw: string, allowedHosts: readonly string[]): boolean {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return allowedHosts.some((h) => host === String(h || '').toLowerCase());
  } catch {
    return false;
  }
}

export function pinHttpsUrl(raw: string, allowedHosts: readonly string[], fallback: string): string {
  const candidate = String(raw || '').trim() || fallback;
  if (isPinnedHttpsUrl(candidate, allowedHosts)) return candidate;
  if (isPinnedHttpsUrl(fallback, allowedHosts)) return fallback;
  return '';
}
