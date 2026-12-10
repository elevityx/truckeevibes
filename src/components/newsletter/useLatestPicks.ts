'use client';

import { useEffect, useState } from 'react';
import { nlLatestPicks, type NlLatestPicks } from '@/lib/data/newsletter';

/** One cached read per page load (§16.22 rule 5). */
export function useLatestPicks(): NlLatestPicks | null | undefined {
  const [data, setData] = useState<NlLatestPicks | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void nlLatestPicks().then((r) => {
      if (live) setData(r);
    });
    return () => {
      live = false;
    };
  }, []);
  return data;
}