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
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  document.body.innerHTML = '';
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
    expect(text()).toContain('Official Opening Day');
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
