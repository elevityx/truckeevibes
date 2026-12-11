'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { ChevDownIcon } from '@/components/list/icons';
import './tiles.css';
import ListIcon from '@/components/list/ListIcon';
import { isPlainClick } from '@/components/list/links';
import { LIST_ROUTES_LIVE } from '@/config/features';
import { LISTS, listBySlug, type ListSlug } from '@/lib/lists';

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
function Wrap({ children, id }: { children: ReactNode; id: string }) {
  return LIST_ROUTES_LIVE ? (
    <nav id={id} className="tiles" aria-label="Lists">{children}</nav>
  ) : (
    <div id={id} className="tiles" role="group" aria-label="Lists">{children}</div>
  );
}

/**
 * The lists as tiles (canvas .tile). While LIST_ROUTES_LIVE is false (DR3) a tile is a button that toggles the in-page list; from R2a it is a
 * link. A list that is not ready shows a "Soon" badge instead of a count and does nothing.
 */
export default function Tiles({ counts, active, onSelect, linkMode }: Props) {
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const current = linkMode === 'switch' ? listBySlug(active) : null;

  function closePicker() {
    if (expanded) {
      setExpanded(false);
      // When resized to desktop, the original list link keeps focus.
      if (toggle.current?.getClientRects().length) toggle.current.focus({ preventScroll: true });
    }
  }

  return (
    <div className="tiles-sec" data-lists-open={expanded} onKeyDown={(event) => {
      if (expanded && event.key === 'Escape') {
        event.stopPropagation();
        closePicker();
      }
    }}>
      <p className="tiles-lbl">Pick a list</p>
      <button ref={toggle} type="button" className="list-picker-toggle" aria-controls={panelId}
        aria-expanded={expanded} onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setExpanded(!expanded);
        }}>
        {current && (
          <span className="list-picker-current">
            <span className={`ink-${active}`}><ListIcon slug={active} /></span>
            {active === 'all' ? 'All events' : current.label}
          </span>
        )}
        <span className="list-picker-action">Browse lists <ChevDownIcon /></span>
      </button>
      <Wrap id={panelId}>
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
          return LIST_ROUTES_LIVE ? (
            <a
              key={l.slug}
              className={cls}
              href={l.path}
              aria-current={on && linkMode === 'switch' ? 'page' : undefined}
              onClick={
                linkMode === 'switch'
                  ? (ev) => {
                      if (isPlainClick(ev)) {
                        ev.preventDefault();
                        closePicker();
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
              type="button"
              className={cls}
              aria-pressed={on}
              aria-disabled={l.ready ? undefined : true}
              onClick={() => {
                if (l.ready) {
                  closePicker();
                  onSelect(l.slug);
                }
              }}
            >
              {inner}
            </button>
          );
        })}
      </Wrap>
    </div>
  );
}