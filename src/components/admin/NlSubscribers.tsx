'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  adminNlRemove, adminNlSubscribers, toDataError,
  type NlRemoveResult, type NlStatus, type NlSubscriberPage, type NlSubscriberRow,
} from '@/lib/data';
import { createRequestGate, gated } from './requestGate';
import { getsLabel, isBlocked, nlDate, nlWhen, statusPill } from './nlAdmin';

type Chip = NlStatus | 'all';

export default function NlSubscribers({ onForbidden, active = true }: { onForbidden(): void; active?: boolean }) {
  const gate = useRef(createRequestGate());
  const [shown, setShown] = useState(false);
  const [input, setInput] = useState('');
  const [applied, setApplied] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [includeTests, setIncludeTests] = useState(false);
  const [rows, setRows] = useState<NlSubscriberRow[]>([]);
  const [counts, setCounts] = useState<NlSubscriberPage['counts'] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<NlSubscriberRow | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeErr, setRemoveErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const listActive = shown || applied.length >= 3;

  const filterKey = () => `${applied}|${chip}|${includeTests}|${listActive}`;

  const clearList = useCallback(() => {
    setRows([]);
    setCounts(null);
    setCursor(null);
  }, []);

  const hideList = useCallback(() => {
    if (debounce.current) clearTimeout(debounce.current);
    gate.current.invalidate();
    setShown(false);
    setInput('');
    setApplied('');
    clearList();
    setRemoveTarget(null);
    setToast(null);
    setRemoveErr(null);
  }, [clearList]);

  const loadPage = useCallback(async (append: boolean, cur: string | null) => {
    if (!listActive || !active) return;
    const status = chip === 'all' ? null : chip;
    if (!append) setCursor(null);
    setLoading(true);
    setErr(null);
    const key = filterKey();
    try {
      await gated(gate.current, () => adminNlSubscribers({
        query: applied,
        status,
        includeTests,
        cursor: cur,
      }), (page) => {
        if (key !== filterKey()) return;
        setCounts(page.counts);
        setCursor(page.nextCursor);
        setRows((prev) => (append ? [...prev, ...page.rows] : page.rows));
      });
    } catch (e) {
      if (!mounted.current) return;
      const de = toDataError(e);
      if (de.code === 'forbidden') onForbidden();
      else setErr(de.code);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [active, applied, chip, includeTests, listActive, onForbidden]);

  const reloadFirst = useCallback(() => {
    gate.current.invalidate();
    setCursor(null);
    void loadPage(false, null);
  }, [loadPage]);

  useEffect(() => {
    if (removeTarget) cancelRef.current?.focus();
  }, [removeTarget]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.current.invalidate();
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, []);

  useEffect(() => {
    if (!listActive || !active) return;
    gate.current.invalidate();
    const t = setTimeout(() => void loadPage(false, null), 0);
    return () => clearTimeout(t);
  }, [applied, chip, includeTests, listActive, active, loadPage]);

  const onInput = (v: string) => {
    setInput(v);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      const t = v.trim();
      setApplied(t);
      if (!shown && t.length < 3) clearList();
    }, 300);
  };

  const runRemove = async () => {
    if (!removeTarget) return;
    setRemoving(true);
    setRemoveErr(null);
    gate.current.invalidate();
    const pid = removeTarget.publicId;
    setRows((r) => r.filter((x) => x.publicId !== pid));
    setCursor(null);
    try {
      const res: NlRemoveResult = await adminNlRemove(pid);
      if (!mounted.current) return;
      setRemoveTarget(null);
      setToast(res.ok ? `Removed ${removeTarget.email}.` : 'Already removed');
      setTimeout(() => { if (mounted.current) setToast(null); }, 4000);
      reloadFirst();
    } catch (e) {
      if (!mounted.current) return;
      const de = toDataError(e);
      if (de.code === 'forbidden') onForbidden();
      else setRemoveErr(de.code);
    } finally {
      setRemoving(false);
    }
  };

  const chipCount = (c: Chip) => {
    if (!counts) return '';
    const n = c === 'all' ? counts.all : counts[c];
    return counts ? ` ${n}` : '';
  };

  const summary = () => {
    if (!counts) return null;
    const shownN = rows.length;
    const total = chip === 'all' ? counts.all : counts[chip];
    if (applied) return `Showing ${shownN} ${shownN === 1 ? 'match' : 'matches'}. Newest first.`;
    return `Showing ${shownN} of ${total}. Newest first.`;
  };

  const renderRow = (r: NlSubscriberRow) => {
    const st = statusPill(r);
    return (
      <tr key={r.publicId}>
        <td className="nl-em">{r.email}{r.source ? <span className="nl-sub">via {r.source}</span> : null}</td>
        <td><span className={`pill nl-${st.tone === 'ok' ? 'ok' : st.tone === 'warn' ? 'warn' : st.tone === 'bad' ? 'bad' : 'dim'}`}>{st.text}</span>{r.test ? <span className="pill">test</span> : null}</td>
        <td>{nlDate(r.signedUpAt)}</td>
        <td>{getsLabel(r)}</td>
        <td>{r.lastAcceptedAt ? nlWhen(r.lastAcceptedAt) : '—'}</td>
        <td><button type="button" className="btn ghost sm" aria-label={`Remove ${r.email}`} onClick={() => setRemoveTarget(r)}>Remove</button></td>
      </tr>
    );
  };

  return (
    <>
      <div className="toolbar">
        <label className="lbl">Search by email
          <input className="field" type="search" placeholder="Part of an address, e.g. gmail" autoComplete="off" spellCheck={false} value={input} onChange={(e) => onInput(e.target.value)} onInput={(e) => onInput(e.currentTarget.value)} />
        </label>
        <label className="nl-check"><input type="checkbox" checked={includeTests} onChange={(e) => setIncludeTests(e.target.checked)} /> Show test addresses</label>
      </div>
      {!listActive ? (
        <>
          <p className="nl-off-note">Addresses stay hidden until you search. Type at least 3 characters of an address, or show the newest 25.</p>
          <button type="button" className="btn ghost sm" onClick={() => setShown(true)}>Show list</button>
        </>
      ) : (
        <>
          <button type="button" className="btn ghost sm" onClick={hideList}>Hide list</button>
          <div className="filters" role="group" aria-label="Status filter">
            {(['all', 'active', 'paused', 'pending', 'unsubscribed', 'suppressed'] as const).map((c) => (
              <button key={c} type="button" className="fb" aria-pressed={chip === c} onClick={() => setChip(c)}>
                {c === 'all' ? 'All' : c === 'pending' ? 'Waiting to confirm' : c === 'suppressed' ? 'Blocked' : c.charAt(0).toUpperCase() + c.slice(1)}{chipCount(c)}
              </button>
            ))}
          </div>
          {loading && rows.length === 0 && <p className="fine" role="status">Loading…</p>}
          {err && (
            <>
              <p className="err" role="alert">{`Couldn't load (${err}).`}</p>
              <button className="btn ghost sm" type="button" onClick={reloadFirst}>Retry</button>
            </>
          )}
          {rows.length === 0 && !loading && !err && (
            <p className="fine">{applied === '' && chip === 'all' && counts?.all === 0 ? 'No subscribers yet.' : 'No subscribers match. Clear the search or pick another status.'}</p>
          )}
          {rows.length > 0 && (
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
                  <tbody>{rows.map(renderRow)}</tbody>
                </table>
              </div>
              <ul className="nl-cards">
                {rows.map((r) => {
                  const st = statusPill(r);
                  return (
                    <li className="nl-scard" key={r.publicId}>
                      <div className="top">
                        <strong>{r.email}</strong>
                        <button type="button" className="btn ghost sm" aria-label={`Remove ${r.email}`} onClick={() => setRemoveTarget(r)}>Remove</button>
                      </div>
                      <span className={`pill nl-${st.tone}`}>{st.text}</span>
                      <dl>
                        <dt>Signed up</dt><dd>{nlDate(r.signedUpAt)} · via {r.source}</dd>
                        <dt>Gets</dt><dd>{getsLabel(r)}</dd>
                        <dt>Last accepted by Resend</dt><dd>{r.lastAcceptedAt ? nlWhen(r.lastAcceptedAt) : '—'}</dd>
                      </dl>
                    </li>
                  );
                })}
              </ul>
              {cursor && <button type="button" className="btn ghost sm nl-more" onClick={() => void loadPage(true, cursor)}>Load 25 more</button>}
            </>
          )}
          <p className="fine">&quot;Last accepted by Resend&quot; is when our email provider took the issue for delivery. Remove erases the address and choices, the same as the reader&apos;s own &quot;Delete my email&quot;. The consent record is kept.</p>
        </>
      )}
      {removeTarget && (
        <div className="confirm" role="alertdialog" aria-label="Confirm remove">
          <p><b>Remove {removeTarget.email}?</b></p>
          <p>
            This erases the address and choices, the same as the reader&apos;s own &quot;Delete my email&quot;. The consent record is kept.{' '}
            {isBlocked(removeTarget) ? "It stays blocked, so it can't sign up again." : 'They can sign up again.'}
          </p>
          {removeErr && <p className="err" role="alert">{`Couldn't remove (${removeErr}).`}</p>}
          <div className="row">
            <button type="button" className="btn alt" disabled={removing} onClick={() => void (removeErr ? runRemove() : runRemove())}>{removing ? 'Removing…' : removeErr ? 'Retry' : 'Remove'}</button>
            <button type="button" className="btn ghost" disabled={removing} onClick={() => { setRemoveTarget(null); setRemoveErr(null); }} ref={cancelRef}>Cancel</button>
          </div>
        </div>
      )}
      <div className="toasts" aria-live="polite">{toast ? <div className="toast" role="status">{toast}</div> : null}</div>
    </>
  );
}