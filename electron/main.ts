import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, Menu } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { v4 as uuid } from 'uuid';
import * as db from './db';
import * as secrets from './secrets';
import {
  clearConnectorField,
  connectAgentmail,
  connectCanva,
  connectContext,
  connectFal,
  connectElevenlabs,
  connectGithub,
  connectPlaywright,
  connectSandbox,
  connectTreg,
  disconnectAgentmail,
  disconnectCanva,
  disconnectContext,
  disconnectFal,
  disconnectElevenlabs,
  disconnectGithub,
  disconnectPlaywright,
  disconnectSandbox,
  disconnectTreg,
  disconnectZoho,
  listConnectors,
  migrateTregFromMcpJson,
  revealConnectorField,
  sandboxAdminKey,
  sandboxAllowedKeys,
  sandboxEnabled,
  sandboxServer,
  sandboxToken,
  saveConnectorField,
  setSandboxAllowedKeys,
  setSandboxEnabled,
  setSandboxToken,
  setZohoMailMcp,
} from './connectors';
import { sandboxAgents } from './sandboxAgent';
import { stopPlaywrightExtensionServer } from './playwrightExtensionMcp';
import { callSandboxTool, checkSandboxHealth } from './sandboxMcp';
import { clearSandboxKeyPushed, configureSandboxProxy, isSandboxActive } from './sandboxProxy';
import { connectZoho, zohoMailMcp } from './zohoMail';
import { broadcastUi, listModels, runAgentTurn, cancelAgentRun, isAgentBusy, listBusyAgentIds, readSystemPrompt, writeSystemPrompt, readSystemMemory, writeSystemMemory, cleanupLegacyControlPlaneFiles, dropAgentHandle, registerAgentMcp, readGlobalMcpJson, registerGlobalMcp, readArchitecture } from './agentRunner';
import { nextRunForAgent, startScheduler, stopScheduler } from './scheduler';
import { startHttpApi, stopHttpApi, getHttpApiInfo } from './httpApi';
import { configureControlPlane, getBaseUrl, sendInterbot } from './controlPlane';
import * as workflows from './workflows/service';
import { workflowRunsDir } from './workflows/traceFiles';
import { configureHostMcp } from './hostMcp';
import { configureMcpControlPlane } from './mcpControlPlane';
import {
  destroyAgentBrowser,
  getAgentBrowserUrl,
  hideAgentBrowser,
  navAgentBrowser,
  navigateAgentBrowser,
  openAgentBrowser,
  setAgentBrowserBounds,
  type BrowserBounds,
} from './agentBrowser';
import { handleChatImages, registerChatImageScheme } from './chatImages';
import { cheapDefaultConfig, shouldRecreateSdkAgent } from '../src/lib/modelOptions';
import { openInDefaultBrowser as openAllowedExternal } from '../src/lib/openExternal';
import { isPathInside, realpathOrResolve } from '../src/lib/safeFsPath';
import { MAIN_WINDOW_WEB_PREFERENCES } from '../src/lib/windowPrefs';
import { trackRoutineRun } from '../src/lib/schedule';
import {
  APP_USER_MODEL_ID,
  APP_DISPLAY_NAME,
  appIconPath,
  applyTaskbarOverlay,
  applyTaskbarUnread,
  ensureWindowsToastIdentity,
  resetTaskbarBadgeState,
  selectedAgentForBadge,
  setSelectedAgentForBadge,
} from './notify';
import { fetchLatestRelease } from './appUpdate';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.setName(APP_DISPLAY_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

// A second instance would run its own scheduler and overwrite the shared sql.js file.
// TECADRISE_PROFILE gives a deliberately separate instance its own data folder.
const profile = (process.env.TECADRISE_PROFILE || '').replace(/[^\w-]/g, '');
if (profile) app.setPath('userData', path.join(app.getPath('appData'), `TecAdRiseBot-${profile}`));
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
registerChatImageScheme();
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

// Safer on varied Windows GPUs / VMs
app.disableHardwareAcceleration();

process.env.APP_ROOT = path.join(__dirname, '..');
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');

let mainWindow: BrowserWindow | null = null;
let quitting = false;
let restartingWindow = false;
let sandboxHealthTimer: ReturnType<typeof setInterval> | null = null;
let sandboxHealth: { reachable: boolean; error?: string; checkedAt: number } = {
  reachable: true,
  checkedAt: 0,
};
let sandboxHealthInFlight: Promise<{ reachable: boolean; error?: string; checkedAt: number }> | null = null;

function setSandboxHealth(reachable: boolean, error?: string): { reachable: boolean; error?: string; checkedAt: number } {
  const changed = sandboxHealth.checkedAt === 0 || sandboxHealth.reachable !== reachable || sandboxHealth.error !== error;
  sandboxHealth = { reachable, ...(error ? { error } : {}), checkedAt: Date.now() };
  if (changed) {
    console.log(`[TecAdRiseBot] sandbox-health ${reachable ? 'UP' : `DOWN: ${error || 'unreachable'}`}`);
    broadcastUi('sandbox:health', sandboxHealth, mainWindow);
  }
  return sandboxHealth;
}

function refreshSandboxHealth(): Promise<{ reachable: boolean; error?: string; checkedAt: number }> {
  const srv = sandboxServer();
  if (!srv) {
    return Promise.resolve(setSandboxHealth(false, 'Sandbox MCP is not connected.'));
  }
  if (sandboxHealthInFlight) return sandboxHealthInFlight;
  sandboxHealthInFlight = checkSandboxHealth(srv)
    .then((r) => setSandboxHealth(r.ok, r.error))
    .catch((e) => setSandboxHealth(false, e instanceof Error ? e.message : String(e)))
    .finally(() => {
      sandboxHealthInFlight = null;
    });
  return sandboxHealthInFlight;
}

function startSandboxHealthMonitor(): void {
  if (sandboxHealthTimer) clearInterval(sandboxHealthTimer);
  if (sandboxServer()) void refreshSandboxHealth();
  sandboxHealthTimer = setInterval(() => {
    if (sandboxServer()) void refreshSandboxHealth();
  }, 15_000);
}

function crashLog(kind: string, detail: unknown): void {
  const line = `[${new Date().toISOString()}] ${kind} ${
    detail instanceof Error ? detail.stack || detail.message : JSON.stringify(detail)
  }\n`;
  console.error('[TecAdRiseBot]', kind, detail);
  try {
    const dir = app.isReady()
      ? app.getPath('userData')
      : path.join(process.env.APPDATA || '', 'TecAdRiseBot');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'crash.log'), line);
  } catch {
    /* ignore */
  }
}

process.on('uncaughtException', (err) => {
  crashLog('uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  crashLog('unhandledRejection', reason);
});

function isInternalAppUrl(url: string): boolean {
  if (url.startsWith('devtools:')) return true;
  if (url.startsWith('file:')) {
    try {
      return path.resolve(fileURLToPath(url.split(/[?#]/)[0])) === path.resolve(RENDERER_DIST, 'index.html');
    } catch {
      return false;
    }
  }
  const dev = VITE_DEV_SERVER_URL || 'http://localhost:5173/';
  try {
    return new URL(url).origin === new URL(dev).origin;
  } catch {
    return false;
  }
}

export function openInDefaultBrowser(url: string): void {
  openAllowedExternal(url, (u) => {
    void shell.openExternal(u);
  });
}

function currentUnreadCount(): number {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const watching = Boolean(win && win.isFocused() && !win.isMinimized());
  const exclude = watching ? selectedAgentForBadge() : null;
  return db.countUnreadMessages(exclude);
}

function refreshTaskbarBadge(): void {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  applyTaskbarUnread(win, currentUnreadCount());
}

function loadAppIcon() {
  const iconPath = appIconPath();
  if (!iconPath) return { iconPath: '', image: nativeImage.createEmpty() };
  const image = nativeImage.createFromPath(iconPath);
  return { iconPath, image };
}

function createWindow() {
  const { iconPath, image } = loadAppIcon();
  const hasIcon = Boolean(iconPath) && !image.isEmpty();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: APP_DISPLAY_NAME,
    backgroundColor: '#f7f7f8',
    show: false,
    ...(hasIcon ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      ...MAIN_WINDOW_WEB_PREFERENCES,
    },
  });
  if (hasIcon) {
    resetTaskbarBadgeState();
    mainWindow.setIcon(image);
    if (process.platform === 'win32') {
      mainWindow.setAppDetails({
        appId: APP_USER_MODEL_ID,
        appIconPath: iconPath,
        appIconIndex: 0,
        relaunchDisplayName: APP_DISPLAY_NAME,
      });
    }
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.maximize();
    mainWindow?.setMenuBarVisibility(false);
    mainWindow?.show();
    refreshTaskbarBadge();
  });
  mainWindow.webContents.on('did-finish-load', () => refreshTaskbarBadge());
  mainWindow.on('focus', () => refreshTaskbarBadge());
  mainWindow.on('blur', () => refreshTaskbarBadge());
  mainWindow.on('minimize', () => refreshTaskbarBadge());
  mainWindow.on('restore', () => refreshTaskbarBadge());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openInDefaultBrowser(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isInternalAppUrl(url)) return;
    event.preventDefault();
    openInDefaultBrowser(url);
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (isInternalAppUrl(url)) return;
    event.preventDefault();
    openInDefaultBrowser(url);
  });

  mainWindow.webContents.on('preload-error', (_e, preloadPath, err) => {
    console.error('preload-error', preloadPath, err);
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('did-fail-load', code, desc, url);
  });
  mainWindow.webContents.on('console-message', (event) => {
    const level = String(event.level);
    if (level !== 'error' && level !== '3') return;
    console.error('[renderer]', event.message);
  });
  const devUrl = VITE_DEV_SERVER_URL || 'http://localhost:5173/';
  // Unpackaged `electron dist-electron/main.js` sets defaultApp. E2E and profile
  // instances must load the built UI, not the Vite dev server.
  const useDevUi = Boolean(VITE_DEV_SERVER_URL) || (Boolean(process.defaultApp) && !profile);
  if (useDevUi) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(RENDERER_DIST, 'index.html'));
  }
}

function registerIpc() {
  ipcMain.handle('agents:list', () => db.listAgents());
  ipcMain.handle('agents:busy', () => listBusyAgentIds());

  ipcMain.handle('controlPlane:info', () => getHttpApiInfo() ?? { port: 8787, baseUrl: 'http://127.0.0.1:8787' });

  ipcMain.handle('agents:create', (_e, name: string, model?: string) => {
    const agent = db.createAgent({
      id: uuid(),
      name: name.trim() || 'New Agent',
      model,
      config: cheapDefaultConfig(),
    });
    return agent;
  });

  ipcMain.handle(
    'agents:update',
    (
      _e,
      id: string,
      patch: {
        name?: string;
        model?: string;
        color?: string;
        instructions?: string | null;
        config?: Record<string, unknown> | null;
      }
    ) => {
      const prev = db.getAgent(id);
      // The embedded browser writes these itself; the UI's copy of the config can be older.
      if (patch.config && prev?.config) {
        for (const key of ['browserUrl', 'browserHistory', 'browserZoom']) {
          if (key in prev.config) patch.config[key] = (prev.config as Record<string, unknown>)[key];
        }
      }
      const next = db.updateAgent(id, patch);
      if (prev && shouldRecreateSdkAgent(prev, patch)) dropAgentHandle(id);
      return next;
    }
  );

  ipcMain.handle('agents:registerMcp', async (_e, id: string) => registerAgentMcp(id));

  ipcMain.handle('agents:reorder', (_e, ids: string[]) => db.reorderAgents(Array.isArray(ids) ? ids : []));
  ipcMain.handle('agents:markRead', (_e, id: string) => {
    db.markAgentRead(String(id));
    return { ok: true as const };
  });
  ipcMain.handle('agents:setSelected', (_e, id: string | null) => {
    setSelectedAgentForBadge(id);
    refreshTaskbarBadge();
    return { ok: true as const };
  });
  ipcMain.handle('taskbar:getCount', () => currentUnreadCount());
  ipcMain.handle('taskbar:setOverlay', (_e, dataUrl: string | null, count: number) => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    applyTaskbarOverlay(win, dataUrl, count);
    return { ok: true as const };
  });

  ipcMain.handle('sidebar:get', () => db.getSidebarLayoutRaw());
  ipcMain.handle('sidebar:save', (_e, json: string) => db.setSidebarLayoutRaw(String(json ?? '')));

  ipcMain.handle('connectors:list', async () => {
    const rows = listConnectors();
    const sbx = rows.find((r) => r.id === 'sandbox');
    if (sbx && sbx.connected) {
      const h = await refreshSandboxHealth();
      sbx.reachable = h.reachable;
      sbx.healthError = h.error;
    }
    return rows;
  });
  ipcMain.handle('connectors:connect', async (_e, id: string, opts?: Record<string, string>) => {
    if (String(id) === 'canva') return connectCanva();
    if (String(id) === 'zoho') return connectZoho(opts || {});
    if (String(id) === 'treg') return connectTreg(opts || {});
    if (String(id) === 'agentmail') return connectAgentmail(opts || {});
    if (String(id) === 'context') return connectContext(opts || {});
    if (String(id) === 'github') return connectGithub(opts || {});
    if (String(id) === 'fal') return connectFal(opts || {});
    if (String(id) === 'playwright') return connectPlaywright(opts || {});
    if (String(id) === 'sandbox') {
      const res = await connectSandbox(opts || {});
      setSandboxHealth(res.ok, res.error);
      return res;
    }
    if (String(id) === 'elevenlabs') return connectElevenlabs();
    return { ok: false, error: 'Unknown connector' };
  });
  ipcMain.handle('connectors:disconnect', (_e, id: string) => {
    if (String(id) === 'canva') return disconnectCanva();
    if (String(id) === 'zoho') return disconnectZoho();
    if (String(id) === 'treg') return disconnectTreg();
    if (String(id) === 'agentmail') return disconnectAgentmail();
    if (String(id) === 'context') return disconnectContext();
    if (String(id) === 'github') return disconnectGithub();
    if (String(id) === 'fal') return disconnectFal();
    if (String(id) === 'playwright') return disconnectPlaywright();
    if (String(id) === 'sandbox') {
      const res = disconnectSandbox();
      setSandboxHealth(false, 'Disconnected');
      return res;
    }
    if (String(id) === 'elevenlabs') return disconnectElevenlabs();
    return { ok: false, error: 'Unknown connector' };
  });
  ipcMain.handle('connectors:reveal', (_e, id: string, field: string) => revealConnectorField(String(id), String(field)));
  ipcMain.handle('connectors:saveField', (_e, id: string, field: string, value: string) =>
    saveConnectorField(String(id), String(field), String(value ?? ''))
  );
  ipcMain.handle('connectors:clearField', (_e, id: string, field: string) =>
    clearConnectorField(String(id), String(field))
  );

  // Per-agent sandbox registration. Tokens stay in secrets.bin; the renderer only sees state.
  const sandbox = sandboxAgents({
    server: sandboxServer,
    adminKey: sandboxAdminKey,
    getToken: sandboxToken,
    setToken: setSandboxToken,
    getEnabled: sandboxEnabled,
    setEnabled: setSandboxEnabled,
    secretNames: secrets.agentSecretNames,
    secretValues: secrets.getEnvMap,
    getAllowed: sandboxAllowedKeys,
    setAllowed: setSandboxAllowedKeys,
    workspacePath: (id) => db.agentWorkspaceDataPath(id),
    call: callSandboxTool,
  });
  const notifySandbox = (agentId: string) => {
    clearSandboxKeyPushed(agentId);
    dropAgentHandle(agentId);
    broadcastUi('sandbox:changed', { agentId, active: isSandboxActive(agentId) }, mainWindow);
  };
  configureSandboxProxy({
    getBaseUrl,
    hasAgent: (id) => Boolean(db.getAgent(id)),
    server: sandboxServer,
    getToken: sandboxToken,
    getEnabled: sandboxEnabled,
    getAllowed: sandboxAllowedKeys,
    pushKeys: (id) => sandbox.pushKeys(id),
    onHealth: (reachable, error) => {
      setSandboxHealth(reachable, error);
    },
  });
  ipcMain.handle('sandbox:isActive', (_e, agentId: string) => isSandboxActive(String(agentId)));
  ipcMain.handle('sandbox:health', async (_e, recheck?: boolean) => {
    if (recheck || (sandboxHealth.checkedAt === 0 && sandboxServer())) {
      return refreshSandboxHealth();
    }
    return sandboxHealth;
  });
  ipcMain.handle('sandbox:state', (_e, agentId: string) => sandbox.state(String(agentId)));
  ipcMain.handle('sandbox:images', () => sandbox.images());
  ipcMain.handle('sandbox:keys', (_e, agentId: string) => sandbox.keys(String(agentId)));
  ipcMain.handle('sandbox:saveKeys', async (_e, agentId: string, names: unknown) => {
    const id = String(agentId);
    clearSandboxKeyPushed(id);
    return sandbox.saveKeys(id, Array.isArray(names) ? names.map(String) : []);
  });
  ipcMain.handle('sandbox:register', async (_e, agentId: string, s) => {
    const id = String(agentId);
    const r = await sandbox.register(id, s);
    notifySandbox(id);
    return r;
  });
  ipcMain.handle('sandbox:save', (_e, agentId: string, s) => sandbox.save(String(agentId), s));
  ipcMain.handle('sandbox:newToken', async (_e, agentId: string) => {
    const id = String(agentId);
    const r = await sandbox.newToken(id);
    notifySandbox(id);
    return r;
  });
  ipcMain.handle('sandbox:unregister', async (_e, agentId: string) => {
    const id = String(agentId);
    const r = await sandbox.unregister(id);
    notifySandbox(id);
    return r;
  });
  ipcMain.handle('sandbox:resetImage', async (_e, agentId: string, image: string) => {
    const id = String(agentId);
    clearSandboxKeyPushed(id);
    return sandbox.resetImage(id, String(image ?? ''));
  });
  ipcMain.handle('sandbox:setEnabled', async (_e, agentId: string, on: boolean) => {
    const id = String(agentId);
    const r = await sandbox.setEnabled(id, Boolean(on));
    notifySandbox(id);
    return r;
  });
  ipcMain.handle('sandbox:setMountWorkspace', async (_e, agentId: string, on: boolean, readOnly = false) => {
    const id = String(agentId);
    clearSandboxKeyPushed(id);
    return sandbox.setMountWorkspace(id, Boolean(on), Boolean(readOnly));
  });

  ipcMain.handle('agents:delete', async (_e, id: string) => {
    await cancelAgentRun(id);
    if (sandboxToken(id)) {
      try {
        await sandbox.unregister(id);
      } catch {
        /* best-effort if server is unreachable */
      }
      setSandboxToken(id, '');
      setSandboxEnabled(id, false);
      setSandboxAllowedKeys(id, []);
      notifySandbox(id);
    }
    db.deleteAgent(id);
    return { ok: true };
  });

  ipcMain.handle('agents:openWorkspace', async (_e, id: string) => {
    const p = db.agentWorkspaceDataPath(String(id || ''));
    const err = await shell.openPath(p);
    return { ok: !err, error: err || undefined };
  });

  ipcMain.handle('agents:openTraces', async (_e, id: string) => {
    const p = path.join(db.agentWorkspaceDataPath(String(id || '')), 'trace');
    fs.mkdirSync(p, { recursive: true });
    const err = await shell.openPath(p);
    return { ok: !err, error: err || undefined };
  });

  ipcMain.handle('messages:list', (_e, agentId: string) => db.listMessages(agentId));
  ipcMain.handle('messages:clear', async (_e, agentId: string) => {
    await cancelAgentRun(agentId);
    db.clearAgentMessages(agentId);
    dropAgentHandle(agentId);
    return { ok: true };
  });
  ipcMain.handle('usage:byAgent', () => db.listAgentUsage());

  ipcMain.handle(
    'chat:send',
    async (
      _e,
      agentId: string,
      text: string,
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>,
      opts?: { ownerOfRunnerId?: string }
    ) => {
      const modelOverride = opts?.ownerOfRunnerId ? workflows.ownerSettingsForRunner(opts.ownerOfRunnerId) : undefined;
      return runAgentTurn({
        agentId,
        userText: text,
        win: mainWindow,
        source: 'user',
        attachments: attachments ?? [],
        ...(modelOverride ? { extras: { modelOverride, meta: { role: 'owner' } } } : {}),
      });
    }
  );

  ipcMain.handle('chat:stop', async (_e, agentId: string) => {
    return cancelAgentRun(agentId);
  });

  ipcMain.handle('interbot:send', (_e, fromAgentId: string, toAgentId: string, text: string) =>
    sendInterbot(fromAgentId, toAgentId, text)
  );

  ipcMain.handle('settings:get', () => {
    const meta = secrets.readMeta();
    return {
      hasApiKey: secrets.hasApiKey(),
      selectedModel: meta.selectedModel ?? 'composer-2.5',
      accountName: meta.accountName ?? 'Local user',
      userDataPath: app.getPath('userData'),
      memoryPath: db.ensureMemoryDir(),
      skillsPath: db.ensureSkillsDir(),
      workflowRunsPath: workflowRunsDir(),
      version: app.getVersion(),
      platform: process.platform,
      missedGraceMinutes: db.getMissedGraceMinutes(),
    };
  });
  ipcMain.handle('updates:check', () => fetchLatestRelease(app.getVersion()));
  ipcMain.handle('settings:setMissedGraceMinutes', (_e, min: number) => db.setMissedGraceMinutes(min));

  ipcMain.handle('settings:setApiKey', (_e, apiKey: string) => secrets.saveApiKey(apiKey.trim()));
  ipcMain.handle('settings:clearApiKey', () => {
    secrets.clearApiKey();
    return { ok: true };
  });
  ipcMain.handle('secrets:env-list', () => secrets.listEnvPublic());
  ipcMain.handle('secrets:env-set', (_e, name: string, value: string) => secrets.setEnvValue(name, value));
  ipcMain.handle('secrets:env-delete', (_e, name: string) => secrets.deleteEnvValue(name));
  ipcMain.handle('secrets:reveal', (_e, name: string) => secrets.revealSecret(String(name || '')));
  ipcMain.handle('secrets:byok-list', () => secrets.listByokPublic());
  ipcMain.handle(
    'secrets:byok-upsert',
    (_e, input: { id?: string; name: string; baseUrl: string; apiKey?: string; models?: string }) =>
      secrets.upsertByokProvider(input)
  );
  ipcMain.handle('secrets:byok-delete', (_e, id: string) => secrets.deleteByokProvider(String(id || '')));
  ipcMain.handle('secrets:byok-reveal', (_e, id: string) => secrets.revealByokKey(String(id || '')));
  ipcMain.handle('settings:setModel', (_e, model: string) => {
    secrets.writeMeta({ selectedModel: model });
    for (const a of db.listAgents()) {
      db.updateAgent(a.id, { model });
    }
    return secrets.readMeta();
  });
  ipcMain.handle('settings:setAccountName', (_e, name: string) => {
    secrets.writeMeta({ accountName: name });
    return secrets.readMeta();
  });
  ipcMain.handle('settings:getSystemPrompt', () => readSystemPrompt());
  ipcMain.handle('settings:setSystemPrompt', (_e, text: string) => writeSystemPrompt(String(text ?? '')));
  ipcMain.handle('settings:getSystemMemory', () => readSystemMemory());
  ipcMain.handle('settings:setSystemMemory', (_e, text: string) => writeSystemMemory(String(text ?? '')));
  ipcMain.handle('settings:getGlobalMcp', () => readGlobalMcpJson());
  ipcMain.handle('settings:registerGlobalMcp', (_e, raw: string) => registerGlobalMcp(String(raw ?? '')));
  ipcMain.handle('controlPlane:status', () => ({
    baseUrl: getBaseUrl(),
    mcpUrl: `${getBaseUrl()}/mcp`,
    hasToken: secrets.hasControlPlaneToken(),
  }));
  ipcMain.handle('controlPlane:rotateToken', () => ({
    ok: true as const,
    token: secrets.rotateControlPlaneToken(),
    mcpUrl: `${getBaseUrl()}/mcp`,
  }));
  ipcMain.handle('controlPlane:revealToken', () => ({
    token: secrets.getControlPlaneToken(),
  }));
  ipcMain.handle('controlPlane:revokeToken', () => secrets.revokeControlPlaneToken());
  ipcMain.handle(
    'browser:open',
    (_e, opts: { agentId: string; url?: string; bounds: BrowserBounds }) => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      return openAgentBrowser(mainWindow, opts);
    }
  );
  ipcMain.handle('browser:hide', () => hideAgentBrowser(mainWindow));
  ipcMain.handle('browser:setBounds', (_e, bounds: BrowserBounds) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    setAgentBrowserBounds(mainWindow, bounds);
  });
  ipcMain.handle(
    'browser:navigate',
    (_e, opts: { agentId: string; url: string; bounds?: BrowserBounds }) => {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window' };
      return navigateAgentBrowser(mainWindow, opts);
    }
  );
  ipcMain.handle('browser:nav', (_e, action: 'back' | 'forward' | 'reload' | 'stop' | 'openExternal') =>
    navAgentBrowser(action)
  );
  ipcMain.handle('browser:getUrl', (_e, agentId: string) => getAgentBrowserUrl(String(agentId || '')));

  ipcMain.handle('models:list', async () => listModels());

  ipcMain.handle('routines:list', () => db.listRoutines());
  ipcMain.handle('routines:next', (_e, agentId: string) => nextRunForAgent(String(agentId || '')));
  ipcMain.handle(
    'routines:create',
    (
      _e,
      input: { agentId: string; name: string; cron: string; prompt: string; forceTodos?: number; workflowId?: string | null }
    ) => {
      return db.createRoutine({ id: uuid(), ...input });
    }
  );
  ipcMain.handle(
    'routines:update',
    (
      _e,
      id: string,
      patch: Partial<{ name: string; cron: string; prompt: string; enabled: number; forceTodos: number; workflowId: string | null }>
    ) => db.updateRoutine(id, patch)
  );
  ipcMain.handle('routines:delete', (_e, id: string) => {
    db.deleteRoutine(id);
    return { ok: true };
  });
  ipcMain.handle('routines:runNow', async (_e, id: string) => {
    const r = db.listRoutines().find((x) => x.id === id);
    if (!r) throw new Error('Routine not found');
    db.updateRoutine(id, { lastRunAt: Date.now() });
    if (r.workflowId) return workflows.startFromRoutine(r);
    return trackRoutineRun(
      r.id,
      () =>
        runAgentTurn({
          agentId: r.agentId,
          userText: db.formatRoutineUserText(r),
          win: mainWindow,
          source: 'routine',
        }),
      db.touchLoopRoutine
    );
  });

  ipcMain.handle('workflows:list', (_e, ownerAgentId?: string) => workflows.listWorkflowsView(ownerAgentId || undefined));
  ipcMain.handle(
    'workflows:save',
    (_e, input: { id?: string; ownerAgentId: string; definition: unknown; settings?: unknown }) =>
      workflows.saveWorkflowFromUi(input)
  );
  ipcMain.handle('workflows:delete', (_e, id: string) => workflows.deleteWorkflowFromUi(id));
  ipcMain.handle('workflows:runs', (_e, filter: { workflowId?: string; agentId?: string; limit?: number }) =>
    workflows.listRunsView(filter || {})
  );
  ipcMain.handle('workflows:getRun', (_e, id: string) => workflows.getRunView(id));
  ipcMain.handle('workflows:action', (_e, runId: string, action: 'retry' | 'skip' | 'abort') =>
    workflows.humanAction(runId, action)
  );
  ipcMain.handle('workflows:start', (_e, input: { workflowId: string; runnerAgentId: string; input?: string }) =>
    workflows.startRun(input)
  );

  ipcMain.handle('chat:copyImage', (_e, dataBase64: string) => {
    const buf = Buffer.from(String(dataBase64 || ''), 'base64');
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return { ok: false, error: 'Not an image' };
    clipboard.writeImage(img);
    return { ok: true };
  });
  ipcMain.handle(
    'chat:saveImage',
    async (e, payload: { dataBase64: string; name?: string }) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      const rawName = String(payload?.name || 'image.png').replace(/[<>:"/\\|?*]+/g, '_');
      const ext = path.extname(rawName).replace('.', '') || 'png';
      const saveOpts: Electron.SaveDialogOptions = {
        defaultPath: rawName,
        filters: [
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
          { name: 'All files', extensions: ['*'] },
        ],
      };
      const { canceled, filePath } = win
        ? await dialog.showSaveDialog(win, saveOpts)
        : await dialog.showSaveDialog(saveOpts);
      if (canceled || !filePath) return { ok: false };
      const outExt = path.extname(filePath) || `.${ext}`;
      const dest = path.extname(filePath) ? filePath : `${filePath}${outExt}`;
      fs.writeFileSync(dest, Buffer.from(String(payload?.dataBase64 || ''), 'base64'));
      return { ok: true };
    }
  );

  ipcMain.handle('app:openPath', async (_e, p: string) => {
    const raw = String(p || '').trim();
    if (!raw) return '';
    const root = realpathOrResolve(app.getPath('userData'));
    const cand = realpathOrResolve(raw);
    if (!isPathInside(root, cand)) return '';
    return shell.openPath(cand);
  });
  ipcMain.handle('app:readArchitecture', () => readArchitecture());  ipcMain.handle('app:openExternal', (_e, url: string) => {
    openInDefaultBrowser(String(url || ''));
    return { ok: true };
  });
}

app.whenReady().then(async () => {
  // Keep Edit accelerators (Ctrl+V/C/X) without a visible app menu bar on Windows.
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  // Hide the menu bar visually on Windows while keeping shortcuts.
  if (process.platform === 'win32') {
    // re-applied after window create via setMenuBarVisibility
  }
  try {
    await db.initDb();
    migrateTregFromMcpJson();
    // Seed a default agent if empty
    if (db.listAgents().length === 0) {
      db.createAgent({ id: uuid(), name: 'Assistant' });
    }
  } catch (e) {
    crashLog('startup', e);
    dialog.showErrorBox(
      `${APP_DISPLAY_NAME} could not start`,
      `The local database could not be opened.\n\n${e instanceof Error ? e.message : String(e)}\n\nDetails are in crash.log in ${app.getPath('userData')}.`
    );
    app.exit(1);
    return;
  }
  for (const [name, step] of [
    ['cleanupLegacyControlPlaneFiles', cleanupLegacyControlPlaneFiles],
    ['ensureWindowsToastIdentity', ensureWindowsToastIdentity],
  ] as const) {
    try {
      step();
    } catch (e) {
      crashLog(`startup ${name}`, e);
    }
  }
  handleChatImages();
  registerIpc();
  db.setUnreadStateListener(() => refreshTaskbarBadge());
  createWindow();
  const storedPort = Number(db.getSetting('api_port'));
  const startPort = Number.isInteger(storedPort) && storedPort >= 1024 && storedPort <= 65535 ? storedPort : 8787;
  configureControlPlane({ getWindow: () => mainWindow, port: startPort });
  workflows.configureWorkflows({ getBaseUrl, getWindow: () => mainWindow });
  setZohoMailMcp(zohoMailMcp);
  configureHostMcp({ getBaseUrl, isAgentBusy, sendInterbot, onAgentUpdated: dropAgentHandle });
  configureMcpControlPlane({ getBaseUrl, isAgentBusy, onAgentUpdated: dropAgentHandle });
  try {
    await startHttpApi();
  } catch (e) {
    console.error('[TecAdRiseBot] Control plane failed', e);
  }
  startScheduler(() => mainWindow);
  startSandboxHealthMonitor();

  app.on('render-process-gone', (_e, _wc, details) => {
    crashLog('render-process-gone', details);
    if (quitting) return;
    restartingWindow = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.destroy();
      } catch {
        /* ignore */
      }
    }
    mainWindow = null;
    setTimeout(() => {
      restartingWindow = false;
      if (!quitting && BrowserWindow.getAllWindows().length === 0) createWindow();
    }, 300);
  });
  app.on('child-process-gone', (_e, details) => {
    crashLog('child-process-gone', details);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (restartingWindow) return;
  stopScheduler();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  try {
    stopPlaywrightExtensionServer();
  } catch {
    /* ignore */
  }
  try {
    destroyAgentBrowser();
  } catch {
    /* ignore */
  }
  if (sandboxHealthTimer) {
    clearInterval(sandboxHealthTimer);
    sandboxHealthTimer = null;
  }
  try {
    db.flushPersist();
  } catch {
    /* ignore */
  }
  try {
    void stopHttpApi();
  } catch {
    /* ignore */
  }
});
