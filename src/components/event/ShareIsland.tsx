'use client';

import { useState } from 'react';
import { ShareIcon } from '@/components/list/icons';

export default function ShareIsland({ slug, title }: { slug: string; title: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  const url = `https://truckeevibes.com/e/${slug}/`;

  const onShare = async () => {
    setMsg(null);
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setMsg('Link copied');
    } catch {
      /* visitor cancelled */
    }
  };

  return (
  <>
      <button type="button" className="btn share" onClick={() => void onShare()}>
        <ShareIcon />
        Share
      </button>
      {msg && <p className="small" role="status">{msg}</p>}
    </>
  );
}