// AC-N0-04: /privacy/ lists §2 step 6; sitemap and Footer link.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import PrivacyPage from './page';
import { WORDING_VERSION } from '@/lib/newsletter/wording';
import { SUBMISSION_TERMS_VERSION } from '@/lib/submissions/wording';

const root = join(import.meta.dirname, '../../..');

function pageText() {
  const html = renderToStaticMarkup(createElement(PrivacyPage));
  return html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&apos;/g, "'");
}

describe('AC-N0-04 /privacy/ copy', () => {
  const text = pageText();

  it('shows the consent wording version constant', () => {
    expect(WORDING_VERSION).toBe('privacy-2026-12-b');
    expect(text).toContain(WORDING_VERSION);
  });

  it('shows submission terms version', () => {
    expect(text).toContain(SUBMISSION_TERMS_VERSION);
    expect(text).toContain('Event and calendar submissions');
  });

  // F7: each sentence states what 20261216000100_organizer_submissions.sql and the form do (pgTAP 62, e2e/submit.spec.ts).
  for (const needle of [
    'It also covers events and calendars that people send us.',
    'Only staff can see them, and we never publish your contact email',
    'We keep them with the entry and have set no end date',
    'sent to our staff inbox through Resend',
    'removes its hidden data, such as location, before sending it',
    'within about two hours after the entry is declined or approved',
    '30 days after the event',
    'It is not stored with your entry, and we delete it within about an hour after that day ends',
    'To have your contact details deleted, write to takedown@truckeevibes.com',
    'an event that is already published stays listed',
  ]) {
    it(`submissions: ${needle.slice(0, 60)}`, () => expect(text.replace(/\s+/g, ' ')).toContain(needle));
  }

  for (const needle of [
    'open your settings',
    'email address',
    'weekly',
    'monthly',
    'When you agreed',
    'Resend',
    'Turnstile',
    'Cloudflare Web Analytics',
    'every page',
    'cookieless',
    'clears them before',
    'keyed code',
    'never the IP address itself',
    'hourly counters',
    '30 days',
    'Delete my email',
    'manage page',
    "can't be recalled",
    'no click or interest tracking',
  ]) {
    it(`mentions: ${needle}`, () => expect(text).toContain(needle));
  }

  it('does not say Web Analytics is off on newsletter pages (§16.16)', () => {
    expect(text).not.toContain('not on newsletter pages');
  });

  it('does not describe deferred interest or click tracking as something we collect', () => {
    const lower = text.toLowerCase();
    for (const bad of ['interest tap', 'per-event tap', 'click tracking on', 'open tracking', 'tracking pixel']) {
      expect(lower).not.toContain(bad);
    }
  });
});

describe('AC-N0-04 sitemap and Footer', () => {
  it('lists /privacy/ in out/sitemap-pages.xml', () => {
    const sm = readFileSync(join(root, 'out/sitemap-pages.xml'), 'utf8');
    expect(sm).toContain('<url><loc>https://truckeevibes.com/privacy/</loc></url>');
  });

  it('links Privacy in the site Footer', () => {
    const foot = readFileSync(join(root, 'src/components/layout/Footer.tsx'), 'utf8');
    expect(foot).toMatch(/href="\/privacy\/"/);
    expect(foot).toContain('Privacy');
  });
});
