import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Agent, ChatMessage, WorkflowRunView } from '../types';
import { WorkflowCard } from './WorkflowCard';
import { MarkdownBody } from './MarkdownBody';
import {
  fmtByokInputBreak,
  fmtTs,
  fmtTurnMeter,
  fmtUsage,
  parseByokInputBreak,
  parseMessageUsage,
  parseTurnMeter,
} from '../lib/usage';
import { fmtUsed, parseUsed } from '../lib/usedHoldings';
import { formatModelLabel } from '../lib/modelOptions';
import { readAgentRuntime, readByokModelId, RUNTIME_BYOK } from '../lib/byok';
import { ownerRoleOverride } from '../lib/workflow/definition';
import { unpackAssistantBody } from '../lib/assistantBody';
import { parseMessageTodos, type TodoItem, type TodoStatus } from '../lib/todos';

export type PendingAttachment = {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl?: string;
};

export type StreamStatus = {
  messageId: string;
  phase: string;
  startedAt: number;
  phaseStartedAt: number;
};

type Props = {
  agent: Agent | null;
  messages: ChatMessage[];
  streamingId: string | null;
  streamStatus?: StreamStatus | null;
  liveTodos?: TodoItem[];
  liveTodoMessageId?: string | null;
  agentRunning?: boolean;
  workflowRuns?: Record<string, WorkflowRunView>;
  onNeedWorkflowRun?: (runId: string) => void;
  onSend: (text: string, attachments: PendingAttachment[], role?: ChatRole) => Promise<void>;
  onStop: () => void | Promise<void>;
  onOpenAgentSettings: (tab?: 'routines' | 'workflows' | 'sandbox') => void;
  onRename?: (name: string) => Promise<void>;
  ownerAgent?: Agent | null;
  userDataPath?: string;
  modalOpen?: boolean;
};

const TODO_MARK: Record<TodoStatus, string> = {
  pending: '[ ]',
  inProgress: '[~]',
  completed: '[x]',
  cancelled: '[-]',
};

function formatElapsedFixed(ms: number): string {
  const safe = Math.max(0, ms);
  const tenths = Math.floor(safe / 100) % 10;
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function LiveStatusBar({
  status,
  compact = false,
}: {
  status: StreamStatus | null;
  compact?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const fallbackStartRef = useRef<number>(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(id);
  }, []);
  const startedAt = status?.startedAt || fallbackStartRef.current;
  const phaseStartedAt = status?.phaseStartedAt || startedAt;
  const totalMs = Math.max(0, now - startedAt);
  const stepMs = Math.max(0, now - phaseStartedAt);
  const label = status?.phase || 'Thinking…';
  return (
    <div className={`live-status-bar${compact ? ' compact' : ''}`} aria-live="polite">
      <span className="live-timer" title="Total elapsed (current step)">
        {formatElapsedFixed(totalMs)} [{formatElapsedFixed(stepMs)}]
      </span>
      <span className="thinking" aria-hidden="true">
        <span className="thinking-dot" />
        <span className="thinking-dot" />
        <span className="thinking-dot" />
      </span>
      <span className="thinking-label">{label}</span>
    </div>
  );
}

function ThinkingSection({
  text,
  streaming,
  agentId,
  userDataPath,
}: {
  text: string;
  streaming: boolean;
  agentId?: string;
  userDataPath?: string;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const el = boxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [open, text]);
  return (
    <div className="think-fold">
      <button
        type="button"
        className={`think-fold-btn${streaming ? ' live' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="think-fold-chevron" aria-hidden="true" />
        Thinking
      </button>
      {open ? (
        <div className="think-fold-body" ref={boxRef}>
          {streaming ? (
            <div className="md-thinking md-thinking-raw">{text}</div>
          ) : (
            <MarkdownBody className="md-thinking" text={text} agentId={agentId} userDataPath={userDataPath} />
          )}
        </div>
      ) : null}
    </div>
  );
}

function workflowRunIdOf(meta: string | null): string | null {
  if (!meta || !meta.includes('"workflow"')) return null;
  try {
    const runId = (JSON.parse(meta) as { workflow?: { runId?: unknown } }).workflow?.runId;
    return typeof runId === 'string' && runId ? runId : null;
  } catch {
    return null;
  }
}

function TodoList({ todos }: { todos: TodoItem[] }) {
  if (!todos.length) return null;
  return (
    <div className="todo-box">
      <div className="todo-head">Task list</div>
      <div className="todo-list">
        {todos.map((t, i) => {
          const st =
            t.status === 'completed'
              ? 'done'
              : t.status === 'inProgress'
                ? 'doing'
                : t.status === 'cancelled'
                  ? 'cancelled'
                  : 'todo';
          return (
            <div key={`${t.id}:${i}`} className={`todo-row ${st}`}>
              <span className="tk">{TODO_MARK[t.status] || '[ ]'}</span>
              <span className="tx">{t.content}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function assistantMetaLine(m: ChatMessage): string {
  const bits: string[] = [];
  let meta: { role?: string; finishedAt?: number; workflow?: { role?: string } } = {};
  try {
    meta = m.meta ? JSON.parse(m.meta) || {} : {};
  } catch {
    /* ignore */
  }
  const wfRole = meta.workflow?.role;
  const role = meta.role === 'owner' || (wfRole && wfRole !== 'runner') ? 'Owner' : 'Runner';
  const ts = meta.finishedAt || m.createdAt;
  if (ts) bits.push(`${role}: ${fmtTs(ts)}`);
  const used = fmtUsed(parseUsed(m.meta));
  if (used) bits.push(used);
  const u = fmtUsage(parseMessageUsage(m.meta));
  if (u) bits.push(u);
  const byok = fmtByokInputBreak(parseByokInputBreak(m.meta));
  if (byok) bits.push(byok);
  else {
    const meter = fmtTurnMeter(parseTurnMeter(m.meta));
    if (meter) bits.push(meter);
  }
  return bits.join(' · ');
}

function fileToPending(file: File): Promise<PendingAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const dataBase64 = result.includes(',') ? result.split(',')[1]! : result;
      const mimeType = file.type || 'application/octet-stream';
      resolve({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name || 'paste.bin',
        mimeType,
        dataBase64,
        previewUrl: mimeType.startsWith('image/') ? result : undefined,
      });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function fitComposer(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  const cs = getComputedStyle(el);
  const lh = Number.parseFloat(cs.lineHeight) || 20;
  const pad =
    (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
  const max = lh * 6 + pad;
  const next = Math.min(el.scrollHeight, max);
  el.style.height = `${next}px`;
}

/** Survives ChatView remount when switching agents (`key={agent.id}`). */
const composerDrafts = new Map<string, { text: string; pending: PendingAttachment[] }>();

type ComposerProps = {
  agentId: string;
  agentName: string;
  /** Separate Owner agent of this runner, null when none is set. */
  ownerName: string | null;
  busy: boolean;
  role: ChatRole;
  onRole: (role: ChatRole) => void;
  onPickOwner: () => void;
  onSend: (text: string, attachments: PendingAttachment[], role?: ChatRole) => Promise<void>;
  onStop: () => void | Promise<void>;
};

/** Runner is this agent (runs workflows). Owner is its separate Owner agent (reviews and fixes, never runs). */
export type ChatRole = 'runner' | 'owner';

function EditableName({ name, onRename }: { name: string; onRename?: (name: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [saving, setSaving] = useState(false);

  async function commit() {
    const next = value.trim();
    if (!next || next === name || !onRename) {
      setValue(name);
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onRename(next);
      setEditing(false);
    } catch (e) {
      window.alert(`Could not rename: ${e instanceof Error ? e.message : String(e)}`);
      setValue(name);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        className="title-name title-name-btn"
        title="Click to rename"
        onClick={() => {
          setValue(name);
          setEditing(true);
        }}
      >
        {name}
      </button>
    );
  }
  return (
    <input
      className="title-name title-name-input"
      value={value}
      autoFocus
      disabled={saving}
      maxLength={60}
      aria-label="Agent name"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void commit();
        } else if (e.key === 'Escape') {
          setValue(name);
          setEditing(false);
        }
      }}
    />
  );
}

/** Owner settings live on the runner: its own model settings plus the Owner row overrides. */
function ownerModelLabel(runner: Agent): string {
  if (readAgentRuntime(runner.config) === RUNTIME_BYOK) return `BYOK · ${readByokModelId(runner.config)}`;
  const o = ownerRoleOverride(runner.config) ?? {};
  return formatModelLabel(o.model || runner.model, { ...runner.config, ...o });
}

const Composer = memo(function Composer({
  agentId,
  agentName,
  ownerName,
  busy,
  role,
  onRole,
  onPickOwner,
  onSend,
  onStop,
}: ComposerProps) {
  const [sendNote, setSendNote] = useState('');
  const saved = composerDrafts.get(agentId);
  const [draft, setDraft] = useState(saved?.text ?? '');
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<PendingAttachment[]>(saved?.pending ?? []);
  const [sendError, setSendError] = useState('');
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const asOwner = role === 'owner';

  useEffect(() => {
    composerDrafts.set(agentId, { text: draft, pending });
  }, [agentId, draft, pending]);

  useEffect(() => {
    const el = taRef.current;
    if (el) fitComposer(el);
    if (busy) return;
    el?.focus();
  }, [busy, agentId]);

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    try {
      const next = await Promise.all(list.map(fileToPending));
      setPending((prev) => [...prev, ...next]);
      setSendError('');
    } catch (e) {
      setSendError(`Could not read file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const hasDraft = draft.trim().length > 0 || pending.length > 0;
  const canSend = hasDraft && !sending;
  const showStop = busy && !hasDraft;

  async function submit() {
    const text = draft.trim();
    if ((!text && pending.length === 0) || sending) return;
    const attachments = pending;
    const mustStop = busy && !(asOwner && ownerName);
    composerDrafts.delete(agentId);
    setDraft('');
    setPending([]);
    const el = taRef.current;
    if (el) el.style.height = 'auto';
    setSending(true);
    setSendError('');
    setSendNote('');
    const restore = (e: unknown) => {
      setSendError(`Message not sent: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': /, '') : String(e)}`);
      setDraft((cur) => cur || text);
      setPending((cur) => (cur.length ? cur : attachments));
    };
    try {
      if (mustStop) await onStop();
      if (asOwner) {
        if (ownerName) setSendNote(`Sent to owner ${ownerName}. The reply appears in its chat.`);
        onSend(text, attachments, 'owner').catch(restore);
      } else {
        onSend(text, attachments).catch(restore);
      }
    } catch (e) {
      restore(e);
    } finally {
      setSending(false);
      taRef.current?.focus();
    }
  }

  return (
    <div className="composer-wrap">
      {sendError ? <div className="composer-error">{sendError}</div> : null}
      {!sendError && sendNote ? <div className="composer-note">{sendNote}</div> : null}
      {pending.length > 0 && (
        <div className="attach-chips" aria-label="Pending attachments">
          {pending.map((p) => (
            <div key={p.id} className="attach-chip">
              {p.previewUrl ? (
                <img src={p.previewUrl} alt={p.name} className="attach-thumb" />
              ) : (
                <span className="attach-file-icon">F</span>
              )}
              <span className="attach-name" title={p.name}>
                {p.name}
              </span>
              <button
                type="button"
                className="attach-remove"
                title="Remove"
                aria-label={`Remove ${p.name}`}
                onClick={() => setPending((prev) => prev.filter((x) => x.id !== p.id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="composer">
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="composer-icon"
          title="Attach file"
          aria-label="Attach file"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className="composer-target" role="radiogroup" aria-label="Role">
          <button
            type="button"
            role="radio"
            aria-checked={!asOwner}
            className={!asOwner ? 'active' : ''}
            title={`Send to runner ${agentName}`}
            onClick={() => onRole('runner')}
          >
            Runner
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={asOwner}
            className={asOwner ? 'active' : ''}
            title={ownerName ? `Send to owner ${ownerName}` : 'Send with the Owner model, mode and effort'}
            onClick={() => onRole('owner')}
          >
            Owner
          </button>
        </div>
        <textarea
          ref={taRef}
          className="composer-input"
          placeholder={asOwner ? `Message owner ${ownerName ?? agentName}` : `Message runner ${agentName}`}
          value={draft}
          rows={1}
          onChange={(e) => {
            setDraft(e.target.value);
            fitComposer(e.target);
          }}
          onPaste={(e) => {
            const items = e.clipboardData?.items;
            if (!items?.length) return;
            const files: File[] = [];
            for (const item of Array.from(items)) {
              if (item.kind === 'file') {
                const f = item.getAsFile();
                if (f) files.push(f);
              }
            }
            if (files.length) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (hasDraft && !sending) void submit();
            }
          }}
        />
        <button type="button" className="composer-icon" title="Voice (stub)" disabled>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="1.8" />
            <path
              d="M5 11a7 7 0 0 0 14 0M12 18v3"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <button
          type="button"
          className={`send-btn${showStop ? ' stop' : ''}${!showStop && !canSend ? ' idle' : ''}`}
          aria-disabled={!showStop && !canSend}
          onClick={() => {
            if (showStop) void onStop();
            else if (canSend) void submit();
          }}
        >
          {showStop ? 'Stop' : 'Send'}
        </button>
      </div>
    </div>
  );
});

const chatRoleCache = new Map<string, ChatRole>();
/** "file:///c%3A/x%20y.html" -> "file:///c:/x y.html" */
function readableUrl(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

/** 300000 -> "5m" */
function shortDuration(ms: number): string {
  if (ms >= 86_400_000 && ms % 86_400_000 === 0) return `${ms / 86_400_000}d`;
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${Math.round(ms / 1000)}s`;
}

/** Short label: the file or last path part, else the host. */
function pageName(url: string): string {
  const path = readableUrl(url).replace(/[?#].*$/, '').replace(/\/+$/, '');
  return path.slice(path.lastIndexOf('/') + 1) || url;
}

const browserOpenCache = new Map<string, boolean>();
const chatScrollByAgent = new Map<string, { top: number; stick: boolean }>();

function saveChatScroll(agentId: string | undefined, el: HTMLDivElement | null): void {
  if (!agentId || !el) return;
  const stick = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  chatScrollByAgent.set(agentId, { top: el.scrollTop, stick });
}

function applyChatScroll(
  agentId: string | undefined,
  el: HTMLDivElement | null,
  bottomEl: HTMLDivElement | null
): void {
  if (!agentId || !el) return;
  const saved = chatScrollByAgent.get(agentId);
  if (!saved || saved.stick) {
    bottomEl?.scrollIntoView({ behavior: 'auto' });
    return;
  }
  el.scrollTop = saved.top;
}

function readStoredChatRole(agentId: string | undefined): ChatRole {
  if (!agentId) return 'runner';
  const cached = chatRoleCache.get(agentId);
  if (cached) return cached;
  try {
    return window.localStorage.getItem(`tecadrise:chatRole:${agentId}`) === 'owner'
      ? 'owner'
      : 'runner';
  } catch {
    return 'runner';
  }
}

function writeStoredChatRole(agentId: string | undefined, role: ChatRole): void {
  if (!agentId) return;
  chatRoleCache.set(agentId, role);
  try {
    if (role === 'owner') window.localStorage.setItem(`tecadrise:chatRole:${agentId}`, 'owner');
    else window.localStorage.removeItem(`tecadrise:chatRole:${agentId}`);
  } catch {
    /* ignore */
  }
}

function readStoredBrowserOpen(agentId: string | undefined): boolean {
  if (!agentId) return false;
  const cached = browserOpenCache.get(agentId);
  if (cached !== undefined) return cached;
  try {
    return window.localStorage.getItem(`tecadrise:browserOpen:${agentId}`) === '1';
  } catch {
    return false;
  }
}

function writeStoredBrowserOpen(agentId: string | undefined, open: boolean): void {
  if (!agentId) return;
  browserOpenCache.set(agentId, open);
  try {
    if (open) window.localStorage.setItem(`tecadrise:browserOpen:${agentId}`, '1');
    else window.localStorage.removeItem(`tecadrise:browserOpen:${agentId}`);
  } catch {
    /* ignore */
  }
}

export function ChatView({
  agent,
  messages,
  streamingId,
  streamStatus = null,
  liveTodos = [],
  liveTodoMessageId = null,
  agentRunning = false,
  workflowRuns = {},
  onNeedWorkflowRun,
  onSend,
  onStop,
  onOpenAgentSettings,
  onRename,
  ownerAgent = null,
  userDataPath,
  modalOpen = false,
}: Props) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const [role, setRole] = useState<ChatRole>(() => readStoredChatRole(agent?.id));
  useEffect(() => {
    writeStoredChatRole(agent?.id, role);
  }, [agent?.id, role]);
  const handleRoleChange = (next: ChatRole) => {
    writeStoredChatRole(agent?.id, next);
    setRole(next);
  };
  const [sandboxActive, setSandboxActive] = useState(false);
  const [sandboxHealth, setSandboxHealth] = useState<{ reachable: boolean; error?: string }>({ reachable: true });
  const [nextRun, setNextRun] = useState<{ at: number | null; afterRunMs: number | null } | null>(null);
  useEffect(() => {
    const id = agent?.id;
    setNextRun(null);
    if (!id) return;
    let alive = true;
    const load = () =>
      void window.tecapi.routines
        .next(id)
        .then((n) => {
          if (alive) setNextRun(n);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, 5000); // same pace as the scheduler
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [agent?.id, modalOpen]);
  const [browserOpen, setBrowserOpen] = useState<boolean>(() => readStoredBrowserOpen(agent?.id));
  useEffect(() => {
    writeStoredBrowserOpen(agent?.id, browserOpen);
  }, [agent?.id, browserOpen]);
  const toggleBrowserOpen = () => {
    setBrowserOpen((prev) => {
      const next = !prev;
      if (next) saveChatScroll(agent?.id, transcriptRef.current);
      writeStoredBrowserOpen(agent?.id, next);
      return next;
    });
  };
  const [browserUrlInput, setBrowserUrlInput] = useState('');
  const [recentOpen, setRecentOpen] = useState(false);
  const [browserError, setBrowserError] = useState('');
  const [browserState, setBrowserState] = useState<{
    visible: boolean;
    url: string;
    title: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    history?: string[];
    error?: string;
  }>({ visible: false, url: '', title: '', canGoBack: false, canGoForward: false, loading: false });
  const browserHostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!agent?.id) return;
    let alive = true;
    void window.tecapi.browser
      .getUrl(agent.id)
      .then((u) => {
        if (alive && u) setBrowserUrlInput(u);
      })
      .catch(() => {});
    const off = window.tecapi.browser.onState((st) => {
      if (!alive) return;
      if (st.agentId && st.agentId !== agent.id) return;
      setBrowserState(st);
      if (st.url) setBrowserUrlInput(st.url);
      if (st.error) setBrowserError(st.error);
      else setBrowserError('');
    });
    return () => {
      alive = false;
      off();
      void window.tecapi.browser.hide().catch(() => {});
    };
  }, [agent?.id]);

  useEffect(() => {
    if (!agent?.id) return;
    if (!browserOpen || modalOpen) {
      void window.tecapi.browser.hide().catch(() => {});
      return;
    }
    const el = browserHostRef.current;
    if (!el) return;
    const readBounds = () => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    };
    const syncBounds = () => {
      const b = readBounds();
      if (b.width > 10 && b.height > 10) void window.tecapi.browser.setBounds(b).catch(() => {});
    };
    const b0 = readBounds();
    void window.tecapi.browser
      .open({ agentId: agent.id, bounds: b0 })
      .then((st) => {
        if (st) {
          setBrowserState(st);
          if (st.url) setBrowserUrlInput(st.url);
        }
      })
      .catch(() => {});
    const ro = new ResizeObserver(syncBounds);
    ro.observe(el);
    window.addEventListener('resize', syncBounds);
    const blockLeakedWheel = (e: WheelEvent) => {
      const r = el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('wheel', blockLeakedWheel, { capture: true, passive: false });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      window.removeEventListener('wheel', blockLeakedWheel, { capture: true });
    };
  }, [agent?.id, browserOpen, modalOpen]);

  // Esc leaves the embedded browser: from our toolbar (keydown) or from inside the page (browser:escape).
  useEffect(() => {
    if (!browserOpen || modalOpen) return;
    const backToChat = () => setBrowserOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      // Other text fields (e.g. renaming an agent in the sidebar) keep their own Esc.
      if (t?.closest('input, textarea') && !t.closest('.agent-browser-pane')) return;
      backToChat();
    };
    window.addEventListener('keydown', onKey);
    const off = window.tecapi.on('browser:escape', backToChat);
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, [browserOpen, modalOpen]);

  function submitBrowserUrl(raw: string) {
    if (!agent?.id) return;
    const el = browserHostRef.current;
    const r = el?.getBoundingClientRect();
    const bounds = r ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined;
    setBrowserError('');
    void window.tecapi.browser
      .navigate({ agentId: agent.id, url: raw, bounds })
      .then((res) => {
        if (!res.ok) setBrowserError(res.error || 'Invalid URL');
        else if (res.state) {
          setBrowserState(res.state);
          if (res.state.url) setBrowserUrlInput(res.state.url);
        }
      })
      .catch((e) => setBrowserError(e instanceof Error ? e.message : String(e)));
  }
  const effectiveRole: ChatRole = role;

  useEffect(() => {
    const id = agent?.id;
    if (!id) {
      setSandboxActive(false);
      return;
    }
    let alive = true;
    void window.tecapi.sandbox
      .isActive(id)
      .then((on) => {
        if (!alive) return;
        setSandboxActive(Boolean(on));
        if (on) {
          void window.tecapi.sandbox
            .health()
            .then((h) => {
              if (alive && h) setSandboxHealth({ reachable: Boolean(h.reachable), error: h.error });
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (alive) setSandboxActive(false);
      });
    const offChanged = window.tecapi.on('sandbox:changed', (payload) => {
      const p = payload as { agentId?: string; active?: boolean } | null;
      if (p && p.agentId === id) {
        const on = Boolean(p.active);
        setSandboxActive(on);
        if (on) {
          void window.tecapi.sandbox
            .health(true)
            .then((h) => {
              if (alive && h) setSandboxHealth({ reachable: Boolean(h.reachable), error: h.error });
            })
            .catch(() => {});
        }
      }
    });
    const offHealth = window.tecapi.on('sandbox:health', (payload) => {
      const h = payload as { reachable?: boolean; error?: string } | null;
      if (alive && h && typeof h.reachable === 'boolean') {
        setSandboxHealth({ reachable: h.reachable, error: h.error });
      }
    });
    return () => {
      alive = false;
      offChanged();
      offHealth();
    };
  }, [agent?.id]);
  /** Follow new output only while the user is at the bottom, so reading older messages is not interrupted. */
  const stickToBottom = useRef(chatScrollByAgent.get(agent?.id || '')?.stick !== false);
  const lastMessageId = messages[messages.length - 1]?.id;
  const lastRole = messages[messages.length - 1]?.role;

  useEffect(() => {
    if (lastRole === 'user') stickToBottom.current = true;
  }, [lastMessageId, lastRole]);

  useLayoutEffect(() => {
    if (browserOpen) return;
    if (stickToBottom.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
      return;
    }
    applyChatScroll(agent?.id, transcriptRef.current, bottomRef.current);
  }, [agent?.id, messages, streamingId, browserOpen]);

  useEffect(() => {
    const id = agent?.id;
    return () => saveChatScroll(id, transcriptRef.current);
  }, [agent?.id]);

  const wfRunIdOf = new Map<string, string>();
  const wfLastMsg = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const runId = workflowRunIdOf(m.meta);
    if (!runId) continue;
    wfRunIdOf.set(m.id, runId);
    wfLastMsg.set(runId, m.id);
  }

  useEffect(() => {
    if (!onNeedWorkflowRun) return;
    for (const runId of new Set(wfRunIdOf.values())) {
      if (!workflowRuns[runId]) onNeedWorkflowRun(runId);
    }
  });

  if (!agent) {
    return (
      <main className="chat">
        <div className="chat-empty">Select or create an agent to start chatting.</div>
      </main>
    );
  }

  const busy = !!streamingId || agentRunning;
  const nextLabel = !nextRun
    ? ''
    : nextRun.at === null
      ? ` · Next: ${shortDuration(nextRun.afterRunMs || 0)} after this run`
      : ` · Next: ${nextRun.at <= Date.now() + 5000 ? 'now' : fmtTs(nextRun.at)}`;

  return (
    <main className="chat">
      <header className="chat-header">
        <div className="chat-title">
          <div className="avatar sm" style={{ background: agent.color }}>
            {agent.name.slice(0, 2).toUpperCase()}
          </div>
          <div>
            <EditableName key={agent.id} name={agent.name} onRename={onRename} />
            <div className="title-sub">
              {effectiveRole === 'owner'
                ? `Owner${ownerAgent ? ` ${ownerAgent.name}` : ''} · ${ownerModelLabel(agent)}`
                : readAgentRuntime(agent.config) === RUNTIME_BYOK
                  ? `Runner · BYOK · ${readByokModelId(agent.config)}`
                  : `Runner · ${formatModelLabel(agent.model, agent.config)}`}
              {nextLabel}
            </div>
          </div>
        </div>
        <div className="header-actions">
          {sandboxActive ? (
            <button
              type="button"
              className={`sandbox-header-badge${sandboxHealth.reachable ? '' : ' down'}`}
              onClick={() => {
                if (!sandboxHealth.reachable) void window.tecapi.sandbox.health(true);
                onOpenAgentSettings('sandbox');
              }}
              title={
                sandboxHealth.reachable
                  ? "Sandbox isolation is ON — commands and files run in this agent's microVM"
                  : `Sandbox MCP is unreachable${sandboxHealth.error ? `: ${sandboxHealth.error}` : ' — start sandbox-mcp or check Settings → Connectors'}`
              }
              aria-label={sandboxHealth.reachable ? 'Sandbox mode active' : 'Sandbox MCP unreachable'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M12 3L4 6.5V12c0 5 3.4 8.7 8 10 4.6-1.3 8-5 8-10V6.5L12 3Z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                {sandboxHealth.reachable ? (
                  <path
                    d="M9 12.2l2 2 4-4.2"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : (
                  <>
                    <path d="M12 8.5v4.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <circle cx="12" cy="15.7" r="1" fill="currentColor" />
                  </>
                )}
              </svg>
              <span>Sandbox</span>
            </button>
          ) : null}
          <button
            type="button"
            className={`icon-btn${browserOpen ? ' active' : ''}`}
            onClick={toggleBrowserOpen}
            title={browserOpen ? 'Switch back to chat' : 'Open embedded browser (VNC / local HTML / web)'}
            aria-label={browserOpen ? 'Switch back to chat' : 'Open embedded browser'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" />
              <path d="M3.6 9h16.8M3.6 15h16.8" stroke="currentColor" strokeWidth="1.6" />
              <ellipse cx="12" cy="12" rx="4.2" ry="9" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onOpenAgentSettings('workflows')}
            title="Workflows"
            aria-label="Workflows"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path
                d="M7 9h6M7 12h10M7 15h8"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M16 8l1.5 1.5 3-3.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onOpenAgentSettings('routines')}
            title="Routines"
            aria-label="Routines"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.8" />
              <path d="M12 8v4.2L15 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void window.tecapi.agents.openWorkspace(agent.id)}
            title="Open agent workspace"
            aria-label="Open agent workspace"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4.2c.4 0 .8.2 1.1.5l1.2 1.2c.3.3.7.5 1.1.5H18.5A2.5 2.5 0 0 1 21 9.7v6.8A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onOpenAgentSettings()}
            title="Agent settings"
            aria-label="Agent settings"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <path
                d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.3.6.9 1 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </header>

      {browserOpen ? (
        <div className="agent-browser-pane">
          <form
            className="agent-browser-bar"
            onSubmit={(e) => {
              e.preventDefault();
              submitBrowserUrl(browserUrlInput);
            }}
          >
            <button
              type="button"
              className="icon-btn"
              disabled={!browserState.canGoBack}
              onClick={() => void window.tecapi.browser.nav('back')}
              title="Back"
              aria-label="Back"
            >
              ←
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!browserState.canGoForward}
              onClick={() => void window.tecapi.browser.nav('forward')}
              title="Forward"
              aria-label="Forward"
            >
              →
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void window.tecapi.browser.nav(browserState.loading ? 'stop' : 'reload')}
              title={browserState.loading ? 'Stop' : 'Reload'}
              aria-label={browserState.loading ? 'Stop' : 'Reload'}
            >
              {browserState.loading ? '✕' : '↻'}
            </button>
            <input
              type="text"
              className="agent-browser-url"
              spellCheck={false}
              value={browserUrlInput}
              onChange={(e) => setBrowserUrlInput(e.target.value)}
              onFocus={() => setRecentOpen(true)}
              onClick={() => setRecentOpen(true)}
              onBlur={() => setRecentOpen(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setRecentOpen(false);
                // First Esc closes the list, the next one goes back to chat.
                if (e.key === 'Escape' && recentOpen && browserState.history?.length) {
                  e.preventDefault();
                  setRecentOpen(false);
                }
              }}
              placeholder="http://localhost:6080  ·  file:///C:/.../dashboard.html  ·  https://..."
            />
            <button type="submit" className="secondary">
              Go
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!browserState.url && !browserUrlInput.trim()}
              onClick={() => void window.tecapi.browser.nav('openExternal')}
              title="Open in default browser"
              aria-label="Open in default browser"
            >
              ↗
            </button>
          </form>
          {/* In the layout, not floating: the embedded page is a native view that would cover a floating list. */}
          {recentOpen && browserState.history?.length ? (
            <ul className="agent-browser-recent" aria-label="Recent pages">
              {browserState.history.map((url) => (
                <li key={url}>
                  <button
                    type="button"
                    title={readableUrl(url)}
                    // Keep focus in the address bar, otherwise the list closes before the click lands.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      (document.activeElement as HTMLElement | null)?.blur();
                      submitBrowserUrl(url);
                    }}
                  >
                    <strong>{pageName(url)}</strong>
                    <span>{readableUrl(url)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {browserError ? <div className="agent-browser-error">{browserError}</div> : null}
          <div ref={browserHostRef} className="agent-browser-host">
            {!browserState.visible ? (
              <div className="agent-browser-empty">
                <h3>Embedded Browser for {agent.name}</h3>
                <p>
                  Enter any <code>http://</code>, <code>https://</code>, or <code>file://</code> URL (or a local Windows path like{' '}
                  <code>C:\...\dashboard.html</code>) above.
                </p>
                <p className="muted">The last visited URL is saved automatically for this agent.</p>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <>
      <div
        ref={transcriptRef}
        className="transcript"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          saveChatScroll(agent.id, el);
        }}
      >
        {messages.length === 0 && (
          <div className="welcome">
            <h2>Chat with {agent.name}</h2>
            <p>
              Turns run on this PC through the Cursor SDK. Connected apps are available to every agent.
              Secrets stay in Settings → API Keys. Use the gear for Soul and model.
            </p>
          </div>
        )}
        {messages.filter((m) => !m.agentId || m.agentId === agent.id).map((m) => {
          const todos =
            m.id === liveTodoMessageId && liveTodos.length ? liveTodos : parseMessageTodos(m.meta);
          const wfRunId = wfRunIdOf.get(m.id);
          const wfRun = wfRunId ? workflowRuns[wfRunId] : undefined;
          if (!m.content && !todos.length && !wfRun && m.id !== streamingId) return null;
          const metaLine = m.role === 'assistant' ? assistantMetaLine(m) : '';
          const parts = m.role === 'assistant' ? unpackAssistantBody(m.content || '') : null;
          return (
            <div key={m.id} className={`bubble-row ${m.role}`}>
              <div className={`bubble ${m.role} ${streamingId === m.id ? 'streaming' : ''}`}>
                {m.role === 'interbot' && <div className="badge">Inter-bot</div>}
                {m.role === 'assistant' ? (
                  <>
                    {parts?.thinking ? (
                      <ThinkingSection
                        text={parts.thinking}
                        streaming={streamingId === m.id}
                        agentId={agent.id}
                        userDataPath={userDataPath}
                      />
                    ) : null}
                    {wfRun ? <WorkflowCard run={wfRun} compact={wfLastMsg.get(wfRun.id) !== m.id} /> : null}
                    <TodoList todos={todos} />
                    {parts?.answer ? (
                      <MarkdownBody text={parts.answer} agentId={agent.id} userDataPath={userDataPath} />
                    ) : null}
                    {streamingId === m.id ? (
                      <LiveStatusBar
                        status={streamStatus && streamStatus.messageId === m.id ? streamStatus : streamStatus}
                        compact
                      />
                    ) : null}
                    {metaLine ? (
                      <div className="msg-time" title={metaLine}>
                        {metaLine}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <MarkdownBody
                    className="md-user"
                    text={m.content}
                    agentId={agent.id}
                    userDataPath={userDataPath}
                  />
                )}
              </div>
            </div>
          );
        })}
        {streamingId && !messages.some((m) => m.id === streamingId) ? (
          <div className="bubble-row assistant thinking-row" aria-live="polite">
            <div className="bubble assistant streaming">
              <div className="bubble-text">
                <LiveStatusBar
                  status={streamStatus && streamStatus.messageId === streamingId ? streamStatus : streamStatus}
                />
              </div>
            </div>
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>

      <Composer
        agentId={agent.id}
        agentName={agent.name}
        ownerName={ownerAgent?.name ?? null}
        busy={busy}
        role={effectiveRole}
        onRole={handleRoleChange}
        onPickOwner={() => onOpenAgentSettings()}
        onSend={onSend}
        onStop={onStop}
      />
        </>
      )}
    </main>
  );
}
