'use client';

import Lockup from '@/components/brand/Lockup';
import { useRef, useState, type KeyboardEvent } from 'react';
import JobsTab from './JobsTab';
import NewsletterTab from './NewsletterTab';
import QueueTab from './QueueTab';
import SourcesTab from './SourcesTab';
import SubmissionsTab from './SubmissionsTab';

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

const sections = [
  { id: 'queue', label: 'Queue' },
  { id: 'submissions', label: 'Submissions' },
  { id: 'sources', label: 'Sources' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'newsletter', label: 'Newsletter' },
] as const;

type Tab = (typeof sections)[number]['id'];

/** Console: the review queue, the source health board, the Jobs panel and the Newsletter tab. All tabs stay mounted so state survives a tab switch. */
export default function Console({ onForbidden, onSignOut, quietNonce = 0, quietPass = 0, quietPending = false }: Props) {
  const [tab, setTab] = useState<Tab>('queue');
  const [open, setOpen] = useState<number | null>(null);
  const [submissionOpen, setSubmissionOpen] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  function closeMenu() {
    setMenuOpen(false);
    if (menuButton.current?.getClientRects().length) menuButton.current.focus();
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % sections.length; break;
      case 'ArrowUp': next = (index + sections.length - 1) % sections.length; break;
      case 'Home': next = 0; break;
      case 'End': next = sections.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setTab(sections[next].id);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div className="adm adm-shell">
      <aside className="adm-sidebar" aria-label="Back office" onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOpen) closeMenu();
      }}>
        <div className="adm-sidebar-head">
          <div className="adm-identity">
            <Lockup small />
            <span>Back office</span>
          </div>
          <button ref={menuButton} className="btn ghost adm-menu-toggle" type="button"
            aria-expanded={menuOpen} aria-controls="adm-menu" onClick={() => setMenuOpen(!menuOpen)}>
            Menu <span aria-hidden="true">{menuOpen ? '▴' : '▾'}</span>
          </button>
        </div>
        <nav id="adm-menu" className="adm-menu" aria-label="Back-office navigation" data-open={menuOpen}>
          <div className="adm-sections" role="tablist" aria-label="Back-office sections" aria-orientation="vertical">
            {sections.map(({ id, label }, index) => (
              <button key={id} className="adm-section" role="tab" id={`tab-${id}`} aria-selected={tab === id}
                aria-controls={`pane-${id}`} tabIndex={tab === id ? 0 : -1} type="button"
                onKeyDown={(event) => navigate(event, index)}
                onClick={() => { setTab(id); if (menuOpen) closeMenu(); }}>
                <span>{label}</span>
                {id === 'queue' && open !== null && <span className="adm-queue-count" aria-label={`${open} open`}>{open}</span>}
                {id === 'submissions' && submissionOpen !== null && submissionOpen > 0 && (
                  <span className="adm-queue-count" aria-label={`${submissionOpen} open`}>{submissionOpen}</span>
                )}
              </button>
            ))}
          </div>
          <button className="btn ghost adm-sign-out" type="button" onClick={onSignOut}>Sign out</button>
        </nav>
      </aside>
      <main className="adm-workspace" aria-label="Back-office content">
        <div role="tabpanel" tabIndex={0} id="pane-queue" aria-labelledby="tab-queue" hidden={tab !== 'queue'}>
          <QueueTab onForbidden={onForbidden} onCount={setOpen} />
        </div>
        <div role="tabpanel" tabIndex={0} id="pane-submissions" aria-labelledby="tab-submissions" hidden={tab !== 'submissions'}>
          <SubmissionsTab onForbidden={onForbidden} active={tab === 'submissions'} onOpenCount={setSubmissionOpen} />
        </div>
        <div role="tabpanel" tabIndex={0} id="pane-sources" aria-labelledby="tab-sources" hidden={tab !== 'sources'}>
          <SourcesTab onForbidden={onForbidden} active={tab === 'sources'} />
        </div>
        <div role="tabpanel" tabIndex={0} id="pane-jobs" aria-labelledby="tab-jobs" hidden={tab !== 'jobs'}>
          <JobsTab onForbidden={onForbidden} active={tab === 'jobs'} />
        </div>
        <div role="tabpanel" tabIndex={0} id="pane-newsletter" aria-labelledby="tab-newsletter" hidden={tab !== 'newsletter'}>
          <NewsletterTab onForbidden={onForbidden} active={tab === 'newsletter'} quietNonce={quietNonce} quietPass={quietPass} quietPending={quietPending} />
        </div>
      </main>
    </div>
  );
}
