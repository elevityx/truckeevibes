'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { adminNlHealth, adminNlStats, toDataError, type NlHealth as HealthData, type NlStats } from '@/lib/data';
import { createRequestGate, gated } from './requestGate';
import { alertDetail, alertLabel, cleanupState, nlClock, nlWhen, senderState } from './nlAdmin';
import { wallClock } from '@/lib/time/pacific';

const PT = 'America/Los_Angeles';

function todayPacificFromIso(iso: string): string {
  const t = Date.parse(iso);
  const w = wallClock(Number.isFinite(t) ? t : 0, PT);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

function monthName(ymd: string): string {
  const [, m] = ymd.split('-').map(Number);
  return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1];
}

function reportLabel(n: number): string {
  return n === 1 ? 'Daily report' : 'Daily reports';
}

function segWidth(n: number, limit: number): string {
  if (limit <= 0 || n <= 0) return '0%';
  return `${(n / limit) * 100}%`;
}

function BudgetMeter({ title, limit, parts }: {
  title: string;
  limit: number;
  parts: { key: string; label: string; n: number; seg: string }[];
}) {
  const sum = parts.reduce((s, p) => s + p.n, 0);
  return (
    <div className="nl-meter">
      <div className="nl-meter-head">
        <b>{title}</b>
        <span><strong>{sum.toLocaleString('en-US')}</strong> of {limit.toLocaleString('en-US')}</span>
      </div>
      <div className="nl-meter-bar">
        {parts.map((p) => <span key={p.key} className={p.seg} title={p.label} style={{ width: segWidth(p.n, limit) }} />)}
      </div>
      <ul className="nl-meter-legend">
        {parts.map((p) => <li key={p.key}><i className={p.seg} />{p.label} <b>{p.n.toLocaleString('en-US')}</b></li>)}
      </ul>
    </div>
  );
}

export default function NlHealth({ onForbidden, active = true }: { onForbidden(): void; active?: boolean }) {
  const gate = useRef(createRequestGate());
  const loaded = useRef(false);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [stats, setStats] = useState<NlStats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      await gated(gate.current, async () => {
        const [h, s] = await Promise.all([adminNlHealth(), adminNlStats()]);
        return { h, s };
      }, ({ h, s }) => { setHealth(h); setStats(s); });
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

  if (loading && !health) return <p className="fine" role="status">Loading…</p>;
  if (err) {
    return (
      <>
        <p className="err" role="alert">{`Couldn't load (${err}).`}</p>
        <button className="btn ghost sm" type="button" onClick={() => void load()}>Retry</button>
      </>
    );
  }
  if (!health || !stats) return null;

  const asOfMs = Date.parse(health.asOf);
  const nowMs = Number.isFinite(asOfMs) ? asOfMs : 0;
  const sender = senderState(health.worker.leaseUntil, nowMs);
  const clean = cleanupState(health.worker.retentionDay, health.worker.issuesRetentionDay, todayPacificFromIso(health.asOf));

  const failRow = (label: string, path: 'confirm' | 'issue') => {
    const rows = health.failures.filter((f) => f.path === path);
    if (rows.length === 0) return <p key={path} className="nl-hrow"><span className="hdot green" /><strong>{label}</strong> · none</p>;
    return rows.map((row) => {
      const amb = row.state === 'ambiguous' ? ' (acceptance unknown)' : '';
      return (
        <div key={`${path}:${row.state}:${row.errorCode}`}>
          <p className="nl-hrow"><span className="hdot amber" /><strong>{label}</strong> · <code>{row.errorCode}</code> · {row.n}{amb}</p>
          <p className="fine">Last {nlWhen(row.lastAt)}.</p>
        </div>
      );
    });
  };

  return (
    <>
      <div className="nl-bar">
        <p className="fine">Updated {nlClock(health.asOf)}</p>
        <button className="btn ghost sm" type="button" onClick={() => void load()}>Refresh</button>
      </div>
      <div className="card">
        <h3 className="nl-h3">Email budget (Resend free plan, shared with TruckeeLights)</h3>
        <p className="fine">Estimate: TruckeeLights&apos; own sends aren&apos;t counted, only the reserve we hold back for them.</p>
        <BudgetMeter
          title="Today (UTC)"
          limit={stats.budget.limitDay}
          parts={[
            { key: 'issue', label: 'Issues', n: stats.budget.dayUsed.issue, seg: 'nl-seg-issue' },
            { key: 'confirm', label: 'Confirm emails', n: stats.budget.dayUsed.confirm, seg: 'nl-seg-confirm' },
            { key: 'report', label: reportLabel(stats.budget.dayUsed.report), n: stats.budget.dayUsed.report, seg: 'nl-seg-report' },
            { key: 'held', label: 'Held back for TruckeeLights', n: stats.budget.otherSendersDay, seg: 'nl-seg-held' },
          ]}
        />
        <p className="fine">Other mail seen today by our webhook: {health.otherMailSeen.utcDay}. TruckeeLights sends that skip our webhook are missed.</p>
        <BudgetMeter
          title={`${monthName(stats.budget.utcDay)} (UTC)`}
          limit={stats.budget.limitMonth}
          parts={[
            { key: 'issue', label: 'Issues', n: stats.budget.monthUsed.issue, seg: 'nl-seg-issue' },
            { key: 'confirm', label: 'Confirm emails', n: stats.budget.monthUsed.confirm, seg: 'nl-seg-confirm' },
            { key: 'report', label: reportLabel(stats.budget.monthUsed.report), n: stats.budget.monthUsed.report, seg: 'nl-seg-report' },
            { key: 'held', label: 'Held back for TruckeeLights', n: stats.budget.otherSendersMonth, seg: 'nl-seg-held' },
          ]}
        />
        <p className="fine">Other mail seen this month: {health.otherMailSeen.month}.</p>
      </div>
      <div className="card">
        <h3 className="nl-h3">Failed sends, last 30 days</h3>
        {failRow('Confirm emails', 'confirm')}
        {failRow('Issues', 'issue')}
        {health.applyErrors.length === 0 && stats.providerBacklog === 0 ? (
          <p className="nl-hrow"><span className="hdot green" /><strong>Delivery reports</strong> · none failed to apply</p>
        ) : (
          <>
            {health.applyErrors.map((e) => (
              <p key={e.code} className="nl-hrow"><span className="hdot amber" /><strong>Delivery reports</strong> · <code>{e.code}</code> · {e.n} failed to apply</p>
            ))}
            {stats.providerBacklog > 0 && <p className="fine">{stats.providerBacklog} waiting to apply</p>}
          </>
        )}
      </div>
      <div className="card">
        <h3 className="nl-h3">Alerts</h3>
        {health.alerts.length === 0 ? <p className="fine">No alerts.</p> : health.alerts.map((a) => (
          <div key={a.key}>
            <p className="nl-hrow"><span className="hdot amber" /><strong>{alertLabel(a.kind)}</strong></p>
            <p className="fine">{alertDetail(a)} · {nlWhen(a.createdAt)} · {a.ownerEmailedAt ? `emailed to you ${nlWhen(a.ownerEmailedAt)}` : 'not emailed yet'}</p>
          </div>
        ))}
        <p className="fine">Showing the latest 30. Alerts carry codes and counts only, never an address.</p>
      </div>
      <div className="card">
        <h3 className="nl-h3">Background jobs</h3>
        <p className="nl-hrow"><span className={`hdot ${sender.tone}`} /><strong>Sender</strong> · {sender.text}</p>
        <p className="fine">{sender.fine}</p>
        <p className="nl-hrow"><span className={`hdot ${clean.tone}`} /><strong>Clean-up</strong> · {clean.text}</p>
        <p className="fine">Send records and delivery reports are deleted after 90 days. Older issues keep their picks and status only.</p>
        <p className="nl-hrow"><span className="hdot amber" /><strong>Click counts</strong> · off</p>
        <p className="fine">They start after the privacy page update, if you approve it.</p>
      </div>
    </>
  );
}