import { memo } from 'react';
import type { VibeEvent } from '@/lib/data/types';
import EventGlyph from './EventGlyph';
import { ChevIcon } from './icons';
import { ACCESS_TAG_LABELS } from '@/lib/categories';
import { eventPagePath, isPlainClick } from './links';
import { mainGlyph, type RowTone } from '@/lib/lists';
import { formatDay } from '@/lib/time/pacific';
import { isFar, priceText, rowSchedule } from './when';

interface RowProps {
  e: VibeEvent;
  tz: string;
  /** One of Our picks: the aspen top edge and the "Our pick" tag. */
  picked?: boolean;
  /** Icon tone (mainList); default 'other'. */
  tone?: RowTone;
  onOpen(id: string, from?: HTMLElement): void;
}

/** "Example Ale Works - Example Public House" -> "Example Ale Works". */
export function shortVenue(v: string | null | undefined): string {
  if (!v) return '';
  const i = v.indexOf(' - ');
  return (i === -1 ? v : v.slice(0, i)).trim();
}

// Feeds sometimes append a numbered street to the venue field itself. A number alone can be part of a real name.
const STREET_START = /\b(?:\d+[a-z]?(?:-\d+)?\s+(?:rue\b|(?:[a-z0-9.'’-]+\s+){1,6}(?:road|rd|street|st|avenue|ave|boulevard|blvd|lane|ln|way|drive|dr|court|ct|circle|cir|place|pl|highway|hwy|trail|trl|terrace|ter|parkway|pkwy)\b|(?:NV|CA|US)[ -]\d+\b)|P\.?\s*O\.?\s+Box\s+\d+)/i;

function rowLocation(e: VibeEvent) {
  const street = e.address?.split(',')[0].trim();
  const name = shortVenue(e.venue);
  const beginsWithStreet = street && /^\d+\s/.test(street) && name.toLowerCase().startsWith(street.toLowerCase());
  const venue = beginsWithStreet ? '' : name.split(STREET_START)[0].replace(/[ ,·–-]+$/, '');
  // A city immediately before a state is usable. Unstructured address text belongs only in the sheet.
  const city = e.address?.match(/(?:^|,)\s*([\p{L}][\p{L} .'’-]*?)\s*,\s*(?:CA|NV)(?:\s+\d{5}(?:-\d{4})?)?(?:\s*,|$)/u)?.[1];
  const town = e.town?.trim() || (city && !/\b(?:street|road|avenue|lane|way|drive|court|highway|boulevard|parkway)$/i.test(city) ? city : '');
  return { venue, town };
}

/** The whole card is a link. Time stays at the leading edge at every width. */
export const EventRow = memo(function EventRow({ e, tz, picked = false, tone = 'other', onOpen }: RowProps) {
  const { town, venue } = rowLocation(e);
  const schedule = rowSchedule(e, tz);
  const price = priceText(e, { showUnpricedPaid: false });
  const members = e.categories.includes('members-only');
  const far = isFar(e);
  const a21 = e.age === '21_plus';
  const a18 = e.age === '18_plus';
  return (
    <a
      className={`drow${picked ? ' pick' : ''}`}
      href={eventPagePath(e.slug)}
      onClick={(ev) => {
        if (isPlainClick(ev)) {
          ev.preventDefault();
          onOpen(e.id, ev.currentTarget);
        }
      }}
    >
      <span className="t">
        <span className="tp">{schedule.start.replace(/ (?=[ap]m$)/, '\u00a0')}</span>
        {schedule.end && <span className="tp end">{' –\u00a0'}{schedule.end.replace(/ (?=[ap]m$)/, '\u00a0')}</span>}
      </span>
      <span className="i">
        <strong>{e.title}</strong>
        <span className="meta">
          {(venue || town) && (
            <span className="location">
              {venue}
              {town && town !== venue && (venue ? <> <span>· {town}</span></> : town)}
            </span>
          )}
          {picked && <span className="tg pick">Our pick</span>}
          {price && <span className={e.priceKind === 'free' ? 'tg free' : 'price'}>{price}</span>}
          {members && <span className="tg members">{ACCESS_TAG_LABELS['members-only']}</span>}
          {a21 && <span className="tg t21">21+</span>}
          {a18 && <span className="tg t21">18+</span>}
          {far && <span className="tg drive">Worth the drive</span>}
        </span>
        {schedule.note && <span className="meta">{schedule.note}</span>}
      </span>
      <span className="r" aria-hidden="true">
        <span className={`glyph dsk tone-${tone}`}>
          <EventGlyph categories={e.categories} glyph={mainGlyph(e)} />
        </span>
        <span className="chev phn">
          <ChevIcon />
        </span>
      </span>
      {/* The name is the visible text; this hidden tail adds the full date and the age words (label-in-name, WCAG 2.5.3). */}
      <span className="sr-only">
        . {formatDay(e.startsAt, tz)}
        {a21 ? ', 21 and over' : ''}
        {a18 ? ', 18 and over' : ''}
        {far ? ', worth the drive' : ''}
      </span>
    </a>
  );
});
