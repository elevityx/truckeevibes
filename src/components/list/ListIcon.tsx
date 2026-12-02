import type { ReactNode } from 'react';
import type { ListSlug } from '@/lib/lists';

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
/** The eight list icons (M-COMBO <symbol>s, 2.2 px stroke). Decorative; colored by the parent's ink-<slug> class. */
const ICONS: Record<ListSlug, ReactNode> = {
  all: <path {...P} d="M4 5h16M4 12h16M4 19h16M8 3v18" />,
  art: <path {...P} d="m8 15 10-11 3 3-11 10M8 15c-4-1-5 2-5 6 4 0 7-1 7-4Z" />,
  music: <><path {...P} d="M9 17V5l11-2v12M9 9l11-2" /><ellipse cx="6" cy="18" rx="3" ry="2.5" fill="currentColor" /><ellipse cx="17" cy="16" rx="3" ry="2.5" fill="currentColor" /></>,
  '21-plus': <path {...P} d="M4 7h16l-8 8Zm8 8v6M8 21h8M18 3v4" />,
  kids: <path {...P} d="m12 3 8 9-8 9-8-9Zm0 0v18M4 12h16M12 21l3 2" />,
  family: <><path {...P} d="M3 20v-5a5 5 0 0 1 10 0v5m1 0v-3a3.5 3.5 0 0 1 7 0v3" /><circle {...P} cx="8" cy="5" r="3" /><circle {...P} cx="17.5" cy="10" r="2.5" /></>,
  outdoors: <path {...P} d="m9 3-6 9h3l-4 6h14l-4-6h3Zm0 15v4M18 8l4 10h-5" />,
  'food-drink': <path {...P} d="M4 3v6c0 3 6 3 6 0V3M7 3v18M19 21V3c-5 3-5 10 0 10" />,
};
export default function ListIcon({ slug }: { slug: ListSlug }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">{ICONS[slug]}</svg>;
}