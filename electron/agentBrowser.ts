import { BrowserWindow, WebContentsView, shell } from 'electron';
import { pathToFileURL } from 'node:url';
import * as db from './db';

export type BrowserBounds = { x: number; y: number; width: number; height: number };

export type BrowserState = {
  visible: boolean;
  agentId: string | null;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  error?: string;
};

let view: WebContentsView | null = null;
let attachedWin: BrowserWindow | null = null;
let visible = false;
let activeAgentId: string | null = null;
let lastUrl = '';
let lastError = '';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

export function normalizeBrowserUrl(raw: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Windows drive path (e.g. C:\foo\index.html or C:/foo/index.html)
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

export function getAgentBrowserUrl(agentId: string): string {
  const row = db.getAgent(agentId);
  const url = row?.config && typeof row.config === 'object' ? (row.config as Record<string, unknown>).browserUrl : '';
  return typeof url === 'string' ? url : '';
}

function saveAgentBrowserUrl(agentId: string, url: string): void {
  if (!agentId || !url) return;
  const row = db.getAgent(agentId);
  if (!row) return;
  const cur = row.config && typeof row.config === 'object' ? { ...(row.config as Record<string, unknown>) } : {};
  if (cur.browserUrl === url) return;
  cur.browserUrl = url;
  try {
    db.updateAgent(agentId, { config: cur });
  } catch {
    /* ignore */
  }
}

function currentState(): BrowserState {
  const wc = view && !view.webContents.isDestroyed() ? view.webContents : null;
  const liveUrl = wc ? wc.getURL() : '';
  const url = liveUrl && liveUrl !== 'about:blank' ? liveUrl : lastUrl;
  return {
    visible,
    agentId: activeAgentId,
    url,
    title: wc ? wc.getTitle() : '',
    canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
    canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
    loading: wc ? wc.isLoading() : false,
    ...(lastError ? { error: lastError } : {}),
  };
}

function emitState(win: BrowserWindow | null): void {
  const target = win && !win.isDestroyed() ? win : attachedWin && !attachedWin.isDestroyed() ? attachedWin : null;
  if (!target) return;
  try {
    target.webContents.send('browser:state', currentState());
  } catch {
    /* ignore */
  }
}

function ensureView(win: BrowserWindow): WebContentsView {
  if (view && !view.webContents.isDestroyed()) return view;
  const v = new WebContentsView({
    webPreferences: {
      partition: 'persist:agent-browser',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const wc = v.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    const safe = normalizeBrowserUrl(url);
    if (safe) void wc.loadURL(safe).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    try {
      const u = new URL(url);
      if (!ALLOWED_PROTOCOLS.has(u.protocol)) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  const onNav = (_e: unknown, url: string) => {
    lastError = '';
    if (url && url !== 'about:blank') {
      lastUrl = url;
      if (activeAgentId) saveAgentBrowserUrl(activeAgentId, url);
    }
    emitState(win);
  };
  wc.on('did-navigate', onNav);
  wc.on('did-navigate-in-page', onNav);
  wc.on('did-start-loading', () => {
    lastError = '';
    emitState(win);
  });
  wc.on('dom-ready', () => {
    void wc.insertCSS('html, body { overscroll-behavior: none !important; }').catch(() => {});
  });
  wc.on('did-stop-loading', () => emitState(win));
  wc.on('page-title-updated', () => emitState(win));
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = ERR_ABORTED
    lastError = `${desc || 'Failed to load'} (${code})${url ? ` — ${url}` : ''}`;
    emitState(win);
  });
  view = v;
  return v;
}

function clampBounds(b: BrowserBounds): BrowserBounds {
  return {
    x: Math.max(0, Math.round(b.x)),
    y: Math.max(0, Math.round(b.y)),
    width: Math.max(0, Math.round(b.width)),
    height: Math.max(0, Math.round(b.height)),
  };
}

export function openAgentBrowser(
  win: BrowserWindow,
  opts: { agentId: string; url?: string; bounds: BrowserBounds }
): BrowserState {
  const v = ensureView(win);
  const agentChanged = activeAgentId !== opts.agentId;
  activeAgentId = opts.agentId;
  const saved = getAgentBrowserUrl(opts.agentId);
  const requested = opts.url ? normalizeBrowserUrl(opts.url) : null;
  const targetUrl = requested || saved || '';

  const bounds = clampBounds(opts.bounds);
  if (attachedWin && attachedWin !== win && !attachedWin.isDestroyed()) {
    try {
      attachedWin.contentView.removeChildView(v);
    } catch {
      /* ignore */
    }
  }
  attachedWin = win;

  if (targetUrl && bounds.width > 10 && bounds.height > 10) {
    try {
      win.contentView.addChildView(v);
    } catch {
      /* already attached */
    }
    v.setBounds(bounds);
    visible = true;
    const cur = v.webContents.getURL();
    if (agentChanged || !cur || cur === 'about:blank' || (requested && cur !== requested)) {
      lastUrl = targetUrl;
      lastError = '';
      if (requested) saveAgentBrowserUrl(opts.agentId, targetUrl);
      void v.webContents.loadURL(targetUrl).catch(() => {});
    }
  } else {
    // No URL yet for this agent — keep native view hidden so React empty-state shows cleanly
    try {
      win.contentView.removeChildView(v);
    } catch {
      /* ignore */
    }
    visible = false;
    lastUrl = '';
    lastError = '';
  }

  emitState(win);
  return currentState();
}

export function hideAgentBrowser(win?: BrowserWindow | null): BrowserState {
  const target = win || attachedWin;
  if (view && target && !target.isDestroyed()) {
    try {
      target.contentView.removeChildView(view);
    } catch {
      /* ignore */
    }
  }
  visible = false;
  emitState(target || null);
  return currentState();
}

export function setAgentBrowserBounds(win: BrowserWindow, bounds: BrowserBounds): void {
  if (!view || view.webContents.isDestroyed() || !visible) return;
  const b = clampBounds(bounds);
  if (b.width <= 10 || b.height <= 10) return;
  if (attachedWin !== win) {
    attachedWin = win;
    try {
      win.contentView.addChildView(view);
    } catch {
      /* ignore */
    }
  }
  view.setBounds(b);
}

export function navigateAgentBrowser(
  win: BrowserWindow,
  opts: { agentId: string; url: string; bounds?: BrowserBounds }
): { ok: boolean; error?: string; state: BrowserState } {
  const normalized = normalizeBrowserUrl(opts.url);
  if (!normalized) {
    return { ok: false, error: 'Enter a valid http://, https://, or file:// URL (or local file path).', state: currentState() };
  }
  activeAgentId = opts.agentId;
  saveAgentBrowserUrl(opts.agentId, normalized);
  const v = ensureView(win);
  attachedWin = win;
  if (opts.bounds) {
    const b = clampBounds(opts.bounds);
    if (b.width > 10 && b.height > 10) {
      try {
        win.contentView.addChildView(v);
      } catch {
        /* ignore */
      }
      v.setBounds(b);
      visible = true;
    }
  }
  lastUrl = normalized;
  lastError = '';
  void v.webContents.loadURL(normalized).catch(() => {});
  emitState(win);
  return { ok: true, state: currentState() };
}

export function navAgentBrowser(action: 'back' | 'forward' | 'reload' | 'stop' | 'openExternal'): BrowserState {
  const wc = view && !view.webContents.isDestroyed() ? view.webContents : null;
  if (wc) {
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'stop') wc.stop();
    else if (action === 'openExternal') {
      const u = wc.getURL() || lastUrl;
      if (u && normalizeBrowserUrl(u)) void shell.openExternal(u).catch(() => {});
    }
  }
  emitState(attachedWin);
  return currentState();
}

export function destroyAgentBrowser(): void {
  hideAgentBrowser();
  if (view && !view.webContents.isDestroyed()) {
    try {
      view.webContents.close();
    } catch {
      /* ignore */
    }
  }
  view = null;
  attachedWin = null;
  activeAgentId = null;
  lastUrl = '';
}
