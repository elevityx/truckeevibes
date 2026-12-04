// @vitest-environment happy-dom
// Duplicate Guard S3 (Spec_Duplicate_Guard §4 S3, AC-S3-01..06): the Queue tab mounted in a DOM with the data layer mocked.
// AC-S3-02 (two columns >= 720 px, stacked at 390 px, scrollWidth == innerWidth) and AC-S3-07 (1280 / 390 screenshots) need a real
// browser and are verified at review, not here. Copy is the mockup's (10 - Projects/P-TruckeeVibes/Assets/dupe-guard-2026-12).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const adminQueue = vi.fn();
const adminDecideCard = vi.fn();
const adminCardOpen = vi.fn();
const adminOwnerMinutes7d = vi.fn();
const adminDupHistory = vi.fn();
const adminUnmergeEvent = vi.fn();
const adminForgetNotDuplicate = vi.fn();

vi.mock('@/lib/data', async () => {
  const errors = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  const types = await vi.importActual<typeof import('@/lib/data/types')>('@/lib/data/types');
  return {
    ...types, ...errors,
    adminQueue: (...a: unknown[]) => adminQueue(...a),
    adminDecideCard: (...a: unknown[]) => adminDecideCard(...a),
    adminCardOpen: (...a: unknown[]) => adminCardOpen(...a),
    adminOwnerMinutes7d: (...a: unknown[]) => adminOwnerMinutes7d(...a),
    adminDupHistory: (...a: unknown[]) => adminDupHistory(...a),
    adminUnmergeEvent: (...a: unknown[]) => adminUnmergeEvent(...a),
    adminForgetNotDuplicate: (...a: unknown[]) => adminForgetNotDuplicate(...a),
  };
});

import { formatRange } from '@/lib/time/pacific';
import { DataError } from '@/lib/data/types';
import QueueTab from './QueueTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TZ = 'America/Los_Angeles';
const ev = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id, slug: id, title, summary: '', status: 'published', startsAt: '2026-12-17T02:00:00Z', endsAt: null, allDay: false, timeKnown: true,
  confidence: null, venue: null, address: null, town: null, area: null, categories: [], priceKind: 'free', age: 'all_ages',
  organizerUrl: null, ticketUrl: null, lockedFields: [], ...over,
});
const base = { createdAt: '2026-12-03T10:00:00Z', openedAt: null, sourceId: null, duplicates: [], heldRun: null };

// Rescue pair: A (other) venued with no links, B (event) has no place.
const RESCUE = {
  ...base, id: 'card-rescue', kind: 'possible_duplicate', match: 'one side has no place · same start · title 0.61',
  event: ev('ev-rescue-b', 'The Rescue: Avalanche Education Series w/ Tahoe Mountain Sports'),
  otherEvent: ev('ev-rescue-a', 'The Rescue: Avalanche Education Series #3', { venue: 'Alibi Ale Works – Truckee Public House', town: 'Truckee' }),
  sources: [{ name: 'Truckee Chamber', class: 'aggregator', trust: 'review', sourceUrl: null }],
  otherSources: [{ name: 'Alibi Ale Works', class: 'venue', trust: 'review', sourceUrl: null }],
};
// Diamond pair: all day, same place, links on both sides, null match.
const DIAMOND = {
  ...base, id: 'card-diamond', kind: 'possible_duplicate', match: null,
  event: ev('ev-diamond-b', 'Official Opening Day – Dec. 3', {
    allDay: true, startsAt: '2026-12-03T08:00:00Z', venue: 'Diamond Peak Ski Resort', town: 'Incline Village', status: 'pending',
    organizerUrl: 'https://www.diamondpeak.com/',
  }),
  otherEvent: ev('ev-diamond-a', '60th Anniversary $60 Deal Day: Opening Day', {
    allDay: true, startsAt: '2026-12-03T08:00:00Z', venue: 'Diamond Peak Ski Resort', town: 'Incline Village', ticketUrl: 'https://www.diamondpeak.com/tix',
  }),
  sources: [{ name: 'Diamond Peak', class: 'venue', trust: 'review', sourceUrl: 'https://www.diamondpeak.com/event/projected-opening-day/' }],
  otherSources: [{ name: 'Diamond Peak', class: 'venue', trust: 'review', sourceUrl: 'https://www.diamondpeak.com/event/60th-anniversary-60-days/' }],
};
const NEW_EVENT = { ...base, id: 'card-new', kind: 'event', match: null, event: ev('ev-new', 'Open Mic Night'), otherEvent: null, sources: [], otherSources: [] };
const HELD = {
  ...base, id: 'card-held', kind: 'held_run', match: null, event: null, otherEvent: null, sources: [], otherSources: [],
  heldRun: { runId: 'r1', status: 'pending', summary: {}, itemCount: 3, sample: ['A'] },
};
const BUDGET = { ...base, id: 'card-budget', kind: 'source_budget', match: null, event: null, otherEvent: null, sources: [], otherSources: [] };

const AUTO_OK = {
  kind: 'auto_merged', at: '2026-12-03T20:00:00Z', loserId: 'ev-rr-loser', survivorId: 'ev-rr-keep', title: 'Model Railroad',
  startsAt: '2026-12-03T23:00:00Z', endsAt: '2026-12-04T01:00:00Z', allDay: false, venue: 'Truckee Community Recreation Center',
  note: 'Same title, place and time.', undoable: true,
};
const AUTO_STUCK = {
  kind: 'auto_merged', at: '2026-12-03T21:00:00Z', loserId: 'ev-ww-loser', survivorId: 'ev-ww-keep', title: 'Wild Work Reading + Book Signing',
  startsAt: '2026-12-04T02:00:00Z', endsAt: null, allDay: false, venue: 'Alibi Ale Works', note: 'Same title and time; one copy had no place.', undoable: false,
};
const REM_VENUE = {
  kind: 'remembered', eventLo: 'ev-lo', eventHi: 'ev-hi', titleA: 'Ski Lesson Kids', titleB: 'Ski Lesson Adults', venue: 'Palisades Tahoe',
  scope: 'titles_at_venue', decidedAt: '2026-12-01T00:00:00Z',
};
const REM_PAIR = {
  kind: 'remembered', eventLo: 'ev-lo2', eventHi: 'ev-hi2', titleA: 'Trivia', titleB: 'Trivia Night', venue: null, scope: 'pair', decidedAt: '2026-12-02T00:00:00Z',
};

let root: Root | null = null;
let box: HTMLElement;
const onForbidden = vi.fn();
const onCount = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function settle() {
  for (let i = 0; i < 5; i++) await flush();
}
async function mount() {
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(QueueTab, { onForbidden, onCount })); });
  await settle();
}
const text = () => (box.textContent ?? '').replace(/\s+/g, ' ');
const btn = (label: string | RegExp, within: ParentNode = document) =>
  (Array.from(within.querySelectorAll('button')) as HTMLButtonElement[]).find((b) => {
    const t = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
    return typeof label === 'string' ? t === label : label.test(t);
  });
async function click(el: Element | undefined) {
  if (!el) throw new Error('button not found');
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
}
const filter = (label: string | RegExp) => click(btn(label, box));
const toast = () => document.querySelector('[role="status"][aria-live="polite"]') as HTMLElement | null;
const cardEl = (title: string) =>
  (Array.from(box.querySelectorAll('li')) as HTMLElement[]).find((li) => (li.textContent ?? '').includes(title) && li.querySelector('.ab, [class*="qcard"]') !== null) ?? null;
const rowOf = (title: string) =>
  (Array.from(box.querySelectorAll('li')) as HTMLElement[]).filter((li) => (li.textContent ?? '').includes(title)).pop() as HTMLElement | undefined;

function load(cards: unknown[], history: unknown[] = []) {
  adminQueue.mockResolvedValue(cards);
  adminDupHistory.mockResolvedValue(history);
}

beforeEach(() => {
  for (const f of [adminQueue, adminDecideCard, adminCardOpen, adminOwnerMinutes7d, adminDupHistory, adminUnmergeEvent, adminForgetNotDuplicate, onForbidden, onCount]) f.mockReset();
  adminDecideCard.mockResolvedValue(undefined);
  adminCardOpen.mockResolvedValue(undefined);
  adminOwnerMinutes7d.mockResolvedValue(0);
  adminUnmergeEvent.mockResolvedValue('ev-survivor');
  adminForgetNotDuplicate.mockResolvedValue(true);
  load([DIAMOND, RESCUE, NEW_EVENT, HELD, BUDGET], [AUTO_OK, AUTO_STUCK, REM_VENUE, REM_PAIR]);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  document.body.replaceChildren();
});

describe('AC-S3-01 filter row', () => {
  it('has the four filters in order with aria-pressed, and the Pacific note', async () => {
    await mount();
    const group = box.querySelector('[role="group"][aria-label="Show"]') as HTMLElement;
    expect(group).not.toBeNull();
    const labels = Array.from(group.querySelectorAll('button')).map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(labels).toEqual(['All', 'New events', 'Possible duplicates (2)', 'Held runs']);
    for (const b of Array.from(group.querySelectorAll('button'))) expect(['true', 'false']).toContain(b.getAttribute('aria-pressed'));
    expect(group.querySelectorAll('button[aria-pressed="true"]').length).toBe(1);
    expect(text()).toContain('Times are Pacific.');
  });

  it('the Possible duplicates count is the number of open dup cards', async () => {
    load([DIAMOND, NEW_EVENT]);
    await mount();
    expect(btn(/^Possible duplicates/, box)?.textContent).toContain('(1)');
  });

  it('pressing a filter sets aria-pressed on it alone', async () => {
    await mount();
    await filter('New events');
    expect(btn('New events', box)!.getAttribute('aria-pressed')).toBe('true');
    expect(btn('All', box)!.getAttribute('aria-pressed')).toBe('false');
    expect(btn(/^Possible duplicates/, box)!.getAttribute('aria-pressed')).toBe('false');
  });

  it('filters client-side on card.kind: a filter press does not re-query the queue', async () => {
    await mount();
    const calls = adminQueue.mock.calls.length;
    await filter('New events');
    expect(text()).toContain('Open Mic Night');
    expect(text()).not.toContain('Official Opening Day');
    expect(text()).not.toContain('Held ingest run');
    await filter('Held runs');
    expect(text()).toContain('Held ingest run');
    expect(text()).not.toContain('Open Mic Night');
    await filter(/^Possible duplicates/);
    expect(text()).toContain('Official Opening Day');
    expect(text()).not.toContain('Open Mic Night');
    expect(adminQueue.mock.calls.length).toBe(calls);
  });

  it('All shows every kind, source-limit cards included', async () => {
    await mount();
    await filter('All');
    expect(text()).toContain('Open Mic Night');
    expect(text()).toContain('Held ingest run');
    expect(text()).toContain('Source reached its card limit');
    expect(text()).toContain('2 listings · Diamond Peak Ski Resort');
  });

  it('source-limit cards show under All only', async () => {
    await mount();
    await filter('New events');
    expect(text()).not.toContain('Source reached its card limit');
    await filter('Held runs');
    expect(text()).not.toContain('Source reached its card limit');
    await filter(/^Possible duplicates/);
    expect(text()).not.toContain('Source reached its card limit');
  });
});

describe('AC-S3-02 DupPair', () => {
  it('shows the Match line from card.match', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const li = cardEl('The Rescue: Avalanche Education Series #3')!;
    expect(li).not.toBeNull();
    const t = (li.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain('Match');
    expect(t).toContain('one side has no place · same start · title 0.61');
  });

  it('a null match reads "title similar"', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const t = (cardEl('Official Opening Day')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain('Match');
    expect(t).toContain('title similar');
  });

  it('A is the older listing (otherEvent), B the newer (event), with the mockup labels', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const cols = Array.from(cardEl('The Rescue: Avalanche Education Series #3')!.querySelectorAll('.ab .col')) as HTMLElement[];
    expect(cols.length).toBe(2);
    const [a, b] = cols.map((c) => (c.textContent ?? '').replace(/\s+/g, ' '));
    expect(a).toContain('A');
    expect(a).toContain('Older listing · stays if merged');
    expect(a).toContain('The Rescue: Avalanche Education Series #3');
    expect(b).toContain('B');
    expect(b).toContain('Newer listing · hidden if merged');
    expect(b).toContain('The Rescue: Avalanche Education Series w/ Tahoe Mountain Sports');
  });

  it('each column has When (Pacific), Place, Status, Seen at, Links', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const [a, b] = (Array.from(cardEl('The Rescue: Avalanche Education Series #3')!.querySelectorAll('.ab .col')) as HTMLElement[]).map((c) => (c.textContent ?? '').replace(/\s+/g, ' '));
    for (const col of [a, b]) {
      for (const label of ['When', 'Place', 'Status', 'Seen at', 'Links']) expect(col).toContain(label);
      expect(col).toContain(formatRange('2026-12-17T02:00:00Z', null, TZ));
      expect(col).toContain('Published');
    }
    expect(a).toContain('Alibi Ale Works – Truckee Public House · Truckee');
    expect(a).toContain('Alibi Ale Works');
    expect(b).toContain('Truckee Chamber');
  });

  it('a side with no venue reads "No place listed"; the other does not', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const [a, b] = (Array.from(cardEl('The Rescue: Avalanche Education Series #3')!.querySelectorAll('.ab .col')) as HTMLElement[]).map((c) => (c.textContent ?? '').replace(/\s+/g, ' '));
    expect(b).toContain('No place listed');
    expect(a).not.toContain('No place listed');
  });

  it('no organizer or ticket link reads "No organizer or ticket link"; links render as safe anchors', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const rescue = Array.from(cardEl('The Rescue: Avalanche Education Series #3')!.querySelectorAll('.ab .col')) as HTMLElement[];
    for (const c of rescue) expect(c.textContent).toContain('No organizer or ticket link');
    const dia = Array.from(cardEl('Official Opening Day')!.querySelectorAll('.ab .col')) as HTMLElement[];
    for (const c of dia) expect(c.textContent).not.toContain('No organizer or ticket link');
    const seen = Array.from(cardEl('Official Opening Day')!.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(seen).toContain('https://www.diamondpeak.com/event/projected-opening-day/');
    expect(seen).toContain('https://www.diamondpeak.com/event/60th-anniversary-60-days/');
    expect(seen).toContain('https://www.diamondpeak.com/');
    expect(seen).toContain('https://www.diamondpeak.com/tix');
    for (const a of Array.from(cardEl('Official Opening Day')!.querySelectorAll('a'))) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
    }
  });

  it('dup cards render open under the Possible duplicates filter (no extra click)', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(btn('Merge', cardEl('Official Opening Day')!)).toBeTruthy();
    expect(btn('Not the same', cardEl('Official Opening Day')!)).toBeTruthy();
  });
});

describe('AC-S3-03 Merge / Not the same', () => {
  it('shows the helper texts', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const t = (cardEl('Official Opening Day')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain("Keeps A, the older listing; B's sources move to it.");
    expect(t).toContain("We won't ask about these two again. Different titles at one place: covers future dates too (Ask again below).");
  });

  it('Merge calls admin_decide_card with merge', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    expect(adminDecideCard).toHaveBeenCalledTimes(1);
    expect(adminDecideCard).toHaveBeenCalledWith('card-diamond', 'merge', null, expect.any(Number));
  });

  it('Not the same calls it with distinct, and sends the typed reason', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const li = cardEl('The Rescue: Avalanche Education Series #3')!;
    const input = li.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, 'different shows');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(btn('Not the same', li));
    expect(adminDecideCard).toHaveBeenCalledWith('card-rescue', 'distinct', 'different shows', expect.any(Number));
  });

  it('a decided card leaves the list and the count drops', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    expect(cardEl('Official Opening Day')).toBeNull();
    expect(btn(/^Possible duplicates/, box)!.textContent).toContain('(1)');
  });

  it('no button says "Distinct" any more', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(btn('Distinct', box)).toBeUndefined();
  });
});

describe('AC-S3-04 Merged automatically (14 days)', () => {
  it('lists rows with title, day · time · venue, note and the kept-older sentence', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(box.querySelector('h4, h3')).not.toBeNull();
    expect(text()).toContain('Merged automatically (last 14 days)');
    const row = rowOf('Model Railroad')!;
    const t = (row.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain(formatRange(AUTO_OK.startsAt, AUTO_OK.endsAt, TZ));
    expect(t).toContain('Truckee Community Recreation Center');
    expect(t).toContain('Same title, place and time. Kept the older listing; the newer copy is hidden.');
  });

  it('Undo calls admin_unmerge_event with the loser id, then the row reads the undone text', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect(adminUnmergeEvent).toHaveBeenCalledWith('ev-rr-loser');
    const t = (rowOf('Model Railroad')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain('Undone. Both listings are back on the site; the guard will not merge this pair again.');
    expect(btn('Undo', rowOf('Model Railroad')!)).toBeUndefined();
  });

  it('a row that is not undoable shows "Can\'t undo: changed since" and no Undo button', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const row = rowOf('Wild Work Reading + Book Signing')!;
    expect((row.textContent ?? '')).toContain("Can't undo: changed since");
    expect(btn('Undo', row)).toBeUndefined();
  });

  it('not_undoable on Undo shows the message and keeps the row', async () => {
    adminUnmergeEvent.mockRejectedValue(new DataError('not_undoable' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect(text()).toContain("That merge changed since, so it can't be undone here.");
    expect(text()).not.toContain('Undone. Both listings are back');
  });

  it('busy on Undo shows the busy message', async () => {
    adminUnmergeEvent.mockRejectedValue(new DataError('busy' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect(text()).toContain('The duplicate check is running. Try again in a minute.');
  });
});

describe('AC-S3-05 Remembered as not the same', () => {
  it('lists titleA / titleB with venue and scope text per row', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(text()).toContain('Remembered as not the same');
    const v = (rowOf('Ski Lesson Kids')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(v).toContain('Ski Lesson Kids / Ski Lesson Adults');
    expect(v).toContain('Palisades Tahoe');
    expect(v).toContain('covers future dates at this place');
    const p = (rowOf('Trivia Night')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(p).toContain('Trivia / Trivia Night');
    expect(p).toContain('these two only');
    expect(p).not.toContain('covers future dates');
  });

  it('Ask again calls admin_forget_not_duplicate with the pair and removes the row', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    adminDupHistory.mockResolvedValue([AUTO_OK, AUTO_STUCK, REM_PAIR]); // the server's answer once the pair is forgotten (the list is re-fetched, A3-P2a)
    await click(btn('Ask again', rowOf('Ski Lesson Kids')!));
    expect(adminForgetNotDuplicate).toHaveBeenCalledWith('ev-lo', 'ev-hi');
    expect(text()).not.toContain('Ski Lesson Kids');
    expect(text()).toContain('Trivia Night');
  });

  it('busy on Ask again shows the busy message and keeps the row', async () => {
    adminForgetNotDuplicate.mockRejectedValue(new DataError('busy' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Ask again', rowOf('Ski Lesson Kids')!));
    expect(text()).toContain('The duplicate check is running. Try again in a minute.');
    expect(text()).toContain('Ski Lesson Kids');
  });
});

describe('AC-S3-06 empty states and toasts', () => {
  it('no dup cards: "No possible duplicates. The guard checks every hour."', async () => {
    load([NEW_EVENT], [AUTO_OK, REM_VENUE]);
    await mount();
    await filter(/^Possible duplicates/);
    expect(text()).toContain('No possible duplicates. The guard checks every hour.');
  });

  it('no remembered rows: "Nothing remembered. Pairs you mark Not the same show up here."', async () => {
    load([DIAMOND], [AUTO_OK]);
    await mount();
    await filter(/^Possible duplicates/);
    expect(text()).toContain('Nothing remembered. Pairs you mark Not the same show up here.');
    expect(text()).not.toContain('No possible duplicates.');
  });

  it('both empty at once', async () => {
    load([], []);
    await mount();
    await filter(/^Possible duplicates/);
    expect(text()).toContain('No possible duplicates. The guard checks every hour.');
    expect(text()).toContain('Nothing remembered. Pairs you mark Not the same show up here.');
  });

  it('the history is read with adminDupHistory() when the duplicates view shows', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(adminDupHistory).toHaveBeenCalled();
  });

  it('Merge shows a polite status toast "Merged" with Undo; Undo calls admin_unmerge_event(event.id) and says "Merge undone"', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    const t = toast()!;
    expect(t).not.toBeNull();
    expect(t.getAttribute('role')).toBe('status');
    expect(t.getAttribute('aria-live')).toBe('polite');
    expect(t.textContent).toContain('Merged');
    await click(btn('Undo', t));
    expect(adminUnmergeEvent).toHaveBeenCalledWith('ev-diamond-b');
    expect(toast()!.textContent).toContain('Merge undone');
  });

  it('Not the same shows "Marked not the same" + Undo; Undo calls admin_forget_not_duplicate for the pair and says the back-in-list text', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Not the same', cardEl('Official Opening Day')!));
    const t = toast()!;
    expect(t.textContent).toContain('Marked not the same');
    await click(btn('Undo', t));
    expect(adminForgetNotDuplicate).toHaveBeenCalledTimes(1);
    expect([...adminForgetNotDuplicate.mock.calls[0]].sort()).toEqual(['ev-diamond-a', 'ev-diamond-b']);
    expect(toast()!.textContent).toContain('Back in the list at the next check (within the hour)');
  });

  it('busy on Merge shows the busy message and the card stays', async () => {
    adminDecideCard.mockRejectedValue(new DataError('busy' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    expect(text()).toContain('The duplicate check is running. Try again in a minute.');
    expect(cardEl('Official Opening Day')).not.toBeNull();
  });

  it('not_undoable on the toast Undo shows the not-undoable message', async () => {
    adminUnmergeEvent.mockRejectedValue(new DataError('not_undoable' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    await click(btn('Undo', toast()!));
    expect(text() + (toast()?.textContent ?? '')).toContain("That merge changed since, so it can't be undone here.");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Amendment A3 (S3 fixes from Review_S3_Duplicate_Guard_Codex)
// ---------------------------------------------------------------------------------------------------------------------------------
function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const BUSY_TEXT = 'The duplicate check is running. Try again in a minute.';
const headOf = (title: string) =>
  (Array.from(box.querySelectorAll('.qcard')) as HTMLElement[]).find((li) => (li.textContent ?? '').includes(title))!.querySelector('.qhead strong')!.textContent;
// The toast stack (A5-1): one live region holding up to 3 toasts, newest last.
const toastItems = () => Array.from(toast()?.querySelectorAll('.toast') ?? []) as HTMLElement[];
const lastToast = () => toastItems().at(-1);
const toastBtn = (item: HTMLElement | undefined = lastToast()) =>
  (item ? btn(/^(Undo|Retry|Undoing…)$/, item) : undefined) as HTMLButtonElement | undefined;
const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const fakeTimers = () => vi.useFakeTimers({ shouldAdvanceTime: true });
const active = () => document.activeElement as HTMLElement | null;
const filterBtn = () => btn(/^Possible duplicates/, box)!;
const REM_DIAMOND = {
  kind: 'remembered', eventLo: 'ev-diamond-a', eventHi: 'ev-diamond-b', titleA: '60th Anniversary $60 Deal Day: Opening Day',
  titleB: 'Official Opening Day – Dec. 3', venue: 'Diamond Peak Ski Resort', scope: 'pair', decidedAt: '2026-12-04T00:00:00Z',
};

describe('A3-P2c duplicate card heading follows the mockup', () => {
  it('a shared venue heads the card; each full title stays in its A/B column', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(headOf('Official Opening Day')).toBe('2 listings · Diamond Peak Ski Resort');
    const cols = (Array.from(cardEl('Official Opening Day')!.querySelectorAll('.ab .col')) as HTMLElement[]).map((c) => c.textContent ?? '');
    expect(cols[0]).toContain('60th Anniversary $60 Deal Day: Opening Day');
    expect(cols[1]).toContain('Official Opening Day – Dec. 3');
  });

  it('no shared venue (one side has none): the newer listing title heads the card', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    expect(headOf('Avalanche Education Series #3')).toBe('2 listings · The Rescue: Avalanche Education Series w/ Tahoe Mountain Sports');
  });

  it('two different venues also use the newer title', async () => {
    load([{ ...DIAMOND, otherEvent: { ...DIAMOND.otherEvent, venue: 'Somewhere Else' } }]);
    await mount();
    await filter(/^Possible duplicates/);
    expect(headOf('Official Opening Day')).toBe('2 listings · Official Opening Day – Dec. 3');
  });

  it('the same heads show under All', async () => {
    await mount();
    expect(headOf('Diamond Peak')).toBe('2 listings · Diamond Peak Ski Resort');
    expect(Array.from(box.querySelectorAll('.qhead strong')).map((e) => e.textContent)).toContain('2 listings · The Rescue: Avalanche Education Series w/ Tahoe Mountain Sports');
  });
});

describe('A3-P1 toast Undo: operation ids, pending, retry', () => {
  async function mergeDiamond() {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
  }

  it('Undo stays mounted and disabled ("Undoing…") while the call is pending; a second click is ignored', async () => {
    const d = deferred<string>();
    adminUnmergeEvent.mockReturnValue(d.promise);
    await mergeDiamond();
    await click(toastBtn());
    expect(adminUnmergeEvent).toHaveBeenCalledTimes(1);
    const b = btn(/Undoing/, toast()!) as HTMLButtonElement;
    expect(b).toBeTruthy();
    expect(b.disabled).toBe(true);
    expect(toast()!.textContent).toContain('Merged');
    await click(b);
    expect(adminUnmergeEvent).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve('ev-survivor'); });
    await settle();
    expect(toast()!.textContent).toContain('Merge undone');
    expect(toastBtn()).toBeUndefined();
  });

  it('busy then retry: the error shows, Undo is back and enabled, and the retry succeeds', async () => {
    const d1 = deferred<string>();
    const d2 = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
    await mergeDiamond();
    await click(toastBtn());
    await act(async () => { d1.reject(new DataError('busy' as never)); });
    await settle();
    expect(toast()!.textContent).toContain(BUSY_TEXT);
    expect(toastBtn()).toBeTruthy();
    expect(toastBtn()!.disabled).toBe(false);
    await click(toastBtn());
    expect(adminUnmergeEvent).toHaveBeenCalledTimes(2);
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-diamond-b');
    expect(btn(/Undoing/, toast()!)).toBeTruthy();
    await act(async () => { d2.resolve('ev-survivor'); });
    await settle();
    expect(toast()!.textContent).toContain('Merge undone');
    expect(toastBtn()).toBeUndefined();
  });

  it('a network error keeps Undo too, for "Not the same"', async () => {
    adminForgetNotDuplicate.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce(true);
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Not the same', cardEl('Official Opening Day')!));
    await click(toastBtn());
    expect(toast()!.textContent).not.toContain('Marked not the same');
    expect(toastBtn()).toBeTruthy();
    await click(toastBtn());
    expect(adminForgetNotDuplicate).toHaveBeenCalledTimes(2);
    expect(toast()!.textContent).toContain('Back in the list at the next check (within the hour)');
  });

  it('overlapping operations: a late Undo updates only its own toast, never the newer merge toast', async () => {
    const d1 = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d1.promise);
    await mergeDiamond();
    await click(toastBtn()); // operation 1 pending
    await click(btn('Merge', cardEl('Avalanche Education Series #3')!)); // operation 2 (a newer toast)
    expect(toastItems()).toHaveLength(2);
    expect(lastToast()!.textContent).toContain('Merged');
    expect(toastBtn()!.disabled).toBe(false);
    await act(async () => { d1.resolve('ev-survivor'); });
    await settle();
    const [a, b] = toastItems();
    expect(a.textContent).toContain('Merge undone');
    expect(b.textContent).toContain('Merged');
    expect(b.textContent).not.toContain('Merge undone');
    expect(toastBtn(b)!.textContent).toBe('Undo');
    // Operation 2's Undo still works and targets its own card.
    await click(toastBtn(b));
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-rescue-b');
    expect(lastToast()!.textContent).toContain('Merge undone');
  });

  it('overlapping operations: a late failure lands on its own toast and never overwrites the newer one', async () => {
    const d1 = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d1.promise);
    await mergeDiamond();
    await click(toastBtn());
    await click(btn('Merge', cardEl('Avalanche Education Series #3')!));
    await act(async () => { d1.reject(new DataError('busy' as never)); });
    await settle();
    const [a, b] = toastItems();
    expect(a.textContent).toContain(BUSY_TEXT);
    expect(b.textContent).not.toContain(BUSY_TEXT);
    expect(b.textContent).toContain('Merged');
  });

  it('no auto-expire while pending or after a retryable failure; plain toasts expire after 7 s', async () => {
    fakeTimers();
    const d1 = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d1.promise).mockResolvedValue('ev-survivor');
    await mergeDiamond();
    await click(toastBtn());
    await advance(30000);
    expect(btn(/Undoing/, toast()!)).toBeTruthy();
    await act(async () => { d1.reject(new DataError('busy' as never)); });
    await settle();
    await advance(30000);
    expect(toast()!.textContent).toContain(BUSY_TEXT);
    expect(toastBtn()).toBeTruthy();
    await click(toastBtn());
    expect(toast()!.textContent).toContain('Merge undone');
    await advance(7100);
    expect(toast()!.textContent).toBe('');
  });

  it('a toast with Undo does not expire while focused; it does once focus leaves', async () => {
    fakeTimers();
    await mergeDiamond();
    act(() => { toastBtn()!.focus(); });
    await advance(9000);
    expect(toastBtn()).toBeTruthy();
    await act(async () => { toastBtn()!.blur(); });
    await advance(7100);
    expect(toast()!.textContent).toBe('');
  });
});

describe('A3-P2a history reconciles after Undo and forget', () => {
  it('Not the same under All, switch to Possible duplicates, toast Undo: the remembered row is gone', async () => {
    let forgotten = false;
    adminForgetNotDuplicate.mockImplementation(async () => { forgotten = true; return true; });
    adminDupHistory.mockImplementation(async () => (forgotten ? [] : [REM_DIAMOND]));
    await mount();
    await click(box.querySelector('.qhead') as HTMLElement); // open the Diamond card under All
    await click(btn('Not the same', cardEl('Official Opening Day')!));
    expect(toast()!.textContent).toContain('Marked not the same');
    await filter(/^Possible duplicates/);
    expect(text()).toContain('Remembered as not the same');
    expect(text()).toContain('60th Anniversary $60 Deal Day: Opening Day / Official Opening Day – Dec. 3');
    await click(toastBtn());
    expect(adminForgetNotDuplicate).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain('60th Anniversary $60 Deal Day: Opening Day / Official Opening Day');
    expect(text()).toContain('Nothing remembered. Pairs you mark Not the same show up here.');
  });

  it('a toast Merge Undo refreshes the history even when the filter is not Possible duplicates', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    await filter('All');
    const calls = adminDupHistory.mock.calls.length;
    await click(toastBtn());
    expect(adminUnmergeEvent).toHaveBeenCalledWith('ev-diamond-b');
    expect(adminDupHistory.mock.calls.length).toBe(calls + 1);
  });

  it('Ask again refetches the history after the forget', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const calls = adminDupHistory.mock.calls.length;
    await click(btn('Ask again', rowOf('Ski Lesson Kids')!));
    expect(adminDupHistory.mock.calls.length).toBe(calls + 1);
  });

  it('history Undo: a refresh that omits the row keeps the local "Undone." text (until the filter changes)', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    adminDupHistory.mockResolvedValue([AUTO_STUCK, REM_VENUE, REM_PAIR]); // SQL no longer lists the undone merge
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect(adminUnmergeEvent).toHaveBeenCalledWith('ev-rr-loser');
    const t = (rowOf('Model Railroad')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain('Undone. Both listings are back on the site; the guard will not merge this pair again.');
    expect(btn('Undo', rowOf('Model Railroad')!)).toBeUndefined();
    await filter('New events');
    await filter(/^Possible duplicates/);
    expect(text()).not.toContain('Model Railroad');
  });

  it('refresh order 1: a refresh begun before the Undo resolves late and is dropped', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const stale = deferred<unknown[]>();
    adminDupHistory.mockReturnValueOnce(stale.promise);
    await click(btn('Refresh', box)); // refresh in flight, still showing the row as undoable
    const u = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(u.promise);
    adminDupHistory.mockResolvedValueOnce([AUTO_STUCK, REM_VENUE, REM_PAIR]); // the reconcile after the Undo
    await click(btn('Undo', rowOf('Model Railroad')!));
    await act(async () => { u.resolve('ev-rr-keep'); });
    await settle();
    await act(async () => { stale.resolve([AUTO_OK, AUTO_STUCK, REM_VENUE, REM_PAIR]); });
    await settle();
    const t = (rowOf('Model Railroad')!.textContent ?? '').replace(/\s+/g, ' ');
    expect(t).toContain('Undone. Both listings are back');
    expect(btn('Undo', rowOf('Model Railroad')!)).toBeUndefined();
  });

  it('refresh order 2: the reconcile refresh resolves after the Undo and omits the row', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const rec = deferred<unknown[]>();
    adminDupHistory.mockReturnValueOnce(rec.promise);
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect((rowOf('Model Railroad')!.textContent ?? '')).toContain('Undone.');
    await act(async () => { rec.resolve([AUTO_STUCK, REM_VENUE, REM_PAIR]); });
    await settle();
    expect((rowOf('Model Railroad')!.textContent ?? '')).toContain('Undone. Both listings are back');
    expect(text()).toContain('Wild Work Reading + Book Signing');
  });

  it('histErr clears only when a refresh is applied, not when a stale one settles', async () => {
    adminUnmergeEvent.mockRejectedValueOnce(new DataError('busy' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect(text()).toContain(BUSY_TEXT);
    const d1 = deferred<unknown[]>();
    const d2 = deferred<unknown[]>();
    adminDupHistory.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
    await click(btn('Refresh', box));
    await click(btn('Refresh', box));
    await act(async () => { d1.resolve([AUTO_OK]); });
    await settle();
    expect(text()).toContain(BUSY_TEXT);
    await act(async () => { d2.resolve([AUTO_OK, AUTO_STUCK, REM_VENUE, REM_PAIR]); });
    await settle();
    expect(text()).not.toContain(BUSY_TEXT);
  });
});

describe('A3-P2b focus moves when the focused control is removed', () => {
  it('Merge on the first card: focus goes to the next card\'s first button', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const merge = btn('Merge', cardEl('Official Opening Day')!)!;
    act(() => { merge.focus(); });
    expect(active()).toBe(merge);
    await click(merge);
    const next = (cardEl('Avalanche Education Series #3')!.querySelector('button') as HTMLElement);
    expect(cardEl('Official Opening Day')).toBeNull();
    expect(active()).toBe(next);
    expect(next.classList.contains('qhead')).toBe(true);
  });

  it('Not the same on the last card: focus goes to the active filter button', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const no = btn('Not the same', cardEl('Avalanche Education Series #3')!)!;
    act(() => { no.focus(); });
    await click(no);
    expect(cardEl('Avalanche Education Series #3')).toBeNull();
    expect(active()).toBe(filterBtn());
  });

  it('focus is left alone when it was not inside the removed card', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const other = filterBtn();
    act(() => { other.focus(); });
    await click(btn('Merge', cardEl('Official Opening Day')!));
    expect(active()).toBe(other);
  });

  it('a failed decision keeps focus where it was and moves nothing', async () => {
    adminDecideCard.mockRejectedValueOnce(new DataError('busy' as never));
    await mount();
    await filter(/^Possible duplicates/);
    const merge = btn('Merge', cardEl('Official Opening Day')!)!;
    act(() => { merge.focus(); });
    await click(merge);
    expect(cardEl('Official Opening Day')).not.toBeNull();
    expect(active()).toBe(btn('Merge', cardEl('Official Opening Day')!));
  });

  it('Ask again: focus goes to the next row\'s Ask again, then to the filter button when none is left', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const first = btn('Ask again', rowOf('Ski Lesson Kids')!)!;
    act(() => { first.focus(); });
    adminDupHistory.mockResolvedValue([AUTO_OK, AUTO_STUCK, REM_PAIR]);
    await click(first);
    expect(rowOf('Ski Lesson Kids')).toBeUndefined();
    const second = btn('Ask again', rowOf('Trivia Night')!)!;
    expect(active()).toBe(second);
    adminDupHistory.mockResolvedValue([AUTO_OK, AUTO_STUCK]);
    await click(second);
    expect(text()).not.toContain('Trivia Night');
    expect(active()).toBe(filterBtn());
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Amendment A5 (S3 from Recheck_S3_Duplicate_Guard_Codex): toast stack, failure classes, focus after Undo
// ---------------------------------------------------------------------------------------------------------------------------------
const dupN = (n: number) => ({
  ...DIAMOND, id: `card-d${n}`,
  event: { ...DIAMOND.event, id: `ev-d${n}-b`, title: `Dup ${n} newer` },
  otherEvent: { ...DIAMOND.otherEvent, id: `ev-d${n}-a`, title: `Dup ${n} older` },
});
const dupsFilter = () => btn(/^Possible duplicates/, box)!;
const allFilter = () => btn('All', box)!;

describe('A5-1 toast stack', () => {
  it('Undo A pending → Merge B → A fails busy: A offers Retry and B its Undo, and each calls its own RPC', async () => {
    const d1 = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d1.promise).mockResolvedValue('ev-survivor');
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!)); // A
    await click(toastBtn()); // Undo A, pending
    await click(btn('Merge', cardEl('Avalanche Education Series #3')!)); // B
    await act(async () => { d1.reject(new DataError('busy' as never)); });
    await settle();
    const [a, b] = toastItems();
    expect(toastItems()).toHaveLength(2);
    expect(a.textContent).toContain(BUSY_TEXT);
    expect(toastBtn(a)!.textContent).toBe('Retry');
    expect(toastBtn(a)!.disabled).toBe(false);
    expect(b.textContent).toContain('Merged');
    expect(toastBtn(b)!.textContent).toBe('Undo');
    await click(toastBtn(b));
    expect(adminUnmergeEvent).toHaveBeenCalledTimes(2);
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-rescue-b');
    await click(toastBtn(toastItems()[0]));
    expect(adminUnmergeEvent).toHaveBeenCalledTimes(3);
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-diamond-b');
    expect(toastItems().map((t) => t.textContent)).toEqual(['Merge undone', 'Merge undone']);
  });

  it('a new decision adds a toast, never replaces one; newest is last; each Undo calls its own RPC', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    await click(btn('Not the same', cardEl('Avalanche Education Series #3')!));
    const [a, b] = toastItems();
    expect(toastItems()).toHaveLength(2);
    expect(a.textContent).toContain('Merged');
    expect(b.textContent).toContain('Marked not the same');
    await click(toastBtn(b));
    expect([...adminForgetNotDuplicate.mock.calls[0]].sort()).toEqual(['ev-rescue-a', 'ev-rescue-b']);
    expect(adminUnmergeEvent).not.toHaveBeenCalled();
    await click(toastBtn(toastItems()[0]));
    expect(adminUnmergeEvent).toHaveBeenCalledWith('ev-diamond-b');
  });

  it('one live region holds the stack; the toasts themselves are not separate live regions', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    await click(btn('Merge', cardEl('Avalanche Education Series #3')!));
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(toast()!.getAttribute('aria-live')).toBe('polite');
    expect(toastItems()).toHaveLength(2);
  });

  it('at most 3 show: the oldest plain toast goes first, then the oldest idle one; pending and failed-retryable are never dropped', async () => {
    load([1, 2, 3, 4, 5, 6].map(dupN));
    const pending = deferred<string>();
    adminUnmergeEvent
      .mockResolvedValueOnce('s') // T1 Undo succeeds -> a plain toast
      .mockRejectedValueOnce(new DataError('busy' as never)) // T2 Undo fails busy -> Retry
      .mockReturnValueOnce(pending.promise) // T4 Undo stays pending
      .mockResolvedValue('s');
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Dup 1 newer')!)); // T1
    await click(toastBtn());
    expect(lastToast()!.textContent).toBe('Merge undone');
    await click(btn('Merge', cardEl('Dup 2 newer')!)); // T2
    await click(toastBtn());
    expect(lastToast()!.textContent).toContain(BUSY_TEXT);
    await click(btn('Not the same', cardEl('Dup 3 newer')!)); // T3 (idle, with Undo)
    expect(toastItems()).toHaveLength(3);
    await click(btn('Merge', cardEl('Dup 4 newer')!)); // T4: the plain T1 is dropped
    expect(toastItems()).toHaveLength(3);
    expect(toast()!.textContent).not.toContain('Merge undone');
    expect(toastItems()[0].textContent).toContain(BUSY_TEXT);
    expect(toastItems()[1].textContent).toContain('Marked not the same');
    await click(btn('Merge', cardEl('Dup 5 newer')!)); // T5: no plain toast left, so the oldest idle one (T3) goes
    expect(toastItems()).toHaveLength(3);
    expect(toast()!.textContent).not.toContain('Marked not the same');
    expect(toastItems()[0].textContent).toContain(BUSY_TEXT);
    await click(toastBtn(toastItems()[1])); // T4 Undo, now pending
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-d4-b');
    await click(btn('Merge', cardEl('Dup 6 newer')!)); // T6: T5 (idle) goes; the failed T2 and pending T4 stay
    const [t2, t4, t6] = toastItems();
    expect(toastItems()).toHaveLength(3);
    expect(t2.textContent).toContain(BUSY_TEXT);
    expect(toastBtn(t2)!.textContent).toBe('Retry');
    expect(toastBtn(t4)!.textContent).toBe('Undoing…');
    expect(toastBtn(t4)!.disabled).toBe(true);
    expect(toastBtn(t6)!.textContent).toBe('Undo');
    await click(toastBtn(t6));
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-d6-b');
    await click(toastBtn(toastItems()[0]));
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-d2-b');
    await act(async () => { pending.resolve('s'); });
    await settle();
    expect(toastItems().map((t) => t.textContent)).toEqual(['Merge undone', 'Merge undone', 'Merge undone']);
  });

  it('each toast expires on its own clock: a pending toast stays while its idle neighbour goes after 7 s', async () => {
    fakeTimers();
    const d1 = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d1.promise);
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    await click(toastBtn()); // pending
    await click(btn('Merge', cardEl('Avalanche Education Series #3')!));
    await advance(7100);
    expect(toastItems()).toHaveLength(1);
    expect(toastBtn()!.textContent).toBe('Undoing…');
    await act(async () => { d1.resolve('s'); });
    await settle();
    expect(lastToast()!.textContent).toBe('Merge undone');
    await advance(7100);
    expect(toastItems()).toHaveLength(0);
    expect(toast()!.textContent).toBe('');
  });
});

describe('A5-2 failure classes', () => {
  const mergeThenUndo = async () => {
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Official Opening Day')!));
    await click(toastBtn());
  };

  it.each([
    ['busy', () => new DataError('busy' as never), BUSY_TEXT],
    ['a network error (fetch failure)', () => new TypeError('Failed to fetch'), "Can't reach the server. Check your connection."],
    ['unknown', () => new Error('boom'), 'Something went wrong. Try again.'],
  ])('%s keeps the action as Retry, and the toast does not expire', async (_n, err, msg) => {
    fakeTimers();
    adminUnmergeEvent.mockRejectedValueOnce(err());
    await mergeThenUndo();
    expect(lastToast()!.textContent).toContain(msg);
    expect(toastBtn()!.textContent).toBe('Retry');
    expect(toastBtn()!.disabled).toBe(false);
    await advance(30000);
    expect(toastBtn()!.textContent).toBe('Retry');
    await click(toastBtn());
    expect(adminUnmergeEvent).toHaveBeenCalledTimes(2);
    expect(lastToast()!.textContent).toBe('Merge undone');
  });

  it.each([
    ['not_undoable', "That merge changed since, so it can't be undone here."],
    ['not_found', 'Something went wrong. Try again.'],
    ['invalid_input', 'Something went wrong. Try again.'],
    ['forbidden', 'That needs a fresh sign-in with your authenticator code.'],
  ])('%s drops the action, shows the message and becomes a plain 7 s toast', async (code, msg) => {
    fakeTimers();
    adminUnmergeEvent.mockRejectedValueOnce(new DataError(code as never));
    await mergeThenUndo();
    expect(lastToast()!.textContent).toBe(msg);
    expect(toastBtn()).toBeUndefined();
    if (code === 'forbidden') expect(onForbidden).toHaveBeenCalled();
    await advance(7100);
    expect(toastItems()).toHaveLength(0);
  });

  it('a terminal failure on "Not the same" Undo also drops the action', async () => {
    adminForgetNotDuplicate.mockRejectedValueOnce(new DataError('not_found' as never));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Not the same', cardEl('Official Opening Day')!));
    await click(toastBtn());
    expect(lastToast()!.textContent).toBe('Something went wrong. Try again.');
    expect(toastBtn()).toBeUndefined();
  });
});

describe('A5-3 focus after Undo', () => {
  /** Merge the Diamond pair from the All filter, so "Possible duplicates" differs from the active filter. */
  const mergeUnderAll = async () => {
    await mount();
    await click(box.querySelector('.qhead') as HTMLElement);
    await click(btn('Merge', cardEl('Official Opening Day')!));
  };

  it('toast Undo succeeds (deferred) with focus on it: focus goes to the Possible duplicates filter button', async () => {
    const d = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d.promise);
    await mergeUnderAll();
    const undo = toastBtn()!;
    act(() => { undo.focus(); });
    expect(active()).toBe(undo);
    await click(undo);
    await act(async () => { d.resolve('s'); });
    await settle();
    expect(toastBtn()).toBeUndefined();
    expect(active()).toBe(dupsFilter());
    expect(active()).not.toBe(allFilter());
  });

  it('a terminal failure (not_undoable, deferred) with focus on the toast: focus goes to the Possible duplicates filter button', async () => {
    const d = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d.promise);
    await mergeUnderAll();
    act(() => { toastBtn()!.focus(); });
    await click(toastBtn());
    await act(async () => { d.reject(new DataError('not_undoable' as never)); });
    await settle();
    expect(toastBtn()).toBeUndefined();
    expect(active()).toBe(dupsFilter());
  });

  it('a retryable failure keeps focus on that toast\'s Retry button', async () => {
    const d = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d.promise);
    await mergeUnderAll();
    act(() => { toastBtn()!.focus(); });
    await click(toastBtn());
    await act(async () => { d.reject(new DataError('busy' as never)); });
    await settle();
    expect(toastBtn()!.textContent).toBe('Retry');
    expect(active()).toBe(toastBtn());
  });

  it('focus is left alone when it was not in that toast', async () => {
    const d = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d.promise);
    await mergeUnderAll();
    const all = allFilter();
    act(() => { all.focus(); });
    await click(toastBtn());
    await act(async () => { d.resolve('s'); });
    await settle();
    expect(active()).toBe(all);
  });

  it('history-row Undo succeeds (deferred) with focus on it: focus goes to that row\'s acknowledgement text', async () => {
    const d = deferred<string>();
    adminUnmergeEvent.mockReturnValueOnce(d.promise);
    await mount();
    await filter(/^Possible duplicates/);
    const undo = btn('Undo', rowOf('Model Railroad')!)!;
    act(() => { undo.focus(); });
    await click(undo);
    await act(async () => { d.resolve('ev-rr-keep'); });
    await settle();
    const ack = active()!;
    expect(ack.textContent).toBe('Undone. Both listings are back on the site; the guard will not merge this pair again.');
    expect(ack.getAttribute('tabindex')).toBe('-1');
    expect(rowOf('Model Railroad')!.contains(ack)).toBe(true);
  });

  it('history-row Undo with focus elsewhere leaves focus alone', async () => {
    await mount();
    await filter(/^Possible duplicates/);
    const f = dupsFilter();
    act(() => { f.focus(); });
    await click(btn('Undo', rowOf('Model Railroad')!));
    expect(rowOf('Model Railroad')!.textContent).toContain('Undone.');
    expect(active()).toBe(f);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Amendment A6 (S3 from Recheck2_S3_Duplicate_Guard_Codex): trimming never evicts the newest toast or the focused one
// ---------------------------------------------------------------------------------------------------------------------------------
describe('A6 toast trim keeps the newest and the focused toast', () => {
  it('A6-1: 3 pending/retry toasts, then a 4th decision: its toast and Undo show (the stack exceeds 3) and Undo calls its own RPC', async () => {
    load([1, 2, 3, 4].map(dupN));
    const p1 = deferred<string>();
    const p3 = deferred<string>();
    adminUnmergeEvent
      .mockReturnValueOnce(p1.promise) // T1 pending
      .mockRejectedValueOnce(new DataError('busy' as never)) // T2 Retry
      .mockReturnValueOnce(p3.promise) // T3 pending
      .mockResolvedValue('s');
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Dup 1 newer')!));
    await click(toastBtn());
    await click(btn('Merge', cardEl('Dup 2 newer')!));
    await click(toastBtn());
    await click(btn('Merge', cardEl('Dup 3 newer')!));
    await click(toastBtn());
    expect(toastItems().map((t) => toastBtn(t)!.textContent)).toEqual(['Undoing…', 'Retry', 'Undoing…']);
    await click(btn('Merge', cardEl('Dup 4 newer')!));
    expect(toastItems()).toHaveLength(4);
    const t4 = lastToast()!;
    expect(t4.textContent).toContain('Merged');
    expect(toastBtn(t4)!.textContent).toBe('Undo');
    await click(toastBtn(t4));
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-d4-b');
    expect(lastToast()!.textContent).toBe('Merge undone');
    expect(toastItems().slice(0, 3).map((t) => toastBtn(t)!.textContent)).toEqual(['Undoing…', 'Retry', 'Undoing…']);
  });

  it('A6-2: 3 idle toasts, focus on the oldest Undo, a deferred decision completes: the focused toast stays and focus is unchanged', async () => {
    load([1, 2, 3, 4].map(dupN));
    await mount();
    await filter(/^Possible duplicates/);
    await click(btn('Merge', cardEl('Dup 1 newer')!));
    await click(btn('Not the same', cardEl('Dup 2 newer')!));
    await click(btn('Merge', cardEl('Dup 3 newer')!));
    expect(toastItems()).toHaveLength(3);
    const dd = deferred<undefined>();
    adminDecideCard.mockReturnValueOnce(dd.promise);
    await click(btn('Merge', cardEl('Dup 4 newer')!)); // decision in flight
    const oldest = toastBtn(toastItems()[0])!;
    act(() => { oldest.focus(); });
    expect(active()).toBe(oldest);
    await act(async () => { dd.resolve(undefined); });
    await settle();
    expect(active()).toBe(oldest);
    expect(oldest.isConnected).toBe(true);
    expect(toastItems()[0].contains(oldest)).toBe(true);
    // The oldest unfocused idle toast ("Marked not the same") made room instead.
    expect(toastItems()).toHaveLength(3);
    expect(toast()!.textContent).not.toContain('Marked not the same');
    await click(oldest);
    expect(adminUnmergeEvent).toHaveBeenLastCalledWith('ev-d1-b');
  });
});
