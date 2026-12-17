'use client';

import { useEffect, useState } from 'react';
import { supabaseConfigured } from '@/config/public-env';
import { fetchEventMedia, type EventMediaItem } from '@/lib/data/eventMedia';

function altText(item: EventMediaItem, title: string): string {
  const t = item.alt?.trim();
  if (t) return t;
  const base = `Photo for ${title}`;
  return base.length > 160 ? `${base.slice(0, 157)}…` : base;
}

/** Moderated organizer-submitted photos. Loaded only on detail surfaces. */
export default function EventOrganizerMedia({ eventId, title }: { eventId: string; title: string }) {
  const [items, setItems] = useState<EventMediaItem[] | null>(() => (supabaseConfigured() ? null : []));

  useEffect(() => {
    if (!supabaseConfigured()) return;
    let cancelled = false;
    void fetchEventMedia(eventId)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  if (!items?.length) return null;

  return (
    <div className="org-media" aria-label="Organizer photos">
      {items.map((item) => (
        // Plain img: static site, validated Supabase object URL only (not organizer pages).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={item.path}
          className="org-photo"
          src={item.src}
          alt={altText(item, title)}
          width={item.width}
          height={item.height}
          loading="lazy"
          decoding="async"
        />
      ))}
    </div>
  );
}