import type { VibeEvent } from '@/lib/data/types';

/** Venue, else address, else town; the address as a second small line under a venue. `href` is the venue-page seam (#96). */
export default function PlaceLine({ e }: { e: VibeEvent }) {
  if (e.venue) {
    return (
      <>
        {e.venue}
        {e.address && (
          <>
            {' '}
            <span className="ep-addr">{e.address}</span>
          </>
        )}
      </>
    );
  }
  if (e.address) return e.address;
  if (e.town) return e.town;
  return null;
}
