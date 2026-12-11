'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { nlEnrollOpen } from '@/lib/data/newsletter';
import { isNlPreviewQuery } from './nlPreview';

const subscribePreview = () => () => {};

export function useNlEnrollment(enabled = true) {
  const preview = useSyncExternalStore(subscribePreview, isNlPreviewQuery, () => false);
  const [enrollOpen, setEnrollOpen] = useState<boolean | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void nlEnrollOpen().then(
      (open) => { if (live) setEnrollOpen(open); },
      () => { if (live) setEnrollOpen(false); },
    );
    return () => { live = false; };
  }, [enabled]);

  return { preview, enrollOpen };
}
