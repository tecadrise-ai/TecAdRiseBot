import { Notification, BrowserWindow, app, nativeImage, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unpackAssistantBody } from '../src/lib/assistantBody';
import { readToastEnabled } from '../src/lib/modelOptions';
import { unreadBadgeLabel } from '../src/lib/taskbarBadge';

export const APP_USER_MODEL_ID = 'com.tecadrise.bot';
export const APP_DISPLAY_NAME = 'TecAdRiseBot';
export { readToastEnabled };

function appRoot(): string {
  return process.env.APP_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
}

function findResource(names: string[][]): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const extra = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  const roots = app.isPackaged
    ? [extra, path.join(extra, 'app.asar.unpacked'), appRoot(), here]
    : [appRoot(), here, path.join(here, '..'), process.cwd(), extra];
  for (const root of roots.filter(Boolean)) {
    for (const parts of names) {
      const p = path.join(root, ...parts);
      if (fs.existsSync(p) && !p.includes(`${path.sep}app.asar${path.sep}`) && !p.endsWith(`${path.sep}app.asar`)) {
        return p;
      }
      if (fs.existsSync(p)) return p;
    }
  }
  return '';
}

function isAsarPath(p: string): boolean {
  return p.includes(`${path.sep}app.asar${path.sep}`) || p.includes(`${path.sep}app.asar`);
}

/** Windows taskbar/shortcuts cannot load an icon from inside app.asar. */
export function appIconPath(): string {
  const found = findResource([
    ['tecadrisebot-v2.ico'],
    ['resources', 'tecadrisebot-v2.ico'],
    ['resources', 'icon.png'],
  ]);
  if (found && !isAsarPath(found)) return found;
  if (!found) return '';
  try {
    const dest = path.join(app.getPath('userData'), 'tecadrisebot-v2.ico');
    if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(found).size) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(found, dest);
    }
    return dest;
  } catch {
    return found;
  }
}

/** Windows shows the AUMID string unless a Start Menu shortcut owns that AUMID. */
export function ensureWindowsToastIdentity(): void {
  if (process.platform !== 'win32') return;
  app.setName(APP_DISPLAY_NAME);
  app.setAppUserModelId(APP_USER_MODEL_ID);
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  fs.mkdirSync(programs, { recursive: true });
  const shortcut = path.join(programs, `${APP_DISPLAY_NAME}.lnk`);
  const icon = appIconPath();
  const details: Electron.ShortcutDetails = {
    target: process.execPath,
    cwd: path.dirname(process.execPath),
    args: app.isPackaged ? '' : `"${appRoot()}"`,
    description: APP_DISPLAY_NAME,
    appUserModelId: APP_USER_MODEL_ID,
    icon: icon || process.execPath,
    iconIndex: 0,
  };
  try {
    if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
    shell.writeShortcutLink(shortcut, 'create', details);
  } catch (e) {
    console.warn('toast shortcut failed', e);
  }
}

function snippet(raw: string): string {
  const { answer, thinking } = unpackAssistantBody(raw);
  let s = (answer || thinking || '')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > 180) s = s.slice(0, 177) + '...';
  return s || 'Open TecAdRiseBot to view the reply.';
}

export function maybeNotifyChatDone(opts: {
  source?: string;
  toastEnabled: boolean;
  agentName: string;
  content: string;
  win: BrowserWindow | null;
}): void {
  if (opts.source && opts.source !== 'user') return;
  if (!opts.toastEnabled) return;
  // The window captured at turn start may have been replaced after a renderer crash.
  const liveWin = (): BrowserWindow | null =>
    opts.win && !opts.win.isDestroyed() ? opts.win : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null;
  if (liveWin()?.isFocused()) return;
  const text = String(opts.content || '').trim();
  if (!text || text === 'Stopped.') return;
  if (!Notification.isSupported()) return;
  try {
    if (process.platform === 'win32') {
      app.setAppUserModelId(APP_USER_MODEL_ID);
      ensureWindowsToastIdentity();
    }
    const n = new Notification({
      title: `Done • ${opts.agentName}`,
      body: snippet(text),
      timeoutType: 'default',
    });
    n.on('click', () => {
      const w = liveWin();
      if (!w) return;
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
    });
    n.show();
    setTimeout(() => {
      try {
        n.close();
      } catch {
        /* already dismissed */
      }
    }, 4000);
  } catch (e) {
    console.warn('toast failed', e);
  }
}

let selectedAgentId: string | null = null;
let lastBadgeCount = -1;
let lastAppliedOverlayCount = -1;

export function resetTaskbarBadgeState(): void {
  lastBadgeCount = -1;
  lastAppliedOverlayCount = -1;
}

export function selectedAgentForBadge(): string | null {
  return selectedAgentId;
}

export function setSelectedAgentForBadge(id: string | null | undefined): void {
  const next = id != null && String(id).trim() ? String(id) : null;
  selectedAgentId = next;
}

export function applyTaskbarUnread(win: BrowserWindow | null, count: number): void {
  if (!win || win.isDestroyed()) return;
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const focused = win.isFocused();
  if (lastBadgeCount >= 0 && n > lastBadgeCount && n > 0 && !focused) {
    try {
      win.flashFrame(true);
    } catch {
      /* ignore */
    }
  }
  if (focused) {
    try {
      win.flashFrame(false);
    } catch {
      /* ignore */
    }
  }
  lastBadgeCount = n;
  try {
    app.setBadgeCount(n);
  } catch {
    /* macOS / Linux dock */
  }
  if (process.platform !== 'win32') return;
  if (n <= 0) {
    if (lastAppliedOverlayCount !== 0) {
      lastAppliedOverlayCount = 0;
      try {
        win.setOverlayIcon(null, '');
      } catch (e) {
        console.warn('taskbar overlay clear failed', e);
      }
    }
    return;
  }
  try {
    win.webContents.send('taskbar:badge', { count: n });
  } catch {
    /* renderer not ready yet; it pulls count on mount */
  }
}

export function applyTaskbarOverlay(
  win: BrowserWindow | null,
  dataUrl: string | null,
  count: number
): void {
  if (!win || win.isDestroyed() || process.platform !== 'win32') return;
  const n = Math.max(0, Math.floor(Number(count) || 0));
  // Ignore stale async renders from an older count.
  if (lastBadgeCount >= 0 && n !== lastBadgeCount) return;
  if (n <= 0 || !dataUrl) {
    lastAppliedOverlayCount = 0;
    try {
      win.setOverlayIcon(null, '');
    } catch (e) {
      console.warn('taskbar overlay clear failed', e);
    }
    return;
  }
  if (
    typeof dataUrl !== 'string' ||
    !dataUrl.startsWith('data:image/png;base64,') ||
    dataUrl.length > 262144
  ) {
    return;
  }
  try {
    const img = nativeImage.createFromDataURL(dataUrl);
    if (img.isEmpty()) return;
    const label = unreadBadgeLabel(n);
    win.setOverlayIcon(img, n === 1 ? '1 unread message' : `${label} unread messages`);
    lastAppliedOverlayCount = n;
  } catch (e) {
    console.warn('taskbar overlay failed', e);
  }
}
