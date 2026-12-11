import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalSandboxUrl, sandboxAgents, windowsPathToWsl, type SandboxDeps } from '../../electron/sandboxAgent.ts';

type Call = { token: string; tool: string; args: Record<string, unknown> };

function setup(over: Partial<SandboxDeps> = {}, replies: Record<string, any> = {}) {
  const tokens: Record<string, string> = {};
  const enabled: Record<string, boolean> = {};
  const calls: Call[] = [];
  const deps: SandboxDeps = {
    server: () => ({ url: 'https://127.0.0.1:8765/mcp', certPem: 'PEM' }),
    adminKey: () => 'ADMIN',
    getToken: (id) => tokens[id] || '',
    setToken: (id, t) => {
      if (t) tokens[id] = t;
      else delete tokens[id];
    },
    getEnabled: (id) => Boolean(enabled[id]),
    setEnabled: (id, v) => {
      enabled[id] = v;
    },
    secretNames: () => [],
    secretValues: () => ({}),
    getAllowed: () => [],
    setAllowed: () => {},
    call: async (_server, token, tool, args = {}) => {
      calls.push({ token, tool, args });
      const r = replies[tool];
      if (typeof r === 'function') return r(token, args);
      return r ?? { ok: true, data: { ok: true } };
    },
    ...over,
  };
  return { api: sandboxAgents(deps), tokens, enabled, calls };
}

const CFG = { ok: true, data: { ok: true, vcpu: 2, ram_mb: 768, network: 'off', idle_minutes: 15, image: 'alpine', changed: [] } };

describe('sandbox agent state', () => {
  it('is not ready without a tested connector', async () => {
    const { api } = setup({ server: () => null });
    const s = await api.state('a1');
    assert.equal(s.ready, false);
    assert.match(String(s.error), /Connectors/);
  });

  it('is not registered without a token and makes no call', async () => {
    const { api, calls } = setup();
    const s = await api.state('a1');
    assert.equal(s.ready, true);
    assert.equal(s.registered, false);
    assert.equal(s.hasAdminKey, true);
    assert.equal(calls.length, 0);
  });

  it('reads settings with the agent token when registered', async () => {
    const { api, tokens, calls } = setup({}, { sandbox_config: CFG, sandbox_status: { ok: true, data: { running: true } } });
    tokens.a1 = 'T1';
    const s = await api.state('a1');
    assert.equal(s.registered, true);
    assert.deepEqual(s.settings, { image: 'alpine', vcpu: 2, ram_mb: 768, network: false, idle_minutes: 15 });
    assert.equal(s.running, true);
    assert.ok(calls.every((c) => c.token === 'T1'));
  });

  it('flags a token the server no longer accepts', async () => {
    const { api, tokens } = setup({}, { sandbox_config: { ok: false, status: 401, error: '401' } });
    tokens.a1 = 'T1';
    const s = await api.state('a1');
    assert.equal(s.registered, false);
    assert.equal(s.tokenRejected, true);
  });
});

describe('sandbox register', () => {
  const settings = { image: 'alpine', vcpu: 1, ram_mb: 512, network: true, idle_minutes: 30 };

  it('sends everything in one admin call, saves the token and never returns it', async () => {
    const { api, tokens, enabled, calls } = setup({}, { sandbox_register: { ok: true, data: { ok: true, token: 'NEW' } } });
    const r = await api.register('a1', settings);
    assert.equal(r.ok, true);
    assert.equal(JSON.stringify(r).includes('NEW'), false);
    assert.equal(tokens.a1, 'NEW');
    assert.equal(enabled.a1, true);
    assert.deepEqual(calls[0], { token: 'ADMIN', tool: 'sandbox_register', args: { agent: 'a1', ...settings } });
  });

  it('needs the admin key', async () => {
    const { api, calls } = setup({ adminKey: () => '' });
    const r = await api.register('a1', settings);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /admin key/i);
    assert.equal(calls.length, 0);
  });

  it('does not register twice from the app', async () => {
    const { api, tokens, calls } = setup();
    tokens.a1 = 'T1';
    const r = await api.register('a1', settings);
    assert.equal(r.ok, false);
    assert.equal(calls.length, 0);
    assert.equal(tokens.a1, 'T1');
  });

  it('reports already registered on the server so the UI can offer a new token', async () => {
    const { api, tokens } = setup({}, { sandbox_register: { ok: false, error: 'already registered: use sandbox_new_token' } });
    const r = await api.register('a1', settings);
    assert.equal(r.ok, false);
    assert.equal(r.alreadyRegistered, true);
    assert.equal(tokens.a1, undefined);
  });
});

describe('sandbox save, token, unregister, reset, toggle', () => {
  it('save sends only settings through sandbox_config with the agent token', async () => {
    const { api, tokens, calls } = setup({}, { sandbox_config: { ok: true, data: { ...CFG.data, restart_needed: true } } });
    tokens.a1 = 'T1';
    const r = await api.save('a1', { vcpu: 3, ram_mb: 1024, network: false, idle_minutes: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.restartNeeded, true);
    assert.deepEqual(calls[0], { token: 'T1', tool: 'sandbox_config', args: { vcpu: 3, ram_mb: 1024, network: false, idle_minutes: 0 } });
    assert.equal(tokens.a1, 'T1');
  });

  it('new token replaces the saved token', async () => {
    const { api, tokens, calls } = setup({}, { sandbox_new_token: { ok: true, data: { ok: true, token: 'T2' } } });
    tokens.a1 = 'T1';
    const r = await api.newToken('a1');
    assert.equal(r.ok, true);
    assert.equal(JSON.stringify(r).includes('T2'), false);
    assert.equal(tokens.a1, 'T2');
    assert.deepEqual(calls[0], { token: 'ADMIN', tool: 'sandbox_new_token', args: { agent: 'a1' } });
  });

  it('unregister deletes the token and turns the sandbox off', async () => {
    const { api, tokens, enabled } = setup({}, { sandbox_unregister: { ok: true, data: { ok: true, disk_deleted: true } } });
    tokens.a1 = 'T1';
    enabled.a1 = true;
    const r = await api.unregister('a1');
    assert.equal(r.ok, true);
    assert.equal(tokens.a1, undefined);
    assert.equal(enabled.a1, false);
  });

  it('unregister also cleans up when the server already forgot the agent', async () => {
    const { api, tokens } = setup({}, { sandbox_unregister: { ok: false, error: 'not registered: a1' } });
    tokens.a1 = 'T1';
    const r = await api.unregister('a1');
    assert.equal(r.ok, true);
    assert.equal(tokens.a1, undefined);
  });

  it('unregister keeps the token when the server call fails for another reason', async () => {
    const { api, tokens } = setup({}, { sandbox_unregister: { ok: false, error: 'connection refused' } });
    tokens.a1 = 'T1';
    const r = await api.unregister('a1');
    assert.equal(r.ok, false);
    assert.equal(tokens.a1, 'T1');
  });

  it('reset image is an admin call and keeps the token', async () => {
    const { api, tokens, calls } = setup({}, { sandbox_reset_image: { ok: true, data: { ok: true, image: 'alpine-dev' } } });
    tokens.a1 = 'T1';
    const r = await api.resetImage('a1', 'alpine-dev');
    assert.equal(r.ok, true);
    assert.deepEqual(calls[0], { token: 'ADMIN', tool: 'sandbox_reset_image', args: { agent: 'a1', image: 'alpine-dev' } });
    assert.equal(tokens.a1, 'T1');
  });

  it('turning off stops the VM and keeps the token', async () => {
    const { api, tokens, enabled, calls } = setup();
    tokens.a1 = 'T1';
    enabled.a1 = true;
    const r = await api.setEnabled('a1', false);
    assert.equal(r.ok, true);
    assert.equal(enabled.a1, false);
    assert.equal(tokens.a1, 'T1');
    assert.deepEqual(calls[0], { token: 'T1', tool: 'sandbox_stop', args: {} });
  });

  it('turning on needs a registration', async () => {
    const { api, enabled } = setup();
    const r = await api.setEnabled('a1', true);
    assert.equal(r.ok, false);
    assert.equal(enabled.a1, undefined);
  });

  it('images lists through the admin key', async () => {
    const { api, calls } = setup({}, { sandbox_images: { ok: true, data: { ok: true, images: ['alpine'], default: 'alpine', limits: { vcpu: [1, 4] } } } });
    const r = await api.images();
    assert.equal(r.ok, true);
    assert.deepEqual(r.images, ['alpine']);
    assert.equal(calls[0].token, 'ADMIN');
  });
});

describe('sandbox allowed keys', () => {
  function withKeys(over: Partial<SandboxDeps> = {}, replies: Record<string, any> = {}) {
    const allowed: Record<string, string[]> = {};
    const env: Record<string, string> = { OpenRouter: 'sk-or-1', FAL: 'fal-1', UNPICKED: 'canary-unpicked' };
    const t = setup(
      {
        secretNames: () => Object.keys(env),
        secretValues: () => ({ ...env }),
        getAllowed: (id) => allowed[id] || [],
        setAllowed: (id, names) => {
          allowed[id] = names;
        },
        ...over,
      },
      replies
    );
    return { ...t, allowed, env };
  }

  it('lists secret names with env names but never values', async () => {
    const { api, allowed } = withKeys();
    allowed.a1 = ['FAL'];
    const r = await api.keys('a1');
    assert.deepEqual(r.names, ['OpenRouter', 'FAL', 'UNPICKED']);
    assert.deepEqual(r.picked, [{ name: 'FAL', missing: false }]);
    assert.equal(JSON.stringify(r).includes('fal-1'), false);
  });

  it('saves picks and writes keys.env through write_file after start when registered and on', async () => {
    const { api, tokens, enabled, allowed, calls } = withKeys();
    tokens.a1 = 'T1';
    enabled.a1 = true;
    const r = await api.saveKeys('a1', ['OpenRouter']);
    assert.equal(r.ok, true);
    assert.deepEqual(allowed.a1, ['OpenRouter']);
    assert.deepEqual(calls.map((c) => c.tool), ['sandbox_start', 'write_file']);
    assert.equal(calls[1].token, 'T1');
    assert.deepEqual(calls[1].args, { path: '/workspace/.sbx/keys.env', content: "OpenRouter='sk-or-1'\n" });
    assert.equal(JSON.stringify(calls).includes('canary-unpicked'), false);
    assert.equal(JSON.stringify(r).includes('sk-or-1'), false);
  });

  it('only saves picks when the sandbox is off', async () => {
    const { api, tokens, allowed, calls } = withKeys();
    tokens.a1 = 'T1';
    const r = await api.saveKeys('a1', ['FAL']);
    assert.equal(r.ok, true);
    assert.deepEqual(allowed.a1, ['FAL']);
    assert.equal(calls.length, 0);
  });

  it('register writes keys picked before registering into the VM', async () => {
    const { api, allowed, calls } = withKeys({}, { sandbox_register: { ok: true, data: { ok: true, token: 'NEW' } } });
    allowed.a1 = ['OpenRouter'];
    const r = await api.register('a1', { image: 'alpine', vcpu: 2, ram_mb: 1024, network: false, idle_minutes: 15 });
    assert.equal(r.ok, true);
    assert.deepEqual(calls.map((c) => c.tool), ['sandbox_register', 'sandbox_start', 'write_file']);
    assert.equal(calls[2].token, 'NEW');
    assert.deepEqual(calls[2].args, { path: '/workspace/.sbx/keys.env', content: "OpenRouter='sk-or-1'\n" });
  });

  it('register with no picks does not start the VM', async () => {
    const { api, calls } = withKeys({}, { sandbox_register: { ok: true, data: { ok: true, token: 'NEW' } } });
    await api.register('a1', { image: 'alpine', vcpu: 2, ram_mb: 1024, network: false, idle_minutes: 15 });
    assert.deepEqual(calls.map((c) => c.tool), ['sandbox_register']);
  });

  it('register stays ok but warns when writing keys fails', async () => {
    const { api, tokens } = withKeys(
      {},
      { sandbox_register: { ok: true, data: { ok: true, token: 'NEW' } }, sandbox_start: { ok: false, error: 'boot failed' } }
    );
    const r0 = await api.saveKeys('a1', ['FAL']);
    assert.equal(r0.ok, true);
    const r = await api.register('a1', { image: 'alpine', vcpu: 2, ram_mb: 1024, network: false, idle_minutes: 15 });
    assert.equal(r.ok, true);
    assert.equal(tokens.a1, 'NEW');
    assert.match(String(r.error), /keys.*boot failed/i);
  });

  it('pushKeys writes the current picks, empty file when none', async () => {
    const { api, tokens, calls } = withKeys();
    tokens.a1 = 'T1';
    const r = await api.pushKeys('a1');
    assert.equal(r.ok, true);
    assert.deepEqual(calls[1].args, { path: '/workspace/.sbx/keys.env', content: '' });
  });
});

describe('sandbox mount local workspace', () => {
  it('maps Windows drive paths to WSL /mnt/<drive>/... and rejects non-drive paths', () => {
    assert.equal(
      windowsPathToWsl('C:\\Users\\Chris\\AppData\\Roaming\\TecAdRiseBot\\workspaces\\a1'),
      '/mnt/c/Users/Chris/AppData/Roaming/TecAdRiseBot/workspaces/a1'
    );
    assert.equal(windowsPathToWsl('\\\\server\\share\\a1'), null);
    assert.equal(windowsPathToWsl('/var/lib/foo'), null);
  });

  it('detects loopback vs remote sandbox-mcp URLs', () => {
    assert.equal(isLocalSandboxUrl('https://127.0.0.1:8765/mcp'), true);
    assert.equal(isLocalSandboxUrl('http://localhost:8765/mcp'), true);
    assert.equal(isLocalSandboxUrl('https://sandbox.example.com:8765/mcp'), false);
  });

  it('disables canMountWorkspace on remote servers and blocks setMountWorkspace(true)', async () => {
    const { api, tokens } = setup({
      server: () => ({ url: 'https://sandbox.example.com:8765/mcp', certPem: 'PEM' }),
      workspacePath: () => 'C:\\Users\\Chris\\AppData\\Roaming\\TecAdRiseBot\\workspaces\\a1',
    });
    tokens.a1 = 'T1';
    const st = await api.state('a1');
    assert.equal(st.canMountWorkspace, false);
    const r = await api.setMountWorkspace('a1', true);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /WSL/i);
  });

  it('passes WSL workspace path on local loopback servers for register and setMountWorkspace', async () => {
    const { api, tokens, calls } = setup(
      {
        server: () => ({ url: 'https://127.0.0.1:8765/mcp', certPem: 'PEM' }),
        workspacePath: (id) => `C:\\Users\\Chris\\AppData\\Roaming\\TecAdRiseBot\\workspaces\\${id}`,
      },
      {
        sandbox_register: { ok: true, data: { ok: true, token: 'NEW' } },
        sandbox_set_workspace: { ok: true, data: { ok: true, custom_workspace: true } },
      }
    );
    const r1 = await api.register('a1', {
      image: 'alpine',
      vcpu: 2,
      ram_mb: 1024,
      network: false,
      idle_minutes: 15,
      mountWorkspace: true,
    });
    assert.equal(r1.ok, true);
    assert.equal(calls[0].args.workspace, '/mnt/c/Users/Chris/AppData/Roaming/TecAdRiseBot/workspaces/a1');
    assert.equal(calls[0].args.workspace_ro, false);

    tokens.a1 = 'NEW';
    const rRo = await api.setMountWorkspace('a1', true, true);
    assert.equal(rRo.ok, true);
    assert.deepEqual(calls[1].args, {
      agent: 'a1',
      workspace: '/mnt/c/Users/Chris/AppData/Roaming/TecAdRiseBot/workspaces/a1',
      read_only: true,
    });

    const r2 = await api.setMountWorkspace('a1', false);
    assert.equal(r2.ok, true);
    assert.deepEqual(calls[2].args, { agent: 'a1', workspace: '', read_only: false });
  });
});
