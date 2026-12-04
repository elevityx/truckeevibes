import Link from 'next/link';
import type { EventPageState } from '@/lib/seo/liveness';
import { LISTS, rowList } from '@/lib/lists';
import type { VibeEvent } from '@/lib/data/types';

export default function StatusBanner({ state, e }: { state: EventPageState; e: VibeEvent }) {
  if (state === 'ended') {
    const listSlug = rowList(e, 'all');
    const list = listSlug ? LISTS.find((l) => l.slug === listSlug) : null;
    if (list) {
      return (
        <p className="ep-banner ended">
          This event has ended. See what&apos;s coming up in <a href={list.path}>{list.label}</a>.
        </p>
      );
    }
    return (
      <p className="ep-banner ended">
        This event has ended. <Link href="/">See what&apos;s on</Link>
      </p>
    );
  }
  if (state === 'cancelled' || state === 'cancelled-ended') {
    return (
      <p className="ep-banner cancel">
        Cancelled. This date is not happening. Check the organizer&apos;s page for other dates.
      </p>
    );
  }
  return null;
}
