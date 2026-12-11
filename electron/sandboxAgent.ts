// Per-agent sandbox registration against the global Sandbox MCP connector.
// Admin calls (images, register, new token, unregister, reset) use the admin key from Settings → Connectors.
// Agent calls (settings, stop) use the agent's own token. Tokens stay in the main process and are never returned.
import { callSandboxTool, checkSandboxUrl, isLoopback } from './sandboxMcp.ts';
import { buildKeysEnv, KEYS_ENV_PATH } from './sandboxKeys.ts';

export type SandboxSettings = {
  image: string;
  vcpu: number;
  ram_mb: number;
  network: boolean;
  idle_minutes: number;
  mountWorkspace?: boolean;
  mountWorkspaceReadOnly?: boolean;
};
export type SandboxEditable = Omit<SandboxSettings, 'image' | 'mountWorkspace' | 'mountWorkspaceReadOnly'>;

export function isLocalSandboxUrl(rawUrl: string): boolean {
  const checked = checkSandboxUrl(rawUrl);
  return checked.ok && isLoopback(checked.url.hostname);
}

/** Convert a Windows drive-letter path (C:\Users\...) to a WSL mount path (/mnt/c/Users/...). */
export function windowsPathToWsl(winPath: string): string | null {
  const s = String(winPath || '').trim();
  const m = s.match(/^([a-zA-Z]):[\\/](.*)$/);
  if (!m) return null;
  const drive = m[1].toLowerCase();
  const rest = m[2].replace(/\\/g, '/').replace(/^\/+/, '');
  return `/mnt/${drive}/${rest}`;
}

export type SandboxDeps = {
  server: () => { url: string; certPem: string } | null;
  adminKey: () => string;
  getToken: (agentId: string) => string;
  setToken: (agentId: string, token: string) => void;
  getEnabled: (agentId: string) => boolean;
  setEnabled: (agentId: string, on: boolean) => void;
  secretNames: () => string[];
  secretValues: () => Record<string, string>;
  getAllowed: (agentId: string) => string[];
  setAllowed: (agentId: string, names: string[]) => void;
  workspacePath?: (agentId: string) => string;
  call: typeof callSandboxTool;
};

export type SandboxState = {
  ready: boolean;
  hasAdminKey?: boolean;
  registered?: boolean;
  tokenRejected?: boolean;
  enabled?: boolean;
  running?: boolean;
  canMountWorkspace?: boolean;
  mountWorkspace?: boolean;
  mountWorkspaceReadOnly?: boolean;
  settings?: SandboxSettings;
  error?: string;
};

export type SandboxResult = {
  ok: boolean;
  error?: string;
  alreadyRegistered?: boolean;
  restartNeeded?: boolean;
  images?: string[];
  defaultImage?: string;
  limits?: Record<string, [number, number]>;
  missing?: string[];
};

export type SandboxKeys = { names: string[]; picked: Array<{ name: string; missing: boolean }> };

const NOT_READY = 'Connect Sandbox MCP in Settings → Connectors first (address, fingerprint, Test connection).';
const NO_ADMIN = 'Save the sandbox-mcp admin key in Settings → Connectors → Sandbox MCP first.';

function toSettings(d: Record<string, unknown>): SandboxSettings {
  return {
    image: String(d.image || ''),
    vcpu: Number(d.vcpu),
    ram_mb: Number(d.ram_mb),
    network: d.network === true || d.network === 'on',
    idle_minutes: Number(d.idle_minutes),
  };
}

function editable(s: SandboxEditable): SandboxEditable {
  return { vcpu: Number(s.vcpu), ram_mb: Number(s.ram_mb), network: Boolean(s.network), idle_minutes: Number(s.idle_minutes) };
}

export function sandboxAgents(deps: SandboxDeps) {
  async function admin(tool: string, args: Record<string, unknown>) {
    const server = deps.server();
    if (!server) return { ok: false as const, error: NOT_READY };
    const key = deps.adminKey();
    if (!key) return { ok: false as const, error: NO_ADMIN };
    return deps.call(server, key, tool, args);
  }

  async function asAgent(agentId: string, tool: string, args: Record<string, unknown> = {}) {
    const server = deps.server();
    if (!server) return { ok: false as const, error: NOT_READY };
    const token = deps.getToken(agentId);
    if (!token) return { ok: false as const, error: 'This agent is not registered yet.' };
    return deps.call(server, token, tool, args);
  }

  async function pushKeys(agentId: string): Promise<SandboxResult> {
    const built = buildKeysEnv(deps.getAllowed(agentId), deps.secretValues());
    const started = await asAgent(agentId, 'sandbox_start');
    if (!started.ok) return { ok: false, error: started.error };
    const w = await asAgent(agentId, 'write_file', { path: KEYS_ENV_PATH, content: built.content });
    if (!w.ok) return { ok: false, error: w.error };
    return { ok: true, missing: built.missing };
  }

  return {
    pushKeys,

    keys(agentId: string): SandboxKeys {
      const names = deps.secretNames();
      const have = new Set(names);
      return {
        names,
        picked: deps.getAllowed(agentId).map((name) => ({ name, missing: !have.has(name) })),
      };
    },

    /** Saves the picked names; when the sandbox is on, rewrites keys.env in the VM right away. */
    async saveKeys(agentId: string, names: string[]): Promise<SandboxResult> {
      const picks = [...new Set(names.map(String).filter(Boolean))];
      const built = buildKeysEnv(picks, deps.secretValues());
      deps.setAllowed(agentId, picks);
      if (!deps.getToken(agentId) || !deps.getEnabled(agentId)) return { ok: true, missing: built.missing };
      return pushKeys(agentId);
    },

    async images(): Promise<SandboxResult> {
      const r = await admin('sandbox_images', {});
      if (!r.ok) return { ok: false, error: r.error };
      const d = r.data as Record<string, unknown>;
      return {
        ok: true,
        images: Array.isArray(d.images) ? d.images.map(String) : [],
        defaultImage: String(d.default || ''),
        limits: (d.limits as Record<string, [number, number]>) || {},
      };
    },

    async state(agentId: string): Promise<SandboxState> {
      const srv = deps.server();
      if (!srv) return { ready: false, error: NOT_READY };
      const canMountWorkspace = isLocalSandboxUrl(srv.url) && Boolean(deps.workspacePath && windowsPathToWsl(deps.workspacePath(agentId)));
      const base = {
        ready: true,
        hasAdminKey: Boolean(deps.adminKey()),
        enabled: deps.getEnabled(agentId),
        canMountWorkspace,
      };
      if (!deps.getToken(agentId)) return { ...base, registered: false, mountWorkspace: false, mountWorkspaceReadOnly: false };
      const cfg = await asAgent(agentId, 'sandbox_config');
      if (!cfg.ok) {
        if ('status' in cfg && cfg.status === 401) return { ...base, registered: false, tokenRejected: true };
        return { ...base, registered: true, error: cfg.error };
      }
      const cfgData = cfg.data as Record<string, unknown>;
      const st = await asAgent(agentId, 'sandbox_status');
      return {
        ...base,
        registered: true,
        mountWorkspace: Boolean(cfgData.custom_workspace),
        mountWorkspaceReadOnly: Boolean(cfgData.workspace_ro),
        settings: toSettings(cfgData),
        running: st.ok ? Boolean((st.data as Record<string, unknown>).running) : undefined,
      };
    },

    async register(agentId: string, s: SandboxSettings): Promise<SandboxResult> {
      if (deps.getToken(agentId)) return { ok: false, error: 'Already registered. Unregister first to start over.' };
      const args: Record<string, unknown> = { agent: agentId, image: String(s.image || ''), ...editable(s) };
      if (s.mountWorkspace) {
        const srv = deps.server();
        if (!srv || !isLocalSandboxUrl(srv.url)) {
          return { ok: false, error: 'Mount local workspace is only supported when Sandbox MCP runs locally (WSL on this PC).' };
        }
        const wsl = deps.workspacePath ? windowsPathToWsl(deps.workspacePath(agentId)) : null;
        if (!wsl) return { ok: false, error: 'Could not map this agent workspace path to WSL.' };
        args.workspace = wsl;
        args.workspace_ro = Boolean(s.mountWorkspaceReadOnly);
      }
      const r = await admin('sandbox_register', args);
      if (!r.ok) return { ok: false, error: r.error, alreadyRegistered: /already registered/i.test(r.error) };
      const token = String((r.data as Record<string, unknown>).token || '');
      if (!token) return { ok: false, error: 'sandbox-mcp returned no token.' };
      deps.setToken(agentId, token);
      deps.setEnabled(agentId, true);
      if (!deps.getAllowed(agentId).length) return { ok: true };
      const k = await pushKeys(agentId);
      if (!k.ok) return { ok: true, error: `Registered, but the keys were not written to the VM: ${k.error}. Press Save keys to retry.` };
      return { ok: true, missing: k.missing };
    },

    async setMountWorkspace(agentId: string, on: boolean, readOnly = false): Promise<SandboxResult> {
      if (!deps.getToken(agentId)) return { ok: false, error: 'Register this agent first.' };
      let workspace = '';
      if (on) {
        const srv = deps.server();
        if (!srv || !isLocalSandboxUrl(srv.url)) {
          return { ok: false, error: 'Mount local workspace is only supported when Sandbox MCP runs locally (WSL on this PC).' };
        }
        const wsl = deps.workspacePath ? windowsPathToWsl(deps.workspacePath(agentId)) : null;
        if (!wsl) return { ok: false, error: 'Could not map this agent workspace path to WSL.' };
        workspace = wsl;
      }
      const r = await admin('sandbox_set_workspace', { agent: agentId, workspace, read_only: on ? Boolean(readOnly) : false });
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true };
    },

    async save(agentId: string, s: SandboxEditable): Promise<SandboxResult> {
      const r = await asAgent(agentId, 'sandbox_config', editable(s));
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, restartNeeded: Boolean((r.data as Record<string, unknown>).restart_needed) };
    },

    async newToken(agentId: string): Promise<SandboxResult> {
      const r = await admin('sandbox_new_token', { agent: agentId });
      if (!r.ok) return { ok: false, error: r.error };
      const token = String((r.data as Record<string, unknown>).token || '');
      if (!token) return { ok: false, error: 'sandbox-mcp returned no token.' };
      deps.setToken(agentId, token);
      return { ok: true };
    },

    async unregister(agentId: string): Promise<SandboxResult> {
      const r = await admin('sandbox_unregister', { agent: agentId });
      if (!r.ok && !/not registered/i.test(r.error)) return { ok: false, error: r.error };
      deps.setToken(agentId, '');
      deps.setEnabled(agentId, false);
      return { ok: true };
    },

    async resetImage(agentId: string, image: string): Promise<SandboxResult> {
      const r = await admin('sandbox_reset_image', { agent: agentId, image: String(image || '') });
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    },

    async setEnabled(agentId: string, on: boolean): Promise<SandboxResult> {
      if (on) {
        if (!deps.getToken(agentId)) return { ok: false, error: 'Register this agent first.' };
        deps.setEnabled(agentId, true);
        return { ok: true };
      }
      deps.setEnabled(agentId, false);
      if (!deps.getToken(agentId)) return { ok: true };
      const r = await asAgent(agentId, 'sandbox_stop');
      return r.ok ? { ok: true } : { ok: true, error: `Turned off, but stopping the VM failed: ${r.error}` };
    },
  };
}
