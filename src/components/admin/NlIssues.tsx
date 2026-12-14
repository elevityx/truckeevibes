'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { adminNlIssue, adminNlIssues, toDataError, type NlHistoryIssue, type NlIssueDetail, type NlIssues as IssuesData, type NlUpcoming } from '@/lib/data';
import { createRequestGate, gated } from './requestGate';
import { historyChips, issueStatusPill, nlClock, nlPeriod, nlWhen, pickWhen, skipSentence } from './nlAdmin';

export default function NlIssues({ onForbidden, active = true }: { onForbidden(): void; active?: boolean }) {
  const gate = useRef(createRequestGate());
  const loaded = useRef(false);
  const [includeTests, setIncludeTests] = useState(false);
  const [data, setData] = useState<IssuesData | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [picks, setPicks] = useState<Record<string, NlIssueDetail>>({});
  const [showPicks, setShowPicks] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadList = useCallback(async (tests: boolean, cursor: string | null) => {
    setLoading(true);
    setErr(null);
    try {
      await gated(gate.current, () => adminNlIssues(tests, cursor), (v) => {
        if (cursor) {
          setData((prev) => (prev ? { ...v, history: [...prev.history, ...v.history], upcoming: prev.upcoming } : v));
        } else {
          setData(v);
          setOpen((prev) => prev ?? v.history[0]?.code ?? null);
        }
      });
    } catch (e) {
      const de = toDataError(e);
      if (de.code === 'forbidden') onForbidden();
      else if (!cursor) setErr(de.code);
    } finally {
      setLoading(false);
    }
  }, [onForbidden]);

  const loadMore = () => {
    if (!data?.nextCursor) return;
    void loadList(includeTests, data.nextCursor);
  };

  const rememberDetail = (code: string, detail: NlIssueDetail | null) => {
    if (!detail || !Array.isArray(detail.picks)) return;
    setPicks((p) => ({ ...p, [code]: detail }));
  };

  const togglePicks = async (code: string) => {
    if (showPicks[code]) {
      setShowPicks((s) => ({ ...s, [code]: false }));
      return;
    }
    try {
      if (!picks[code]) rememberDetail(code, await adminNlIssue(code));
      setShowPicks((s) => ({ ...s, [code]: true }));
    } catch (e) {
      const de = toDataError(e);
      if (de.code === 'forbidden') onForbidden();
      else setErr(de.code);
    }
  };

  useEffect(() => {
    if (!active || loaded.current) return;
    const t = setTimeout(() => {
      loaded.current = true;
      void loadList(false, null);
    }, 0);
    return () => clearTimeout(t);
  }, [active, loadList]);

  useEffect(() => {
    if (!open || !data || picks[open]) return;
    const row = data.history.find((h) => h.code === open);
    if (!row || row.picksCount === 0) return;
    let gone = false;
    void (async () => {
      try {
        const detail = await adminNlIssue(open);
        if (!gone && detail && Array.isArray(detail.picks)) setPicks((p) => ({ ...p, [open]: detail }));
      } catch (e) {
        if (gone) return;
        const de = toDataError(e);
        if (de.code === 'forbidden') onForbidden();
        else setErr(de.code);
      }
    })();
    return () => { gone = true; };
  }, [open, data, picks, onForbidden]);

  useEffect(() => () => gate.current.invalidate(), []);

  const asOfMs = data ? Date.parse(data.asOf) : 0;
  const nowMs = Number.isFinite(asOfMs) ? asOfMs : 0;

  const upcomingCard = (u: NlUpcoming) => {
    const st = issueStatusPill(u.status);
    const futureDraft = u.draftAt && Date.parse(u.draftAt) > nowMs;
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
          <p className="fine">{u.picksCount} picks <button type="button" className="btn ghost sm" onClick={() => void togglePicks(u.code)}>{showPicks[u.code] ? 'Hide picks' : 'Show picks'}</button></p>
        )}
        {showPicks[u.code] && picks[u.code] && (
          <ul className="nl-picks">{picks[u.code].picks.map((p) => (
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

  const pickList = (code: string) => picks[code] ? (
    <ul className="nl-picks">{picks[code].picks.map((p) => (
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
          {pickList(h.code)}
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

  return (
    <>
      <div className="nl-bar">
        <p className="fine">Updated {nlClock(data.asOf)}</p>
        <button className="btn ghost sm" type="button" onClick={() => void loadList(includeTests, null)}>Refresh</button>
      </div>
      <label className="nl-check"><input type="checkbox" checked={includeTests} onChange={(e) => {
        const next = e.target.checked;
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
      {data['history'].length === 0 ? <p className="fine">No issues sent yet.</p> : (
        <ul className="nl-ilist">
          {data['history'].map((h) => {
            const st = issueStatusPill(h.status);
            const expanded = open === h.code;
            const sub = h.status === 'sending' && h.sentAt ? `sending since ${nlWhen(h.sentAt)}` : h.sentAt ? `sent ${nlWhen(h.sentAt)}` : 'not sent';
            return (
              <li className="nl-icard" key={h.code}>
                <button type="button" className="nl-ihead" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : h.code)}>
                  <span className="code">{h.code}</span>
                  <span className="t">{nlPeriod(h.kind, h.periodStart, h.periodEnd)} · {sub}</span>
                  <span className={`pill nl-${st.tone}`}>{st.text}</span>
                  <span className="chev">{expanded ? '▴' : '▾'}</span>
                </button>
                {expanded && (
                  <div className="nl-ibody">
                    <div className="nl-stats">{historyChips(h).map((c) => <span key={c.text} className={`pill nl-${c.tone || 'dim'}`}>{c.text}</span>)}</div>
                    {historyBody(h)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data.nextCursor && <button type="button" className="btn ghost sm" onClick={() => void loadMore()}>Show 10 older</button>}
      <p className="fine">Accepted = Resend took the email for delivery. Delivered, bounced and complaints come from Resend&apos;s delivery reports. Send records and delivery reports are kept for 90 days; an older issue shows &quot;Not kept after 90 days&quot; in place of its numbers. &quot;Unsubscribed after&quot; counts addresses that unsubscribed between this issue and the next one sent. Deletions aren&apos;t counted. It&apos;s an estimate. Opens are not tracked.</p>
    </>
  );
}