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
import DupHistory from './DupHistory';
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

/** The header title of a pair: the newer listing's title (the test-pinned text under All), after the mockup's "2 listings". */
const pairTitle = (card: QueueCard): string => `2 listings · ${card.event?.title ?? card.otherEvent?.title ?? ''}`;

interface ToastState {
  text: string;
  undo?: () => void;
}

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
    <li className="qcard">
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
            <DupPair match={card.match ?? null} a={card.otherEvent} b={ev} aSources={card.otherSources ?? []} bSources={card.sources} />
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
  const [undone, setUndone] = useState<Record<string, true>>({});
  const [histBusy, setHistBusy] = useState<Record<string, true>>({});
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyGate = useRef(createRequestGate());
  const queueGate = useRef(createRequestGate());
  const minutesGate = useRef(createRequestGate());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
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

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const say = (text: string, undo?: () => void) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = setTimeout(() => setToast(null), 7000);
  };

  const fail = (e: unknown): string => {
    const d = toDataError(e);
    if (d.code === 'forbidden') onForbidden();
    return userMessage(d);
  };

  const loadHistory = async () => {
    try {
      await gated(historyGate.current, () => adminDupHistory(), (rows) => setHistory(rows));
      setHistErr('');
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
    // A refresh that began before this decision must not re-add the card: the local removal is authoritative.
    queueGate.current.invalidate();
    dispatch({ type: 'decide_start', id });
    try {
      await adminDecideCard(id, decision, reason || null, secs);
      dispatch({ type: 'decided', id });
      setSessionSeconds((t) => t + secs);
      setExpanded((cur) => (cur === id ? null : cur));
      const ev = card.event;
      const other = card.otherEvent;
      if (card.kind === 'possible_duplicate' && ev && other) {
        if (decision === 'merge') {
          // The newer copy is the loser while event_is_exported is a stub.
          say('Merged', () => {
            adminUnmergeEvent(ev.id).then(
              () => {
                say('Merge undone');
                void load();
              },
              (e) => say(fail(e)),
            );
          });
        } else if (decision === 'distinct') {
          say('Marked not the same', () => {
            adminForgetNotDuplicate(ev.id, other.id).then(
              () => {
                say('Back in the list at the next check (within the hour)');
                if (filter === 'dup') void loadHistory();
              },
              (e) => say(fail(e)),
            );
          });
          if (filter === 'dup') void loadHistory();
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
    setHistErr('');
    setHistBusy((b) => ({ ...b, [row.loserId]: true }));
    try {
      await adminUnmergeEvent(row.loserId);
      setUndone((u) => ({ ...u, [row.loserId]: true }));
    } catch (e) {
      setHistErr(fail(e));
    } finally {
      setHistBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== row.loserId)));
    }
  };

  const askAgain = async (row: Extract<DupHistoryRow, { kind: 'remembered' }>) => {
    const key = `${row.eventLo}|${row.eventHi}`;
    setHistErr('');
    setHistBusy((b) => ({ ...b, [key]: true }));
    try {
      await adminForgetNotDuplicate(row.eventLo, row.eventHi);
      historyGate.current.invalidate();
      setHistory((h) => (h ? h.filter((r) => !(r.kind === 'remembered' && r.eventLo === row.eventLo && r.eventHi === row.eventHi)) : h));
    } catch (e) {
      setHistErr(fail(e));
    } finally {
      setHistBusy((b) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== key)));
    }
  };

  const n = openCount(state);
  const dupCount = state.cards.filter((c) => c.kind === 'possible_duplicate').length;
  const shown = filter === 'all' ? state.cards : state.cards.filter((c) => c.kind === FILTER_KIND[filter]);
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
    <div className="panel">
      <div className="qtop">
        <h3>
          Review queue <span className="pill">{n} open</span>
        </h3>
        <span>Owner time, last 7 days: {ownerMinutes === null ? '—' : `${minutes(ownerMinutes * 60)} min`}</span>
        <span className="src-meta">This session: {minutes(sessionSeconds)} min</span>
        <span className="src-meta">Times are Pacific.</span>
        <span className="sp" />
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
          <button key={f.id} type="button" className="fb" aria-pressed={filter === f.id} onClick={() => pick(f.id)}>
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
          {history && <DupHistory rows={history} undone={undone} busy={histBusy} error={histErr} onUndo={(r) => void undoMerge(r)} onAskAgain={(r) => void askAgain(r)} />}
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
      <div className="toast" role="status" aria-live="polite">
        {toast && (
          <>
            <span>{toast.text}</span>
            {toast.undo && (
              <button type="button" className="btn" onClick={() => { const u = toast.undo; setToast(null); u?.(); }}>Undo</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
