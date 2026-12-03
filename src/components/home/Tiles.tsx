'use client';

import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import ListIcon from '@/components/list/ListIcon';
import { isPlainClick } from '@/components/list/links';
import { LIST_ROUTES_LIVE } from '@/config/features';
import { LISTS, type ListSlug } from '@/lib/lists';

interface Props {
  /** null = unknown: no counts are shown. */
  counts: Record<ListSlug, number> | null;
  active: ListSlug;
  onSelect(slug: ListSlug): void;
  /** SEO S5: `switch` (home and list pages) takes a plain click in place through onSelect; `navigate` (area pages) leaves the links alone
   *  and marks no tile as the current page (the address is the area, A3-7). */
  linkMode: 'switch' | 'navigate';
}

/** While the routes are off the tiles are a group of toggle buttons; once they are links (R2a) they are a nav. */
function Wrap({ children, className, rowRef }: { children: ReactNode; className: string; rowRef: React.RefObject<HTMLDivElement | null> }) {
  return LIST_ROUTES_LIVE ? (
    <nav ref={rowRef as React.Ref<HTMLElement>} className={className} aria-label="Lists">
      {children}
    </nav>
  ) : (
    <div ref={rowRef} className={className} role="group" aria-label="Lists">
      {children}
    </div>
  );
}

/**
 * The lists as tiles (canvas .tile). While LIST_ROUTES_LIVE is false (DR3) a tile is a button that toggles the in-page list; from R2a it is a
 * link. A list that is not ready shows a "Soon" badge instead of a count and does nothing.
 */
export default function Tiles({ counts, active, onSelect, linkMode }: Props) {
  const rowRef = useRef<HTMLDivElement>(null);
  const btns = useRef<Partial<Record<ListSlug, HTMLElement | null>>>({});
  const [fade, setFade] = useState<'' | 'mid' | 'end'>('');
  const phone = () => window.matchMedia('(max-width:759px)').matches;
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const max = el.scrollWidth - el.clientWidth - 2;
      setFade(max > 0 && el.scrollLeft >= max ? 'end' : el.scrollLeft > 2 ? 'mid' : '');
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    on();
    el.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on, { passive: true });
    return () => {
      el.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
      cancelAnimationFrame(raf);
    };
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!phone()) return;
    btns.current[active]?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
  }, [active]);

  // Keyboard focus only: a pointer press focuses the chip on mousedown, and scrolling the row then would move the chip out from under
  // the pointer before mouseup, so the click never lands. Picking by pointer scrolls via the [active] effect after the click.
  const onFocusChip = (ev: FocusEvent<HTMLElement>) => {
    if (phone() && ev.currentTarget.matches(':focus-visible')) ev.currentTarget.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'auto' });
  };

  const rowCls = `tiles${fade ? ` ${fade}` : ''}`;

  return (
    <div className="tiles-sec">
      <p className="tiles-lbl">Pick a list</p>
      <Wrap className={rowCls} rowRef={rowRef}>
        {LISTS.map((l) => {
          const on = l.slug === active;
          const inner = (
            <>
              <span className={`glyph ink-${l.slug}`} aria-hidden="true">
                <ListIcon slug={l.slug} />
              </span>
              <span className="lb">{l.label}</span>
              {!l.ready ? <span className="n">Soon</span> : counts ? <span className="n">{counts[l.slug]}</span> : null}
            </>
          );
          const cls = `tile${on ? ' on' : ''}${l.ready ? '' : ' soon'}`;
          const setRef = (el: HTMLElement | null) => {
            btns.current[l.slug] = el;
          };
          return LIST_ROUTES_LIVE ? (
            <a
              key={l.slug}
              ref={setRef}
              className={cls}
              href={l.path}
              aria-current={on && linkMode === 'switch' ? 'page' : undefined}
              onFocus={onFocusChip}
              onClick={
                linkMode === 'switch'
                  ? (ev) => {
                      if (isPlainClick(ev)) {
                        ev.preventDefault();
                        onSelect(l.slug);
                      }
                    }
                  : undefined
              }
            >
              {inner}
            </a>
          ) : (
            <button
              key={l.slug}
              ref={setRef}
              type="button"
              className={cls}
              aria-pressed={on}
              aria-disabled={l.ready ? undefined : true}
              onFocus={onFocusChip}
              onClick={() => l.ready && onSelect(l.slug)}
            >
              {inner}
            </button>
          );
        })}
      </Wrap>
    </div>
  );
}