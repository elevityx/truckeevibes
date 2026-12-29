'use client';

import { useState } from 'react';
import NlHealth from './NlHealth';
import NlIssues from './NlIssues';
import NlOverview from './NlOverview';
import NlSubscribers from './NlSubscribers';

type Section = 'overview' | 'subs' | 'issues' | 'health';

const LABELS: Record<Section, string> = {
  overview: 'Overview',
  subs: 'Subscribers',
  issues: 'Issues',
  health: 'Health',
};

export default function NewsletterTab({
  onForbidden, active, quietNonce = 0, quietPass = 0, quietPending = false,
}: {
  onForbidden(): void;
  active: boolean;
  quietNonce?: number;
  quietPass?: number;
  quietPending?: boolean;
}) {
  const [section, setSection] = useState<Section>('overview');
  const [seen, setSeen] = useState<Section[]>([]);
  if (active && !seen.includes(section)) {
    setSeen((prev) => (prev.includes(section) ? prev : [...prev, section]));
  }

  return (
    <div className="panel nl">
      <h1 className="adm-title">Newsletter</h1>
      <div className="nl-sections" role="group" aria-label="Newsletter sections">
        {(Object.keys(LABELS) as Section[]).map((s) => (
          <button
            key={s}
            type="button"
            className="fb"
            aria-pressed={section === s}
            onClick={() => setSection(s)}
          >
            {LABELS[s]}
          </button>
        ))}
      </div>
      {seen.includes('overview') && (
        <div className="nl-body" hidden={section !== 'overview'}><NlOverview onForbidden={onForbidden} active={active} /></div>
      )}
      {seen.includes('subs') && (
        <div className="nl-body" hidden={section !== 'subs'}><NlSubscribers onForbidden={onForbidden} active={active && section === 'subs'} quietNonce={quietNonce} quietPass={quietPass} quietPending={quietPending} /></div>
      )}
      {seen.includes('issues') && (
        <div className="nl-body" hidden={section !== 'issues'}><NlIssues onForbidden={onForbidden} active={active && section === 'issues'} /></div>
      )}
      {seen.includes('health') && (
        <div className="nl-body" hidden={section !== 'health'}><NlHealth onForbidden={onForbidden} active={active && section === 'health'} /></div>
      )}
    </div>
  );
}