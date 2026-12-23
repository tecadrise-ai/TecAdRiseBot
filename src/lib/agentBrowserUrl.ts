/** Agent in-app browser URL rules. file: is only for explicit address-bar / saved URLs, not web pages. */

import { pathToFileURL } from 'node:url';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

export function normalizeBrowserUrl(raw: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[a-zA-Z]:[\\/]/.test(s)) {
    try {
      return pathToFileURL(s).href;
    } catch {
      return null;
    }
  }
  let candidate = s;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    if (/^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(candidate)) {
      candidate = `http://${candidate}`;
    } else {
      candidate = `https://${candidate}`;
    }
  }
  try {
    const u = new URL(candidate);
    if (!ALLOWED_PROTOCOLS.has(u.protocol)) return null;
    return u.href;
  } catch {
    return null;
  }
}

export function isHttpFamilyUrl(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}

/**
 * Recently visited pages, newest first, max 5, no repeats. "page#section" is the same page as "page";
 * hash-router routes ("#/x", "#!x") are separate pages.
 */
export function rememberBrowserUrl(history: string[], url: string): string[] {
  const page = (u: string) => u.replace(/#(?![/!]).*$/, '');
  return [url, ...history.filter((u) => page(u) !== page(url))].slice(0, 5);
}

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** Next zoom level for one Ctrl+wheel notch, same steps as desktop browsers (25% to 500%). */
export function stepZoom(current: number, direction: 'in' | 'out'): number {
  const next =
    direction === 'in'
      ? ZOOM_STEPS.find((z) => z > current + 0.001)
      : [...ZOOM_STEPS].reverse().find((z) => z < current - 0.001);
  return next ?? current;
}

/** Web-initiated navigation (window.open / in-page links). file: is refused from http(s) pages. */
export function allowInPageNavigation(fromUrl: string, toUrl: string): string | null {
  const safe = normalizeBrowserUrl(toUrl);
  if (!safe) return null;
  try {
    if (new URL(safe).protocol === 'file:' && isHttpFamilyUrl(fromUrl)) return null;
  } catch {
    return null;
  }
  return safe;
}
