'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  adminNlRemove, adminNlSubscribers, toDataError,
  type NlRemoveResult, type NlStatus, type NlSubscriberPage, type NlSubscriberRow,
} from '@/lib/data';
import { createRequestGate } from './requestGate';
import { getsLabel, isBlocked, nlClock, nlDate, nlWhen, statusPill } from './nlAdmin';

type Chip = NlStatus | 'all';

interface ListSnap {
  applied: string;
  chip: Chip;
  includeTests: boolean;
  listActive: boolean;
}

function snapKey(s: ListSnap): string {
  return `${s.applied}|${s.chip}|${s.includeTests}|${s.listActive}`;
}

const CHIPS = ['all', 'active', 'paused', 'pending', 'unsubscribed', 'suppressed'] as const;

function chipLabel(c: Chip): string {
  if (c === 'all') return 'All';
  if (c === 'pending') return 'Waiting to confirm';
  if (c === 'suppressed') return 'Blocked';
  return c.charAt(0).toUpperCase() + c.slice(1);
}

export default function NlSubscribers({
  onForbidden, active = true, quietNonce = 0, quietPass = 0, quietPending = false,
}: {
  onForbidden(): void;
  active?: boolean;
  /** Same-user quiet gate started: drop addresses, keep the search text. */
  quietNonce?: number;
  /** Quiet gate still returned the console: reload the same search. */
  quietPass?: number;
  /** Quiet gate has not passed: keep addresses off screen and do not load. */
  quietPending?: boolean;
}) {
  const gate = useRef(createRequestGate());
  const [shown, setShown] = useState(false);
  const [input, setInput] = useState('');
  const [applied, setApplied] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [includeTests, setIncludeTests] = useState(false);
  const [rows, setRows] = useState<NlSubscriberRow[]>([]);
  const [counts, setCounts] = useState<NlSubscriberPage['counts'] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<NlSubscriberRow | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeErr, setRemoveErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const viewGen = useRef(0);
  const shownRef = useRef(false);
  const canPageRef = useRef(false);
  const cursorRef = useRef<string | null>(null);
  const needsLoadRef = useRef(false);
  const removingRef = useRef(false);
  const onForbiddenRef = useRef(onForbidden);
  const stateRef = useRef<ListSnap>({ applied: '', chip: 'all', includeTests: false, listActive: false });

  const listActive = shown || applied.length >= 3;
  const activeRef = useRef(active);
  const quietHoldRef = useRef(quietPending);
  const seenNonce = useRef(quietNonce);
  const seenPending = useRef(quietPending);

  // Drop cached address state in this render so a passing gate cannot paint the old rows.
  const [quietSnap, setQuietSnap] = useState({ nonce: quietNonce, pending: quietPending });
  if (quietNonce !== quietSnap.nonce || quietPending !== quietSnap.pending) {
    const starting = (quietNonce !== 0 && quietNonce !== quietSnap.nonce) || (quietPending && !quietSnap.pending);
    setQuietSnap({ nonce: quietNonce, pending: quietPending });
    if (starting) {
      const typed = input.trim();
      if (typed !== applied) setApplied(typed);
      if (rows.length) setRows([]);
      if (counts) setCounts(null);
      if (cursor) setCursor(null);
      if (asOf) setAsOf(null);
      if (loading) setLoading(false);
      if (removeTarget) setRemoveTarget(null);
      if (removeErr) setRemoveErr(null);
      if (toast) setToast(null);
    }
  }

  useLayoutEffect(() => {
    quietHoldRef.current = quietPending;
    const nonceBumped = quietNonce !== seenNonce.current && quietNonce !== 0;
    const pendingOn = quietPending && !seenPending.current;
    seenNonce.current = quietNonce;
    seenPending.current = quietPending;
    if (!nonceBumped && !pendingOn) return;
    viewGen.current += 1;
    gate.current.invalidate();
    canPageRef.current = false;
    cursorRef.current = null;
    if (debounce.current) {
      clearTimeout(debounce.current);
      debounce.current = null;
    }
    if (toastTimer.current) {
      clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
    const typed = input.trim();
    const nextActive = shown || typed.length >= 3;
    stateRef.current = { ...stateRef.current, applied: typed, listActive: nextActive };
    needsLoadRef.current = nextActive;
  }, [quietNonce, quietPending, input, shown, applied]);

  useEffect(() => { onForbiddenRef.current = onForbidden; }, [onForbidden]);
  useEffect(() => {
    shownRef.current = shown;
    stateRef.current = { applied, chip, includeTests, listActive };
  }, [shown, applied, chip, includeTests, listActive]);

  const clearToast = useCallback(() => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = null;
    setToast(null);
  }, []);

  const showToast = useCallback((text: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      if (mounted.current) setToast(null);
    }, 4000);
  }, []);

  const clearList = useCallback(() => {
    setRows([]);
    setCounts(null);
    setCursor(null);
    cursorRef.current = null;
    setAsOf(null);
    canPageRef.current = false;
  }, []);

  const transitionToHidden = useCallback((nextApplied: string) => {
    viewGen.current++;
    gate.current.invalidate();
    canPageRef.current = false;
    cursorRef.current = null;
    needsLoadRef.current = false;
    stateRef.current = { ...stateRef.current, applied: nextApplied, listActive: false };
    clearList();
    setRemoveTarget(null);
    setRemoveErr(null);
    setErr(null);
    clearToast();
  }, [clearList, clearToast]);

  const hideList = useCallback(() => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = null;
    shownRef.current = false;
    setShown(false);
    setInput('');
    setApplied('');
    transitionToHidden('');
  }, [transitionToHidden]);

  const loadPage = useCallback(async (append: boolean, cur: string | null) => {
    if (quietHoldRef.current) {
      if (!append) needsLoadRef.current = stateRef.current.listActive;
      return;
    }
    const snap = stateRef.current;
    if (!snap.listActive) return;
    if (append && (!canPageRef.current || !cur || cur !== cursorRef.current)) return;
    const key = snapKey(snap);
    const gen = viewGen.current;
    const status = snap.chip === 'all' ? null : snap.chip;
    if (!append) {
      canPageRef.current = false;
      needsLoadRef.current = false;
    }
    setLoading(true);
    setErr(null);
    const token = gate.current.begin();
    try {
      const page = await adminNlSubscribers({
        query: snap.applied,
        status,
        includeTests: snap.includeTests,
        cursor: append ? cur : null,
      });
      if (!mounted.current || !gate.current.isCurrent(token) || viewGen.current !== gen || quietHoldRef.current) return;
      if (snapKey(stateRef.current) !== key || !stateRef.current.listActive) return;
      setAsOf(page.asOf);
      setCounts(page.counts);
      setCursor(page.nextCursor);
      cursorRef.current = page.nextCursor;
      canPageRef.current = page.nextCursor != null;
      setRows((prev) => (append ? [...prev, ...page.rows] : page.rows));
    } catch (e) {
      if (!mounted.current) return;
      const de = toDataError(e);
      if (de.code === 'forbidden') {
        onForbiddenRef.current();
        return;
      }
      if (!gate.current.isCurrent(token) || viewGen.current !== gen) return;
      setErr(de.code);
    } finally {
      if (mounted.current && gate.current.isCurrent(token)) setLoading(false);
    }
  }, []);

  const reloadFirst = useCallback(() => {
    if (quietHoldRef.current) {
      needsLoadRef.current = stateRef.current.listActive;
      return;
    }
    gate.current.invalidate();
    canPageRef.current = false;
    cursorRef.current = null;
    setCursor(null);
    if (!stateRef.current.listActive) return;
    setLoading(true);
    void loadPage(false, null);
  }, [loadPage]);

  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    if (quietPass === 0) return;
    if (!stateRef.current.listActive) return;
    if (!activeRef.current) {
      needsLoadRef.current = true;
      return;
    }
    reloadFirst();
  }, [quietPass, reloadFirst]);

  useEffect(() => {
    if (removeTarget) cancelRef.current?.focus();
  }, [removeTarget]);

  useEffect(() => {
    if (!removeTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || removingRef.current) return;
      setRemoveTarget(null);
      setRemoveErr(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [removeTarget]);

  useEffect(() => {
    const g = gate.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      g.invalidate();
      if (debounce.current) clearTimeout(debounce.current);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    const g = gate.current;
    if (!listActive) {
      g.invalidate();
      canPageRef.current = false;
      needsLoadRef.current = false;
      return;
    }
    g.invalidate();
    canPageRef.current = false;
    needsLoadRef.current = true;
    const t = setTimeout(() => {
      if (quietHoldRef.current) {
        needsLoadRef.current = stateRef.current.listActive;
        return;
      }
      if (activeRef.current && stateRef.current.listActive && needsLoadRef.current) {
        needsLoadRef.current = false;
        void loadPage(false, null);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [applied, chip, includeTests, listActive, loadPage]);

  useEffect(() => {
    activeRef.current = active;
    if (!active || !stateRef.current.listActive || !needsLoadRef.current) return;
    if (quietHoldRef.current) {
      if (stateRef.current.listActive) needsLoadRef.current = true;
      return;
    }
    const t = setTimeout(() => {
      if (quietHoldRef.current) {
        needsLoadRef.current = stateRef.current.listActive;
        return;
      }
      if (activeRef.current && stateRef.current.listActive && needsLoadRef.current) {
        needsLoadRef.current = false;
        void loadPage(false, null);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [active, loadPage]);

  const onInput = (v: string) => {
    setInput(v);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      debounce.current = null;
      const t = v.trim();
      const nextActive = shownRef.current || t.length >= 3;
      setApplied(t);
      if (!nextActive) {
        transitionToHidden(t);
      } else {
        stateRef.current = { ...stateRef.current, applied: t, listActive: true };
        canPageRef.current = false;
        cursorRef.current = null;
        setCursor(null);
      }
    }, 300);
  };

  const runRemove = async () => {
    if (!removeTarget || removingRef.current) return;
    const target = removeTarget;
    const gen = viewGen.current;
    removingRef.current = true;
    setRemoving(true);
    setRemoveErr(null);
    try {
      const res: NlRemoveResult = await adminNlRemove(target.publicId);
      if (!mounted.current) return;
      if (quietHoldRef.current) {
        if (stateRef.current.listActive) needsLoadRef.current = true;
        setRemoveTarget((cur) => (cur?.publicId === target.publicId ? null : cur));
        return;
      }
      const sameView = viewGen.current === gen;
      if (sameView) {
        setRemoveTarget(null);
        setRemoveErr(null);
      }
      if (!stateRef.current.listActive) return;
      gate.current.invalidate();
      canPageRef.current = false;
      cursorRef.current = null;
      setCursor(null);
      setCounts(null);
      setRows((r) => r.filter((x) => x.publicId !== target.publicId));
      if (sameView) {
        showToast(res.ok ? `Removed ${target.email}.` : 'Already removed');
      } else {
        setRemoveTarget((cur) => (cur?.publicId === target.publicId ? null : cur));
      }
      setLoading(true);
      void loadPage(false, null);
    } catch (e) {
      if (!mounted.current) return;
      const de = toDataError(e);
      if (de.code === 'forbidden') {
        onForbiddenRef.current();
        return;
      }
      if (viewGen.current !== gen) return;
      setRemoveErr(de.code);
    } finally {
      removingRef.current = false;
      if (mounted.current) setRemoving(false);
    }
  };

  const viewRows = quietPending ? [] : rows;
  const viewCounts = quietPending ? null : counts;
  const viewAsOf = quietPending ? null : asOf;
  const viewRemove = quietPending ? null : removeTarget;
  const viewToast = quietPending ? null : toast;

  const chipCount = (c: Chip) => {
    if (!viewCounts || !listActive) return '';
    const n = c === 'all' ? viewCounts.all : viewCounts[c];
    return ` ${n}`;
  };

  const summary = () => {
    if (!viewCounts) return null;
    const shownN = viewRows.length;
    const total = chip === 'all' ? viewCounts.all : viewCounts[chip];
    if (applied) return `Showing ${shownN} ${shownN === 1 ? 'match' : 'matches'}. Newest first.`;
    return `Showing ${shownN} of ${total}. Newest first.`;
  };

  const toneClass = (tone: string) => (tone === 'ok' || tone === 'warn' || tone === 'bad' || tone === 'dim' ? tone : 'dim');

  const dialog = viewRemove ? (
    <div className="confirm" role="alertdialog" aria-label="Confirm remove">
      <p><b>Remove {viewRemove.email}?</b></p>
      <p>
        This erases the address and choices, the same as the reader&apos;s own &quot;Delete my email&quot;. The consent record is kept.{' '}
        {isBlocked(viewRemove) ? "It stays blocked, so it can't sign up again." : 'They can sign up again.'}
      </p>
      {removeErr && <p className="err" role="alert">{`Couldn't remove (${removeErr}).`}</p>}
      <div className="row">
        <button type="button" className="btn alt" disabled={removing} onClick={() => void runRemove()}>{removing ? 'Removing…' : removeErr ? 'Retry' : 'Remove'}</button>
        <button type="button" className="btn ghost" disabled={removing} onClick={() => { setRemoveTarget(null); setRemoveErr(null); }} ref={cancelRef}>Cancel</button>
      </div>
    </div>
  ) : null;

  const chips = (
    <div className="filters" role="group" aria-label="Status filter">
      {CHIPS.map((c) => (
        <button key={c} type="button" className="fb" aria-pressed={chip === c} onClick={() => {
          stateRef.current = { ...stateRef.current, chip: c };
          if (stateRef.current.listActive) {
            canPageRef.current = false;
            cursorRef.current = null;
            setCursor(null);
          }
          setChip(c);
        }}>
          {chipLabel(c)}{chipCount(c)}
        </button>
      ))}
    </div>
  );

  return (
    <>
      {listActive && viewAsOf && (
        <div className="nl-bar">
          <p className="fine">Updated {nlClock(viewAsOf)}</p>
          <button className="btn ghost sm" type="button" onClick={reloadFirst}>Refresh</button>
        </div>
      )}
      <div className="toolbar">
        <label className="lbl">Search by email
          <input className="field" type="search" placeholder="Part of an address, e.g. gmail" autoComplete="off" spellCheck={false} value={input} onChange={(e) => onInput(e.target.value)} onInput={(e) => onInput(e.currentTarget.value)} />
        </label>
        <label className="nl-check"><input type="checkbox" checked={includeTests} onChange={(e) => {
          const next = e.target.checked;
          stateRef.current = { ...stateRef.current, includeTests: next };
          if (stateRef.current.listActive) {
            canPageRef.current = false;
            cursorRef.current = null;
            setCursor(null);
          }
          setIncludeTests(next);
        }} /> Show test addresses</label>
      </div>
      {chips}
      {dialog}
      {!listActive ? (
        <>
          <p className="nl-off-note">Addresses stay hidden until you search. Type at least 3 characters of an address, or show the newest 25.</p>
          <button type="button" className="btn ghost sm" onClick={() => {
            shownRef.current = true;
            stateRef.current = { ...stateRef.current, listActive: true };
            setShown(true);
          }}>Show list</button>
        </>
      ) : (
        <>
          <button type="button" className="btn ghost sm" onClick={hideList}>Hide list</button>
          {loading && viewRows.length === 0 && <p className="fine" role="status">Loading…</p>}
          {err && (
            <>
              <p className="err" role="alert">{`Couldn't load (${err}).`}</p>
              <button className="btn ghost sm" type="button" onClick={reloadFirst}>Retry</button>
            </>
          )}
          {!loading && !err && viewCounts && viewRows.length === 0 && (
            <p className="fine">{applied === '' && chip === 'all' && viewCounts.all === 0 ? 'No subscribers yet.' : 'No subscribers match. Clear the search or pick another status.'}</p>
          )}
          {viewRows.length > 0 && (
            <>
              <p className="fine">{summary()}</p>
              <div className="tbl-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Email</th><th>Status</th><th>Signed up</th><th>Gets</th><th>Last accepted by Resend</th>
                      <th><span className="sr-only">Action</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewRows.map((r) => {
                      const st = statusPill(r);
                      return (
                        <tr key={r.publicId}>
                          <td className="nl-em">{r.email}{r.source ? <span className="nl-sub">via {r.source}</span> : null}</td>
                          <td><span className={`pill nl-${toneClass(st.tone)}`}>{st.text}</span>{r.test ? <span className="pill">test</span> : null}</td>
                          <td>{nlDate(r.signedUpAt)}</td>
                          <td>{getsLabel(r)}</td>
                          <td>{r.lastAcceptedAt ? nlWhen(r.lastAcceptedAt) : '—'}</td>
                          <td><button type="button" className="btn ghost sm" aria-label={`Remove ${r.email}`} onClick={() => setRemoveTarget(r)}>Remove</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <ul className="nl-cards">
                {viewRows.map((r) => {
                  const st = statusPill(r);
                  return (
                    <li className="nl-scard" key={r.publicId}>
                      <div className="top">
                        <strong>{r.email}</strong>
                        <button type="button" className="btn ghost sm" aria-label={`Remove ${r.email}`} onClick={() => setRemoveTarget(r)}>Remove</button>
                      </div>
                      <span className={`pill nl-${toneClass(st.tone)}`}>{st.text}</span>
                      {r.test ? <span className="pill">test</span> : null}
                      <dl>
                        <dt>Signed up</dt><dd>{nlDate(r.signedUpAt)} · via {r.source}</dd>
                        <dt>Gets</dt><dd>{getsLabel(r)}</dd>
                        <dt>Last accepted by Resend</dt><dd>{r.lastAcceptedAt ? nlWhen(r.lastAcceptedAt) : '—'}</dd>
                      </dl>
                    </li>
                  );
                })}
              </ul>
              {cursor ? <button type="button" className="btn ghost sm nl-more" onClick={() => void loadPage(true, cursor)}>Load 25 more</button> : null}
            </>
          )}
          <p className="fine">&quot;Last accepted by Resend&quot; is when our email provider took the issue for delivery. Remove erases the address and choices, the same as the reader&apos;s own &quot;Delete my email&quot;. The consent record is kept.</p>
        </>
      )}
      <div className="toasts" aria-live="polite">{viewToast ? <div className="toast" role="status">{viewToast}</div> : null}</div>
    </>
  );
}
