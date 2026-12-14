'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { safeWebsite } from '@/components/list/links';
import {
  adminCardOpen,
  adminDecideCard,
  adminDupHistory,
  adminForgetNotDuplicate,
  adminOwnerMinutes7d,
  adminQueue,
  adminUnmergeEvent,
  toDataError,
  userMessage,
  type CardDecision,
  type CardKind,
  type DupHistoryRow,
  type QueueCard,
} from '@/lib/data';
import { formatRange } from '@/lib/time/pacific';
import { ago, minutes, nowMs } from './format';
import DupHistory, { withUndone } from './DupHistory';
import DupPair, { whenText } from './DupPair';
import HeldRunCard from './HeldRunCard';
import { createRequestGate, gated } from './requestGate';
import { canDecide, initialQueueState, openCount, queueReducer, reviewSeconds } from './queueState';

const TZ = 'America/Los_Angeles';

const KIND_LABEL: Record<CardKind, string> = {
  event: 'New event',
  possible_duplicate: 'Possible duplicate',
  held_run: 'Held run',
  source_budget: 'Source limit',
};

/** The buttons each kind offers, in order. The first is the main action. */
const ACTIONS: Record<CardKind, { decision: CardDecision; label: string; danger?: boolean }[]> = {
  event: [{ decision: 'approve', label: 'Approve' }, { decision: 'reject', label: 'Reject', danger: true }],
  possible_duplicate: [{ decision: 'merge', label: 'Merge' }, { decision: 'distinct', label: 'Not the same' }],
  held_run: [{ decision: 'accept', label: 'Accept' }, { decision: 'discard', label: 'Discard', danger: true }],
  source_budget: [{ decision: 'ack', label: 'Got it' }],
};

const DUP_HELP: Partial<Record<CardDecision, string>> = {
  merge: "Keeps A, the older listing; B's sources move to it.",
  distinct: "We won't ask about these two again. Different titles at one place: covers future dates too (Ask again below).",
};

type Filter = 'all' | 'new' | 'dup' | 'held';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'new', label: 'New events' },
  { id: 'dup', label: 'Possible duplicates' },
  { id: 'held', label: 'Held runs' },
];
const FILTER_KIND: Record<Exclude<Filter, 'all'>, CardKind> = { new: 'event', dup: 'possible_duplicate', held: 'held_run' };

/** The head of a pair, as in the mockup: "2 listings · {shared venue}", else "2 listings · {newer title}". Full titles stay in the A/B columns. */
const pairTitle = (card: QueueCard): string => {
  const a = card.otherEvent?.venue?.trim();
  const b = card.event?.venue?.trim();
  const shared = a && b && a.toLowerCase() === b.toLowerCase() ? b : null;
  return `2 listings · ${shared ?? card.event?.title ?? card.otherEvent?.title ?? ''}`;
};

/** One toast in the stack. It owns its operation id and its action (Undo), which reports success text or throws; a completion only
 *  ever updates the toast with its own id. */
interface ToastState {
  op: number;
  text: string;
  run?: () => Promise<string>;
  pending: boolean;
  /** The action failed with busy or a network error and is offered again as Retry: never auto-expires, never dropped. */
  retry: boolean;
}

const TOAST_MS = 7000;
const TOAST_MAX = 3;
/** Failures worth another try (A5-2): busy and network errors (fetch failure, or an error we cannot classify). */
const RETRYABLE = new Set(['busy', 'network', 'unknown']);
/** Room for a new toast: drop the oldest plain toast first, then the oldest idle one. Never dropped: pending and retryable toasts, the
 *  newest (just added) and the one holding focus (`keep`). When nothing else can go, the stack stays above 3 for now (A6-1). */
function trimToasts(ts: ToastState[], keep: (t: ToastState) => boolean): ToastState[] {
  const out = [...ts];
  const newest = out.at(-1)?.op;
  const free = (t: ToastState) => t.op !== newest && !t.pending && !t.retry && !keep(t);
  while (out.length > TOAST_MAX) {
    let i = out.findIndex((t) => free(t) && !t.run);
    if (i < 0) i = out.findIndex(free);
    if (i < 0) break;
    out.splice(i, 1);
  }
  return out;
}
const visibleCards = (cards: QueueCard[], f: Filter): QueueCard[] => (f === 'all' ? cards : cards.filter((c) => c.kind === FILTER_KIND[f]));
const byAttr = (root: ParentNode | null, attr: string, value: string): HTMLElement | null =>
  (Array.from(root?.querySelectorAll(`[${attr}]`) ?? []) as HTMLElement[]).find((el) => el.getAttribute(attr) === value) ?? null;

interface CardProps {
  card: QueueCard;
  open: boolean;
  busy: boolean;
  error: string;
  now: number;
  onToggle(): void;
  onDecide(decision: CardDecision, reason: string): void;
}

function Card({ card, open, busy, error, now, onToggle, onDecide }: CardProps) {
  const [reason, setReason] = useState('');
  const ev = card.event;
  const isDup = card.kind === 'possible_duplicate' && !!card.event && !!card.otherEvent;
  const title = isDup ? pairTitle(card) : (ev?.title ?? (card.kind === 'held_run' ? 'Held ingest run' : 'Source reached its card limit'));
  const when = ev ? (isDup ? whenText(ev) : formatRange(ev.startsAt, ev.endsAt, TZ)) : `opened ${ago(card.createdAt, now)}`;
  return (
    <li className="qcard" data-card-id={card.id}>
      <button type="button" className="qhead" aria-expanded={open} onClick={onToggle}>
        <span className="pill">{KIND_LABEL[card.kind]}</span>
        <span className="qt">
          <strong>{title}</strong>
          <span className="src-meta">{when}</span>
        </span>
      </button>
      {open && (
        <div className="qbody">
          {isDup && ev && card.otherEvent && (
            <DupPair match={card.match} a={card.otherEvent} b={ev} aSources={card.otherSources} bSources={card.sources} />
          )}
          {!isDup && ev && (
            <div className="qev">
              <p className="qline">
                {[ev.venue, ev.address ?? ev.town].filter(Boolean).join(', ') || 'No place listed'}
                {ev.area ? ` · ${ev.area}` : ''}
              </p>
              {ev.summary && <p>{ev.summary}</p>}
              <p className="src-meta">
                {ev.categories.join(', ') || 'no category'} · {ev.priceKind} · {ev.age}
                {ev.confidence !== null ? ` · confidence ${ev.confidence}` : ''}
                {ev.lockedFields.length > 0 ? ` · locked: ${ev.lockedFields.join(', ')}` : ''}
              </p>
              {[ev.organizerUrl, ev.ticketUrl].map((u, i) => {
                const href = safeWebsite(u);
                return href ? (
                  <p key={i} className="src-meta">
                    <a href={href} target="_blank" rel="nofollow ugc noopener noreferrer">{i === 0 ? 'Organizer page' : 'Tickets'}</a>
                  </p>
                ) : null;
              })}
            </div>
          )}
          {!isDup && card.sources.length > 0 && (
            <div>
              <h4>Seen at</h4>
              <ul className="plain">
                {card.sources.map((s, i) => {
                  const href = safeWebsite(s.sourceUrl);
                  return (
                    <li key={i}>
                      {href ? <a href={href} target="_blank" rel="nofollow ugc noopener noreferrer">{s.name}</a> : s.name}{' '}
                      <span className="src-meta">{s.class} · {s.trust}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {!isDup && card.otherEvent && (
            <div>
              <h4>Possibly the same as</h4>
              <p>{card.otherEvent.title}</p>
              <p className="src-meta">{formatRange(card.otherEvent.startsAt, null, TZ)} · {card.otherEvent.status}</p>
            </div>
          )}
          {!isDup && card.duplicates.length > 0 && (
            <div>
              <h4>Same day</h4>
              <ul className="plain">
                {card.duplicates.map((d) => (
                  <li key={d.id}>{d.title} <span className="src-meta">{formatRange(d.startsAt, null, TZ)} · {d.status}</span></li>
                ))}
              </ul>
            </div>
          )}
          {card.heldRun && <HeldRunCard run={card.heldRun} />}
          {card.kind === 'source_budget' && <p>This source raised more review cards than its weekly limit two weeks in a row. It is still being read; if the cards are noise, change its trust on the Sources tab.</p>}
          <label className="lbl">
            Reason (optional)
            <input className="field" type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {error && <p className="err" role="alert">{error}</p>}
          <div className={isDup ? 'acts' : 'row'}>
            {ACTIONS[card.kind].map((a, i) => {
              const button = (
                <button
                  key={a.decision}
                  type="button"
                  className={`btn ${i === 0 ? 'primary' : 'ghost'}`}
                  disabled={busy}
                  onClick={() => onDecide(a.decision, reason.trim())}
                >
                  {a.label}
                </button>
              );
              return isDup ? (
                <div key={a.decision} className="act">
                  {button}
                  <span className="fine">{DUP_HELP[a.decision]}</span>
                </div>
              ) : (
                button
              );
            })}
          </div>
        </div>
      )}
    </li>
  );
}

/** The review queue: soonest event first. Opening a card starts its timer; deciding sends the seconds spent. */
export default function QueueTab({ onForbidden, onCount }: { onForbidden(): void; onCount(n: number): void }) {
  const [state, dispatch] = useReducer(queueReducer, initialQueueState);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [now, setNow] = useState(() => nowMs());
  const [ownerMinutes, setOwnerMinutes] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [collapsed, setCollapsed] = useState<Record<string, true>>({});
  const [history, setHistory] = useState<DupHistoryRow[] | null>(null);
  const [histErr, setHistErr] = useState('');
  // Auto-merged rows undone in this view: kept locally (with their list position) so "Undone." survives a refresh that omits them.
  const [undone, setUndone] = useState<Record<string, { row: Extract<DupHistoryRow, { kind: 'auto_merged' }>; index: number }>>({});
  const [histBusy, setHistBusy] = useState<Record<string, true>>({});
  const [toasts, setToasts] = useState<ToastState[]>([]);
  const toastsRef = useRef<ToastState[]>([]);
  const toastSeq = useRef(0);
  const toastBox = useRef<HTMLDivElement | null>(null);
  const toastTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const rootRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<Filter>('all');
  const historyRef = useRef<DupHistoryRow[] | null>(null);
  // Where focus goes after the render that removes the focused control (consumed by the effect below); null falls back to the active filter.
  const focusNext = useRef<(() => HTMLElement | null | undefined) | null>(null);
  const historyGate = useRef(createRequestGate());
  const queueGate = useRef(createRequestGate());
  const minutesGate = useRef(createRequestGate());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
    historyRef.current = history;
    filterRef.current = filter;
    const f = focusNext.current;
    if (!f) return;
    focusNext.current = null;
    (f() ?? rootRef.current?.querySelector<HTMLElement>('.filters .fb[aria-pressed="true"]'))?.focus();
  });

  const load = useCallback(async () => {
    try {
      const r = await gated(queueGate.current, () => adminQueue(null, 100), (cards) => dispatch({ type: 'loaded', cards }));
      if (r === 'applied') setErr('');
    } catch (e) {
      const d = toDataError(e);
      if (d.code === 'forbidden') return onForbidden();
      setErr(userMessage(d));
    } finally {
      setLoading(false);
      setNow(nowMs());
    }
  }, [onForbidden]);

  // Weekly owner time from the database (the same figure as the weekly report). A failure leaves the dash and does not block the queue.
  const loadMinutes = useCallback(async () => {
    try {
      await gated(minutesGate.current, () => adminOwnerMinutes7d(), (m) => setOwnerMinutes(m));
    } catch (e) {
      if (toDataError(e).code === 'forbidden') onForbidden();
      else setOwnerMinutes(null);
    }
  }, [onForbidden]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
      void loadMinutes();
    }, 0);
    return () => clearTimeout(t);
  }, [load, loadMinutes]);

  useEffect(() => onCount(openCount(state)), [state, onCount]);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const toastEl = (op: number) => byAttr(toastBox.current, 'data-op', String(op));
  const putToasts = (fn: (ts: ToastState[]) => ToastState[]) => {
    const next = fn(toastsRef.current);
    for (const op of toastTimers.current.keys()) if (!next.some((t) => t.op === op)) stopToastTimer(op);
    toastsRef.current = next;
    setToasts(next);
  };
  const patchToast = (op: number, patch: Partial<ToastState>) => putToasts((ts) => ts.map((t) => (t.op === op ? { ...t, ...patch } : t)));
  const stopToastTimer = (op: number) => {
    const h = toastTimers.current.get(op);
    if (h) clearTimeout(h);
    toastTimers.current.delete(op);
  };
  /** Starts one toast's 7 s expiry. A pending or retryable toast never expires; a focused one waits for focus to leave (onBlur re-arms). */
  const armToast = (op: number) => {
    stopToastTimer(op);
    toastTimers.current.set(
      op,
      setTimeout(() => {
        toastTimers.current.delete(op);
        const t = toastsRef.current.find((x) => x.op === op);
        if (!t || t.pending || t.retry) return;
        if (toastEl(op)?.contains(document.activeElement)) return;
        putToasts((ts) => ts.filter((x) => x.op !== op));
      }, TOAST_MS),
    );
  };
  /** Adds a toast at the bottom of the stack (never replaces one). */
  const say = (text: string, run?: () => Promise<string>) => {
    const op = ++toastSeq.current;
    const focused = (t: ToastState) => !!toastEl(t.op)?.contains(document.activeElement);
    putToasts((ts) => trimToasts([...ts, { op, text, run, pending: false, retry: false }], focused));
    armToast(op);
  };
  const runToast = async (op: number) => {
    const t = toastsRef.current.find((x) => x.op === op);
    if (!t || !t.run || t.pending) return;
    const run = t.run;
    const inToast = () => !!toastEl(op)?.contains(document.activeElement);
    const startFocused = inToast();
    const focusWasLost = () => inToast() || !document.activeElement || document.activeElement === document.body;
    stopToastTimer(op);
    patchToast(op, { pending: true, retry: false });
    try {
      const text = await run();
      // The button goes away: if it had focus, focus moves to the Possible duplicates filter (A5-3).
      if (startFocused && focusWasLost()) focusNext.current = () => byAttr(rootRef.current, 'data-filter', 'dup');
      patchToast(op, { text, run: undefined, pending: false, retry: false });
      armToast(op);
    } catch (e) {
      const d = toDataError(e);
      if (d.code === 'forbidden') onForbidden();
      if (RETRYABLE.has(d.code)) {
        // Busy or network: keep the action as Retry (A5-2); a focus the disabled button lost comes back to it.
        if (startFocused && focusWasLost()) focusNext.current = () => toastEl(op)?.querySelector('button');
        patchToast(op, { text: userMessage(d), pending: false, retry: true });
      } else {
        // Terminal: drop the action; the toast becomes a plain 7 s toast.
        if (startFocused && focusWasLost()) focusNext.current = () => byAttr(rootRef.current, 'data-filter', 'dup');
        patchToast(op, { text: userMessage(d), run: undefined, pending: false, retry: false });
        armToast(op);
      }
    }
  };

  const fail = (e: unknown): string => {
    const d = toDataError(e);
    if (d.code === 'forbidden') onForbidden();
    return userMessage(d);
  };

  const loadHistory = async () => {
    try {
      const r = await gated(historyGate.current, () => adminDupHistory(), (rows) => setHistory(rows));
      if (r === 'applied') setHistErr('');
    } catch (e) {
      setHistErr(fail(e));
    }
  };

  /** Starts the review timer for a card (once per session). */
  const markOpened = (id: string) => {
    if (stateRef.current.openedAt[id] !== undefined) return;
    dispatch({ type: 'opened', id, at: nowMs() });
    adminCardOpen(id).catch((e) => {
      if (toDataError(e).code === 'forbidden') onForbidden();
    });
  };

  const pick = (f: Filter) => {
    if (f !== filterRef.current) setUndone({});
    filterRef.current = f;
    setFilter(f);
    if (f === 'dup') {
      for (const c of stateRef.current.cards) if (c.kind === 'possible_duplicate') markOpened(c.id);
      void loadHistory();
    }
  };

  const toggle = (id: string, dupOpen: boolean) => {
    if (dupOpen) {
      // Duplicate cards render open under their filter; the header still collapses them.
      setCollapsed((c) => {
        if (c[id]) return Object.fromEntries(Object.entries(c).filter(([k]) => k !== id));
        return { ...c, [id]: true };
      });
      return;
    }
    if (expanded === id) return setExpanded(null);
    setExpanded(id);
    markOpened(id);
  };

  const decide = async (card: QueueCard, decision: CardDecision, reason: string) => {
    const id = card.id;
    const s = stateRef.current;
    if (!canDecide(s, id)) return;
    const secs = reviewSeconds(s.openedAt[id], nowMs());
    const inCard = () => !!byAttr(rootRef.current, 'data-card-id', id)?.contains(document.activeElement);
    const startFocused = inCard();
    const focusWasLost = () => inCard() || !document.activeElement || document.activeElement === document.body;
    // A refresh that began before this decision must not re-add the card: the local removal is authoritative.
    queueGate.current.invalidate();
    dispatch({ type: 'decide_start', id });
    try {
      await adminDecideCard(id, decision, reason || null, secs);
      if (startFocused && focusWasLost() && stateRef.current.cards.some((c) => c.id === id)) {
        const list = visibleCards(stateRef.current.cards, filterRef.current);
        const key = list[list.findIndex((c) => c.id === id) + 1]?.id;
        focusNext.current = () => (key ? byAttr(rootRef.current, 'data-card-id', key)?.querySelector('button') : null);
      }
      dispatch({ type: 'decided', id });
      setSessionSeconds((t) => t + secs);
      setExpanded((cur) => (cur === id ? null : cur));
      const ev = card.event;
      const other = card.otherEvent;
      if (card.kind === 'possible_duplicate' && ev && other) {
        if (decision === 'merge') {
          // The newer copy is the loser while event_is_exported is a stub.
          say('Merged', async () => {
            await adminUnmergeEvent(ev.id);
            void load();
            void loadHistory();
            return 'Merge undone';
          });
        } else if (decision === 'distinct') {
          say('Marked not the same', async () => {
            await adminForgetNotDuplicate(ev.id, other.id);
            void loadHistory();
            return 'Back in the list at the next check (within the hour)';
          });
          if (filterRef.current === 'dup') void loadHistory();
        }
      }
    } catch (e) {
      const d = toDataError(e);
      if (d.code === 'forbidden') onForbidden();
      dispatch({ type: 'decide_failed', id, code: d.code });
    } finally {
      void loadMinutes();
    }
  };

  const undoMerge = async (row: Extract<DupHistoryRow, { kind: 'auto_merged' }>) => {
    const inRow = () => !!byAttr(rootRef.current, 'data-mkey', row.loserId)?.contains(document.activeElement);
    const startFocused = inRow();
    setHistErr('');
    setHistBusy((b) => ({ ...b, [row.loserId]: true }));
    try {
      await adminUnmergeEvent(row.loserId);
      // The Undo button gives way to the acknowledgement text: if it had focus, focus moves there (A5-3).
      if (startFocused && (inRow() || !document.activeElement || document.activeElement === document.body)) {
        focusNext.current = () => byAttr(rootRef.current, 'data-ack', row.loserId);
      }
      const index = Math.max(0, (historyRef.current ?? []).findIndex((r) => r.kind === 'auto_merged' && r.loserId === row.loserId));
      setUndone((u) => ({ ...u, [row.loserId]: { row, index } }));
      void loadHistory();
    } catch (e) {
      setHistErr(fail(e));
    } finally {
      setHistBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== row.loserId)));
    }
  };

  const askAgain = async (row: Extract<DupHistoryRow, { kind: 'remembered' }>) => {
    const key = `${row.eventLo}|${row.eventHi}`;
    const inRow = () => !!byAttr(rootRef.current, 'data-hkey', key)?.contains(document.activeElement);
    const startFocused = inRow();
    setHistErr('');
    setHistBusy((b) => ({ ...b, [key]: true }));
    try {
      await adminForgetNotDuplicate(row.eventLo, row.eventHi);
      historyGate.current.invalidate();
      const rem = (historyRef.current ?? []).filter((r): r is Extract<DupHistoryRow, { kind: 'remembered' }> => r.kind === 'remembered');
      const at = rem.findIndex((r) => r.eventLo === row.eventLo && r.eventHi === row.eventHi);
      if (at >= 0 && startFocused && (inRow() || !document.activeElement || document.activeElement === document.body)) {
        const nx = rem[at + 1];
        const nk = nx ? `${nx.eventLo}|${nx.eventHi}` : null;
        focusNext.current = () => (nk ? byAttr(rootRef.current, 'data-hkey', nk)?.querySelector('button') : null);
      }
      setHistory((h) => (h ? h.filter((r) => !(r.kind === 'remembered' && r.eventLo === row.eventLo && r.eventHi === row.eventHi)) : h));
      void loadHistory();
    } catch (e) {
      setHistErr(fail(e));
    } finally {
      setHistBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== key)));
    }
  };

  const n = openCount(state);
  const undoneFlags = Object.fromEntries(Object.keys(undone).map((k) => [k, true as const]));
  const dupCount = state.cards.filter((c) => c.kind === 'possible_duplicate').length;
  const shown = visibleCards(state.cards, filter);
  const dupView = filter === 'dup';
  const list = (
    <ul className="qlist">
      {shown.map((c) => {
        const dupOpen = dupView && c.kind === 'possible_duplicate';
        return (
          <Card
            key={c.id}
            card={c}
            open={dupOpen ? !collapsed[c.id] : expanded === c.id}
            busy={!!state.busy[c.id]}
            error={state.errors[c.id] ? userMessage(toDataError({ message: state.errors[c.id] })) : ''}
            now={now}
            onToggle={() => toggle(c.id, dupOpen)}
            onDecide={(d, r) => void decide(c, d, r)}
          />
        );
      })}
    </ul>
  );
  return (
    <div className="panel queue-panel" ref={rootRef}>
      <div className="qtop">
        <h1 className="adm-title">Review queue <span className="pill">{n} open</span></h1>
        <div className="adm-queue-meta">
          <span>Owner time, last 7 days: {ownerMinutes === null ? '—' : `${minutes(ownerMinutes * 60)} min`}</span>
          <span>This session: {minutes(sessionSeconds)} min</span>
          <span>Times are Pacific.</span>
        </div>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            setLoading(true);
            void load();
            void loadMinutes();
            if (dupView) void loadHistory();
          }}
          disabled={loading || Object.keys(state.busy).length > 0}
        >
          Refresh
        </button>
      </div>
      <div className="filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className="fb" data-filter={f.id} aria-pressed={filter === f.id} onClick={() => pick(f.id)}>
            {f.id === 'dup' ? `${f.label} (${dupCount})` : f.label}
          </button>
        ))}
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {dupView ? (
        <>
          {loading && shown.length === 0 ? (
            <p className="fine">Loading…</p>
          ) : shown.length === 0 ? (
            <p className="empty">No possible duplicates. The guard checks every hour.</p>
          ) : (
            list
          )}
          {history && <DupHistory rows={withUndone(history, undone)} undone={undoneFlags} busy={histBusy} error={histErr} onUndo={(r) => void undoMerge(r)} onAskAgain={(r) => void askAgain(r)} />}
          {!history && histErr && <p className="err" role="alert">{histErr}</p>}
        </>
      ) : loading && n === 0 ? (
        <p className="fine">Loading…</p>
      ) : n === 0 ? (
        <p className="card">Nothing waiting. The queue is empty.</p>
      ) : shown.length === 0 ? (
        <p className="card">Nothing waiting under this filter.</p>
      ) : (
        list
      )}
      <div className="toasts" role="status" aria-live="polite" ref={toastBox}>
        {toasts.map((t) => (
          <div
            key={t.op}
            className="toast"
            data-op={t.op}
            onBlur={(e) => {
              const cur = toastsRef.current.find((x) => x.op === t.op);
              if (cur && !cur.pending && !cur.retry && !e.currentTarget.contains(e.relatedTarget as Node | null)) armToast(t.op);
            }}
          >
            <span>{t.text}</span>
            {t.run && (
              <button type="button" className="btn" disabled={t.pending} onClick={() => void runToast(t.op)}>
                {t.pending ? 'Undoing…' : t.retry ? 'Retry' : 'Undo'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
