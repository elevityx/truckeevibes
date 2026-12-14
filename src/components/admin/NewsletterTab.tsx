'use client';

import { useMemo, useState } from 'react';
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

export default function NewsletterTab({ onForbidden, active }: { onForbidden(): void; active: boolean }) {
  const [section, setSection] = useState<Section>('overview');
  const [everOpened, setEverOpened] = useState<Set<Section>>(() => new Set());

  const opened = useMemo(() => {
    const o = new Set(everOpened);
    if (active) o.add(section);
    return o;
  }, [everOpened, active, section]);

  const select = (s: Section) => {
    setSection(s);
    setEverOpened((prev) => {
      if (prev.has(s)) return prev;
      const next = new Set(prev);
      next.add(s);
      return next;
    });
  };

  return (
    <div className="panel nl">
      <div className="nl-sections" role="group" aria-label="Newsletter sections">
        {(Object.keys(LABELS) as Section[]).map((s) => (
          <button
            key={s}
            type="button"
            className="fb"
            aria-pressed={section === s}
            onClick={() => select(s)}
          >
            {LABELS[s]}
          </button>
        ))}
      </div>
      {opened.has('overview') && (
        <div hidden={section !== 'overview'}><NlOverview onForbidden={onForbidden} active={active} /></div>
      )}
      {opened.has('subs') && (
        <div hidden={section !== 'subs'}><NlSubscribers onForbidden={onForbidden} active={active && section === 'subs'} /></div>
      )}
      {opened.has('issues') && (
        <div hidden={section !== 'issues'}><NlIssues onForbidden={onForbidden} active={active && section === 'issues'} /></div>
      )}
      {opened.has('health') && (
        <div hidden={section !== 'health'}><NlHealth onForbidden={onForbidden} active={active && section === 'health'} /></div>
      )}
    </div>
  );
}