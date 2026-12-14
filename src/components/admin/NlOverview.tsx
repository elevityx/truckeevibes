'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { adminNlOverview, toDataError, type NlOverview as OverviewData } from '@/lib/data';
import { createRequestGate, gated } from './requestGate';
import { nlAt, nlClock, weekBars } from './nlAdmin';

function pill(ok: boolean, on: string, off: string) {
  return <span className={`pill ${ok ? 'nl-ok' : 'nl-warn'}`}>{ok ? on : off}</span>;
}

export default function NlOverview({ onForbidden, active = true }: { onForbidden(): void; active?: boolean }) {
  const gate = useRef(createRequestGate());
  const loaded = useRef(false);
  const [data, setData] = useState<OverviewData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      await gated(gate.current, () => adminNlOverview(), (v) => setData(v));
    } catch (e) {
      const de = toDataError(e);
      if (de.code === 'forbidden') onForbidden();
      else setErr(de.code);
    } finally {
      setLoading(false);
    }
  }, [onForbidden]);

  useEffect(() => {
    if (!active || loaded.current) return;
    const t = setTimeout(() => {
      loaded.current = true;
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [active, load]);

  useEffect(() => () => gate.current.invalidate(), []);

  if (loading && !data) return <p className="fine" role="status">Loading…</p>;
  if (err) {
    return (
      <>
        <p className="err" role="alert">{`Couldn't load (${err}).`}</p>
        <button className="btn ghost sm" type="button" onClick={() => void load()}>Retry</button>
      </>
    );
  }
  if (!data) return null;

  const bars = weekBars(data.weeklySignups);
  const allZeroBars = bars.every((b) => b.n === 0);
  const readers = data.counts.active + data.counts.paused;

  return (
    <>
      <div className="nl-bar">
        <p className="fine">Updated {nlClock(data.asOf)}</p>
        <button className="btn ghost sm" type="button" onClick={() => void load()}>Refresh</button>
      </div>
      <div className="nl-tiles">
        <div className="nl-tile lead"><span className="n">{data.counts.active}</span><span className="k">Active</span><span className="s">getting emails</span></div>
        <div className="nl-tile"><span className="n">{data.counts.paused}</span><span className="k">Paused</span><span className="s">taking a break</span></div>
        <div className="nl-tile"><span className="n">{data.counts.pending}</span><span className="k">Waiting to confirm</span><span className="s">not confirmed yet</span></div>
        <div className="nl-tile"><span className="n">{data.counts.unsubscribed}</span><span className="k">Unsubscribed</span><span className="s">not getting emails</span></div>
        <div className="nl-tile"><span className="n">{data.counts.suppressed}</span><span className="k">Blocked</span><span className="s">can&apos;t be emailed</span></div>
      </div>
      <div className="card">
        <h3 className="nl-h3">New sign-ups per week</h3>
        <p className="fine">Confirmed sign-ups, by week starting Monday (Pacific). Includes people who later unsubscribed or deleted their address. The current week is still filling.</p>
        {allZeroBars ? <p className="fine">No confirmed sign-ups in the last 12 weeks.</p> : (
          <ul className="nl-bars">
            {bars.map((b) => (
              <li key={b.label} className="w">
                <span className="c">{b.label}</span>
                <span className="track"><span className={`fill ${b.current ? 'part' : ''}`} style={{ width: `${b.pct}%` }} /></span>
                <span className="c">{b.n}</span>
              </li>
            ))}
          </ul>
        )}
        {!allZeroBars && <p className="fine">* this week so far.</p>}
      </div>
      <div className="card">
        <h3 className="nl-h3">What they get</h3>
        <p className="fine">Active and paused readers ({readers}).</p>
        {readers === 0 ? <p className="fine">Nobody is getting emails yet.</p> : (
          <div className="nl-split">
            <div className="nl-legend"><span>Weekly + monthly</span><span className="v">{data.cadence.both}</span></div>
            <div className="nl-legend"><span>Weekly only</span><span className="v">{data.cadence.weeklyOnly}</span></div>
            <div className="nl-legend"><span>Monthly only</span><span className="v">{data.cadence.monthlyOnly}</span></div>
            {data.cadence.neither > 0 && <div className="nl-legend"><span>Neither</span><span className="v">{data.cadence.neither}</span></div>}
          </div>
        )}
      </div>
      <p className="sec-h">Switches</p>
      <p>{pill(data.switches.enrollOpen, 'Sign-up open', 'Sign-up closed')} {pill(data.switches.sendOn, 'Sending on', 'Sending off')}</p>
      <p>{data.next ? <>Next issue: <b>{data.next.code}</b>, {nlAt(data.next.sendAt)}.</> : 'No issue scheduled yet.'}</p>
      <p className="fine">Rehearsal addresses and rehearsal issues are left out of these numbers. Older sign-ups from a rehearsal address count once that address leaves the rehearsal list.</p>
    </>
  );
}