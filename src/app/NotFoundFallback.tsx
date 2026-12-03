'use client';

import { useEffect } from 'react';
import { supabaseConfigured } from '@/config/public-env';

const SLUG_RE = /^\/e\/([a-z0-9-]{3,80})\/?$/;

export default function NotFoundFallback() {
  useEffect(() => {
    const m = SLUG_RE.exec(window.location.pathname);
    if (!m || !supabaseConfigured()) return;
    const slug = m[1];
    void import('@/lib/data/public').then(({ listEventsWithMeta }) =>
      listEventsWithMeta().then(({ events }) => {
        const row = events.find((e) => e.slug === slug);
        if (row) window.location.replace(`/?event=${encodeURIComponent(row.id)}`);
      }),
    );
  }, []);
  return null;
}