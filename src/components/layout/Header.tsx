import Lockup from '@/components/brand/Lockup';
import MobileMenu from './MobileMenu';
import ListsMenu from '@/components/layout/ListsMenu';
import NewsletterEntry from '@/components/newsletter/NewsletterEntry';
import SubscribeFoldHost from '@/components/newsletter/SubscribeFoldHost';
import { LIST_ROUTES_LIVE, SHOW_THURSDAY_EMAIL } from '@/config/features';

export type HeaderCurrent = 'sources' | 'about' | 'privacy' | 'bot' | 'newsletter' | 'submit';

function Links({ current }: { current?: HeaderCurrent }) {
  return (
    <>
      {LIST_ROUTES_LIVE ? <ListsMenu /> : null}
      <a href="/sources/" aria-current={current === 'sources' ? 'page' : undefined}>Sources</a>
      <a href="/about/" aria-current={current === 'about' ? 'page' : undefined}>About</a>
      <a href="/submit/" aria-current={current === 'submit' ? 'page' : undefined}>Submit</a>
      {SHOW_THURSDAY_EMAIL ? <a className="btn" href="/about/#thursday">Thursday email</a> : null}
    </>
  );
}

/** Site header, rendered by each server page. Below 760 px the site links move to a native details menu. */
export default function Header({ current }: { current?: HeaderCurrent }) {
  return (
    <div className="site-header">
      {current !== 'newsletter' ? <SubscribeFoldHost /> : null}
      <div className="wrap">
        <header className="nav">
          <Lockup />
          <div className="nav-actions">
            <nav className="nav-links" aria-label="Site">
              <Links current={current} />
            </nav>
            <NewsletterEntry kind="header" current={current === 'newsletter'} />
            <MobileMenu>
              <Links current={current} />
            </MobileMenu>
          </div>
        </header>
      </div>
    </div>
  );
}
