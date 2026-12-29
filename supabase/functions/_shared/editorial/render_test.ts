import { assert, assertEquals, assertFalse, assertStringIncludes, assertThrows } from '@std/assert';
import {
  clearEditorialCache,
  editorialEditionForWeeklyCode,
  parseEditorialEdition,
  resetEditorialJsonReader,
  setEditorialJsonReader,
} from './load.ts';
import {
  editorialProseOk,
  isAllowedShareMailto,
  renderEditorialIssue,
  shareMailtoHref,
  survivorsForEdition,
} from './render.ts';
import type { EditorialEdition } from './types.ts';
import { assertContentGate, type IssueView, renderIssue } from '../nlEmail.ts';

const SITE = 'https://truckeevibes.com';
const FN = 'fixture-project.supabase.test';

const SCRATCH_EDITION: EditorialEdition = {
  subject: 'Christmas week on the ridge: six stories to save',
  headline: 'A Truckee Christmas Eve on the tracks',
  intro: 'Snow lingers on the eaves and the week ahead mixes old-town traditions with live rooms and kid crafts.',
  signoff: 'Warm holidays from your neighbors at TruckeeVibes.',
  sections: [
    {
      label: 'Community',
      slug: 'nl-send-000001',
      title: 'Wooten Brothers live',
      when: 'Tue Dec 9 · 8 pm',
      place: 'Nl Send Hall · Truckee',
      body: ['Brothers night brings groove and bass to downtown.'],
      linkLabel: 'Details on the organizer site',
    },
    {
      label: 'Kids',
      slug: 'nl-send-000005',
      title: 'Craft Hour at the Library',
      when: 'Sun Dec 13 · All day',
      place: 'Nl Send Hall · Truckee',
      body: ['Kids build a cardboard reindeer with librarians.'],
      linkLabel: 'Library listing',
      aside: 'The branch has hosted holiday crafts since the stone building opened in 1908.',
    },
    {
      label: 'Music',
      slug: 'nl-send-missing-slug',
      title: 'Should not render',
      when: 'Mon · 7 pm',
      place: 'Nowhere',
      body: ['This section requires a live snapshot slug.'],
      linkLabel: 'Nope',
    },
  ],
};

function scratchView(code: string): IssueView {
  return {
    code,
    kind: 'weekly',
    period_start: '2026-12-21',
    period_end: '2026-12-28',
    intro: null,
    subject: 'DB subject (overridden by editorial JSON)',
    month_label: null,
    cta_url: `https://truckeevibes.com/?utm_source=newsletter&utm_medium=email&utm_campaign=${code.replace(/-R\d+$/, '')}`,
    picks: [
      {
        event_id: 'c3000000-0000-4000-8000-000000000001',
        letter: 'A',
        rank: 1,
        line: 'ignored for editorial lint',
        headline: false,
        title: 'Wooten Brothers live',
        slug: 'nl-send-000001',
        starts_at: '2026-12-10T04:00:00Z',
        start_day: '2026-12-09',
        all_day: false,
        time_known: true,
        free: false,
        venue_name: 'Nl Send Hall',
        area_label: 'Truckee',
        url: 'https://organizer.example.test/show',
        url_class: 'organizer',
        content_class: 'editorial',
      },
      {
        event_id: 'c3000000-0000-4000-8000-000000000005',
        letter: 'E',
        rank: 2,
        line: 'also ignored',
        headline: false,
        title: 'Craft Hour at the Library',
        slug: 'nl-send-000005',
        starts_at: '2026-12-13T08:00:00Z',
        start_day: '2026-12-13',
        all_day: true,
        time_known: false,
        free: true,
        venue_name: 'Nl Send Hall',
        area_label: 'Truckee',
        url: 'https://library.example.test/crafts',
        url_class: 'organizer',
        content_class: 'editorial',
      },
    ],
  };
}

function mockReaderFor2121(edition: EditorialEdition): (rel: string) => unknown {
  return (rel: string) => {
    if (rel !== './2026-12-21.json') throw new Deno.errors.NotFound();
    return edition;
  };
}

function withEditionJson(edition: EditorialEdition, fn: () => void): void {
  clearEditorialCache();
  setEditorialJsonReader(mockReaderFor2121(edition));
  try {
    fn();
  } finally {
    resetEditorialJsonReader();
    clearEditorialCache();
  }
}

Deno.test('parseEditorialEdition accepts the conductor schema; rejects bad labels', () => {
  assert(parseEditorialEdition(SCRATCH_EDITION));
  assertEquals(parseEditorialEdition({ ...SCRATCH_EDITION, sections: [{ ...SCRATCH_EDITION.sections[0], label: 'Sports' }] }), null);
});

Deno.test('editorial: missing snapshot slug drops the section; survivors count', () => {
  const surv = survivorsForEdition(SCRATCH_EDITION, scratchView('W-2026-12-21').picks);
  assertEquals(surv.length, 2);
  assertEquals(surv[0].section.label, 'Community');
  assertFalse(surv.some((s) => s.section.slug === 'nl-send-missing-slug'));
});

Deno.test('editorial render: subject, masthead, aside, free tag, share mailto, footer + List-Unsubscribe', () => {
  const view = scratchView('W-2026-12-21');
  const r = renderEditorialIssue({
    edition: SCRATCH_EDITION,
    ctaUrl: view.cta_url,
    picks: view.picks,
    masked: 'a•••@example.test',
    prefsToken: 'PREFS',
    unsubToken: 'UNSUB',
    site: SITE,
    fnHost: FN,
    postal: null,
  });
  assertEquals(r.subject, 'Christmas week around Truckee');
  assertStringIncludes(r.html, 'Christmas edition');
  assertStringIncludes(r.html, 'Christmas week around Truckee');
  assertStringIncludes(r.html, 'since the stone building opened in 1908');
  assertStringIncludes(r.html, 'Free');
  assertStringIncludes(r.html, 'Share with a friend');
  const share = shareMailtoHref(SITE, survivorsForEdition(SCRATCH_EDITION, view.picks));
  assertStringIncludes(r.html, share.replace(/&/g, '&amp;'));
  assertStringIncludes(r.text, share);
  assert(!r.text.includes('Should not render'));
  assertStringIncludes(r.html, 'Unsubscribe');
  assertEquals(r.headers['List-Unsubscribe'], `<https://${FN}/functions/v1/newsletter-manage?t=UNSUB>`);
  assertStringIncludes(r.html, 'Every event links to its organizer');
});

function escLike(s: string): string {
  return s; // spot checks use plain phrases present after escA in template
}

Deno.test('editorial content gate passes; empty survivors fails; bad prose fails', () => {
  withEditionJson(SCRATCH_EDITION, () => {
    const view = scratchView('W-2026-12-21');
    const r = renderEditorialIssue({
      edition: SCRATCH_EDITION,
      ctaUrl: view.cta_url,
      picks: view.picks,
      masked: 'a•••@example.test',
      prefsToken: 'PREFS',
      unsubToken: 'UNSUB',
      site: SITE,
      fnHost: FN,
      postal: null,
    });
    assertContentGate(r, { view, site: SITE, fnHost: FN, postal: null, commercial: false });

    const emptyView = { ...view, picks: [] };
    assertThrows(
      () => assertContentGate(r, { view: emptyView, site: SITE, fnHost: FN, postal: null, commercial: false }),
      Error,
      'content_gate:empty',
    );
  });

  const bad = { ...SCRATCH_EDITION, intro: 'Buy now at https://evil.test' };
  assertFalse(editorialProseOk(bad));
});

Deno.test('renderIssue uses editorial JSON for W-2026-12-21 and rehearsals only when file present', () => {
  withEditionJson(SCRATCH_EDITION, () => {
    const view = scratchView('W-2026-12-21');
    const r = renderIssue({
      view,
      masked: 'a•••@example.test',
      prefsToken: 'PREFS',
      unsubToken: 'UNSUB',
      site: SITE,
      fnHost: FN,
      postal: null,
    });
    assertEquals(r.subject, 'Christmas week around Truckee');
    const reh = renderIssue({
      view: { ...view, code: 'W-2026-12-21-R1' },
      masked: 'a•••@example.test',
      prefsToken: 'PREFS',
      unsubToken: 'UNSUB',
      site: SITE,
      fnHost: FN,
      postal: null,
    });
    assertEquals(reh.subject, 'Christmas week around Truckee');
    assertEquals(editorialEditionForWeeklyCode('W-2026-12-14'), null);
  });
});

Deno.test('html/text link parity for editorial share mailto and pick URLs', () => {
  const view = scratchView('W-2026-12-21');
  withEditionJson(SCRATCH_EDITION, () => {
    const r = renderIssue({
      view,
      masked: 'a•••@example.test',
      prefsToken: 'PREFS',
      unsubToken: 'UNSUB',
      site: SITE,
      fnHost: FN,
      postal: null,
    });
    assertContentGate(r, { view, site: SITE, fnHost: FN, postal: null, commercial: false });
    assertStringIncludes(r.text, 'https://organizer.example.test/show');
    assertStringIncludes(r.text, 'https://library.example.test/crafts');
  });
});

Deno.test('share mailto allows only signup URL and events@ in body', () => {
  const ok = shareMailtoHref(SITE);
  assert(isAllowedShareMailto(ok, SITE));
  assertFalse(isAllowedShareMailto('mailto:?body=https://evil.test', SITE));
});

Deno.test('editorial gate skips pick line lint (intentionally bad lines still pass)', () => {
  withEditionJson(SCRATCH_EDITION, () => {
    const view = scratchView('W-2026-12-21');
    view.picks[0].line = '50% off tickets!!';
    const r = renderIssue({
      view,
      masked: 'a•••@example.test',
      prefsToken: 'PREFS',
      unsubToken: 'UNSUB',
      site: SITE,
      fnHost: FN,
      postal: null,
    });
    assertContentGate(r, { view, site: SITE, fnHost: FN, postal: null, commercial: false });
  });
});

Deno.test('editorial layout uses table structure and readable line length hints', () => {
  const view = scratchView('W-2026-12-21');
  const r = renderEditorialIssue({
    edition: SCRATCH_EDITION,
    ctaUrl: view.cta_url,
    picks: view.picks,
    masked: 'x',
    prefsToken: 'P',
    unsubToken: 'U',
    site: SITE,
    fnHost: FN,
    postal: null,
  });
  assertStringIncludes(r.html, 'role="presentation"');
  assertStringIncludes(r.html, 'max-width: 600px');
  assertStringIncludes(r.html, 'class="issue-content"');
  assertFalse(r.html.includes('class="card"'));
  assertFalse(r.html.includes('border-radius:14px 14px 0 0'));
  assertStringIncludes(r.html, '#1a3d34');
});
Deno.test('the bundled Christmas edition survives an Edge deployment and renders all six sections', () => {
  const edition = editorialEditionForWeeklyCode('W-2026-12-21');
  assert(edition);
  assertEquals(edition.sections.length, 6);
  const view = scratchView('W-2026-12-21');
  const pick = view.picks[0];
  view.picks = edition.sections.map((section, index) => ({
    ...pick,
    rank: index + 1,
    slug: section.slug,
    url: SITE + '/events/' + section.slug + '/',
  }));
  const r = renderIssue({view, site: SITE, fnHost: FN, postal: null, masked: 'preview', prefsToken: 'PREFS', unsubToken: 'UNSUB'});
  assertEquals(r.subject, edition.subject);
  assertContentGate(r, {view, site: SITE, fnHost: FN, postal: null, commercial: false});
  for (const section of edition.sections) assertStringIncludes(r.text, section.title);
  const share = decodeURIComponent(shareMailtoHref(SITE, survivorsForEdition(edition, view.picks)));
  assertStringIncludes(share, edition.sections[0].title);
  assertFalse(share.includes('PREFS') || share.includes('UNSUB'));
});
