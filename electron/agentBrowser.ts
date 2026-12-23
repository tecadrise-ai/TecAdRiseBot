import { BrowserWindow, WebContentsView, shell } from 'electron';
import * as db from './db';
import { allowInPageNavigation, normalizeBrowserUrl, rememberBrowserUrl, stepZoom } from '../src/lib/agentBrowserUrl';
import { isAllowedExternalUrl } from '../src/lib/openExternal';

export { normalizeBrowserUrl } from '../src/lib/agentBrowserUrl';

export type BrowserBounds = { x: number; y: number; width: number; height: number };

export type BrowserState = {
  visible: boolean;
  agentId: string | null;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  history: string[];
  error?: string;
};

let view: WebContentsView | null = null;
let attachedWin: BrowserWindow | null = null;
let visible = false;
let activeAgentId: string | null = null;
let lastUrl = '';
let lastError = '';
let explicitNavUrl = '';

function loadExplicit(wc: Electron.WebContents, url: string): void {
  explicitNavUrl = url;
  void wc.loadURL(url).catch(() => {});
}

export function getAgentBrowserUrl(agentId: string): string {
  const row = db.getAgent(agentId);
  const url = row?.config && typeof row.config === 'object' ? (row.config as Record<string, unknown>).browserUrl : '';
  return typeof url === 'string' ? url : '';
}

function readHistory(config: unknown): string[] {
  const c = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  if (Array.isArray(c.browserHistory)) return c.browserHistory.filter((u): u is string => typeof u === 'string');
  // Agents saved before history existed only have the last URL.
  return typeof c.browserUrl === 'string' && c.browserUrl ? [c.browserUrl] : [];
}

/** `visited` = the page actually loaded, so it also goes into the recent list. */
function saveAgentBrowserUrl(agentId: string, url: string, visited = false): void {
  if (!agentId || !url) return;
  const row = db.getAgent(agentId);
  if (!row) return;
  const cur = row.config && typeof row.config === 'object' ? { ...(row.config as Record<string, unknown>) } : {};
  const before = readHistory(cur);
  const history = visited ? rememberBrowserUrl(before, url) : before;
  if (cur.browserUrl === url && JSON.stringify(cur.browserHistory) === JSON.stringify(history)) return;
  cur.browserUrl = url;
  cur.browserHistory = history;
  try {
    db.updateAgent(agentId, { config: cur });
  } catch {
    /* ignore */
  }
}

function readZoom(agentId: string): number {
  const config = db.getAgent(agentId)?.config as Record<string, unknown> | null | undefined;
  const zoom = Number(config?.browserZoom);
  return zoom >= 0.25 && zoom <= 5 ? zoom : 1;
}

/**
 * Show the active agent's zoom. Chromium remembers zoom per site for the whole shared view,
 * so this runs after every page load and agent switch.
 */
function applyZoom(wc: Electron.WebContents): void {
  if (activeAgentId) wc.setZoomFactor(readZoom(activeAgentId));
}

function setAgentZoom(wc: Electron.WebContents, zoom: number): void {
  const row = activeAgentId ? db.getAgent(activeAgentId) : null;
  if (!row) return;
  db.updateAgent(row.id, { config: { ...(row.config || {}), browserZoom: zoom } });
  wc.setZoomFactor(zoom);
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
    history: activeAgentId ? readHistory(db.getAgent(activeAgentId)?.config) : [],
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
    const from = wc.getURL() || lastUrl;
    const safe = allowInPageNavigation(from, url);
    if (safe) void wc.loadURL(safe).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    const dest = normalizeBrowserUrl(url);
    if (explicitNavUrl && dest === explicitNavUrl) {
      explicitNavUrl = '';
      return;
    }
    const from = wc.getURL() || lastUrl;
    if (!allowInPageNavigation(from, url)) event.preventDefault();
  });
  const onNav = (_e: unknown, url: string) => {
    lastError = '';
    if (url && url !== 'about:blank') {
      lastUrl = url;
      if (activeAgentId) saveAgentBrowserUrl(activeAgentId, url, true);
    }
    applyZoom(wc);
    emitState(win);
  };
  wc.on('did-navigate', onNav);
  wc.on('did-navigate-in-page', onNav);
  wc.on('did-start-loading', () => {
    lastError = '';
    emitState(win);
  });
  // Ctrl+wheel only raises an event; the zoom itself is up to us. One notch can be reported twice in a row.
  let lastZoom = { direction: '', at: 0 };
  wc.on('zoom-changed', (_e, direction) => {
    const at = performance.now();
    const repeat = direction === lastZoom.direction && at - lastZoom.at < 5;
    lastZoom = { direction, at };
    if (!repeat && activeAgentId) setAgentZoom(wc, stepZoom(readZoom(activeAgentId), direction));
  });
  // Keys typed in the page never reach the React UI, so Esc (back to chat) is caught here.
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === '0' && input.control && !input.alt) {
      event.preventDefault();
      setAgentZoom(wc, 1);
      return;
    }
    if (input.type !== 'keyDown' || input.key !== 'Escape') return;
    if (input.control || input.alt || input.shift || input.meta) return;
    const host = attachedWin || win;
    if (host.isDestroyed()) return;
    event.preventDefault();
    host.webContents.focus();
    host.webContents.send('browser:escape');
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
    applyZoom(v.webContents);
    const cur = v.webContents.getURL();
    if (agentChanged || !cur || cur === 'about:blank' || (requested && cur !== requested)) {
      lastUrl = targetUrl;
      lastError = '';
      if (requested) saveAgentBrowserUrl(opts.agentId, targetUrl);
      loadExplicit(v.webContents, targetUrl);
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
  loadExplicit(v.webContents, normalized);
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
      if (u && isAllowedExternalUrl(u)) void shell.openExternal(u).catch(() => {});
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
