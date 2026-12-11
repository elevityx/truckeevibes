'use client';

import type { ReactNode } from 'react';

/** The links and native disclosure are available before hydration. */
export default function MobileMenu({ children }: { children: ReactNode }) {
  return (
    <details className="menu" onKeyDown={(event) => {
      const menu = event.currentTarget;
      if (event.key !== 'Escape' || event.defaultPrevented || !menu.open) return;
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary')?.focus();
    }}>
      <summary aria-label="Menu">Menu</summary>
      <nav aria-label="Site menu">{children}</nav>
    </details>
  );
}
