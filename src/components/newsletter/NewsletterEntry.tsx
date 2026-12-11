'use client';

import { useId } from 'react';
import { openFold } from './openFold';
import { useNlEnrollment } from './useNlEnrollment';
import './newsletter.css';

type EntryKind = 'header' | 'footer' | 'banner';

interface Props {
  kind: EntryKind;
  current?: boolean;
}

/** Entry points hidden when enroll is closed or the RPC errors (AC-N1-46); §16.23 `?nl=preview` reveals. */
export default function NewsletterEntry({ kind, current }: Props) {
  const { preview, enrollOpen } = useNlEnrollment();

  if (!preview && enrollOpen !== true) return null;

  if (kind === 'header') {
    return (
      <a className="nav-newsletter" href={preview ? '/newsletter/?nl=preview' : '/newsletter/'} aria-current={current ? 'page' : undefined}>
        Newsletter
      </a>
    );
  }

  if (kind === 'banner') {
    return <BannerInvite />;
  }

  return (
    <button type="button" className="linkbtn nl-entry" onClick={(event) => openFold('footer', event.currentTarget)}>
      Get our picks by email
    </button>
  );
}

function BannerInvite() {
  const titleId = useId();
  return (
    <li role="presentation">
      <aside className="nl-banner" aria-labelledby={titleId}>
        <div>
          <h3 id={titleId}>Free local picks by email</h3>
          <p>Weekly or monthly. No account.</p>
        </div>
        <button
          type="button"
          className="btn primary"
          onClick={(event) => openFold('banner', event.currentTarget)}
        >
          Get our picks
        </button>
      </aside>
    </li>
  );
}
