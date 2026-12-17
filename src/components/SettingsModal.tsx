import { useEffect, useRef, useState } from 'react';
import type { AppSettings } from '../types';
import { ModalBackdrop } from './ModalBackdrop';
import { ArchitectureDiagram } from './ArchitectureDiagram';
import { MarkdownBody } from './MarkdownBody';
import workflowsSvg from '../assets/workflows.svg?raw';
import todosSvg from '../assets/todos.svg?raw';
import { EMPTY_MCP_JSON } from '../lib/mcpConfig';
import { fmtTok } from '../lib/usage';
import {
  GITHUB_REPO_URL,
  PRODUCT_PAGE_URL,
  githubTreeUrl,
  statusFor,
  type LatestRelease,
  type UpdateStatus,
} from '../lib/appUpdate';
import { BYOK_PRESETS, HF_BYOK_NAME, HF_BYOK_URL } from '../lib/byok';

type Tab =
  | 'general'
  | 'keys'
  | 'byok'
  | 'architecture'
  | 'system'
  | 'memory'
  | 'mcp'
  | 'connectors'
  | 'computer'
  | 'usage'
  | 'updates';

type AgentUsageRow = {
  agentId: string;
  name: string;
  color: string;
  replies: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
};

function UsageBillingBody() {
  const [rows, setRows] = useState<AgentUsageRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (typeof window.tecapi.usage?.byAgent !== 'function') {
      setLoaded(true);
      return;
    }
    void window.tecapi.usage
      .byAgent()
      .then(setRows)
      .catch(() => setRows([]))
      .finally(() => setLoaded(true));
  }, []);

  const totals = rows.reduce(
    (acc, r) => {
      acc.replies += r.replies;
      acc.inputTokens += r.inputTokens;
      acc.outputTokens += r.outputTokens;
      acc.cacheReadTokens += r.cacheReadTokens;
      acc.totalTokens += r.totalTokens;
      return acc;
    },
    { replies: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0 }
  );

  return (
    <section>
      <h2>Usage &amp; Billing</h2>
      <p className="lede">
        Token counts below are from this app&apos;s saved replies (SDK usage on each assistant
        message). Cursor still bills the account on your API key. This table is local, not an
        invoice.
      </p>
      {!loaded ? (
        <p className="hint">Loading usage…</p>
      ) : rows.length === 0 ? (
        <p className="hint">No agents yet.</p>
      ) : (
        <div className="usage-table-wrap">
          <table className="usage-table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Replies</th>
                <th>In</th>
                <th>Out</th>
                <th>Cache</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.agentId}>
                  <td>
                    <span className="usage-agent">
                      <span className="avatar sm" style={{ background: r.color }}>
                        {r.name.slice(0, 2).toUpperCase()}
                      </span>
                      {r.name}
                    </span>
                  </td>
                  <td>{r.replies}</td>
                  <td title={String(r.inputTokens)}>{fmtTok(r.inputTokens)}</td>
                  <td title={String(r.outputTokens)}>{fmtTok(r.outputTokens)}</td>
                  <td title={String(r.cacheReadTokens)}>{fmtTok(r.cacheReadTokens)}</td>
                  <td title={String(r.totalTokens)}>{fmtTok(r.totalTokens)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>All agents</td>
                <td>{totals.replies}</td>
                <td>{fmtTok(totals.inputTokens)}</td>
                <td>{fmtTok(totals.outputTokens)}</td>
                <td>{fmtTok(totals.cacheReadTokens)}</td>
                <td>{fmtTok(totals.totalTokens)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

const SECRET_MASK = '**************************';

type ConnectorRow = {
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
  reachable?: boolean;
  healthError?: string;
  executablePath?: string;
  sessionName?: string;
};

function ConnectorsBody({ highlightId }: { highlightId?: string | null }) {
  const [rows, setRows] = useState<ConnectorRow[]>([]);
  const [busy, setBusy] = useState('');
  const connectSeq = useRef(0);
  const [status, setStatus] = useState('');
  const [zohoDc, setZohoDc] = useState('eu');
  const [zohoClientId, setZohoClientId] = useState('');
  const [zohoSecret, setZohoSecret] = useState('');
  const [zohoGrant, setZohoGrant] = useState('');
  const [showId, setShowId] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [showGrant, setShowGrant] = useState(false);
  const [tregToken, setTregToken] = useState('');
  const [tregOrg, setTregOrg] = useState('tecadrisebot');
  const [showTreg, setShowTreg] = useState(false);
  const [mailKey, setMailKey] = useState('');
  const [showMail, setShowMail] = useState(false);
  const [ctxKey, setCtxKey] = useState('');
  const [showCtx, setShowCtx] = useState(false);
  const [falKey, setFalKey] = useState('');
  const [showFal, setShowFal] = useState(false);
  const [pwToken, setPwToken] = useState('');
  const [showPwToken, setShowPwToken] = useState(false);
  const [pwExe, setPwExe] = useState('');
  const [pwSession, setPwSession] = useState('TecAdRiseBot');
  const [sbxUrl, setSbxUrl] = useState('');
  const [sbxFp, setSbxFp] = useState('');
  const [showSbxFp, setShowSbxFp] = useState(false);
  const [sbxAdmin, setSbxAdmin] = useState('');
  const [showSbxAdmin, setShowSbxAdmin] = useState(false);
  const [ghClientId, setGhClientId] = useState('');
  const [ghSecret, setGhSecret] = useState('');
  const [showGhId, setShowGhId] = useState(false);
  const [showGhSecret, setShowGhSecret] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  async function refresh() {
    try {
      setRows(await window.tecapi.connectors.list());
    } catch {
      setRows([]);
    }
  }

  useEffect(() => {
    void refresh();
    const off = window.tecapi.on('sandbox:health', (payload) => {
      const h = payload as { reachable?: boolean; error?: string } | null;
      if (!h || typeof h.reachable !== 'boolean') return;
      setRows((cur) =>
        cur.map((r) => (r.id === 'sandbox' ? { ...r, reachable: h.reachable, healthError: h.error } : r))
      );
    });
    return () => {
      off();
    };
  }, []);

  useEffect(() => {
    if (!highlightId) return;
    setOpen((cur) => ({ ...cur, [highlightId]: true }));
    const el = document.getElementById(`connector-${highlightId}`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlightId, rows.length]);

  const zohoRow = rows.find((r) => r.id === 'zoho');
  const tregRow = rows.find((r) => r.id === 'treg');
  const mailRow = rows.find((r) => r.id === 'agentmail');
  const ctxRow = rows.find((r) => r.id === 'context');
  const falRow = rows.find((r) => r.id === 'fal');
  const pwRow = rows.find((r) => r.id === 'playwright');
  const ghRow = rows.find((r) => r.id === 'github');
  const sbxRow = rows.find((r) => r.id === 'sandbox');
  useEffect(() => {
    setSbxUrl(sbxRow?.url || '');
  }, [sbxRow?.url]);
  useEffect(() => {
    setPwExe(pwRow?.executablePath || '');
  }, [pwRow?.executablePath]);
  useEffect(() => {
    setPwSession(pwRow?.sessionName || 'TecAdRiseBot');
  }, [pwRow?.sessionName]);
  const extra = (id: string) =>
    id === 'zoho' ||
    id === 'treg' ||
    id === 'agentmail' ||
    id === 'context' ||
    id === 'github' ||
    id === 'fal' ||
    id === 'playwright' ||
    id === 'sandbox';
  useEffect(() => {
    if (zohoRow?.dc) setZohoDc(zohoRow.dc);
  }, [zohoRow?.dc]);
  useEffect(() => {
    if (tregRow?.org) setTregOrg(tregRow.org);
  }, [tregRow?.org]);

  async function saveZohoField(field: 'clientId' | 'clientSecret', value: string) {
    const res = await window.tecapi.connectors.saveField('zoho', 'dc', zohoDc);
    if (!res.ok) {
      setStatus(res.error || 'Save failed');
      return;
    }
    const saved = await window.tecapi.connectors.saveField('zoho', field, value);
    setStatus(saved.ok ? 'Saved.' : saved.error || 'Save failed');
    if (!saved.ok) return;
    if (field === 'clientId') {
      setZohoClientId('');
      setShowId(false);
    } else {
      setZohoSecret('');
      setShowSecret(false);
    }
    await refresh();
  }

  async function toggleZohoField(field: 'clientId' | 'clientSecret') {
    const showing = field === 'clientId' ? showId : showSecret;
    const setShowing = field === 'clientId' ? setShowId : setShowSecret;
    const setVal = field === 'clientId' ? setZohoClientId : setZohoSecret;
    if (showing) {
      setShowing(false);
      setVal('');
      return;
    }
    try {
      const v = await window.tecapi.connectors.reveal('zoho', field);
      if (!v.trim() || /^[\s*•]+$/.test(v)) {
        setStatus('Nothing stored. Paste a new value.');
        setVal('');
        setShowing(false);
        return;
      }
      setVal(v);
      setShowing(true);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  }

  async function connect(id: string) {
    const seq = ++connectSeq.current;
    setBusy(id);
    setStatus(
      id === 'zoho'
        ? zohoGrant.trim()
          ? 'Exchanging Zoho grant token…'
          : 'Browser opened. Approve Zoho, then this page will update.'
        : id === 'treg'
          ? 'Saving Treg token…'
          : id === 'agentmail'
            ? 'Saving AgentMail key…'
            : id === 'context'
              ? 'Saving Context.dev key…'
              : id === 'fal'
                ? 'Saving Fal.ai key…'
                : id === 'playwright'
                  ? 'Starting Playwright Extension MCP server…'
                  : id === 'sandbox'
                ? 'Testing sandbox-mcp connection…'
                : id === 'github'
                ? 'Browser opened. Approve GitHub, then this page will update.'
                : id === 'elevenlabs'
                  ? 'Browser opened. Approve ElevenLabs, then this page will update.'
                  : 'Browser opened. Approve Canva, then this page will update.'
    );
    try {
      const res = await window.tecapi.connectors.connect(
        id,
        id === 'zoho'
          ? { dc: zohoDc, clientId: zohoClientId, clientSecret: zohoSecret, grantCode: zohoGrant }
          : id === 'treg'
            ? { token: tregToken, org: tregOrg }
            : id === 'agentmail'
              ? { apiKey: mailKey }
              : id === 'context'
                ? { apiKey: ctxKey }
                : id === 'fal'
                  ? { apiKey: falKey }
                  : id === 'playwright'
                    ? { token: pwToken, executablePath: pwExe, sessionName: pwSession }
                    : id === 'sandbox'
                  ? {
                      ...(sbxUrl.trim() ? { url: sbxUrl } : {}),
                      ...(sbxFp.trim() ? { fingerprint: sbxFp } : {}),
                    }
                  : id === 'github'
                  ? { clientId: ghClientId, clientSecret: ghSecret }
                  : undefined
      );
      const ok =
        id === 'zoho'
          ? 'Zoho Mail connected. All agents get mail tools on the next turn.'
          : id === 'treg'
            ? 'Treg connected. All agents get catalog tools on the next turn.'
            : id === 'agentmail'
              ? 'AgentMail connected. All agents get mail tools on the next turn.'
              : id === 'context'
                ? 'Context.dev connected. All agents get scrape and search tools on the next turn.'
                : id === 'fal'
                  ? 'Fal.ai connected. All agents get Fal run / TTS tools on the next turn. The host sends the key.'
                  : id === 'playwright'
                    ? `Playwright Extension connected${res.message ? ` (${res.message})` : ''}. All agents get browser extension tools on the next turn.`
                    : id === 'sandbox'
                  ? `Sandbox MCP: ${res.message || 'connected'} Address and certificate saved.`
                  : id === 'github'
                  ? 'GitHub connected. All agents get repo tools on the next turn.'
                  : id === 'elevenlabs'
                    ? 'ElevenLabs connected. All agents get voice tools on the next turn.'
                    : 'Canva connected. All agents get it on the next turn.';
      setStatus(res.ok ? ok : res.error || 'Connect failed');
      if (res.ok && id === 'zoho') {
        setZohoClientId('');
        setZohoSecret('');
        setZohoGrant('');
        setShowId(false);
        setShowSecret(false);
      }
      if (res.ok && id === 'treg') {
        setTregToken('');
        setShowTreg(false);
      }
      if (res.ok && id === 'agentmail') {
        setMailKey('');
        setShowMail(false);
      }
      if (res.ok && id === 'context') {
        setCtxKey('');
        setShowCtx(false);
      }
      if (res.ok && id === 'sandbox') {
        setSbxFp('');
        setShowSbxFp(false);
      }
      if (res.ok && id === 'fal') {
        setFalKey('');
        setShowFal(false);
      }
      if (res.ok && id === 'playwright') {
        setPwToken('');
        setShowPwToken(false);
      }
      if (res.ok && id === 'github') {
        setGhClientId('');
        setGhSecret('');
        setShowGhId(false);
        setShowGhSecret(false);
      }
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      if (connectSeq.current === seq) setBusy('');
    }
  }

  async function disconnect(id: string) {
    setBusy(id);
    setStatus('');
    try {
      await window.tecapi.connectors.disconnect(id);
      setStatus('Disconnected.');
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <section>
      <h2>Connectors</h2>
      <p className="hint">
        Global for every agent. Canva, Zoho, GitHub and ElevenLabs open the vendor site in your browser.
        Treg, AgentMail, Context.dev and Fal.ai use a saved token. Tokens stay in secrets.bin, not in MCP JSON.
        Sandbox MCP uses your server address and its TLS fingerprint.
        Agents call show_connector; this pane opens when an app is off.
      </p>
      {rows.map((r) => (
        <div
          key={r.id}
          id={`connector-${r.id}`}
          className={`connector-block${highlightId === r.id ? ' flash' : ''}`}
        >
          <div className="connector-row">
            <div>
              <div className="connector-name">{r.name}</div>
              <div
                className={`connector-state ${
                  r.connected && r.reachable !== false ? 'on' : 'off'
                }`}
              >
                {!r.connected
                  ? 'Not connected'
                  : r.reachable === false
                    ? `Unreachable${r.healthError ? ` — ${r.healthError}` : ''}`
                    : 'Connected'}
              </div>
            </div>
            <div className="connector-actions">
              {extra(r.id) ? (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setOpen((cur) => ({ ...cur, [r.id]: !cur[r.id] }))}
                >
                  {open[r.id] ? 'Collapse' : 'Expand'}
                </button>
              ) : null}
              {r.connected ? (
                <button type="button" className="secondary" disabled={busy === r.id} onClick={() => void disconnect(r.id)}>
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={Boolean(busy) && busy !== r.id}
                  onClick={() => {
                    if (extra(r.id)) setOpen((cur) => ({ ...cur, [r.id]: true }));
                    void connect(r.id);
                  }}
                >
                  {busy === r.id ? 'Waiting…' : 'Connect'}
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy === r.id}
                onClick={() =>
                  void (async () => {
                    await window.tecapi.connectors.clearField(r.id, 'all');
                    if (r.connected) await disconnect(r.id);
                    if (r.id === 'zoho') {
                      setZohoClientId('');
                      setZohoSecret('');
                      setZohoGrant('');
                      setShowId(false);
                      setShowSecret(false);
                    }
                    if (r.id === 'treg') {
                      setTregToken('');
                      setShowTreg(false);
                    }
                    if (r.id === 'agentmail') {
                      setMailKey('');
                      setShowMail(false);
                    }
                    if (r.id === 'context') {
                      setCtxKey('');
                      setShowCtx(false);
                    }
                    if (r.id === 'fal') {
                      setFalKey('');
                      setShowFal(false);
                    }
                    if (r.id === 'playwright') {
                      setPwToken('');
                      setShowPwToken(false);
                      setPwExe('');
                      setPwSession('TecAdRiseBot');
                    }
                    if (r.id === 'sandbox') {
                      setSbxUrl('');
                      setSbxFp('');
                      setShowSbxFp(false);
                      setSbxAdmin('');
                      setShowSbxAdmin(false);
                    }
                    if (r.id === 'github') {
                      setGhClientId('');
                      setGhSecret('');
                      setShowGhId(false);
                      setShowGhSecret(false);
                    }
                    setStatus('Cleared.');
                    await refresh();
                  })()
                }
              >
                Clear
              </button>
            </div>
          </div>
          {r.id === 'zoho' && open.zoho ? (
            <div className="connector-fields">
              <p className="hint">
                Register a client at api-console.zoho.eu (Poland is usually EU). Scopes:
                ZohoMail.accounts.READ, folders.READ, messages.READ, messages.CREATE. Server-based
                client redirect: http://127.0.0.1:18767/callback. Self Client: paste a grant token
                instead of using the browser. About 30 API calls/minute on free. After adding send,
                Disconnect then Connect so Zoho asks again.
              </p>
              <label>
                Data center
                <select value={zohoDc} onChange={(e) => setZohoDc(e.target.value)}>
                  <option value="eu">EU (Poland)</option>
                  <option value="com">US (.com)</option>
                  <option value="in">India</option>
                  <option value="au">Australia</option>
                  <option value="uk">UK</option>
                  <option value="jp">Japan</option>
                  <option value="ca">Canada</option>
                  <option value="sa">Saudi Arabia</option>
                </select>
              </label>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">Client ID</td>
                    <td>
                      <input
                        type={showId ? 'text' : 'password'}
                        value={zohoClientId}
                        onChange={(e) => {
                          setZohoClientId(e.target.value);
                          setShowId(true);
                        }}
                        autoComplete="off"
                        placeholder={zohoRow?.hasClientId ? SECRET_MASK : 'Paste client ID'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!zohoRow?.hasClientId && !zohoClientId}
                        onClick={() => void toggleZohoField('clientId')}
                      >
                        {showId ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!zohoClientId.trim()}
                        onClick={() => void saveZohoField('clientId', zohoClientId)}
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('zoho', 'clientId');
                            setZohoClientId('');
                            setShowId(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Client secret</td>
                    <td>
                      <input
                        type={showSecret ? 'text' : 'password'}
                        value={zohoSecret}
                        onChange={(e) => {
                          setZohoSecret(e.target.value);
                          setShowSecret(true);
                        }}
                        autoComplete="off"
                        placeholder={zohoRow?.hasClientSecret ? SECRET_MASK : 'Paste client secret'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!zohoRow?.hasClientSecret && !zohoSecret}
                        onClick={() => void toggleZohoField('clientSecret')}
                      >
                        {showSecret ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!zohoSecret.trim()}
                        onClick={() => void saveZohoField('clientSecret', zohoSecret)}
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('zoho', 'clientSecret');
                            setZohoSecret('');
                            setShowSecret(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Grant token</td>
                    <td>
                      <input
                        type={showGrant ? 'text' : 'password'}
                        value={zohoGrant}
                        onChange={(e) => setZohoGrant(e.target.value)}
                        autoComplete="off"
                        placeholder="Self Client, optional"
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button type="button" className="secondary" onClick={() => setShowGrant((v) => !v)}>
                        {showGrant ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td />
                    <td>
                      <button type="button" className="secondary" onClick={() => setZohoGrant('')}>
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'treg' && open.treg ? (
            <div className="connector-fields">
              <p className="hint">
                Team token from treg.to, org slug for X-Treg-Org (tecadrisebot). A treg block in Common MCP
                is moved here on launch so the token is not left in JSON.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">Org</td>
                    <td>
                      <input
                        type="text"
                        value={tregOrg}
                        onChange={(e) => setTregOrg(e.target.value)}
                        autoComplete="off"
                        placeholder="tecadrisebot"
                        spellCheck={false}
                      />
                    </td>
                    <td />
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!tregOrg.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('treg', 'org', tregOrg);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('treg', 'org');
                            setTregOrg('tecadrisebot');
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Token</td>
                    <td>
                      <input
                        type={showTreg ? 'text' : 'password'}
                        value={tregToken}
                        onChange={(e) => {
                          setTregToken(e.target.value);
                          setShowTreg(true);
                        }}
                        autoComplete="off"
                        placeholder={tregRow?.hasToken ? SECRET_MASK : 'Paste team token'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!tregRow?.hasToken && !tregToken}
                        onClick={() =>
                          void (async () => {
                            if (showTreg) {
                              setShowTreg(false);
                              setTregToken('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('treg', 'token');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new token.');
                              return;
                            }
                            setTregToken(v);
                            setShowTreg(true);
                          })()
                        }
                      >
                        {showTreg ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!tregToken.trim()}
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.saveField('treg', 'org', tregOrg);
                            const res = await window.tecapi.connectors.saveField('treg', 'token', tregToken);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setTregToken('');
                            setShowTreg(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('treg', 'token');
                            setTregToken('');
                            setShowTreg(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'github' && open.github ? (
            <div className="connector-fields">
              <p className="hint">
                Register a GitHub OAuth App at github.com/settings/developers, name it TecAdRiseBot.
                Callback: http://127.0.0.1:18768/callback. Save Client ID and Client secret here, then
                Connect. GitHub opens in the browser to approve TecAdRiseBot. MCP name is github.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">Client ID</td>
                    <td>
                      <input
                        type={showGhId ? 'text' : 'password'}
                        value={ghClientId}
                        onChange={(e) => {
                          setGhClientId(e.target.value);
                          setShowGhId(true);
                        }}
                        autoComplete="off"
                        placeholder={ghRow?.hasClientId ? SECRET_MASK : 'OAuth App client ID'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!ghRow?.hasClientId && !ghClientId}
                        onClick={() =>
                          void (async () => {
                            if (showGhId) {
                              setShowGhId(false);
                              setGhClientId('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('github', 'clientId');
                            setGhClientId(v);
                            setShowGhId(true);
                          })()
                        }
                      >
                        {showGhId ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!ghClientId.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('github', 'clientId', ghClientId);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setGhClientId('');
                            setShowGhId(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('github', 'clientId');
                            setGhClientId('');
                            setShowGhId(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Client secret</td>
                    <td>
                      <input
                        type={showGhSecret ? 'text' : 'password'}
                        value={ghSecret}
                        onChange={(e) => {
                          setGhSecret(e.target.value);
                          setShowGhSecret(true);
                        }}
                        autoComplete="off"
                        placeholder={ghRow?.hasClientSecret ? SECRET_MASK : 'OAuth App client secret'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!ghRow?.hasClientSecret && !ghSecret}
                        onClick={() =>
                          void (async () => {
                            if (showGhSecret) {
                              setShowGhSecret(false);
                              setGhSecret('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('github', 'clientSecret');
                            setGhSecret(v);
                            setShowGhSecret(true);
                          })()
                        }
                      >
                        {showGhSecret ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!ghSecret.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField(
                              'github',
                              'clientSecret',
                              ghSecret
                            );
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setGhSecret('');
                            setShowGhSecret(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('github', 'clientSecret');
                            setGhSecret('');
                            setShowGhSecret(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'context' && open.context ? (
            <div className="connector-fields">
              <p className="hint">
                API key from context.dev, sent as Bearer to mcp.context.dev. Keep it here, not in API Keys
                or MCP JSON.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">API key</td>
                    <td>
                      <input
                        type={showCtx ? 'text' : 'password'}
                        value={ctxKey}
                        onChange={(e) => {
                          setCtxKey(e.target.value);
                          setShowCtx(true);
                        }}
                        autoComplete="off"
                        placeholder={ctxRow?.hasToken ? SECRET_MASK : 'Paste API key'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!ctxRow?.hasToken && !ctxKey}
                        onClick={() =>
                          void (async () => {
                            if (showCtx) {
                              setShowCtx(false);
                              setCtxKey('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('context', 'apiKey');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new key.');
                              return;
                            }
                            setCtxKey(v);
                            setShowCtx(true);
                          })()
                        }
                      >
                        {showCtx ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!ctxKey.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('context', 'apiKey', ctxKey);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setCtxKey('');
                            setShowCtx(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('context', 'apiKey');
                            setCtxKey('');
                            setShowCtx(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'sandbox' && open.sandbox ? (
            <div className="connector-fields">
              <p className="hint">
                Your sandbox-mcp server. sandbox-mcp prints the address and TLS fingerprint when it starts. Test
                connection checks HTTPS and the fingerprint, then pins the certificate. The admin key (printed once by
                run-sandbox-mcp.sh) lets each agent register in its Sandbox tab; agent tokens are kept here, never shown.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">Address</td>
                    <td>
                      <input
                        type="text"
                        value={sbxUrl}
                        onChange={(e) => setSbxUrl(e.target.value)}
                        autoComplete="off"
                        placeholder="https://127.0.0.1:8765/mcp"
                        spellCheck={false}
                      />
                    </td>
                    <td />
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!sbxUrl.trim() || sbxUrl.trim() === (sbxRow?.url || '')}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('sandbox', 'url', sbxUrl);
                            setStatus(res.ok ? 'Saved. Press Test connection to pin the certificate.' : res.error || 'Save failed');
                            if (res.ok) await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('sandbox', 'url');
                            setSbxUrl('');
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">TLS fingerprint</td>
                    <td>
                      <input
                        type={showSbxFp ? 'text' : 'password'}
                        value={sbxFp}
                        onChange={(e) => {
                          setSbxFp(e.target.value);
                          setShowSbxFp(true);
                        }}
                        autoComplete="off"
                        placeholder={sbxRow?.hasFingerprint ? SECRET_MASK : 'sha256:AB:CD:...'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!sbxRow?.hasFingerprint && !sbxFp}
                        onClick={() =>
                          void (async () => {
                            if (showSbxFp) {
                              setShowSbxFp(false);
                              setSbxFp('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('sandbox', 'fingerprint');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new value.');
                              return;
                            }
                            setSbxFp(v);
                            setShowSbxFp(true);
                          })()
                        }
                      >
                        {showSbxFp ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!sbxFp.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('sandbox', 'fingerprint', sbxFp);
                            setStatus(res.ok ? 'Saved. Press Test connection to pin the certificate.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setSbxFp('');
                            setShowSbxFp(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('sandbox', 'fingerprint');
                            setSbxFp('');
                            setShowSbxFp(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Admin key</td>
                    <td>
                      <input
                        type={showSbxAdmin ? 'text' : 'password'}
                        value={sbxAdmin}
                        onChange={(e) => {
                          setSbxAdmin(e.target.value);
                          setShowSbxAdmin(true);
                        }}
                        autoComplete="off"
                        placeholder={sbxRow?.hasAdminKey ? SECRET_MASK : 'Paste the key from run-sandbox-mcp.sh'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!sbxRow?.hasAdminKey && !sbxAdmin}
                        onClick={() =>
                          void (async () => {
                            if (showSbxAdmin) {
                              setShowSbxAdmin(false);
                              setSbxAdmin('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('sandbox', 'adminKey');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new value.');
                              return;
                            }
                            setSbxAdmin(v);
                            setShowSbxAdmin(true);
                          })()
                        }
                      >
                        {showSbxAdmin ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!sbxAdmin.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('sandbox', 'adminKey', sbxAdmin);
                            setStatus(res.ok ? 'Admin key saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setSbxAdmin('');
                            setShowSbxAdmin(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('sandbox', 'adminKey');
                            setSbxAdmin('');
                            setShowSbxAdmin(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td />
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!sbxUrl.trim() || busy === 'sandbox'}
                        onClick={() => void connect('sandbox')}
                      >
                        {busy === 'sandbox' ? 'Testing…' : 'Test connection'}
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'fal' && open.fal ? (
            <div className="connector-fields">
              <p className="hint">
                Key from fal.ai/dashboard/keys, sent as Authorization: Key. Keep it here, not in API Keys. Agents call
                fal tools; they never see the value.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">API key</td>
                    <td>
                      <input
                        type={showFal ? 'text' : 'password'}
                        value={falKey}
                        onChange={(e) => {
                          setFalKey(e.target.value);
                          setShowFal(true);
                        }}
                        autoComplete="off"
                        placeholder={falRow?.hasToken ? SECRET_MASK : 'Paste Fal key'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!falRow?.hasToken && !falKey}
                        onClick={() =>
                          void (async () => {
                            if (showFal) {
                              setShowFal(false);
                              setFalKey('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('fal', 'apiKey');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new key.');
                              return;
                            }
                            setFalKey(v);
                            setShowFal(true);
                          })()
                        }
                      >
                        {showFal ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!falKey.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('fal', 'apiKey', falKey);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setFalKey('');
                            setShowFal(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('fal', 'apiKey');
                            setFalKey('');
                            setShowFal(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'agentmail' && open.agentmail ? (
            <div className="connector-fields">
              <p className="hint">
                API key from console.agentmail.to, sent as x-api-key. Keep it here, not in API Keys or MCP JSON.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">API key</td>
                    <td>
                      <input
                        type={showMail ? 'text' : 'password'}
                        value={mailKey}
                        onChange={(e) => {
                          setMailKey(e.target.value);
                          setShowMail(true);
                        }}
                        autoComplete="off"
                        placeholder={mailRow?.hasToken ? SECRET_MASK : 'Paste API key'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!mailRow?.hasToken && !mailKey}
                        onClick={() =>
                          void (async () => {
                            if (showMail) {
                              setShowMail(false);
                              setMailKey('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('agentmail', 'apiKey');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new key.');
                              return;
                            }
                            setMailKey(v);
                            setShowMail(true);
                          })()
                        }
                      >
                        {showMail ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!mailKey.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('agentmail', 'apiKey', mailKey);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setMailKey('');
                            setShowMail(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('agentmail', 'apiKey');
                            setMailKey('');
                            setShowMail(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          {r.id === 'playwright' && open.playwright ? (
            <div className="connector-fields">
              <p className="hint">
                Connects to your running browser via the Playwright MCP Bridge extension over a managed local HTTP MCP
                server. Token stays in secrets.bin, not in API Keys or MCP JSON.
              </p>
              <table className="keys-table">
                <tbody>
                  <tr>
                    <td className="keys-name">Extension token</td>
                    <td>
                      <input
                        type={showPwToken ? 'text' : 'password'}
                        value={pwToken}
                        onChange={(e) => {
                          setPwToken(e.target.value);
                          setShowPwToken(true);
                        }}
                        autoComplete="off"
                        placeholder={pwRow?.hasToken ? SECRET_MASK : 'Paste token from Playwright MCP Bridge extension'}
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!pwRow?.hasToken && !pwToken}
                        onClick={() =>
                          void (async () => {
                            if (showPwToken) {
                              setShowPwToken(false);
                              setPwToken('');
                              return;
                            }
                            const v = await window.tecapi.connectors.reveal('playwright', 'token');
                            if (!v.trim()) {
                              setStatus('Nothing stored. Paste a new token.');
                              return;
                            }
                            setPwToken(v);
                            setShowPwToken(true);
                          })()
                        }
                      >
                        {showPwToken ? 'Hide' : 'Show'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        disabled={!pwToken.trim()}
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('playwright', 'token', pwToken);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (!res.ok) return;
                            setPwToken('');
                            setShowPwToken(false);
                            await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('playwright', 'token');
                            setPwToken('');
                            setShowPwToken(false);
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Browser path</td>
                    <td colSpan={2}>
                      <input
                        type="text"
                        value={pwExe}
                        onChange={(e) => setPwExe(e.target.value)}
                        autoComplete="off"
                        placeholder="Optional, e.g. C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('playwright', 'executablePath', pwExe);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (res.ok) await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('playwright', 'executablePath');
                            setPwExe('');
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                  <tr>
                    <td className="keys-name">Session name</td>
                    <td colSpan={2}>
                      <input
                        type="text"
                        value={pwSession}
                        onChange={(e) => setPwSession(e.target.value)}
                        autoComplete="off"
                        placeholder="TecAdRiseBot"
                        spellCheck={false}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        onClick={() =>
                          void (async () => {
                            const res = await window.tecapi.connectors.saveField('playwright', 'sessionName', pwSession);
                            setStatus(res.ok ? 'Saved.' : res.error || 'Save failed');
                            if (res.ok) await refresh();
                          })()
                        }
                      >
                        Save
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void (async () => {
                            await window.tecapi.connectors.clearField('playwright', 'sessionName');
                            setPwSession('TecAdRiseBot');
                            await refresh();
                          })()
                        }
                      >
                        Clear
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ))}
      {status ? <p className={`status${status.toLowerCase().includes('fail') ? ' error' : ''}`}>{status}</p> : null}
    </section>
  );
}

const CURSOR_KEY_NAME = 'CURSOR_SDK_API_KEY';

function ApiKeysBody({
  settings,
  onRefresh,
}: {
  settings: AppSettings | null;
  onRefresh: () => Promise<void>;
}) {
  const [rows, setRows] = useState<Array<{ name: string; masked: string }>>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [status, setStatus] = useState('');

  async function refreshEnv() {
    try {
      setRows(await window.tecapi.secrets.envList());
    } catch {
      setRows([]);
    }
  }

  useEffect(() => {
    void refreshEnv();
  }, []);

  function setDraft(name: string, value: string) {
    setDrafts((cur) => ({ ...cur, [name]: value }));
  }

  async function toggleShow(name: string) {
    if (shown[name]) {
      setShown((cur) => ({ ...cur, [name]: false }));
      setDraft(name, '');
      return;
    }
    const v = await window.tecapi.secrets.reveal(name);
    setDraft(name, v);
    setShown((cur) => ({ ...cur, [name]: true }));
  }

  async function saveRow(name: string, value: string) {
    const v = value.trim();
    if (!v) return;
    if (name === CURSOR_KEY_NAME) {
      const res = await window.tecapi.settings.setApiKey(v);
      setStatus(res.ok ? 'CURSOR_SDK_API_KEY saved.' : res.error || 'Save failed');
      if (res.ok) {
        setDraft(name, '');
        setShown((cur) => ({ ...cur, [name]: false }));
        await onRefresh();
      }
      return;
    }
    const res = await window.tecapi.secrets.envSet(name, v);
    setStatus(res.ok ? `${name} saved.` : res.error || 'Save failed');
    if (res.ok) {
      setDraft(name, '');
      setShown((cur) => ({ ...cur, [name]: false }));
      await refreshEnv();
    }
  }

  const names = [CURSOR_KEY_NAME, ...rows.map((r) => r.name)];

  return (
    <section>
      <h2>API Keys</h2>
      <p className="hint">
        One table. CURSOR_SDK_API_KEY is required. Add any other name for MCP {'${env:NAME}'}.
      </p>
      <table className="keys-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Secret</th>
            <th />
            <th />
            <th />
          </tr>
        </thead>
        <tbody>
          {names.map((name) => {
            const isCursor = name === CURSOR_KEY_NAME;
            const has = isCursor ? Boolean(settings?.hasApiKey) : true;
            const draft = drafts[name] ?? '';
            const open = Boolean(shown[name]);
            return (
              <tr key={name}>
                <td className="keys-name">{name}</td>
                <td>
                  <input
                    type={open ? 'text' : 'password'}
                    placeholder={has ? SECRET_MASK : 'Paste key'}
                    value={draft}
                    onChange={(e) => setDraft(name, e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </td>
                <td>
                  <button type="button" className="secondary" disabled={!has && !draft} onClick={() => void toggleShow(name)}>
                    {open ? 'Hide' : 'Show'}
                  </button>
                </td>
                <td>
                  <button type="button" className="primary" disabled={!draft.trim()} onClick={() => void saveRow(name, draft)}>
                    Save
                  </button>
                </td>
                <td>
                  {isCursor ? (
                    <button
                      type="button"
                      className="secondary"
                      disabled={!settings?.hasApiKey}
                      onClick={() =>
                        void (async () => {
                          await window.tecapi.settings.clearApiKey();
                          setDraft(name, '');
                          setShown((cur) => ({ ...cur, [name]: false }));
                          await onRefresh();
                          setStatus('CURSOR_SDK_API_KEY removed.');
                        })()
                      }
                    >
                      Remove
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        void (async () => {
                          await window.tecapi.secrets.envDelete(name);
                          setDraft(name, '');
                          await refreshEnv();
                        })()
                      }
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
          <tr>
            <td>
              <input placeholder="Key name" value={newName} onChange={(e) => setNewName(e.target.value)} autoComplete="off" />
            </td>
            <td>
              <input
                type={showNew ? 'text' : 'password'}
                placeholder="Secret"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </td>
            <td>
              <button type="button" className="secondary" onClick={() => setShowNew((v) => !v)}>
                {showNew ? 'Hide' : 'Show'}
              </button>
            </td>
            <td>
              <button
                type="button"
                className="primary"
                disabled={!newName.trim() || !newValue.trim()}
                onClick={() =>
                  void (async () => {
                    await saveRow(newName.trim(), newValue);
                    setNewName('');
                    setNewValue('');
                    setShowNew(false);
                  })()
                }
              >
                Add
              </button>
            </td>
            <td />
          </tr>
        </tbody>
      </table>
      {status ? <p className={`status${status.toLowerCase().includes('fail') ? ' error' : ''}`}>{status}</p> : null}
    </section>
  );
}

function ByokBody() {
  type Row = { id: string; name: string; baseUrl: string; hasKey: boolean; masked: string; models: string };
  const [rows, setRows] = useState<Row[]>([]);
  const [name, setName] = useState<string>(HF_BYOK_NAME);
  const [baseUrl, setBaseUrl] = useState<string>(HF_BYOK_URL);
  const [apiKey, setApiKey] = useState('');
  const [modelsText, setModelsText] = useState('');
  const [editId, setEditId] = useState('');
  const [show, setShow] = useState(false);
  const [status, setStatus] = useState('');

  async function refresh() {
    try {
      const list = await window.tecapi.secrets.byokList();
      setRows(list);
      setEditId((cur) => cur || list[0]?.id || '');
    } catch {
      setRows([]);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function targetId(): string {
    if (editId) return editId;
    const hit = rows.find((r) => r.name === name && r.baseUrl.replace(/\/+$/, '') === baseUrl.replace(/\/+$/, ''));
    return hit?.id || rows[0]?.id || '';
  }

  async function toggleShow() {
    if (show) {
      setShow(false);
      setApiKey('');
      return;
    }
    const id = targetId();
    if (!id) {
      setShow(true);
      return;
    }
    const v = await window.tecapi.secrets.byokReveal(id);
    setEditId(id);
    setApiKey(v);
    setShow(true);
  }

  async function save() {
    const res = await window.tecapi.secrets.byokUpsert({
      id: editId || undefined,
      name,
      baseUrl,
      apiKey,
      models: modelsText,
    });
    setStatus(res.ok ? 'Saved in secrets.bin only.' : res.error || 'Save failed');
    if (res.ok) {
      setApiKey('');
      setShow(false);
      setEditId(res.id || '');
      await refresh();
    }
  }

  return (
    <section>
      <h2>BYOK</h2>
      <p className="hint">
        OpenAI-compatible providers. The token is encrypted in this install&apos;s secrets.bin. It is never written to
        Soul, Memory, git, or environment variables. Use a preset to fill Provider and Base URL, then paste the key.
      </p>
      <label className="field">
        <span>Provider</span>
        <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </label>
      <label className="field">
        <span>Base URL</span>
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>
      <label className="field">
        <span>API key</span>
        <div className="row">
          <input
            type={show ? 'text' : 'password'}
            placeholder={editId && rows.find((r) => r.id === editId)?.hasKey ? SECRET_MASK : 'Paste token'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="secondary" onClick={() => void toggleShow()}>
            {show ? 'Hide' : 'Show'}
          </button>
          <button type="button" className="primary" onClick={() => void save()}>
            Save
          </button>
        </div>
      </label>
      <label className="field">
        <span>Models</span>
        <input
          value={modelsText}
          onChange={(e) => setModelsText(e.target.value)}
          placeholder="z-ai/glm-5.3-flash, moonshotai/kimi-k3.1-pro"
          autoComplete="off"
          spellCheck={false}
        />
        <span className="hint">Comma-separated model ids. These fill the agent Model dropdown for this provider.</span>
      </label>
      <div className="row byok-preset-row">
        {BYOK_PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            className="secondary"
            onClick={() => {
              setName(p.name);
              setBaseUrl(p.baseUrl);
              setEditId('');
              setApiKey('');
              setModelsText('');
              setShow(false);
            }}
          >
            {p.name}
          </button>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setName('Custom');
            setBaseUrl('');
            setEditId('');
            setApiKey('');
            setModelsText('');
            setShow(false);
          }}
        >
          Custom
        </button>
      </div>
      {rows.length ? (
        <table className="keys-table byok-providers-table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>URL</th>
              <th>Key</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="keys-name">{r.name}</td>
                <td>{r.baseUrl}</td>
                <td>{r.hasKey ? r.masked : '—'}</td>
                <td>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setEditId(r.id);
                      setName(r.name);
                      setBaseUrl(r.baseUrl);
                      setApiKey('');
                      setModelsText(r.models || '');
                      setShow(false);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() =>
                      void (async () => {
                        await window.tecapi.secrets.byokDelete(r.id);
                        if (editId === r.id) setEditId('');
                        await refresh();
                      })()
                    }
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">No BYOK providers yet.</p>
      )}
      {status ? <p className={`status${status.toLowerCase().includes('fail') ? ' error' : ''}`}>{status}</p> : null}
    </section>
  );
}

function UpdatesBody({ localVersion, emphasize }: { localVersion: string; emphasize?: boolean }) {
  const [latest, setLatest] = useState<LatestRelease | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<UpdateStatus>('loading');

  function applyCheck(r: { ok: boolean; latest: LatestRelease | null; error?: string }) {
    setLatest(r.latest);
    setError(r.ok ? '' : r.error || 'Could not reach tecadrise.ai');
    setStatus(statusFor(localVersion, r.latest, !r.ok));
  }

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    void window.tecapi.updates
      .check()
      .then((r) => {
        if (!cancelled) applyCheck(r);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLatest(null);
          setError(e instanceof Error ? e.message : 'Could not reach tecadrise.ai');
          setStatus('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [localVersion]);

  const headline =
    status === 'loading'
      ? 'Checking tecadrise.ai for the latest installer…'
      : status === 'available'
        ? `Version ${latest?.version} is available.`
        : status === 'current'
          ? 'You are on the latest published installer.'
          : status === 'ahead'
            ? 'This build is newer than the installer on tecadrise.ai.'
            : 'Could not check for updates.';

  return (
    <section id="settings-updates">
      <h2>Updates</h2>
      <p className="lede">TecAdRiseBot {localVersion || 'unknown'}</p>
      <div className={`update-card update-${status}${emphasize && status === 'available' ? ' update-emphasis' : ''}`}>
        <p className="update-headline">{headline}</p>
        {latest ? (
          <>
            <p className="hint">
              Published {latest.version}
              {latest.gitTag ? ` (${latest.gitTag})` : ''}
              {latest.releasedAt ? ` · ${latest.releasedAt.slice(0, 10)}` : ''}
            </p>
            {latest.sha256 ? <p className="sha-line">SHA-256 {latest.sha256}</p> : null}
          </>
        ) : null}
        {error ? <p className="status error">{error}</p> : null}
        <div className="update-actions">
          {latest?.setupUrl ? (
            <button
              type="button"
              className="primary"
              onClick={() => void window.tecapi.app.openExternal(latest.setupUrl)}
            >
              Download installer
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void window.tecapi.app.openExternal(latest ? githubTreeUrl(latest) : GITHUB_REPO_URL)}
          >
            GitHub at this version
          </button>
          <button type="button" onClick={() => void window.tecapi.app.openExternal(PRODUCT_PAGE_URL)}>
            Product page
          </button>
          <button
            type="button"
            onClick={() => {
              setStatus('loading');
              void window.tecapi.updates.check().then(applyCheck);
            }}
          >
            Check again
          </button>
        </div>
      </div>
      <p className="hint">
        Auto-install inside the app is not wired. Download the Setup exe from tecadrise.ai. The file on the site and
        the git tag on GitHub are published together.
      </p>
      <p className="hint powered-by">
        Powered by:{' '}
        <a
          href="https://tecadrise.ai"
          onClick={(e) => {
            e.preventDefault();
            void window.tecapi.app.openExternal('https://tecadrise.ai');
          }}
        >
          https://tecadrise.ai
        </a>
        , we do web development, coding and AI automations, need help? Contact us:{' '}
        <a
          href="mailto:info@tecadrise.ai"
          onClick={(e) => {
            e.preventDefault();
            void window.tecapi.app.openExternal('mailto:info@tecadrise.ai');
          }}
        >
          info@tecadrise.ai
        </a>
      </p>
    </section>
  );
}

type Props = {
  open: boolean;
  initialTab?: Tab;
  highlightConnector?: string | null;
  onClose: () => void;
  settings: AppSettings | null;
  onRefresh: () => Promise<void>;
};

type CpScope = 'external' | 'owner' | 'runner' | 'run';

const CONTROL_PLANE_TOOL_GROUPS: Array<{
  group: string;
  scopes: CpScope[];
  tools: string[];
  notes: string;
}> = [
  {
    group: 'Agents (App-wide)',
    scopes: ['external'],
    tools: ['agent_list', 'agent_get', 'agent_create', 'agent_update', 'agent_delete', 'agent_send', 'agent_stop', 'agent_messages'],
    notes: 'Create/edit/delete agents and chat from external tools. agent_send accepts "name", "name:runner", or "name:owner".',
  },
  {
    group: 'Self & Soul (Read)',
    scopes: ['runner', 'owner', 'external'],
    tools: ['agent_self', 'soul_get'],
    notes: 'Read current agent identity, model, sandbox state, and Soul instructions.',
  },
  {
    group: 'Soul (Write)',
    scopes: ['owner', 'external'],
    tools: ['soul_set'],
    notes: 'Update Soul instructions. Runners cannot rewrite their own Soul.',
  },
  {
    group: 'Peers & Interbot',
    scopes: ['runner', 'owner', 'external'],
    tools: ['list_peers', 'message_agent'],
    notes: 'Discover peers with runner/owner roles and send messages using "name", "name:runner", or "name:owner".',
  },
  {
    group: 'Routines (Read)',
    scopes: ['runner', 'owner', 'external'],
    tools: ['routine_list'],
    notes: 'Inspect scheduled routines.',
  },
  {
    group: 'Routines (Write / Trigger)',
    scopes: ['owner', 'external'],
    tools: ['routine_save', 'routine_delete', 'routine_run'],
    notes: 'Create, edit, delete, or trigger routines (owner = own agent; external = any agent).',
  },
  {
    group: 'Workflows (Read)',
    scopes: ['runner', 'owner', 'external'],
    tools: ['workflow_list', 'workflow_get', 'run_status'],
    notes: 'List/inspect step workflow definitions and current run status.',
  },
  {
    group: 'Workflows (Owner Control)',
    scopes: ['owner', 'external'],
    tools: ['workflow_save', 'review_verdict', 'fix_step', 'retry_step', 'abort_run', 'resume_run'],
    notes: 'Save workflows, approve/reject step reviews, and fix/retry/abort blocked runs.',
  },
  {
    group: 'Workflows (Runner Step)',
    scopes: ['run'],
    tools: ['step_current', 'step_done', 'step_fail', 'step_skip'],
    notes: 'Exclusive to workflow runner step turns (run Bearer token). Reports progress on the single active step.',
  },
  {
    group: 'Memory (L2 & L3 Wiki)',
    scopes: ['runner', 'owner', 'external'],
    tools: ['memory_list', 'memory_read', 'memory_write', 'memory_search'],
    notes: 'LLM wiki access: scope="local" for per-agent workspace/memory/ (L2) or scope="shared" for app-wide wiki (L3).',
  },
  {
    group: 'Skills',
    scopes: ['runner', 'owner', 'external'],
    tools: ['skill_list', 'skill_read'],
    notes: 'Browse and read SKILL.md files from the shared Skills directory.',
  },
  {
    group: 'Connectors, Secrets & Settings',
    scopes: ['runner', 'owner', 'external'],
    tools: ['list_secret_names', 'show_connector', 'settings_get', 'models_list'],
    notes: 'List secret names (never values), open/inspect Connectors, read public settings, and list models.',
  },
  {
    group: 'Local Workspace',
    scopes: ['runner', 'owner'],
    tools: ['list_dir', 'read_file', 'write_file', 'shell'],
    notes: 'Scoped to the agent workspace when Sandbox is OFF. Omitted when Sandbox VM is ON (use tecadrise-sandbox instead).',
  },
];

const SANDBOX_TOOL_GROUPS: Array<{
  group: string;
  scopes: Array<'agent' | 'host'>;
  tools: string[];
  notes: string;
}> = [
  {
    group: 'VM Lifecycle & Config',
    scopes: ['agent'],
    tools: ['sandbox_start', 'sandbox_stop', 'sandbox_status', 'sandbox_config'],
    notes: 'Boot, stop, inspect, and view/update Firecracker microVM resources (vCPU, RAM, idle timeout, network).',
  },
  {
    group: 'VM Workspace & Shell',
    scopes: ['agent'],
    tools: ['exec', 'read_file', 'write_file'],
    notes: 'Run Linux commands and read/write files inside /workspace (isolated VM disk or optional mounted workspace). Shared secrets live in /workspace/.sbx/keys.env.',
  },
  {
    group: 'In-VM Browser',
    scopes: ['agent'],
    tools: ['browser_open', 'browser_click', 'browser_type', 'browser_snapshot', 'screenshot'],
    notes: 'Drive Chromium inside the isolated microVM and capture DOM snapshots or screenshots.',
  },
  {
    group: 'Host Admin (Electron only)',
    scopes: ['host'],
    tools: ['sandbox_images', 'sandbox_register', 'sandbox_new_token', 'sandbox_unregister', 'sandbox_reset_image', 'sandbox_set_workspace'],
    notes: 'Called exclusively by TecAdRiseBot host UI using the sandbox admin key. Never exposed to agents.',
  },
];

const SCOPE_STYLE: Record<CpScope | 'agent' | 'host' | 'sdk' | 'noSandbox' | 'alsoSandbox', { bg: string; fg: string; label: string }> = {
  external: { bg: '#dbe6fd', fg: '#1e3a8a', label: 'external' },
  owner: { bg: '#e8e6fb', fg: '#4c3f91', label: 'owner' },
  runner: { bg: '#e6f4ea', fg: '#1e6b3a', label: 'runner' },
  run: { bg: '#fbdccc', fg: '#9a3412', label: 'run' },
  agent: { bg: '#e6f4ea', fg: '#1e6b3a', label: 'agent VM' },
  host: { bg: '#dbe6fd', fg: '#1e3a8a', label: 'host admin' },
  sdk: { bg: '#e8e6fb', fg: '#4c3f91', label: 'Cursor SDK' },
  alsoSandbox: { bg: '#e6f4ea', fg: '#1e6b3a', label: 'also in Sandbox' },
  noSandbox: { bg: '#fbdccc', fg: '#9a3412', label: 'off in Sandbox' },
};

const CURSOR_SDK_TOOL_GROUPS: Array<{
  group: string;
  scopes: Array<'sdk' | 'alsoSandbox' | 'noSandbox'>;
  tools: string[];
  notes: string;
}> = [
  {
    group: 'Web & Media (Prefer first)',
    scopes: ['sdk', 'alsoSandbox'],
    tools: ['webSearch', 'webFetch', 'generateImage'],
    notes: 'Prefer webSearch/webFetch before Playwright MCP for quick lookups and page reads (use Playwright for JS/interactive/login flows). Prefer generateImage before paid Fal.ai for standard image generation.',
  },
  {
    group: 'Local Files & Shell',
    scopes: ['sdk', 'noSandbox'],
    tools: ['read', 'edit', 'delete', 'ls', 'glob', 'grep', 'shell'],
    notes: 'Direct workspace file and shell tools. Automatically disabled via disallowedTools when Sandbox mode is ON (use tecadrise-sandbox instead).',
  },
  {
    group: 'Code & Diagnostics',
    scopes: ['sdk', 'alsoSandbox'],
    tools: ['semSearch', 'readLints', 'applyAgentDiff'],
    notes: 'Semantic search, linter diagnostics, and diff application inside the agent workspace.',
  },
  {
    group: 'Tasks & Subagents',
    scopes: ['sdk', 'alsoSandbox'],
    tools: ['updateTodos', 'readTodos', 'task', 'askQuestion', 'await'],
    notes: 'In-turn checklists (rendered as the Task list card in chat), subagent spawning (task is disabled in Sandbox), and turn control.',
  },
  {
    group: 'MCP Bridge',
    scopes: ['sdk', 'alsoSandbox'],
    tools: ['mcp'],
    notes: 'Grants access to attached MCP servers (tecadrise Control Plane, tecadrise-sandbox, Connectors, and custom MCPs).',
  },
];

function ControlPlaneToolsTable() {
  return (
    <div style={{ marginTop: 8 }}>
      <p className="hint" style={{ marginBottom: 10 }}>
        All built-in capabilities are served through one Streamable HTTP endpoint (<code>POST http://127.0.0.1:8787/mcp</code> and{' '}
        <code>POST /api/tools/:name</code>) authenticated by role-scoped Bearer tokens:
        {' '}<span style={{ background: '#dbe6fd', color: '#1e3a8a', padding: '1px 6px', borderRadius: 5, fontSize: 11, fontWeight: 600 }}>external</span> (Cursor/Claude/scripts, Settings → MCP),
        {' '}<span style={{ background: '#e8e6fb', color: '#4c3f91', padding: '1px 6px', borderRadius: 5, fontSize: 11, fontWeight: 600 }}>owner</span> (Owner chat / review / fix),
        {' '}<span style={{ background: '#e6f4ea', color: '#1e6b3a', padding: '1px 6px', borderRadius: 5, fontSize: 11, fontWeight: 600 }}>runner</span> (normal chat &amp; routines — cannot modify own Soul/Routines/Workflows), and
        {' '}<span style={{ background: '#fbdccc', color: '#9a3412', padding: '1px 6px', borderRadius: 5, fontSize: 11, fontWeight: 600 }}>run</span> (workflow runner step turns).
      </p>
      <div style={{ border: '1px solid #e3e3e6', borderRadius: 12, overflow: 'hidden', background: '#fff' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: '#f6f6f7', textAlign: 'left', borderBottom: '1px solid #e3e3e6' }}>
              <th style={{ padding: '8px 10px', width: '18%', fontWeight: 600 }}>Group</th>
              <th style={{ padding: '8px 10px', width: '18%', fontWeight: 600 }}>Scopes</th>
              <th style={{ padding: '8px 10px', width: '34%', fontWeight: 600 }}>Tools</th>
              <th style={{ padding: '8px 10px', width: '30%', fontWeight: 600 }}>Purpose</th>
            </tr>
          </thead>
          <tbody>
            {CONTROL_PLANE_TOOL_GROUPS.map((row, idx) => (
              <tr
                key={row.group}
                style={{
                  borderTop: idx === 0 ? 'none' : '1px solid #ececef',
                  verticalAlign: 'top',
                }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 600, color: '#1a1a1a' }}>{row.group}</td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {row.scopes.map((sc) => (
                      <span
                        key={sc}
                        style={{
                          background: SCOPE_STYLE[sc].bg,
                          color: SCOPE_STYLE[sc].fg,
                          padding: '1px 6px',
                          borderRadius: 5,
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        {SCOPE_STYLE[sc].label}
                      </span>
                    ))}
                  </div>
                </td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {row.tools.map((t) => (
                      <code
                        key={t}
                        style={{
                          background: '#f3f3f5',
                          padding: '1px 5px',
                          borderRadius: 4,
                          fontSize: 11.5,
                          color: '#222',
                        }}
                      >
                        {t}
                      </code>
                    ))}
                  </div>
                </td>
                <td style={{ padding: '8px 10px', color: '#55555a', lineHeight: 1.4 }}>{row.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CursorSdkToolsTable() {
  return (
    <div style={{ marginTop: 8 }}>
      <p className="hint" style={{ marginBottom: 10 }}>
        Injected automatically by <code>@cursor/sdk</code> on every Cursor SDK turn (not present in BYOK mode). Agents are instructed to prefer these built-ins first before heavier or paid external MCPs (e.g. <code>webSearch</code>/<code>webFetch</code> before Playwright, <code>generateImage</code> before Fal.ai).
      </p>
      <div style={{ border: '1px solid #e3e3e6', borderRadius: 12, overflow: 'hidden', background: '#fff' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: '#f6f6f7', textAlign: 'left', borderBottom: '1px solid #e3e3e6' }}>
              <th style={{ padding: '8px 10px', width: '18%', fontWeight: 600 }}>Group</th>
              <th style={{ padding: '8px 10px', width: '18%', fontWeight: 600 }}>Availability</th>
              <th style={{ padding: '8px 10px', width: '30%', fontWeight: 600 }}>Tools</th>
              <th style={{ padding: '8px 10px', width: '34%', fontWeight: 600 }}>Purpose &amp; preference</th>
            </tr>
          </thead>
          <tbody>
            {CURSOR_SDK_TOOL_GROUPS.map((row, idx) => (
              <tr
                key={row.group}
                style={{
                  borderTop: idx === 0 ? 'none' : '1px solid #ececef',
                  verticalAlign: 'top',
                }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 600, color: '#1a1a1a' }}>{row.group}</td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {row.scopes.map((sc) => (
                      <span
                        key={sc}
                        style={{
                          background: SCOPE_STYLE[sc].bg,
                          color: SCOPE_STYLE[sc].fg,
                          padding: '1px 6px',
                          borderRadius: 5,
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        {SCOPE_STYLE[sc].label}
                      </span>
                    ))}
                  </div>
                </td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {row.tools.map((t) => (
                      <code
                        key={t}
                        style={{
                          background: '#f3f3f5',
                          padding: '1px 5px',
                          borderRadius: 4,
                          fontSize: 11.5,
                          color: '#222',
                        }}
                      >
                        {t}
                      </code>
                    ))}
                  </div>
                </td>
                <td style={{ padding: '8px 10px', color: '#55555a', lineHeight: 1.4 }}>{row.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SandboxMcpToolsTable() {
  return (
    <div style={{ marginTop: 8 }}>
      <p className="hint" style={{ marginBottom: 10 }}>
        Attached automatically as <code>tecadrise-sandbox</code> (via local proxy <code>/mcp/sandbox/:agentId/:token</code>) whenever Sandbox mode is enabled for an agent. Replaces local Windows file/shell tools with an isolated Cloud Hypervisor Linux microVM.
      </p>
      <div style={{ border: '1px solid #e3e3e6', borderRadius: 12, overflow: 'hidden', background: '#fff' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: '#f6f6f7', textAlign: 'left', borderBottom: '1px solid #e3e3e6' }}>
              <th style={{ padding: '8px 10px', width: '18%', fontWeight: 600 }}>Group</th>
              <th style={{ padding: '8px 10px', width: '14%', fontWeight: 600 }}>Scope</th>
              <th style={{ padding: '8px 10px', width: '36%', fontWeight: 600 }}>Tools</th>
              <th style={{ padding: '8px 10px', width: '32%', fontWeight: 600 }}>Purpose</th>
            </tr>
          </thead>
          <tbody>
            {SANDBOX_TOOL_GROUPS.map((row, idx) => (
              <tr
                key={row.group}
                style={{
                  borderTop: idx === 0 ? 'none' : '1px solid #ececef',
                  verticalAlign: 'top',
                }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 600, color: '#1a1a1a' }}>{row.group}</td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {row.scopes.map((sc) => (
                      <span
                        key={sc}
                        style={{
                          background: SCOPE_STYLE[sc].bg,
                          color: SCOPE_STYLE[sc].fg,
                          padding: '1px 6px',
                          borderRadius: 5,
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        {SCOPE_STYLE[sc].label}
                      </span>
                    ))}
                  </div>
                </td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {row.tools.map((t) => (
                      <code
                        key={t}
                        style={{
                          background: '#f3f3f5',
                          padding: '1px 5px',
                          borderRadius: 4,
                          fontSize: 11.5,
                          color: '#222',
                        }}
                      >
                        {t}
                      </code>
                    ))}
                  </div>
                </td>
                <td style={{ padding: '8px 10px', color: '#55555a', lineHeight: 1.4 }}>{row.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ControlPlaneMcpCard() {
  const [info, setInfo] = useState<{ baseUrl: string; mcpUrl: string; hasToken: boolean } | null>(null);
  const [token, setToken] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    void window.tecapi.controlPlane.status().then(setInfo).catch(() => {});
  }, []);

  const snippet = info
    ? JSON.stringify(
        {
          mcpServers: {
            tecadrise: {
              url: info.mcpUrl,
              headers: { Authorization: `Bearer ${token || '<YOUR_TOKEN>'}` },
            },
          },
        },
        null,
        2
      )
    : '';

  return (
    <div className="connector-block" style={{ marginBottom: 16 }}>
      <div className="connector-row">
        <div>
          <div className="connector-name">Control Plane MCP (External Agents)</div>
          <div className={`connector-state ${info?.hasToken ? 'on' : 'off'}`}>
            {info?.hasToken ? `Active — ${info.mcpUrl}` : `Disabled — generate a Bearer token to connect Cursor IDE, Claude Code, or scripts`}
          </div>
        </div>
        <div className="connector-actions">
          <button
            type="button"
            className="primary"
            onClick={() =>
              void (async () => {
                const res = await window.tecapi.controlPlane.rotateToken();
                setToken(res.token);
                setInfo((cur) => (cur ? { ...cur, hasToken: true, mcpUrl: res.mcpUrl } : { baseUrl: '', mcpUrl: res.mcpUrl, hasToken: true }));
                setNote('New Bearer token saved in secrets.bin.');
              })()
            }
          >
            {info?.hasToken ? 'Rotate token' : 'Generate token'}
          </button>
          {info?.hasToken ? (
            <>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  void (async () => {
                    if (token) {
                      setToken('');
                      return;
                    }
                    const res = await window.tecapi.controlPlane.revealToken();
                    if (!res.token) {
                      setNote('Nothing stored. Generate or rotate the token.');
                      return;
                    }
                    setToken(res.token);
                    setNote('');
                  })()
                }
              >
                {token ? 'Hide' : 'Reveal'}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  void (async () => {
                    await window.tecapi.controlPlane.revokeToken();
                    setToken('');
                    setInfo((cur) => (cur ? { ...cur, hasToken: false } : cur));
                    setNote('Token revoked. External MCP access disabled.');
                  })()
                }
              >
                Revoke
              </button>
            </>
          ) : null}
        </div>
      </div>
      {info?.hasToken ? (
        <div className="connector-fields">
          <p className="hint">
            Paste into Cursor / Claude Code <code>mcp.json</code>, or call <code>POST {info.baseUrl}/api/tools/&lt;tool_name&gt;</code> with the same Bearer header.
            Address any agent as <code>name</code>, <code>name:runner</code>, or <code>name:owner</code>.
          </p>
          <pre style={{ margin: '8px 0', padding: 10, borderRadius: 8, background: '#f6f6f7', fontSize: 12, overflowX: 'auto' }}>
            {snippet}
          </pre>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void navigator.clipboard?.writeText(snippet);
              setNote('Copied mcp.json snippet.');
            }}
          >
            Copy mcp.json
          </button>
        </div>
      ) : null}
      {note ? <p className="status" style={{ marginTop: 6 }}>{note}</p> : null}
    </div>
  );
}

export function SettingsModal({ open, initialTab, highlightConnector, onClose, settings, onRefresh }: Props) {
  const [tab, setTab] = useState<Tab>('general');
  const [archDoc, setArchDoc] = useState<{ name: string; text: string } | null>(null);

  function openArchDoc(name: string) {
    const read =
      name === 'SYSTEM.md'
        ? window.tecapi.settings.getSystemPrompt()
        : name === 'MEMORY.md'
          ? window.tecapi.settings.getSystemMemory()
          : window.tecapi.app.readArchitecture();
    read
      .then((t) => setArchDoc({ name, text: t || `${name} is empty.` }))
      .catch((err) => setArchDoc({ name, text: `Could not read ${name}: ${String(err)}` }));
  }
  const [accountName, setAccountName] = useState(settings?.accountName ?? '');
  const [models, setModels] = useState<{ id: string; displayName: string }[]>([]);
  const [model, setModel] = useState(settings?.selectedModel ?? 'composer-2.5');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [systemDirty, setSystemDirty] = useState(false);
  const [systemMemory, setSystemMemory] = useState('');
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [mcpJson, setMcpJson] = useState(EMPTY_MCP_JSON);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [missedGrace, setMissedGrace] = useState(String(settings?.missedGraceMinutes ?? 15));

  useEffect(() => {
    if (!open) return;
    setTab(initialTab || 'general');
  }, [open, initialTab]);

  // Seed form fields once per open. Re-seeding on every settings refresh wiped unsaved edits.
  const seeded = useRef(false);
  useEffect(() => {
    if (!open) {
      seeded.current = false;
      return;
    }
    if (seeded.current || !settings) return;
    seeded.current = true;
    setAccountName(settings.accountName ?? '');
    setModel(settings.selectedModel ?? 'composer-2.5');
    setMissedGrace(String(settings.missedGraceMinutes ?? 15));
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    void window.tecapi.models.list().then(setModels).catch(() => setModels([]));
    const loadPrompt = window.tecapi.settings.getSystemPrompt;
    if (typeof loadPrompt === 'function') {
      void loadPrompt()
        .then((t) => {
          setSystemPrompt(typeof t === 'string' ? t : '');
          setSystemDirty(false);
        })
        .catch(() => {
          setSystemPrompt('');
        });
    }
    const loadMemory = window.tecapi.settings.getSystemMemory;
    if (typeof loadMemory === 'function') {
      void loadMemory()
        .then((t) => {
          setSystemMemory(typeof t === 'string' ? t : '');
          setMemoryDirty(false);
        })
        .catch(() => {
          setSystemMemory('');
        });
    }
    const loadMcp = window.tecapi.settings.getGlobalMcp;
    if (typeof loadMcp === 'function') {
      void loadMcp()
        .then((t) => setMcpJson(typeof t === 'string' && t.trim() ? t : EMPTY_MCP_JSON))
        .catch(() => setMcpJson(EMPTY_MCP_JSON));
    }
  }, [open]);

  if (!open) return null;

  async function guarded(fn: () => Promise<void>) {
    setStatus('');
    try {
      await fn();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  }

  function saveModel() {
    return guarded(async () => {
    await window.tecapi.settings.setModel(model);
    setStatus(`Default model set to ${model}`);
    await onRefresh();
    });
  }

  function saveMissedGrace() {
    return guarded(async () => {
      const v = await window.tecapi.settings.setMissedGraceMinutes(Number(missedGrace));
      setMissedGrace(String(v));
      await onRefresh();
      setStatus(`Missed routines older than ${v} min are skipped.`);
    });
  }

  function saveName() {
    return guarded(async () => {
    await window.tecapi.settings.setAccountName(accountName.trim() || 'Local user');
    await onRefresh();
    setStatus('Account name updated.');
    });
  }

  async function saveSystem() {
    setSaving(true);
    setStatus('');
    try {
      await window.tecapi.settings.setSystemPrompt(systemPrompt);
      setSystemDirty(false);
      setStatus('SYSTEM.md saved. Next agent turn uses this prompt.');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveMemory() {
    setSaving(true);
    setStatus('');
    try {
      await window.tecapi.settings.setSystemMemory(systemMemory);
      setMemoryDirty(false);
      setStatus('MEMORY.md saved. Next agent turn inlines this file.');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function registerGlobalMcp() {
    if (mcpBusy) return;
    setMcpBusy(true);
    setStatus('');
    try {
      const result = await window.tecapi.settings.registerGlobalMcp(mcpJson);
      setStatus(result.ok ? result.note || 'Registered.' : result.error || 'Register failed');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setMcpBusy(false);
    }
  }

  return (
    <ModalBackdrop onClose={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-layout">
          <nav className="settings-nav">
            <div className="settings-nav-title">Settings</div>
            {(
              [
                ['general', 'General'],
                ['architecture', 'Architecture'],
                ['system', 'System prompt'],
                ['memory', 'System memory'],
                ['mcp', 'MCP'],
                ['keys', 'API Keys'],
                ['byok', 'BYOK'],
                ['connectors', 'Connectors'],
                ['computer', 'Computer'],
                ['usage', 'Usage & Billing'],
                ['updates', 'Updates'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`settings-nav-item ${tab === id ? 'active' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="settings-body">
            <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
              ×
            </button>

            {tab === 'general' && (
              <section>
                <h2>App settings</h2>
          <p className="hint">Global for this install (default model, account). Per-agent name/model use the gear in the chat header. Keys live under API Keys.</p>
                <label className="field">
                  <span>Display name</span>
                  <div className="row">
                    <input value={accountName} onChange={(e) => setAccountName(e.target.value)} />
                    <button type="button" className="primary" onClick={() => void saveName()}>
                      Save
                    </button>
                  </div>
                </label>

                <label className="field">
                  <span>Default model</span>
                  <div className="row">
                    <select value={model} onChange={(e) => setModel(e.target.value)}>
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.displayName}
                        </option>
                      ))}
                      {!models.find((m) => m.id === model) && (
                        <option value={model}>{model}</option>
                      )}
                    </select>
                    <button type="button" className="primary" onClick={() => void saveModel()}>
                      Apply
                    </button>
                  </div>
                </label>

                <label className="field">
                  <span>Missed routine window (minutes)</span>
                  <div className="row">
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={missedGrace}
                      onChange={(e) => setMissedGrace(e.target.value)}
                    />
                    <button type="button" className="primary" onClick={() => void saveMissedGrace()}>
                      Save
                    </button>
                  </div>
                  <p className="hint">
                    All agents. A routine that was due while the app was closed (PC off) still runs on
                    start only if it was due within this many minutes. Older ones are skipped and wait
                    for their next scheduled time.
                  </p>
                </label>

                {status && <p className="status">{status}</p>}
              </section>
            )}

            {tab === 'keys' && <ApiKeysBody settings={settings} onRefresh={onRefresh} />}
            {tab === 'byok' && <ByokBody />}

            {tab === 'system' && (
              <section className="system-prompt-section">
                <h2>System prompt</h2>
                <p className="hint">
                  One global instruction file for all agents: SYSTEM.md in the app root. Each agent
                  turn picks it up.
                </p>
                <textarea
                  className="system-prompt-editor"
                  spellCheck={false}
                  value={systemPrompt}
                  onChange={(e) => {
                    setSystemPrompt(e.target.value);
                    setSystemDirty(true);
                  }}
                />
                <div className="row system-prompt-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={saving}
                    onClick={() => void saveSystem()}
                  >
                    Save
                  </button>
                  {systemDirty && <span className="hint">Unsaved changes</span>}
                </div>
                {status && <p className="status">{status}</p>}
              </section>
            )}

            {tab === 'memory' && (
              <section className="system-prompt-section">
                <h2>System memory</h2>
                <p className="hint">
                  One file for all agents: MEMORY.md in the app root. Inlined every turn. This is
                  how agents use shared vs private memory. The store is the Memory directory under
                  Computer (App data\memory); the prompt also has that path.
                </p>
                <textarea
                  className="system-prompt-editor"
                  spellCheck={false}
                  value={systemMemory}
                  onChange={(e) => {
                    setSystemMemory(e.target.value);
                    setMemoryDirty(true);
                  }}
                />
                <div className="row system-prompt-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={saving}
                    onClick={() => void saveMemory()}
                  >
                    Save
                  </button>
                  {memoryDirty && <span className="hint">Unsaved changes</span>}
                </div>
                {status && <p className="status">{status}</p>}
              </section>
            )}

            {tab === 'connectors' && <ConnectorsBody highlightId={highlightConnector} />}

            {tab === 'mcp' && (
              <section>
                <ControlPlaneMcpCard />
                <h2>Common MCP</h2>
                <p className="hint">
                  Catalog for every agent. Connected apps and these servers attach for every agent.
                  Agent MCP JSON is extra for that agent. Same name: agent JSON wins.
                </p>
                <label className="field">
                  <span>mcpServers</span>
                  <textarea
                    className="mcp-editor"
                    spellCheck={false}
                    value={mcpJson}
                    onChange={(e) => setMcpJson(e.target.value)}
                    placeholder={'{\n  "name": { "command": "npx", "args": ["-y", "pkg"] }\n}\n'}
                  />
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="primary"
                    disabled={mcpBusy}
                    onClick={() => void registerGlobalMcp()}
                  >
                    {mcpBusy ? 'Registering...' : 'Register'}
                  </button>
                </div>
                {status ? <p className="status">{status}</p> : null}
              </section>
            )}

            {tab === 'computer' && (
              <section>
                <h2>Computer</h2>
                <p className="lede">
                  TecAdRiseBot is local-only. Agents run on this Windows PC via the Cursor SDK —
                  there is no remote cloud box or remote desktop control in this app.
                </p>
                <div className="info-card">
                  <div>
                    <strong>This computer</strong>
                    <div className="muted">{settings?.platform || 'win32'}</div>
                  </div>
                  <div className="pill">Local</div>
                </div>
                <label className="field">
                  <span>App data</span>
                  <code className="path">{settings?.userDataPath}</code>
                </label>
                <label className="field">
                  <span>Memory directory</span>
                  <code className="path">{settings?.memoryPath || (settings?.userDataPath ? `${settings.userDataPath}\\memory` : '')}</code>
                  <span className="hint">Shared by all agents. Path is in the prompt. How to use it is MEMORY.md.</span>
                </label>
                <label className="field">
                  <span>Skills directory</span>
                  <code className="path">{settings?.skillsPath || (settings?.userDataPath ? `${settings.userDataPath}\\skills` : '')}</code>
                  <span className="hint">
                    Shared by all agents. One subfolder per skill, with SKILL.md inside. Catalog is injected every turn so &quot;use seo skill&quot; maps to that folder.
                  </span>
                </label>
                <label className="field">
                  <span>Workflow traces</span>
                  <code className="path">
                    {settings?.workflowRunsPath ||
                      (settings?.userDataPath
                        ? `${settings.userDataPath}\\workspaces\\<agentId>\\trace`
                        : '')}
                  </code>
                  <span className="hint">
                    JSONL for this agent: workspaces\&lt;agent id&gt;\trace\&lt;date&gt;_&lt;id&gt;.jsonl (workflow run id or chat message id). Same folder as the workspace.
                  </span>
                </label>
                <div className="row">
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    settings?.userDataPath &&
                    void window.tecapi.app.openPath(settings.userDataPath)
                  }
                >
                  Open data folder
                </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const p = settings?.memoryPath;
                      if (p) void window.tecapi.app.openPath(p);
                    }}
                  >
                    Open memory folder
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const p = settings?.skillsPath;
                      if (p) void window.tecapi.app.openPath(p);
                    }}
                  >
                    Open skills folder
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const base = settings?.userDataPath;
                      if (base) void window.tecapi.app.openPath(`${base}\\workspaces`);
                    }}
                  >
                    Open traces folder
                  </button>
                </div>
              </section>
            )}

            {tab === 'architecture' && (
              <section>
                <h2>
                  Architecture:{' '}
                  <a
                    href="#"
                    className="arch-title-link"
                    onClick={(e) => {
                      e.preventDefault();
                      if (archDoc !== null) setArchDoc(null);
                      else openArchDoc('ARCHITECTURE.md');
                    }}
                  >
                    {archDoc !== null ? `Back to diagram (${archDoc.name})` : 'See ARCHITECTURE.md'}
                  </a>
                </h2>
                {archDoc !== null ? (
                  <MarkdownBody className="arch-doc" text={archDoc.text} />
                ) : (
                  <>
                    <ArchitectureDiagram onOpenDoc={openArchDoc} />
                    <h3 className="arch-sub">Step Workflows</h3>
                    <ArchitectureDiagram
                      svg={workflowsSvg}
                      width={1200}
                      height={600}
                      label="How step workflows work: runner, app checks, owner review and fix"
                    />
                    <h3 className="arch-sub">updateTodos Workflows</h3>
                    <ArchitectureDiagram
                      svg={todosSvg}
                      width={1200}
                      height={520}
                      label="How updateTodos workflows work: routine Prompt list, agent translates to todos, auto-continue"
                    />
                    <h3 className="arch-sub">Control Plane MCP (tecadrise)</h3>
                    <ControlPlaneToolsTable />
                    <h3 className="arch-sub">Cursor SDK tools</h3>
                    <CursorSdkToolsTable />
                    <h3 className="arch-sub">Sandbox MCP (tecadrise-sandbox)</h3>
                    <SandboxMcpToolsTable />
                    <div className="arch-end-space" />
                  </>
                )}
              </section>
            )}

            {tab === 'usage' && <UsageBillingBody />}

            {tab === 'updates' && (
              <UpdatesBody localVersion={settings?.version ?? ''} emphasize={initialTab === 'updates'} />
            )}
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
