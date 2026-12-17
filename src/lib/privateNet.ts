/** Hosts the chat-image proxy must not contact (loopback, RFC1918, link-local, metadata). */

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isPrivateOrLocalIp(ip: string): boolean {
  const raw = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(raw);
  if (mapped) return isPrivateOrLocalIp(mapped[1]);
  if (raw.includes(':')) {
    if (raw === '::' || raw === '::1') return true;
    if (raw.startsWith('fe80:') || raw.startsWith('fc') || raw.startsWith('fd')) return true;
    return false;
  }
  const m = V4.exec(raw);
  if (!m) return false;
  const o = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (o.some((n) => n > 255)) return true;
  if (o[0] === 0 || o[0] === 10 || o[0] === 127) return true;
  if (o[0] === 169 && o[1] === 254) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;
  return false;
}

export function isBlockedProxyHostname(hostname: string): boolean {
  const h = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0') return true;
  if (h === 'metadata.google.internal' || h.endsWith('.internal')) return true;
  if (isPrivateOrLocalIp(h)) return true;
  return false;
}

export function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return !isBlockedProxyHostname(u.hostname);
  } catch {
    return false;
  }
}
