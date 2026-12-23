import { contextBridge, ipcRenderer } from 'electron';
import type { Workflow, WorkflowRun } from '../src/lib/workflow/types';
import type { SandboxEditable, SandboxKeys, SandboxResult, SandboxSettings, SandboxState } from './sandboxAgent';

export type Agent = {
  id: string;
  name: string;
  color: string;
  model: string;
  cursorAgentId: string | null;
  lastSnippet: string | null;
  instructions: string | null;
  config: Record<string, unknown> | null;
  createdAt: number;
  updatedAt: number;
};

export type ChatMessage = {
  id: string;
  agentId: string;
  role: 'user' | 'assistant' | 'system' | 'interbot';
  content: string;
  meta: string | null;
  createdAt: number;
};

export type Routine = {
  id: string;
  agentId: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: number;
  forceTodos: number;
  workflowId: string | null;
  lastRunAt: number | null;
  createdAt: number;
};

type RoutineInput = {
  agentId: string;
  name: string;
  cron: string;
  prompt: string;
  forceTodos?: number;
  workflowId?: string | null;
};

type RoutinePatch = Partial<{
  name: string;
  cron: string;
  prompt: string;
  enabled: number;
  forceTodos: number;
  workflowId: string | null;
}>;

type WorkflowRunView = Omit<WorkflowRun, 'token'> & {
  runnerName: string;
  runnerModel: string;
  ownerName: string;
  inFlight: string | null;
};

const api = {
  agents: {
    list: (): Promise<Agent[]> => ipcRenderer.invoke('agents:list'),
    busy: (): Promise<string[]> => ipcRenderer.invoke('agents:busy'),
    create: (name: string, model?: string): Promise<Agent> =>
      ipcRenderer.invoke('agents:create', name, model),
    update: (
      id: string,
      patch: {
        name?: string;
        model?: string;
        color?: string;
        instructions?: string | null;
        config?: Record<string, unknown> | null;
      }
    ) => ipcRenderer.invoke('agents:update', id, patch),
    delete: (id: string) => ipcRenderer.invoke('agents:delete', id),
    reorder: (ids: string[]) => ipcRenderer.invoke('agents:reorder', ids) as Promise<Agent[]>,
    markRead: (id: string) => ipcRenderer.invoke('agents:markRead', id) as Promise<{ ok: true }>,
    setSelected: (id: string | null) =>
      ipcRenderer.invoke('agents:setSelected', id) as Promise<{ ok: true }>,
    registerMcp: (id: string) =>
      ipcRenderer.invoke('agents:registerMcp', id) as Promise<{ ok: boolean; error?: string; note?: string }>,
    openWorkspace: (id: string) =>
      ipcRenderer.invoke('agents:openWorkspace', id) as Promise<{ ok: boolean; error?: string }>,
    openTraces: (id: string) =>
      ipcRenderer.invoke('agents:openTraces', id) as Promise<{ ok: boolean; error?: string }>,
  },
  messages: {
    list: (agentId: string): Promise<ChatMessage[]> =>
      ipcRenderer.invoke('messages:list', agentId),
    clear: (agentId: string) => ipcRenderer.invoke('messages:clear', agentId) as Promise<{ ok: true }>,
  },
  usage: {
    byAgent: (): Promise<
      Array<{
        agentId: string;
        name: string;
        color: string;
        replies: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        totalTokens: number;
      }>
    > => ipcRenderer.invoke('usage:byAgent'),
  },
  chat: {
    send: (
      agentId: string,
      text: string,
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>,
      opts?: { ownerOfRunnerId?: string }
    ) => ipcRenderer.invoke('chat:send', agentId, text, attachments ?? [], opts),
    stop: (agentId: string) => ipcRenderer.invoke('chat:stop', agentId),
    copyImage: (dataBase64: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('chat:copyImage', dataBase64),
    saveImage: (payload: { dataBase64: string; name?: string }): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('chat:saveImage', payload),
  },
  interbot: {
    send: (fromAgentId: string, toAgentId: string, text: string) =>
      ipcRenderer.invoke('interbot:send', fromAgentId, toAgentId, text),
  },
  browser: {
    open: (opts: { agentId: string; url?: string; bounds: { x: number; y: number; width: number; height: number } }) =>
      ipcRenderer.invoke('browser:open', opts) as Promise<{
        visible: boolean;
        agentId: string | null;
        url: string;
        title: string;
        canGoBack: boolean;
        canGoForward: boolean;
        loading: boolean;
        history?: string[];
        error?: string;
      }>,
    hide: () => ipcRenderer.invoke('browser:hide'),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('browser:setBounds', bounds),
    navigate: (opts: { agentId: string; url: string; bounds?: { x: number; y: number; width: number; height: number } }) =>
      ipcRenderer.invoke('browser:navigate', opts) as Promise<{
        ok: boolean;
        error?: string;
        state: {
          visible: boolean;
          agentId: string | null;
          url: string;
          title: string;
          canGoBack: boolean;
          canGoForward: boolean;
          loading: boolean;
          history?: string[];
          error?: string;
        };
      }>,
    nav: (action: 'back' | 'forward' | 'reload' | 'stop' | 'openExternal') =>
      ipcRenderer.invoke('browser:nav', action),
    getUrl: (agentId: string): Promise<string> => ipcRenderer.invoke('browser:getUrl', agentId),
    onState: (
      cb: (state: {
        visible: boolean;
        agentId: string | null;
        url: string;
        title: string;
        canGoBack: boolean;
        canGoForward: boolean;
        loading: boolean;
        history?: string[];
        error?: string;
      }) => void
    ) => {
      const handler = (_e: Electron.IpcRendererEvent, state: Parameters<typeof cb>[0]) => cb(state);
      ipcRenderer.on('browser:state', handler);
      return () => ipcRenderer.removeListener('browser:state', handler);
    },
  },
  controlPlane: {
    info: (): Promise<{ port: number; baseUrl: string }> =>
      ipcRenderer.invoke('controlPlane:info'),
    status: (): Promise<{ baseUrl: string; mcpUrl: string; hasToken: boolean }> =>
      ipcRenderer.invoke('controlPlane:status'),
    rotateToken: (): Promise<{ ok: true; token: string; mcpUrl: string }> =>
      ipcRenderer.invoke('controlPlane:rotateToken'),
    revealToken: (): Promise<{ token: string }> =>
      ipcRenderer.invoke('controlPlane:revealToken'),
    revokeToken: (): Promise<{ ok: true }> =>
      ipcRenderer.invoke('controlPlane:revokeToken'),
  },
  sidebar: {
    get: (): Promise<string> => ipcRenderer.invoke('sidebar:get'),
    save: (json: string): Promise<string> => ipcRenderer.invoke('sidebar:save', json),
  },
  connectors: {
    list: (): Promise<
      Array<{
        id: string;
        name: string;
        connected: boolean;
        dc?: string;
        hasClientId?: boolean;
        hasClientSecret?: boolean;
        clientIdMask?: string;
        clientSecretMask?: string;
        hasToken?: boolean;
        org?: string;
        url?: string;
        hasUrl?: boolean;
        hasFingerprint?: boolean;
        hasAdminKey?: boolean;
        executablePath?: string;
        sessionName?: string;
      }>
    > => ipcRenderer.invoke('connectors:list'),
    connect: (id: string, opts?: Record<string, string>): Promise<{ ok: boolean; error?: string; message?: string }> =>
      ipcRenderer.invoke('connectors:connect', id, opts),
    disconnect: (id: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('connectors:disconnect', id),
    reveal: (id: string, field: string): Promise<string> => ipcRenderer.invoke('connectors:reveal', id, field),
    saveField: (id: string, field: string, value: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('connectors:saveField', id, field, value),
    clearField: (id: string, field: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke('connectors:clearField', id, field),
  },
  sandbox: {
    isActive: (agentId: string): Promise<boolean> => ipcRenderer.invoke('sandbox:isActive', agentId),
    health: (recheck = false): Promise<{ reachable: boolean; error?: string; checkedAt: number }> =>
      ipcRenderer.invoke('sandbox:health', recheck),
    state: (agentId: string): Promise<SandboxState> => ipcRenderer.invoke('sandbox:state', agentId),
    images: (): Promise<SandboxResult> => ipcRenderer.invoke('sandbox:images'),
    keys: (agentId: string): Promise<SandboxKeys> => ipcRenderer.invoke('sandbox:keys', agentId),
    saveKeys: (agentId: string, names: string[]): Promise<SandboxResult> =>
      ipcRenderer.invoke('sandbox:saveKeys', agentId, names),
    register: (agentId: string, s: SandboxSettings): Promise<SandboxResult> =>
      ipcRenderer.invoke('sandbox:register', agentId, s),
    save: (agentId: string, s: SandboxEditable): Promise<SandboxResult> => ipcRenderer.invoke('sandbox:save', agentId, s),
    newToken: (agentId: string): Promise<SandboxResult> => ipcRenderer.invoke('sandbox:newToken', agentId),
    unregister: (agentId: string): Promise<SandboxResult> => ipcRenderer.invoke('sandbox:unregister', agentId),
    resetImage: (agentId: string, image: string): Promise<SandboxResult> =>
      ipcRenderer.invoke('sandbox:resetImage', agentId, image),
    setEnabled: (agentId: string, on: boolean): Promise<SandboxResult> =>
      ipcRenderer.invoke('sandbox:setEnabled', agentId, on),
    setMountWorkspace: (agentId: string, on: boolean, readOnly?: boolean): Promise<SandboxResult> =>
      ipcRenderer.invoke('sandbox:setMountWorkspace', agentId, on, Boolean(readOnly)),
  },
  secrets: {
    envList: (): Promise<Array<{ name: string; masked: string }>> => ipcRenderer.invoke('secrets:env-list'),
    envSet: (name: string, value: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('secrets:env-set', name, value),
    envDelete: (name: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('secrets:env-delete', name),
    reveal: (name: string): Promise<string> => ipcRenderer.invoke('secrets:reveal', name),
    byokList: (): Promise<
      Array<{ id: string; name: string; baseUrl: string; hasKey: boolean; masked: string; models: string }>
    > => ipcRenderer.invoke('secrets:byok-list'),
    byokUpsert: (input: {
      id?: string;
      name: string;
      baseUrl: string;
      apiKey?: string;
      models?: string;
    }): Promise<{ ok: boolean; error?: string; id?: string }> => ipcRenderer.invoke('secrets:byok-upsert', input),
    byokDelete: (id: string): Promise<{ ok: true }> => ipcRenderer.invoke('secrets:byok-delete', id),
    byokReveal: (id: string): Promise<string> => ipcRenderer.invoke('secrets:byok-reveal', id),
  },
  updates: {
    check: (): Promise<{
      ok: boolean;
      localVersion: string;
      latest: {
        name: string;
        version: string;
        gitTag: string;
        gitCommit: string;
        gitRepo: string;
        setupUrl: string;
        sha256: string;
        releasedAt: string;
      } | null;
      error?: string;
    }> => ipcRenderer.invoke('updates:check'),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    setApiKey: (key: string) => ipcRenderer.invoke('settings:setApiKey', key),
    clearApiKey: () => ipcRenderer.invoke('settings:clearApiKey'),
    setModel: (model: string) => ipcRenderer.invoke('settings:setModel', model),
    setAccountName: (name: string) => ipcRenderer.invoke('settings:setAccountName', name),
    setMissedGraceMinutes: (min: number): Promise<number> =>
      ipcRenderer.invoke('settings:setMissedGraceMinutes', min),
    getSystemPrompt: (): Promise<string> => ipcRenderer.invoke('settings:getSystemPrompt'),
    setSystemPrompt: (text: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke('settings:setSystemPrompt', text),
    getSystemMemory: (): Promise<string> => ipcRenderer.invoke('settings:getSystemMemory'),
    setSystemMemory: (text: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke('settings:setSystemMemory', text),
    getGlobalMcp: (): Promise<string> => ipcRenderer.invoke('settings:getGlobalMcp'),
    registerGlobalMcp: (json: string) =>
      ipcRenderer.invoke('settings:registerGlobalMcp', json) as Promise<{
        ok: boolean;
        error?: string;
        note?: string;
      }>,
  },
  models: {
    list: (): Promise<
      Array<{
        id: string;
        displayName: string;
        parameters?: Array<{
          id: string;
          displayName?: string;
          values: Array<{ value: string; displayName?: string }>;
        }>;
        variants?: Array<{
          displayName: string;
          description?: string;
          isDefault?: boolean;
          params: Array<{ id: string; value: string }>;
        }>;
      }>
    > => ipcRenderer.invoke('models:list'),
  },
  routines: {
    list: (): Promise<Routine[]> => ipcRenderer.invoke('routines:list'),
    next: (agentId: string): Promise<{ at: number | null; afterRunMs: number | null } | null> =>
      ipcRenderer.invoke('routines:next', agentId),
    create: (input: RoutineInput) => ipcRenderer.invoke('routines:create', input),
    update: (id: string, patch: RoutinePatch) => ipcRenderer.invoke('routines:update', id, patch),
    delete: (id: string) => ipcRenderer.invoke('routines:delete', id),
    runNow: (id: string) => ipcRenderer.invoke('routines:runNow', id),
  },
  workflows: {
    list: (ownerAgentId?: string): Promise<Workflow[]> => ipcRenderer.invoke('workflows:list', ownerAgentId),
    save: (input: { id?: string; ownerAgentId: string; definition: unknown; settings?: unknown }): Promise<Workflow> =>
      ipcRenderer.invoke('workflows:save', input),
    delete: (id: string): Promise<{ ok: true }> => ipcRenderer.invoke('workflows:delete', id),
    runs: (filter: { workflowId?: string; agentId?: string; limit?: number }): Promise<WorkflowRunView[]> =>
      ipcRenderer.invoke('workflows:runs', filter),
    getRun: (id: string): Promise<WorkflowRunView | null> => ipcRenderer.invoke('workflows:getRun', id),
    action: (runId: string, action: 'retry' | 'skip' | 'abort'): Promise<WorkflowRunView> =>
      ipcRenderer.invoke('workflows:action', runId, action),
    start: (input: { workflowId: string; runnerAgentId: string; input?: string }): Promise<WorkflowRunView> =>
      ipcRenderer.invoke('workflows:start', input),
  },
  app: {
    openPath: (p: string) => ipcRenderer.invoke('app:openPath', p),
    readArchitecture: (): Promise<string> => ipcRenderer.invoke('app:readArchitecture'),
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
  },
  taskbar: {
    getCount: (): Promise<number> => ipcRenderer.invoke('taskbar:getCount'),
    setOverlay: (dataUrl: string | null, count: number) =>
      ipcRenderer.invoke('taskbar:setOverlay', dataUrl, count) as Promise<{ ok: true }>,
  },
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const allowed = [
      'chat:message',
      'chat:stream-start',
      'chat:stream-status',
      'chat:stream-delta',
      'chat:stream-done',
      'chat:stream-error',
      'chat:todos',
      'routines:fired',
      'workflow:run',
      'workflow:list-changed',
      'ui:show-connector',
      'sandbox:changed',
      'sandbox:health',
      'taskbar:badge',
      'browser:escape',
    ];
    if (!allowed.includes(channel)) return () => undefined;
    const wrapped = (_: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
};

contextBridge.exposeInMainWorld('tecapi', api);

export type TecApi = typeof api;
