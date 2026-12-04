'use client';

import type { VibeEvent } from '@/lib/data/types';
import { CalIcon } from '@/components/list/icons';
import { buildIcs, icsFileName } from '@/components/list/ics';

export default function IcsIsland({ e }: { e: VibeEvent }) {
  const row = { ...e, id: e.id || e.slug };

  const download = () => {
    const url = URL.createObjectURL(new Blob([buildIcs(row)], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = icsFileName(row);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <button type="button" className="btn ghost" onClick={download}>
      <CalIcon />
      Add to calendar
    </button>
  );
}