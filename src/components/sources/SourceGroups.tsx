'use client';

import { useEffect, useState } from 'react';
import { listSourcesPublic } from '@/lib/data';
import { safeWebsite } from '@/components/list/links';
import type { SnapshotSource } from '@/components/list/snapshot';
import { supabaseConfigured } from '@/config/public-env';

type Status = SnapshotSource['status'];

/** The link for one source: only a plain https homepage becomes an href; otherwise the name shows unlinked. */
export function sourceLink(s: Pick<SnapshotSource, 'name' | 'homepageUrl'>): { name: string; href: string | null } {
  return { name: s.name, href: safeWebsite(s.homepageUrl) };
}

/** Host plus path for display: no scheme, no `www.`, no trailing slash. Display only; the href is never rewritten. */
export function displayUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    return `${host}${path}`;
  } catch {
    return url;
  }
}

import { OWNER_DECISION_NAMES, SCHEDULED_OWNER_DECISION_SOURCE_NAMES } from '@/lib/ownerDecisionSources';

const SCHEDULED_ACTIVE_LABEL = 'Read every morning';
const OWNER_DECISION_LABEL = "Read a few times a week (owner's decision)";
const SCHEDULED_OWNER_DECISION_LABEL = "Read on schedule (owner's decision)";

const GROUPS: { status: Status; title: string; blurb: string; label: string; tone: string }[] = [
  { status: 'active', title: 'Calendars we read', blurb: 'We read these on a schedule and list what they publish, with a link back.', label: SCHEDULED_ACTIVE_LABEL, tone: 'active' },
  { status: 'paused', title: 'Not included yet', blurb: 'Public calendars we have found but do not read yet.', label: 'Not included yet', tone: 'paused' },
  { status: 'link_only', title: 'Link only', blurb: 'We point to these; we do not read them. Ask us if you would like your calendar read.', label: 'Link only', tone: 'link' },
];

/** One status row (canvas .srcrow): name (linked when safe), status label, domain line. */
function StatusRow({ s, label, tone }: { s: SnapshotSource; label: string; tone: string }) {
  const { name, href } = sourceLink(s);
  return (
    <li className="srcrow">
      {href ? <a href={href} rel="noopener noreferrer">{name}</a> : <span className="srow-name">{name}</span>}
      <span className={`status ${tone}`}>{label}</span>
      <span className="meta">{displayUrl(s.homepageUrl)}</span>
    </li>
  );
}

/**
 * The three source groups. First paint comes from the build snapshot; the live read then replaces it. A failed live read
 * keeps the snapshot. Text only (V6).
 */
export default function SourceGroups({ initial }: { initial: SnapshotSource[] }) {
  const [rows, setRows] = useState<SnapshotSource[]>(initial);
  // Until the live read answers, an empty list means "not known yet" (R1b-CO1), never "0 calendars".
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (!supabaseConfigured()) return;
    let live = true;
    listSourcesPublic()
      .then((r) => {
        if (!live) return;
        if (r.length > 0) setRows(r);
        setSettled(true);
      })
      .catch(() => live && setSettled(true));
    return () => {
      live = false;
    };
  }, []);

  const groups = GROUPS.map((group) => ({
    ...group,
    sources: rows.filter((source) => source.status === group.status),
  }));
  const unknown = rows.length === 0;
  return (
    <>
      {!unknown && (
        <>
          <nav className="source-index" aria-label="Source groups">
            {groups.map((group) => (
              <a key={group.status} href={`#g-${group.status}`}>
                <strong>{group.sources.length}</strong>{' '}<span>{group.title}</span>
              </a>
            ))}
          </nav>
          <p className="proof">Our event listings come from the calendars we read.</p>
        </>
      )}
      {groups.map((g) => (
        <section key={g.status} className="sgroup" aria-labelledby={`g-${g.status}`}>
          <div className="dayh">
            <h2 className="gh" id={`g-${g.status}`} tabIndex={-1}>{g.title}</h2>
            {!unknown && <span className="cnt">{g.sources.length}</span>}
          </div>
          <p className="small">{g.blurb}</p>
          {unknown && !settled ? (
            <p className="small">Loading the calendar list…</p>
          ) : g.sources.length === 0 ? (
            <p className="small">No calendars listed right now.</p>
          ) : (
            <ul className="srows">
              {g.sources.map((s) => (
                <StatusRow
                  key={s.homepageUrl + s.name}
                  s={s}
                  label={
                    g.status === 'active' && SCHEDULED_OWNER_DECISION_SOURCE_NAMES.has(s.name)
                      ? SCHEDULED_OWNER_DECISION_LABEL
                      : g.status === 'active' && OWNER_DECISION_NAMES.has(s.name)
                        ? OWNER_DECISION_LABEL
                        : g.label
                  }
                  tone={g.tone}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  );
}
