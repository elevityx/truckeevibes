import { whenWindow } from '@/lib/filters/predicates';
import { REGION_TZ } from '@/lib/filters/predicates';
import type { HeroCounts } from '@/lib/data/firstPaint';
import { LISTS, type ListDef } from '@/lib/lists';
import { dayLabel, longDay, monthDay } from '@/lib/time/pacific';

const TZ = REGION_TZ;

/** "Events in Truckee this weekend" from Friday 3 pm to Monday 12 am (inside the This weekend window), else "Events in Truckee this week". */
export function heroLine(now: number): string {
  const [s, e] = whenWindow('weekend', now, TZ);
  return now >= s && now < e ? 'Events in Truckee this weekend' : 'Events in Truckee this week';
}

const things = (n: number) => `${n} ${n === 1 ? 'thing' : 'things'}`;
const events = (n: number) => `${n} ${n === 1 ? 'event' : 'events'}`;
const calendars = (k: number) => `${k} local ${k === 1 ? 'calendar' : 'calendars'}`;

/** The proof line as three parts, so the middle can be the /sources/ link. */
export function proofParts(h: HeroCounts, k: number, mode: 'desktop' | 'phone'): { before: string; link: string; after: string } {
  const last = h.lastStart ? ` through ${monthDay(h.lastStart)}` : '';
  const head =
    mode === 'desktop'
      ? `${things(h.n7)} in the next 7 days, ${h.nw} this weekend. ${events(h.total)}${last}`
      : `${things(h.n7)} in 7 days, ${h.nw} this weekend. ${events(h.total)}`;
  // An unknown source count (0) drops the clause; "0 local calendars" is never printed.
  if (k <= 0) return { before: head, link: '', after: ', checked daily.' };
  return { before: `${head} from `, link: calendars(k), after: ', checked daily.' };
}

export function heroProof(h: HeroCounts, k: number, mode: 'desktop' | 'phone'): string {
  const p = proofParts(h, k, mode);
  return `${p.before}${p.link}${p.after}`;
}

interface Props {
  now: number;
  list: ListDef;
  /** Events in the active list, and the Pacific date (YYYY-MM-DD) of the last start. */
  listCount: number;
  listLast: string | null;
  /** null = unknown: no proof line. */
  hero: HeroCounts | null;
  activeSources: number;
  /** false = the owner veto ({ picks: [] }): no lede mentions the Our pick tag. */
  picksOn: boolean;
  /** true on home only: hidden copies of every other list's head reserve the height. Route pages (SEO S5) reserve it with --hero-h. */
  ghosts: boolean;
  /** Area pages (SEO S5): replaces the whole home branch with one h1 and its intro; the eyebrow is the list eyebrow. */
  head?: { title: string; lede: string };
}

/** `ghost`: the hidden height copy prints the link text without the anchor, so it holds nothing focusable. */
function Proof({ h, k, mode, ghost }: { h: HeroCounts; k: number; mode: 'desktop' | 'phone'; ghost?: boolean }) {
  const last = h.lastStart ? ` through ${monthDay(h.lastStart)}` : '';
  const n7 = mode === 'desktop' ? `${things(h.n7)} in the next 7 days` : `${things(h.n7)} in 7 days`;
  const nw = `${h.nw} this weekend`;
  const n7El = ghost || h.n7 <= 0 ? n7 : <a href="/this-week/">{n7}</a>;
  const nwEl = ghost || h.nw <= 0 ? nw : <a href="/this-weekend/">{nw}</a>;
  return (
    <p className={`proof ${mode === 'desktop' ? 'dsk' : 'phn'}`}>
      {n7El}, {nwEl}. {events(h.total)}
      {mode === 'desktop' && last}
      {k > 0 && (
        <>
          {' from '}
          {ghost ? calendars(k) : <a href="/sources/">{calendars(k)}</a>}
        </>
      )}
      , checked daily.
    </p>
  );
}

/** The headline and proof (home) or list title and lede. `ghost` = a hidden copy that only reserves height. */
function Head({ now, list, hero, activeSources, picksOn, ghost, head }: { now: number; list: ListDef; hero: HeroCounts | null; activeSources: number; picksOn: boolean; ghost?: boolean; head?: { title: string; lede: string } }) {
  const H = ghost ? 'div' : 'h1';
  const body = head ? (
    <>
      <H className="hero">{head.title}</H>
      <p className="proof lede">{head.lede}</p>
    </>
  ) : list.slug === 'all' ? (
      <>
        <H className="hero">{heroLine(now)}</H>
        {hero && <Proof h={hero} k={activeSources} mode="desktop" ghost={ghost} />}
        {hero && <Proof h={hero} k={activeSources} mode="phone" ghost={ghost} />}
      </>
    ) : (
      <>
        <H className="hero">{list.title}</H>
        <p className="proof lede">{picksOn && list.pickNote ? `${list.lede} ${list.pickNote}` : list.lede}</p>
      </>
    );
  return ghost ? (
    <div className="hero-ghost" aria-hidden="true">
      {body}
    </div>
  ) : (
    <div className="hero-cur">{body}</div>
  );
}

/**
 * The page head: eyebrow, alpenglow rule, headline and proof (home) or list title and lede (a list). No photo element (launch default).
 * Fixed height (Spec_Brand_Refresh_Build Amendment H1): every other list's head is laid out hidden in the same grid cell, so the block is
 * always as tall as the tallest list at the current width and nothing below it moves when the list changes. Route pages (SEO S5, SD7:
 * `ghosts` false) render only the current head in a `.hero-stack.is-fixed` that reserves the tallest head's height with --hero-h (list.css).
 */
export default function Hero({ now, list, listCount, listLast, hero, activeSources, picksOn, ghosts, head }: Props) {
  const iso = new Date(now).toISOString();
  const home = list.slug === 'all' && !head;
  return (
    <section className="hero-sec">
      <p className="eyebrow">
        {home ? (
          <>
            <span className="dsk">{longDay(iso, TZ)} · Pacific time</span>
            <span className="phn">{dayLabel(iso, TZ)}</span>
          </>
        ) : (
          <>
            <span className="dsk">A list · {events(listCount)}{listLast ? ` through ${monthDay(listLast)}` : ''}</span>
            <span className="phn">A list · {events(listCount)}</span>
          </>
        )}
      </p>
      <div className="rule" />
      <div className={ghosts ? 'hero-stack' : 'hero-stack is-fixed'}>
        <Head now={now} list={list} hero={hero} activeSources={activeSources} picksOn={picksOn} head={head} />
        {ghosts &&
          LISTS.filter((l) => l.slug !== list.slug).map((l) => (
            <Head key={l.slug} now={now} list={l} hero={hero} activeSources={activeSources} picksOn={picksOn} ghost />
          ))}
      </div>
    </section>
  );
}
