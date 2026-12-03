import type { VibeEvent } from '@/lib/data/types';

export default function PlaceLine({ e }: { e: VibeEvent }) {
  if (e.venue) {
    return (
      <>
        {e.venue}
        {e.address && (
          <>
            <br />
            <span className="small">{e.address}</span>
          </>
        )}
      </>
    );
  }
  if (e.address) return e.address;
  if (e.town) return e.town;
  return null;
}