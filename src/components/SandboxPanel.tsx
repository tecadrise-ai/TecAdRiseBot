import { useEffect, useState, type ChangeEvent } from 'react';
import { MenuSelect } from './MenuSelect';

type Settings = { image: string; vcpu: number; ram_mb: number; network: boolean; idle_minutes: number };
type State = Awaited<ReturnType<typeof window.tecapi.sandbox.state>>;
type Keys = Awaited<ReturnType<typeof window.tecapi.sandbox.keys>>;

const SANDBOX_REPO_URL = 'https://github.com/tecadrise-ai/sandbox-mcp';
const DEFAULTS: Settings = { image: '', vcpu: 2, ram_mb: 1024, network: false, idle_minutes: 15 };

/**
 * Agent Settings → Sandbox. Not registered: pick image and limits, Register (one call, token saved silently).
 * Registered: image read-only, Save applies on the next start, On/off keeps token and disk, Unregister deletes both.
 */
export function SandboxPanel({ agentId }: { agentId: string }) {
  const [st, setSt] = useState<State | null>(null);
  const [images, setImages] = useState<string[]>([]);
  const [form, setForm] = useState<Settings>(DEFAULTS);
  const [resetTo, setResetTo] = useState('');
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState<{ text: string; isError?: boolean } | null>(null);
  const [offerNewToken, setOfferNewToken] = useState(false);
  const [confirm, setConfirm] = useState<'' | 'unregister' | 'reset'>('');
  const [keys, setKeys] = useState<Keys | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [mountWorkspace, setMountWorkspace] = useState(false);
  const [mountReadOnly, setMountReadOnly] = useState(false);

  async function load() {
    const s = await window.tecapi.sandbox.state(agentId);
    setSt(s);
    if (s.registered) {
      setMountWorkspace(Boolean(s.mountWorkspace));
      setMountReadOnly(Boolean(s.mountWorkspaceReadOnly));
    }
    const k = await window.tecapi.sandbox.keys(agentId);
    setKeys(k);
    setPicks(k.picked.map((p) => p.name));
    if (s.settings) setForm(s.settings);
    if (s.ready && s.hasAdminKey) {
      const im = await window.tecapi.sandbox.images();
      if (im.ok) {
        const list = im.images || [];
        setImages(list);
        if (!s.settings) setForm((f) => ({ ...f, image: f.image || im.defaultImage || list[0] || '' }));
        setResetTo((r) => r || im.defaultImage || list[0] || '');
      } else setStatus({ text: im.error || 'Could not list images.', isError: true });
    }
  }

  useEffect(() => {
    setStatus(null);
    setOfferNewToken(false);
    setConfirm('');
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  async function run(name: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setBusy(name);
    setStatus(null);
    try {
      const r = await fn();
      setStatus(
        r.ok
          ? { text: r.error ? r.error : done, isError: false }
          : { text: r.error || 'Failed', isError: true }
      );
      return r;
    } finally {
      setBusy('');
      await load();
    }
  }

  const num = (k: keyof Settings) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: Number(e.target.value) }));

  if (!st) return <p className="hint">Loading…</p>;
  if (!st.ready) {
    return (
      <div className="sbx-panel">
        <div className="sbx-alert sbx-alert-warn">{st.error}</div>
      </div>
    );
  }

  const registered = Boolean(st.registered);
  const missing = new Set((keys?.picked || []).filter((p) => p.missing).map((p) => p.name));
  const addable = (keys?.names || []).filter((n) => !picks.includes(n));
  const editable = { vcpu: form.vcpu, ram_mb: form.ram_mb, network: form.network, idle_minutes: form.idle_minutes };

  const statusText = status?.text || st.error || '';
  const statusIsError = status ? Boolean(status.isError) : Boolean(st.error);

  const vmBadge = !registered
    ? { label: 'Not registered', cls: 'sbx-badge muted' }
    : st.running
      ? { label: 'VM running', cls: 'sbx-badge running' }
      : st.enabled
        ? { label: 'Enabled · idle', cls: 'sbx-badge ready' }
        : { label: 'Off', cls: 'sbx-badge muted' };

  return (
    <div className="sbx-panel">
      {/* Hero / status header */}
      <div className="sbx-hero">
        <div className="sbx-hero-copy">
          <div className="sbx-hero-title-row">
            <span className="sbx-hero-title">Sandbox microVM</span>
            <span className={vmBadge.cls}>{vmBadge.label}</span>
          </div>
          <p className="sbx-hero-sub">
            Cloud Hypervisor microVM on your Sandbox MCP server. Files in <code>/workspace</code> persist between runs.{' '}
            <a
              className="sbx-link"
              href={SANDBOX_REPO_URL}
              onClick={(e) => {
                e.preventDefault();
                void window.tecapi.app.openExternal(SANDBOX_REPO_URL);
              }}
            >
              How it works ↗
            </a>
          </p>
        </div>
        {registered ? (
          <label className="switch-toggle sbx-hero-toggle">
            <input
              type="checkbox"
              checked={Boolean(st.enabled)}
              disabled={Boolean(busy)}
              onChange={(e) => {
                const on = e.target.checked;
                void run(
                  'toggle',
                  () => window.tecapi.sandbox.setEnabled(agentId, on),
                  on ? 'Sandbox on.' : 'Sandbox off. The VM is stopped; token and files are kept.'
                );
              }}
            />
            <span>{st.enabled ? 'On' : 'Off'}</span>
          </label>
        ) : null}
      </div>

      {!st.hasAdminKey && !registered ? (
        <div className="sbx-alert sbx-alert-warn">
          Save the admin key in <strong>Settings → Connectors → Sandbox MCP</strong> to register this agent.
        </div>
      ) : null}
      {st.tokenRejected ? (
        <div className="sbx-alert sbx-alert-danger">
          The server no longer accepts this agent&apos;s token. Register again or get a new token.
        </div>
      ) : null}

      {/* Resources & Network */}
      <section className="sbx-card">
        <div className="sbx-card-head">
          <h3>Resources</h3>
          {registered ? <span className="sbx-card-note">Changes apply on next VM start</span> : null}
        </div>

        <div className="sbx-grid">
          <label className="sbx-field">
            <span>Image</span>
            {registered ? (
              <input value={form.image} readOnly className="sbx-readonly" />
            ) : (
              <MenuSelect
                aria-label="Image"
                value={form.image}
                onChange={(v) => setForm((f) => ({ ...f, image: v }))}
                options={images.map((i) => ({ value: i, label: i }))}
              />
            )}
          </label>
          <label className="sbx-field">
            <span>vCPU</span>
            <input type="number" min={1} value={form.vcpu} onChange={num('vcpu')} />
          </label>
          <label className="sbx-field">
            <span>RAM (MB)</span>
            <input type="number" min={128} step={128} value={form.ram_mb} onChange={num('ram_mb')} />
          </label>
          <label className="sbx-field" title="Minutes of inactivity before stopping the VM (0 = never)">
            <span>Idle stop (min)</span>
            <input type="number" min={0} value={form.idle_minutes} onChange={num('idle_minutes')} placeholder="0 = never" />
          </label>
        </div>

        <div className="sbx-toggle-row">
          <div className="sbx-toggle-copy">
            <span className="sbx-toggle-label">Internet access</span>
            <span className="sbx-toggle-desc">Allow outbound network requests from inside the microVM</span>
          </div>
          <label className="switch-toggle">
            <input
              type="checkbox"
              aria-label="Internet access"
              checked={form.network}
              onChange={(e) => setForm((f) => ({ ...f, network: e.target.checked }))}
            />
          </label>
        </div>

        <div className="sbx-toggle-row">
          <div className="sbx-toggle-copy">
            <span className="sbx-toggle-label">Mount local workspace</span>
            <span className="sbx-toggle-desc">
              {st.canMountWorkspace
                ? 'Mount this agent’s Windows workspace folder at /workspace inside the VM (read & write by default).'
                : 'Unavailable on remote servers — only supported when Sandbox MCP runs locally (WSL on this PC).'}
            </span>
          </div>
          <label className="switch-toggle">
            <input
              type="checkbox"
              aria-label="Mount local workspace"
              checked={registered ? Boolean(st.mountWorkspace) : mountWorkspace}
              disabled={
                !st.canMountWorkspace ||
                Boolean(busy) ||
                (registered && !st.hasAdminKey)
              }
              onChange={(e) => {
                const on = e.target.checked;
                if (!registered) {
                  setMountWorkspace(on);
                  if (!on) setMountReadOnly(false);
                  return;
                }
                const ro = on ? Boolean(st.mountWorkspaceReadOnly) : false;
                void run(
                  'mount',
                  () => window.tecapi.sandbox.setMountWorkspace(agentId, on, ro),
                  on
                    ? `Local Windows workspace mounted (${ro ? 'read-only' : 'read-write'}) at /workspace. Takes effect on next VM start.`
                    : 'Switched back to the default sandbox-mcp workspace. Takes effect on next VM start.'
                );
              }}
            />
          </label>
        </div>
        {(registered ? Boolean(st.mountWorkspace) : mountWorkspace) && st.canMountWorkspace ? (
          <div className="sbx-toggle-row" style={{ paddingLeft: 18 }}>
            <div className="sbx-toggle-copy">
              <span className="sbx-toggle-label">Read only</span>
              <span className="sbx-toggle-desc">
                Prevent the VM from modifying files in the mounted Windows workspace (unchecked = read &amp; write).
              </span>
            </div>
            <label className="switch-toggle">
              <input
                type="checkbox"
                aria-label="Mount local workspace read-only"
                checked={registered ? Boolean(st.mountWorkspaceReadOnly) : mountReadOnly}
                disabled={Boolean(busy) || (registered && !st.hasAdminKey)}
                onChange={(e) => {
                  const ro = e.target.checked;
                  if (!registered) {
                    setMountReadOnly(ro);
                    return;
                  }
                  void run(
                    'mount-ro',
                    () => window.tecapi.sandbox.setMountWorkspace(agentId, true, ro),
                    ro
                      ? 'Mounted workspace set to read-only. Takes effect on next VM start.'
                      : 'Mounted workspace set to read & write. Takes effect on next VM start.'
                  );
                }}
              />
            </label>
          </div>
        ) : null}
      </section>

      {/* Allowed Keys */}
      <section className="sbx-card">
        <div className="sbx-card-head">
          <h3>Allowed keys</h3>
          {addable.length ? (
            <div className="key-chips-add">
              <MenuSelect
                aria-label="Add key"
                value=""
                onChange={(v) => v && setPicks((p) => [...p, v])}
                options={[{ value: '', label: '+ Add key' }, ...addable.map((n) => ({ value: n, label: n }))]}
              />
            </div>
          ) : null}
        </div>

        {picks.length ? (
          <div className="key-chips">
            {picks.map((n) => (
              <span
                key={n}
                className={missing.has(n) ? 'key-chip missing' : 'key-chip'}
                title={missing.has(n) ? 'No longer in secrets.bin, skipped' : n}
              >
                {n}
                <button
                  type="button"
                  aria-label={`Remove ${n}`}
                  disabled={Boolean(busy)}
                  onClick={() => setPicks((p) => p.filter((x) => x !== n))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="sbx-empty">
            {keys && !keys.names.length
              ? 'No keys in secrets.bin yet. Add them in Settings → API Keys.'
              : 'No keys shared with this VM.'}
          </p>
        )}

        {(!keys || keys.names.length > 0) && (
          <p className="sbx-card-foot">
            In the VM: <code>source /workspace/.sbx/keys.env</code>. The agent can read these, so use scoped keys.
          </p>
        )}
      </section>

      {/* Primary action bar */}
      <div className="sbx-actions">
        <div className="sbx-status-slot">
          {statusText ? (
            <span className={statusIsError ? 'status error' : 'status'}>{statusText}</span>
          ) : null}
        </div>

        <div className="sbx-action-btns">
          {!registered && (offerNewToken || st.tokenRejected) ? (
            <button
              type="button"
              className="secondary"
              disabled={Boolean(busy)}
              onClick={() =>
                void run('token', () => window.tecapi.sandbox.newToken(agentId), 'New token saved.').then(() =>
                  setOfferNewToken(false)
                )
              }
            >
              {busy === 'token' ? 'Getting token…' : 'Get new token'}
            </button>
          ) : null}

          {!registered ? (
            <button
              type="button"
              className="primary"
              disabled={!st.hasAdminKey || !form.image || Boolean(busy)}
              onClick={() =>
                void (async () => {
                  const r = await run(
                    'register',
                    async () => {
                      const k = await window.tecapi.sandbox.saveKeys(agentId, picks);
                      if (!k.ok) return k;
                      return window.tecapi.sandbox.register(agentId, {
                        ...form,
                        mountWorkspace: Boolean(st.canMountWorkspace && mountWorkspace),
                        mountWorkspaceReadOnly: Boolean(st.canMountWorkspace && mountWorkspace && mountReadOnly),
                      });
                    },
                    picks.length ? 'Registered. The sandbox is on and the keys are in the VM.' : 'Registered. The sandbox is on.'
                  );
                  setOfferNewToken(Boolean((r as { alreadyRegistered?: boolean }).alreadyRegistered));
                })()
              }
            >
              {busy === 'register' ? 'Registering…' : 'Register'}
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={Boolean(busy)}
              onClick={() =>
                void run(
                  'save',
                  async () => {
                    const k = await window.tecapi.sandbox.saveKeys(agentId, picks);
                    if (!k.ok) return k;
                    return window.tecapi.sandbox.save(agentId, editable);
                  },
                  'Saved.'
                ).then((r) => {
                  if (r.ok && (r as { restartNeeded?: boolean }).restartNeeded) {
                    setStatus({ text: 'Saved. Applies on the next VM start.', isError: false });
                  }
                })
              }
            >
              {busy === 'save' ? 'Saving…' : 'Save changes'}
            </button>
          )}
        </div>
      </div>

      {/* Danger zone (only when registered) */}
      {registered ? (
        <section className="sbx-card sbx-danger">
          <div className="sbx-card-head">
            <h3>Danger zone</h3>
          </div>

          <div className="sbx-danger-row">
            <div className="sbx-danger-copy">
              <span className="sbx-danger-title">Reset with new image</span>
              <span className="sbx-danger-desc">
                Creates a fresh VM disk. Installed software is lost; <code>/workspace</code> files are kept.
              </span>
            </div>
            <div className="sbx-danger-controls">
              {st.hasAdminKey ? (
                <div className="sbx-reset-select">
                  <MenuSelect
                    aria-label="New image"
                    value={resetTo}
                    onChange={(v) => {
                      setResetTo(v);
                      setConfirm('');
                    }}
                    options={images.map((i) => ({ value: i, label: i }))}
                  />
                </div>
              ) : null}
              <button
                type="button"
                className={confirm === 'reset' ? 'primary danger-btn' : 'sbx-danger-outline'}
                disabled={!st.hasAdminKey || !resetTo || Boolean(busy)}
                onClick={() => {
                  if (confirm !== 'reset') return setConfirm('reset');
                  setConfirm('');
                  void run(
                    'reset',
                    () => window.tecapi.sandbox.resetImage(agentId, resetTo),
                    `Reset to ${resetTo}. Applies on the next start.`
                  );
                }}
              >
                {busy === 'reset' ? 'Resetting…' : confirm === 'reset' ? 'Confirm reset' : 'Reset image'}
              </button>
            </div>
          </div>

          <div className="sbx-danger-row">
            <div className="sbx-danger-copy">
              <span className="sbx-danger-title">Unregister sandbox</span>
              <span className="sbx-danger-desc">
                Permanently deletes this agent&apos;s VM disk and token on the server.
              </span>
            </div>
            <div className="sbx-danger-controls">
              <button
                type="button"
                className={confirm === 'unregister' ? 'primary danger-btn' : 'sbx-danger-outline'}
                disabled={!st.hasAdminKey || Boolean(busy)}
                onClick={() => {
                  if (confirm !== 'unregister') return setConfirm('unregister');
                  setConfirm('');
                  void run('unregister', () => window.tecapi.sandbox.unregister(agentId), 'Unregistered.');
                }}
              >
                {busy === 'unregister' ? 'Unregistering…' : confirm === 'unregister' ? 'Confirm unregister' : 'Unregister'}
              </button>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
