'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { adminNlIssue, adminNlIssues, toDataError, type NlHistoryIssue, type NlIssueDetail, type NlIssues as IssuesData, type NlUpcoming } from '@/lib/data';
import { createRequestGate } from './requestGate';
import { historyChips, issueStatusPill, nlClock, nlPeriod, nlWhen, pickWhen, skipSentence } from './nlAdmin';

function detailKey(code: string, status: string): string {
  return `${code}|${status}`;
}

export default function NlIssues({ onForbidden, active = true }: { onForbidden(): void; active?: boolean }) {
  const gate = useRef(createRequestGate());
  const mounted = useRef(true);
  const loaded = useRef(false);
  const listGen = useRef(0);
  const canPageRef = useRef(false);
  const cursorRef = useRef<string | null>(null);
  const includeTestsRef = useRef(false);
  const inFlightDetail = useRef(new Set<string>());
  const [includeTests, setIncludeTests] = useState(false);
  const [data, setData] = useState<IssuesData | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [picks, setPicks] = useState<Record<string, NlIssueDetail>>({});
  const [showPicks, setShowPicks] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState<string | null>(null);
  const [moreErr, setMoreErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadList = useCallback(async (tests: boolean, cursor: string | null) => {
    if (!cursor) {
      listGen.current++;
      canPageRef.current = false;
      cursorRef.current = null;
      inFlightDetail.current.clear();
      setData((prev) => (prev ? { ...prev, nextCursor: null } : prev));
      setErr(null);
    }
    setMoreErr(null);
    setLoading(true);
    const token = gate.current.begin();
    try {
      const v = await adminNlIssues(tests, cursor);
      if (!mounted.current || !gate.current.isCurrent(token)) return;
      cursorRef.current = v.nextCursor;
      canPageRef.current = v.nextCursor != null;
      if (cursor) {
        setData((prev) => (prev ? { ...v, history: [...prev['history'], ...v['history']], upcoming: prev.upcoming } : v));
      } else {
        setPicks({});
        setShowPicks({});
        setData(v);
        const past = v['history'];
        setOpen((prev) => (prev && past.some((h) => h.code === prev) ? prev : past[0]?.code ?? null));
      }
    } catch (e) {
      const de = toDataError(e);
      if (de.code === 'forbidden') {
        if (mounted.current) onForbidden();
        return;
      }
      if (!mounted.current || !gate.current.isCurrent(token)) return;
      if (cursor) {
        canPageRef.current = cursorRef.current != null;
        setMoreErr(de.code);
      } else {
        setErr(de.code);
      }
    } finally {
      if (mounted.current && gate.current.isCurrent(token)) setLoading(false);
    }
  }, [onForbidden]);

  const loadMore = () => {
    if (!canPageRef.current || !cursorRef.current) return;
    const cur = cursorRef.current;
    canPageRef.current = false;
    void loadList(includeTestsRef.current, cur);
  };

  const togglePicks = async (code: string, status: string) => {
    const key = detailKey(code, status);
    if (showPicks[key]) {
      setShowPicks((s) => ({ ...s, [key]: false }));
      return;
    }
    if (picks[key]) {
      setShowPicks((s) => ({ ...s, [key]: true }));
      return;
    }
    if (inFlightDetail.current.has(key)) return;
    const gen = listGen.current;
    inFlightDetail.current.add(key);
    try {
      const detail = await adminNlIssue(code);
      if (!mounted.current || listGen.current !== gen) return;
      if (detail && Array.isArray(detail.picks)) {
        setPicks((p) => ({ ...p, [key]: detail }));
      }
      setShowPicks((s) => ({ ...s, [key]: true }));
    } catch (e) {
      const de = toDataError(e);
      if (de.code === 'forbidden') {
        if (mounted.current) onForbidden();
        return;
      }
      if (!mounted.current || listGen.current !== gen) return;
      setErr(de.code);
    } finally {
      inFlightDetail.current.delete(key);
    }
  };

  useEffect(() => {
    if (!active || loaded.current) return;
    const t = setTimeout(() => {
      loaded.current = true;
      void loadList(includeTestsRef.current, null);
    }, 0);
    return () => clearTimeout(t);
  }, [active, loadList]);

  useEffect(() => {
    if (!open || !data) return;
    const past = data['history'];
    const row = past.find((h) => h.code === open);
    if (!row || row.picksCount === 0) return;
    const key = detailKey(row.code, row.status);
    if (picks[key] || inFlightDetail.current.has(key)) return;
    let gone = false;
    const gen = listGen.current;
    inFlightDetail.current.add(key);
    void (async () => {
      try {
        const detail = await adminNlIssue(row.code);
        if (!gone && mounted.current && listGen.current === gen && detail && Array.isArray(detail.picks)) {
          setPicks((p) => ({ ...p, [key]: detail }));
        }
      } catch (e) {
        const de = toDataError(e);
        if (de.code === 'forbidden') {
          if (mounted.current) onForbidden();
          return;
        }
        if (gone || !mounted.current || listGen.current !== gen) return;
        setErr(de.code);
      } finally {
        inFlightDetail.current.delete(key);
      }
    })();
    return () => { gone = true; };
  }, [open, data, picks, onForbidden]);

  useEffect(() => {
    const g = gate.current;
    const inflight = inFlightDetail.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      g.invalidate();
      inflight.clear();
    };
  }, []);

  const asOfMs = data ? Date.parse(data.asOf) : 0;
  const nowMs = Number.isFinite(asOfMs) ? asOfMs : 0;

  const upcomingCard = (u: NlUpcoming) => {
    const st = issueStatusPill(u.status);
    const futureDraft = u.draftAt && Date.parse(u.draftAt) > nowMs;
    const key = detailKey(u.code, u.status);
    return (
      <div className="card nl-upc" key={u.code}>
        <h3 className="nl-h3">{u.code}</h3>
        <span className={`pill nl-${st.tone}`}>{st.text}</span>
        <p className="fine">{nlPeriod(u.kind, u.periodStart, u.periodEnd)}</p>
        {u.stage === 'fallback' && <p className="fine">Moved to the backup send.</p>}
        <dl className="nl-kv">
          <dt>Picks drafted</dt><dd>{nlWhen(u.draftAt)}</dd>
          <dt>Locks</dt><dd>{nlWhen(u.lockAt)}</dd>
          <dt>Sends</dt><dd>{nlWhen(u.sendAt)}</dd>
          {u.fbSendAt && <><dt>Backup send</dt><dd>{nlWhen(u.fbSendAt)}</dd></>}
        </dl>
        {u.picksCount === 0 ? (
          <p className="nl-off-note">{futureDraft ? `Picks not chosen yet. They're drafted ${nlWhen(u.draftAt)}.` : 'Picks not chosen yet.'}</p>
        ) : (
          <p className="fine">{u.picksCount} picks <button type="button" className="btn ghost sm" onClick={() => void togglePicks(u.code, u.status)}>{showPicks[key] ? 'Hide picks' : 'Show picks'}</button></p>
        )}
        {showPicks[key] && picks[key] && (
          <ul className="nl-picks">{picks[key].picks.map((p) => (
            <li key={p.letter}>
              <span className="L">{p.letter}</span>
              <div><strong>{p.title ?? 'Event no longer listed'}</strong>{p.free ? <span className="pill nl-ok">Free</span> : null}
                <p className="fine">{pickWhen(p)} · {p.venueName ?? p.areaLabel ?? '—'}</p></div>
            </li>
          ))}</ul>
        )}
      </div>
    );
  };

  const pickList = (key: string) => picks[key] ? (
    <ul className="nl-picks">{picks[key].picks.map((p) => (
      <li key={p.letter}>
        <span className="L">{p.letter}</span>
        <div><strong>{p.title ?? 'Event no longer listed'}</strong>{p.free ? <span className="pill nl-ok">Free</span> : null}
          <p className="fine">{pickWhen(p)} · {p.venueName ?? p.areaLabel ?? '—'}</p></div>
        <span className="ck">—</span>
      </li>
    ))}</ul>
  ) : null;

  const historyBody = (h: NlHistoryIssue) => (
    <>
      {h.status === 'skipped' && (
        <p>{skipSentence(h.skipReason)}{h.inHorizon && h.outcome === null ? ' Nobody was emailed.' : ''}{' '}
          {h.skipReason && <>Reason code <code>{h.skipReason}</code>.</>}</p>
      )}
      {h.picksCount > 0 && (
        <>
          <p className="sec-h">{h.picksCount} picks</p>
          <p className="nl-off-note"><b>Click counts are off.</b> They start after the privacy page update, if you approve it.</p>
          {pickList(detailKey(h.code, h.status))}
        </>
      )}
    </>
  );

  if (loading && !data) return <p className="fine" role="status">Loading…</p>;
  if (err) {
    return (
      <>
        <p className="err" role="alert">{`Couldn't load (${err}).`}</p>
        <button className="btn ghost sm" type="button" onClick={() => void loadList(includeTests, null)}>Retry</button>
      </>
    );
  }
  if (!data) return null;

  const pastIssues = data['history'];

  return (
    <>
      <div className="nl-bar">
        <p className="fine">Updated {nlClock(data.asOf)}</p>
        <button className="btn ghost sm" type="button" onClick={() => void loadList(includeTests, null)}>Refresh</button>
      </div>
      <label className="nl-check"><input type="checkbox" checked={includeTests} onChange={(e) => {
        const next = e.target.checked;
        includeTestsRef.current = next;
        setIncludeTests(next);
        gate.current.invalidate();
        setOpen(null);
        setPicks({});
        setShowPicks({});
        void loadList(next, null);
      }} /> Show rehearsal issues</label>
      <p className="sec-h">Coming up</p>
      <div className="nl-two">{data.upcoming.length ? data.upcoming.map(upcomingCard) : <p className="fine">No issue scheduled yet.</p>}</div>
      <p className="sec-h">Sent</p>
      {pastIssues.length === 0 ? <p className="fine">No issues sent yet.</p> : (
        <ul className="nl-ilist">
          {pastIssues.map((h) => {
            const st = issueStatusPill(h.status);
            const expanded = open === h.code;
            const sub = h.status === 'sending' && h.sentAt ? `sending since ${nlWhen(h.sentAt)}` : h.sentAt ? `sent ${nlWhen(h.sentAt)}` : 'not sent';
            return (
              <li className="nl-icard" key={h.code}>
                <button type="button" className="nl-ihead" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : h.code)}>
                  <span className="code">{h.code}</span>
                  <span className="t">{nlPeriod(h.kind, h.periodStart, h.periodEnd)} · {sub}</span>
                  <span className={`pill nl-${st.tone}`}>{st.text}</span>
                  <span className="nl-stats">{historyChips(h).map((c) => <span key={c.text} className={`pill nl-${c.tone || 'dim'}`}>{c.text}</span>)}</span>
                  <span className="chev">{expanded ? '▴' : '▾'}</span>
                </button>
                {expanded && (
                  <div className="nl-ibody">
                    {historyBody(h)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {moreErr && (
        <>
          <p className="err" role="alert">{`Couldn't load (${moreErr}).`}</p>
          <button className="btn ghost sm" type="button" onClick={() => void loadMore()}>Retry</button>
        </>
      )}
      {data.nextCursor && !moreErr && <button type="button" className="btn ghost sm" onClick={() => void loadMore()}>Show 10 older</button>}
      <p className="fine">Accepted = Resend took the email for delivery. Delivered, bounced and complaints come from Resend&apos;s delivery reports. Send records and delivery reports are kept for 90 days; an older issue shows &quot;Not kept after 90 days&quot; in place of its numbers. &quot;Unsubscribed after&quot; counts addresses that unsubscribed between this issue and the next one sent. Deletions aren&apos;t counted. It&apos;s an estimate. Opens are not tracked.</p>
    </>
  );
}
