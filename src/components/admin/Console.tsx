'use client';

import Link from 'next/link';
import { useState } from 'react';
import JobsTab from './JobsTab';
import NewsletterTab from './NewsletterTab';
import QueueTab from './QueueTab';
import SourcesTab from './SourcesTab';

interface Props {
  /** A forbidden error means the session may have dropped to aal1: re-run the gate. */
  onForbidden(): void;
  onSignOut(): void;
  /** Bumps when a same-user auth event starts a quiet gate. Subscriber rows clear. */
  quietNonce?: number;
  /** Bumps when that quiet gate still returns the console. Subscriber rows reload. */
  quietPass?: number;
  /** True until that quiet gate passes. Subscriber rows stay hidden and do not load. */
  quietPending?: boolean;
}

type Tab = 'queue' | 'sources' | 'jobs' | 'newsletter';

/** Console: the review queue, the source health board, the Jobs panel and the Newsletter tab. All tabs stay mounted so state survives a tab switch. */
export default function Console({ onForbidden, onSignOut, quietNonce = 0, quietPass = 0, quietPending = false }: Props) {
  const [tab, setTab] = useState<Tab>('queue');
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="adm">
      <div className="adm-bar">
        <Link className="wm disp" href="/">TruckeeVibes</Link>
        <span className="tag">Back office</span>
        <span className="sp" />
        <button className="btn ghost" type="button" onClick={onSignOut}>Sign out</button>
      </div>
      <div className="adm-in">
        <div className="tabs" role="tablist">
          <button className="tab" role="tab" id="tab-queue" aria-selected={tab === 'queue'} aria-controls="pane-queue" type="button" onClick={() => setTab('queue')}>
            Queue{open !== null ? ` (${open})` : ''}
          </button>
          <button className="tab" role="tab" id="tab-sources" aria-selected={tab === 'sources'} aria-controls="pane-sources" type="button" onClick={() => setTab('sources')}>
            Sources
          </button>
          <button className="tab" role="tab" id="tab-jobs" aria-selected={tab === 'jobs'} aria-controls="pane-jobs" type="button" onClick={() => setTab('jobs')}>
            Jobs
          </button>
          <button className="tab" role="tab" id="tab-newsletter" aria-selected={tab === 'newsletter'} aria-controls="pane-newsletter" type="button" onClick={() => setTab('newsletter')}>
            Newsletter
          </button>
        </div>
        <div role="tabpanel" id="pane-queue" aria-labelledby="tab-queue" hidden={tab !== 'queue'}>
          <QueueTab onForbidden={onForbidden} onCount={setOpen} />
        </div>
        <div role="tabpanel" id="pane-sources" aria-labelledby="tab-sources" hidden={tab !== 'sources'}>
          <SourcesTab onForbidden={onForbidden} active={tab === 'sources'} />
        </div>
        <div role="tabpanel" id="pane-jobs" aria-labelledby="tab-jobs" hidden={tab !== 'jobs'}>
          <JobsTab onForbidden={onForbidden} active={tab === 'jobs'} />
        </div>
        <div role="tabpanel" id="pane-newsletter" aria-labelledby="tab-newsletter" hidden={tab !== 'newsletter'}>
          <NewsletterTab onForbidden={onForbidden} active={tab === 'newsletter'} quietNonce={quietNonce} quietPass={quietPass} quietPending={quietPending} />
        </div>
      </div>
    </div>
  );
}
