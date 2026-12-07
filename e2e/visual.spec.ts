// Visual check protocol (VC): each web PR appends its routes and states here.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { openWhen } from './finder';

const NOW = new Date('2026-10-15T15:00:00Z'); // Thu Oct 15, 8:00 am PDT

/** Routes covered so far. `admin` keeps its own look, so its focus ring is its own --focus token. */
const VARIANT = {
  empty: 'http://127.0.0.1:4174',
  error: 'http://127.0.0.1:4175',
  seo: 'http://127.0.0.1:4176',
}; // R1b state builds + S3 SEO fixture (e2e/global-setup.mjs)
/** Step (e) ring assertion: WebKit projects and routes where Tab outline does not match (issue 119). */
const WEBKIT_RING_FIXME = new Set([
  'phone-webkit-light:home',
  'phone-webkit-light:home-sheet',
  'phone-webkit-dark:home',
  'phone-webkit-dark:home-sheet',
  'desktop-webkit-light:home',
  'desktop-webkit-light:home-noresults',
  'desktop-webkit-light:home-sheet',
  'desktop-webkit-light:home-nosearch',
  'desktop-webkit-light:home-empty',
  'desktop-webkit-light:home-error',
  'desktop-webkit-light:about',
  'desktop-webkit-light:sources',
  'desktop-webkit-light:bot',
  'desktop-webkit-light:privacy',
  'desktop-webkit-dark:home',
  'desktop-webkit-dark:home-noresults',
  'desktop-webkit-dark:home-sheet',
  'desktop-webkit-dark:home-nosearch',
  'desktop-webkit-dark:home-empty',
  'desktop-webkit-dark:home-error',
  'desktop-webkit-dark:about',
  'desktop-webkit-dark:sources',
  'desktop-webkit-dark:bot',
  'desktop-webkit-dark:privacy',
  'phone360-webkit-light:home',
  'phone360-webkit-dark:home',
  'phone-webkit-light:home-open',
  'phone-webkit-dark:home-open',
  'phone360-webkit-light:home-open',
  'phone360-webkit-dark:home-open',
  'desktop-webkit-light:home-open',
  'desktop-webkit-dark:home-open',
  'desktop-webkit-light:notfound',
  'desktop-webkit-dark:notfound',
  ...['desktop-webkit-light', 'desktop-webkit-dark'].flatMap((p) =>
    ['event', 'event-price', 'event-noevent', 'event-cancelled', 'event-ended', 'event-allday'].map((n) => `${p}:${n}`),
  ),
  // SEO S5 route pages share home's first-Tab target (the header lock-up), so they share home's WebKit gap (issue 119).
  ...['phone-webkit-light', 'phone-webkit-dark', 'phone360-webkit-light', 'phone360-webkit-dark', 'desktop-webkit-light', 'desktop-webkit-dark'].flatMap((p) =>
    ['music', 'area-truckee', 'area-thin', 'this-week', 'this-weekend'].map((n) => `${p}:${n}`),
  ),
]);

const ROUTES: { path: string; name: string; admin?: boolean; hydrate?: boolean; open?: boolean }[] = [
  { path: '/', name: 'home', hydrate: true },
  { path: '/', name: 'home-open', open: true },
  { path: '/?free=1&when=date:2026-10-17', name: 'home-noresults' },
  { path: '/?event=00000000-0000-4000-8000-000000000005', name: 'home-sheet' },
  { path: '/?q=nothing-matches-this', name: 'home-nosearch' },
  { path: `${VARIANT.empty}/`, name: 'home-empty' },
  { path: `${VARIANT.error}/`, name: 'home-error' },
  { path: '/about/', name: 'about' },
  { path: '/sources/', name: 'sources' },
  { path: '/bot/', name: 'bot' },
  { path: '/privacy/', name: 'privacy' },
  { path: `${VARIANT.seo}/e/example-free-show-aa0001/`, name: 'event', hydrate: true },
  { path: `${VARIANT.seo}/e/example-paid-night-aa0002/`, name: 'event-price', hydrate: true },
  { path: `${VARIANT.seo}/e/example-long-class-aa0009/`, name: 'event-noevent', hydrate: true },
  { path: `${VARIANT.seo}/e/example-cancelled-aa0102/`, name: 'event-cancelled', hydrate: true },
  { path: `${VARIANT.seo}/e/example-ended-show-aa0101/`, name: 'event-ended', hydrate: true },
  { path: `${VARIANT.seo}/e/example-market-days-aa0104/`, name: 'event-allday', hydrate: true },
  { path: `${VARIANT.seo}/e/never-seen-abc123/`, name: 'notfound' },
  // SEO S5: a list page and an area page on the main fixture, and a thin (no events, noindex) area page on the SEO build.
  { path: '/music/', name: 'music', hydrate: true },
  { path: '/area/truckee/', name: 'area-truckee', hydrate: true },
  { path: `${VARIANT.seo}/area/donner-lake/`, name: 'area-thin', hydrate: true },
  // SEO S8 (AC-SEO-S8-08): the when pages on the main fixture.
  { path: '/this-week/', name: 'this-week', hydrate: true },
  { path: '/this-weekend/', name: 'this-weekend', hydrate: true },
  // The main fixture build has a (stub) database since Amendment N1d-2; the no-database admin screen lives on a variant build.
  { path: `${VARIANT.empty}/admin/`, name: 'admin', admin: true },
];

async function watch(page: Page, allow404Console = false) {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (allow404Console && /404/.test(m.text())) return;
    problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    (window as unknown as { __csp: number }).__csp = 0;
    document.addEventListener('securitypolicyviolation', () => ((window as unknown as { __csp: number }).__csp += 1));
  });
  return problems;
}

for (const r of ROUTES) {
  test(`VC ${r.name}`, async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    const problems = await watch(page, r.name === 'notfound');
    await page.goto(r.path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('h1, .adm').first()).toBeVisible();
    if (r.name.startsWith('home')) await page.waitForTimeout(250); // let the clock tick and the URL filters apply after hydration
    if (r.open) await openWhen(page);

    mkdirSync('e2e-artifacts', { recursive: true });
    await page.screenshot({ path: `e2e-artifacts/${r.name}-${info.project.name}.png`, fullPage: true });

    // (a) phone: no horizontal scroll
    if (info.project.name.startsWith('phone')) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth)).toBe(true);
    }

    // (b) every visible, non-inline control is at least 44 px tall
    const small = await page.evaluate(() => {
      const bad: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('a, button, input, select, [role=switch], summary')) {
        const cs = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        if (cs.display === 'inline' || cs.display === 'none' || cs.visibility === 'hidden' || box.width === 0 || box.height === 0) continue;
        if (box.height < 43.5) bad.push(`${el.tagName.toLowerCase()}.${el.className} "${(el.textContent ?? '').trim().slice(0, 30)}" ${box.height.toFixed(1)}px`);
      }
      return bad;
    });
    expect(small, 'controls under 44 px').toEqual([]);

    // (c) axe: no serious or critical violations
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    const serious = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);

    // (g) SEO A2-1: event pages load the shared list styles (date chip tile, 20 px button icons), so the page is never unstyled.
    if (r.name.startsWith('event')) {
      const look = await page.evaluate(() => ({
        chips: [...document.querySelectorAll<HTMLElement>('.dchip')].map((el) => getComputedStyle(el).backgroundColor),
        icons: [...document.querySelectorAll<SVGElement>('.btn svg')].map((el) => el.getBoundingClientRect().height),
      }));
      expect(look.chips.length).toBeGreaterThan(0);
      for (const bg of look.chips) expect(['rgba(0, 0, 0, 0)', 'transparent']).not.toContain(bg);
      for (const h of look.icons) expect(h).toBe(20);
      if (r.name !== 'event-ended') expect(look.icons.length).toBeGreaterThan(0);
    }

    // (d) no CSP violations, no console errors
    expect(await page.evaluate(() => (window as unknown as { __csp: number }).__csp)).toBe(0);
    expect(problems).toEqual([]);

    // (f) hydration: list pages exercise When; event pages wait for client actions
    if (r.hydrate) {
      const t = page.locator('button.whenbtn');
      if (await t.isVisible()) {
        await expect(t).toHaveAttribute('aria-expanded', 'false');
        await t.click();
        await expect(t).toHaveAttribute('aria-expanded', 'true');
        const pill = page.getByRole('button', { name: /^Today/ });
        await expect(pill).toHaveAttribute('aria-pressed', 'false');
        await pill.click();
        await expect(pill).toHaveAttribute('aria-pressed', 'true');
        await pill.click();
      } else if (r.name.startsWith('event')) {
        const client =
          r.name === 'event-ended'
            ? page.locator('h1.ep-title')
            : page.getByRole('button', { name: 'Share' });
        await expect(client).toBeVisible();
      }
    }

    // (e) one Tab focuses an element with a 3px solid ring in the river color (admin: its own --focus color)
    if (WEBKIT_RING_FIXME.has(`${info.project.name}:${r.name}`)) {
      test.fixme(true, 'Playwright WebKit: Tab does not report CSS outline on first Tab (issue 119)');
      return;
    }
    await page.keyboard.press('Tab');
    const ring = await page.evaluate((admin) => {
      const el = document.activeElement as HTMLElement;
      if (!el || el === document.body) return null;
      const probe = document.createElement('span');
      probe.style.color = admin ? 'var(--focus)' : 'var(--river)';
      (admin ? el : document.documentElement).appendChild(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(el);
      return { width: cs.outlineWidth, style: cs.outlineStyle, color: cs.outlineColor, want };
    }, !!r.admin);
    if (ring === null) {
      // No focusable element on this screen (the admin login without a database): nothing to ring.
      expect(r.admin).toBe(true);
    } else {
      expect(ring).toEqual({ width: '3px', style: 'solid', color: ring.want, want: ring.want });
    }
  });
}

test.describe('AC-R1a-14 reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('about: .btn transition-duration is 0s', async ({ page }) => {
    await page.goto('/about/');
    const d = await page.locator('.btn').first().evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(d).toBe('0s');
  });
});

test.describe('Amendment R1a-1 canvas alignment', () => {
  for (const path of ['/about/', '/sources/']) {
    test(`AC-R1a-16 ${path}: h1 left edge equals the lock-up's`, async ({ page }, info) => {
      await page.goto(path);
      const [lock, h1] = await Promise.all([
        page.locator('header .lock').first().evaluate((el) => el.getBoundingClientRect().left),
        page.locator('main h1').first().evaluate((el) => el.getBoundingClientRect().left),
      ]);
      expect(Math.abs(lock - h1)).toBeLessThanOrEqual(1);
      if (info.project.name.startsWith('phone')) expect(Math.round(h1)).toBe(16);
    });
  }
  test('AC-R1a-17 /sources/: flat rows, 2px ink group heads, underlined current link', async ({ page }, info) => {
    await page.goto('/sources/');
    if (info.project.name.startsWith('phone')) await page.locator('header summary').click(); // the links sit in the menu on phones
    const rows = await page.locator('.srcrow').evaluateAll((els) => els.map((e) => ({ r: getComputedStyle(e).borderTopLeftRadius, bg: getComputedStyle(e).backgroundColor })));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.r).toBe('0px');
      expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(r.bg);
    }
    const heads = await page.locator('.dayh').evaluateAll((els) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--ink)';
      document.body.appendChild(probe);
      const ink = getComputedStyle(probe).color;
      probe.remove();
      return els.map((e) => ({ w: getComputedStyle(e).borderBottomWidth, c: getComputedStyle(e).borderBottomColor, ink }));
    });
    expect(heads).toHaveLength(3);
    for (const h of heads) expect(h).toEqual({ w: '2px', c: h.ink, ink: h.ink });
    const cur = await page.locator('header a[aria-current="page"]:visible').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        textDecorationLine: cs.textDecorationLine,
        textDecorationThickness: cs.textDecorationThickness,
        backgroundColor: cs.backgroundColor,
      };
    });
    expect(cur.textDecorationLine).toContain('underline');
    expect(cur.textDecorationThickness).toBe('2px');
    expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(cur.backgroundColor);
  });
});

test.describe('AC-R1b-CO2 footer links', () => {
  test('no side padding; the first link meets the lock-up on phones, the last link meets the right edge on desktop', async ({ page }, info) => {
    await page.goto('/about/');
    const m = await page.evaluate(() => {
      const foot = document.querySelector('footer.foot') as HTMLElement;
      const lock = foot.querySelector('.lock') as HTMLElement;
      // The site links row (aria-label "Footer"); SEO S5's "Lists and areas" index sits on its own line below it.
      const links = [...foot.querySelectorAll<HTMLElement>('nav[aria-label="Footer"] a')];
      const pad = links.map((a) => [getComputedStyle(a).paddingLeft, getComputedStyle(a).paddingRight]);
      return {
        lockLeft: lock.getBoundingClientRect().left,
        firstLeft: links[0].getBoundingClientRect().left,
        lastRight: links.at(-1)!.getBoundingClientRect().right,
        footRight: foot.getBoundingClientRect().right,
        pad, n: links.length,
      };
    });
    expect(m.n).toBe(6);
    for (const [l, r] of m.pad) expect([l, r]).toEqual(['0px', '0px']);
    if (info.project.name.startsWith('phone')) expect(Math.abs(m.firstLeft - m.lockLeft)).toBeLessThanOrEqual(1);
    else expect(Math.abs(m.lastRight - m.footRight)).toBeLessThanOrEqual(1);
  });
});

test.describe('R1b home layout', () => {
  test('tiles: 8 in order, 4 columns from 760 px, one swipe row below', async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    const tiles = page.locator('[aria-label="Lists"] .tile');
    await expect(tiles).toHaveCount(8);
    await expect(tiles.nth(4)).not.toContainText('Soon');
    await expect(tiles.nth(4)).toContainText(/\d/);
    const tops = await tiles.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    const lefts = await tiles.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    if (info.project.name.startsWith('phone')) {
      expect(new Set(tops).size).toBe(1);
      for (let i = 1; i < lefts.length; i++) expect(lefts[i]).toBeGreaterThan(lefts[i - 1]);
      const row = page.locator('[aria-label="Lists"]');
      const sw = await row.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(sw).toBe(true);
    } else {
      expect(new Set(lefts).size).toBe(4);
    }
  });
  test('a tile toggles the in-page list and back (no navigation; SEO S5: the URL follows)', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.locator('.tiles').getByRole('link', { name: /^Music/ }).click();
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
    await expect(page).toHaveURL(/\/music\/$/);
    await page.locator('.tiles').getByRole('link', { name: /^Music/ }).click();
    await expect(page.locator('h1')).toHaveText('Events in Truckee this week');
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  });
  test('a mouse press on a chip near the row end still picks it (focus does not scroll the row mid-click)', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('phone'), 'phone swipe row only');
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const music = page.locator('.tiles').getByRole('link', { name: /^Music/ });
    const box = (await music.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
  });
  test('the rail shows from 1024 px, the floating Filters button below it', async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    const desktop = info.project.name.startsWith('desktop');
    await expect(page.locator('aside.rail')).toBeVisible({ visible: desktop });
    // The floating button waits until the finder has scrolled out of view.
    await expect(page.getByRole('button', { name: /^Filters/ })).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible({ visible: !desktop });
    if (desktop) {
      const w = await page.locator('aside.rail').evaluate((e) => Math.round(e.getBoundingClientRect().width));
      expect(w).toBe(260);
    }
  });
  test('seven day heads, an empty Saturday, and 26 more through Nov 11', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await expect(page.locator('.days > .day')).toHaveCount(7);
    await expect(page.getByText('Nothing listed yet. Organizers:')).toHaveCount(1);
    await expect(page.getByText('26 more through Nov 11')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show the rest (20 more)' })).toBeVisible();
  });
  test('the sheet opens from a row', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.locator('a.drow').first().click();
    await expect(page.getByRole('dialog', { name: 'Event details' })).toBeVisible();
  });
});

test.describe('AC-R1c-CO4 the Filters button on the empty build (phone)', () => {
  test('no visible button, link or "Last checked" line sits under it, and the button is hidden', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('phone'), 'phone only');
    await page.clock.install({ time: NOW });
    await page.goto(`${VARIANT.empty}/`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    await expect(page.getByText('Last checked')).toBeVisible();
    await expect(page.locator('.fbtn')).toHaveCount(0);
  });
});

test.describe('AC-R1b-15 the Filters button never covers a control (phone)', () => {
  for (const [name, url] of [['home', '/'], ['no-results', '/?free=1&when=date:2026-10-17'], ['error', `${VARIANT.error}/`], ['empty', `${VARIANT.empty}/`]] as const) {
    test(`${name}: first view and page end`, async ({ page }, info) => {
      test.skip(!info.project.name.startsWith('phone'), 'phone only');
      await page.clock.install({ time: NOW });
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(250);
      const overlaps = () =>
        page.evaluate(() => {
          const fab = document.querySelector('.fbtn') as HTMLElement | null;
          if (!fab) return [];
          const f = fab.getBoundingClientRect();
          const bad: string[] = [];
          for (const el of document.querySelectorAll<HTMLElement>('a, button, input, summary')) {
            if (el === fab || fab.contains(el)) continue;
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
            if (r.left < f.right && r.right > f.left && r.top < f.bottom && r.bottom > f.top) bad.push(`${el.tagName} "${(el.textContent ?? '').trim().slice(0, 30)}"`);
          }
          return bad;
        });
      if (name === 'home') expect(await overlaps()).toEqual([]);
      else await expect(page.locator('.fbtn')).toHaveCount(0); // hidden while the state card is the content
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await overlaps()).toEqual([]);
    });
  }
});

async function tokenColor(page: Page, name: string) {
  return page.evaluate((n) => {
    const probe = document.createElement('span');
    probe.style.color = `var(--${n})`;
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);
}

test.describe('Brand refresh: desktop', () => {
  test('BR-H1 header hairline and nav height', async ({ page }, info) => {
    await page.goto('/');
    const desk = info.project.name.startsWith('desktop');
    const m = await page.evaluate((d) => {
      const hdr = document.querySelector('.site-header') as HTMLElement;
      const nav = document.querySelector('.nav') as HTMLElement;
      const cs = hdr ? getComputedStyle(hdr) : null;
      return {
        borderBottomWidth: cs?.borderBottomWidth ?? '',
        borderBottomColor: cs?.borderBottomColor ?? '',
        hdrWidth: hdr?.getBoundingClientRect().width ?? 0,
        clientWidth: document.documentElement.clientWidth,
        navHeight: nav?.getBoundingClientRect().height ?? 0,
        wantNav: d ? 88 : 70,
      };
    }, desk);
    expect(m.borderBottomWidth).toBe('1px');
    expect(m.borderBottomColor).toBe(await tokenColor(page, 'line-strong'));
    expect(Math.abs(m.hdrWidth - m.clientWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.navHeight - m.wantNav)).toBeLessThanOrEqual(1);
  });

  test('BR-H2 nav links and menu panel', async ({ page }, info) => {
    await page.goto('/');
    const desk = info.project.name.startsWith('desktop');
    if (desk) {
      const links = await page.locator('.nav-links a:not(.btn)').evaluateAll((els) =>
        els.map((el) => {
          const cs = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          return { fontSize: cs.fontSize, fontWeight: cs.fontWeight, bg: cs.backgroundColor, w: box.width, h: box.height };
        }),
      );
      expect(links.length).toBeGreaterThan(0);
      for (const l of links) {
        expect(l.fontSize).toBe('15px');
        expect(l.fontWeight).toBe('700');
        expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(l.bg);
        expect(l.w).toBeGreaterThanOrEqual(44);
        expect(l.h).toBeGreaterThanOrEqual(44);
      }
    } else {
      const sum = await page.locator('header summary').evaluate((el) => {
        const cs = getComputedStyle(el);
        const after = getComputedStyle(el, '::after');
        return {
          borderTopWidth: cs.borderTopWidth,
          radius: parseFloat(cs.borderRadius),
          afterBorderTop: after.borderTopWidth,
        };
      });
      expect(sum.borderTopWidth).toBe('1px');
      expect(sum.radius).toBeGreaterThanOrEqual(22);
      expect(sum.afterBorderTop).toBe('2px');
      await page.locator('header summary').click();
      const panel = await page.locator('details.menu[open] nav').evaluate((el) => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--surface)';
        document.body.appendChild(probe);
        const surface = getComputedStyle(probe).color;
        probe.style.color = 'var(--wash)';
        const wash = getComputedStyle(probe).color;
        probe.remove();
        const cs = getComputedStyle(el);
        const sumBg = getComputedStyle((el.parentElement as HTMLElement).querySelector('summary')!).backgroundColor;
        return { width: el.getBoundingClientRect().width, radius: cs.borderRadius, shadow: cs.boxShadow, bg: cs.backgroundColor, surface, sumBg, wash };
      });
      expect(Math.round(panel.width)).toBe(190);
      expect(panel.radius).toBe('0px');
      expect(panel.shadow).toBe('none');
      expect(panel.bg).toBe(panel.surface);
      expect(panel.sumBg).toBe(panel.wash);
    }
  });

  test('BR-H3 lock-up sizes on / and /about/', async ({ page }, info) => {
    const desk = info.project.name.startsWith('desktop');
    for (const path of ['/', '/about/']) {
      await page.goto(path);
      const m = await page.locator('header .lock:not(.sm)').first().evaluate((el) => {
        const badge = el.querySelector('.lock-badge') as HTMLElement;
        const wm = el.querySelector('.wm') as HTMLElement;
        const br = badge.getBoundingClientRect();
        return { bw: Math.round(br.width), bh: Math.round(br.height), wm: getComputedStyle(wm).fontSize };
      });
      if (desk) {
        expect(m.bw).toBe(34);
        expect(m.bh).toBe(34);
        expect(m.wm).toBe('26px');
      } else {
        expect(m.bw).toBe(30);
        expect(m.bh).toBe(30);
        expect(m.wm).toBe('24px');
      }
    }
  });

  test('BR-I1 desktop list index grid', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('desktop'), 'desktop only');
    await page.clock.install({ time: NOW });
    await page.goto('/');
    const lists = page.locator('[aria-label="Lists"]');
    const ls = await lists.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { borderTopWidth: cs.borderTopWidth, borderTopColor: cs.borderTopColor };
    });
    expect(ls.borderTopWidth).toBe('1px');
    expect(ls.borderTopColor).toBe(await tokenColor(page, 'line-strong'));
    const heights = await page.locator('[aria-label="Lists"] .tile').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    for (const h of heights) expect(h).toBeGreaterThanOrEqual(64);
    const on = await page.locator('[aria-label="Lists"] .tile.on').first().evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--wash)';
      document.body.appendChild(probe);
      const wash = getComputedStyle(probe).color;
      probe.style.color = 'var(--river)';
      const river = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(el);
      return { shadow: cs.boxShadow, bg: cs.backgroundColor, color: cs.color, wash, river };
    });
    expect(on.shadow).toContain('inset');
    expect(on.shadow).toContain('-3px');
    expect(on.bg).toBe(on.wash);
    expect(on.color).toBe(on.river);
    const nSize = await page.locator('[aria-label="Lists"] .tile .n').first().evaluate((el) => getComputedStyle(el).fontSize);
    expect(nSize).toBe('25px');
    const glyphW = await page.locator('[aria-label="Lists"] .tile .glyph').first().evaluate((el) => el.getBoundingClientRect().width);
    expect(Math.round(glyphW)).toBe(23);
    const artColor = await page.locator('[aria-label="Lists"] .tile .glyph.ink-art').first().evaluate((el) => getComputedStyle(el).color);
    expect(artColor).toBe(await tokenColor(page, 'lupine'));
  });

  test('BR-I2 count face tabular condensed', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    await page.evaluate(async () => {
      await document.fonts.ready;
      const n = document.querySelector('.tile .n') as HTMLElement;
      const fs = getComputedStyle(n).fontSize;
      const tileFam = getComputedStyle(n).fontFamily;
      const first = tileFam.split(',')[0].trim().replace(/^["']|["']$/g, '');
      await document.fonts.load(`600 ${fs} ${first}`, '0123456789');
    });
    const m = await page.evaluate(() => {
      const norm = (s: string) => s.replace(/["']/g, '').replace(/\s+/g, '').toLowerCase();
      const fam = getComputedStyle(document.documentElement).getPropertyValue('--font-count').trim();
      const n = document.querySelector('.tile .n') as HTMLElement;
      const tileFam = getComputedStyle(n).fontFamily;
      const tileFs = getComputedStyle(n).fontSize;
      const first = fam.split(',')[0].trim().replace(/^["']|["']$/g, '');
      const loaded = document.fonts.check(`600 ${tileFs} ${tileFam.split(',')[0].trim().replace(/^["']|["']$/g, '')}`);
      const nEl = document.querySelector('.tile .n') as HTMLElement;
      const csN = getComputedStyle(nEl);
      const host = document.createElement('span');
      host.style.visibility = 'hidden';
      host.style.position = 'absolute';
      host.style.display = 'inline-block';
      host.style.fontFamily = csN.fontFamily;
      host.style.fontSize = csN.fontSize;
      host.style.fontWeight = csN.fontWeight;
      host.style.fontVariantNumeric = csN.fontVariantNumeric;
      const a = document.createElement('span');
      a.textContent = '1111';
      const b = document.createElement('span');
      b.textContent = '8888';
      host.append(a, b);
      document.body.append(host);
      const w1 = a.getBoundingClientRect().width;
      const w8 = b.getBoundingClientRect().width;
      const disp = document.createElement('span');
      disp.textContent = '8888';
      disp.style.fontSize = tileFs;
      disp.style.fontFamily = 'var(--font-display)';
      disp.style.position = 'absolute';
      disp.style.visibility = 'hidden';
      document.body.append(disp);
      const wDisp = disp.getBoundingClientRect().width;
      host.remove();
      disp.remove();
      return { fam, tileFam, normFam: norm(tileFam), normFirst: norm(first), loaded, w1, w8, wDisp };
    });
    expect(m.fam.length).toBeGreaterThan(0);
    const firstFromVar = m.fam.split(',')[0].trim().replace(/^["']|["']$/g, '');
    const firstFromTile = m.tileFam.split(',')[0].trim().replace(/^["']|["']$/g, '');
    expect(firstFromTile).toBe(firstFromVar);
    expect(Math.abs(m.w8 - m.w1)).toBeLessThanOrEqual(0.5);
    expect(m.w8).toBeLessThan(0.85 * m.wDisp);
    expect(m.loaded).toBe(true);
  });

  test('BR-F1 search and finder layout', async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const desktop = info.project.name.startsWith('desktop');
    const visibleSearch = desktop ? page.locator('.search.srch-d') : page.locator('.srow-p .search');
    const hiddenSearch = desktop ? page.locator('.srow-p .search') : page.locator('.search.srch-d');
    const inputSize = await visibleSearch.locator('input[type=search]').evaluate((el) => getComputedStyle(el).fontSize);
    expect(inputSize).toBe('16px');
    await expect(hiddenSearch).toBeHidden();
    const search = await visibleSearch.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { borderTopWidth: cs.borderTopWidth, radius: cs.borderRadius, dpr: devicePixelRatio };
    });
    // Authored 1.5px (DESIGN: search, When pills, chips); Chromium's used value snaps it to 1px at every DPR,
    // WebKit snaps it to whole device pixels. Pin both the used value per engine and the authored rule.
    // WebKit snaps borders to whole device pixels: floor(1.5 × DPR) / DPR (1 at DPR 1, 1.5 at 2, 1.333 at 3).
    const usedBorder = info.project.name.includes('webkit') ? Math.floor(1.5 * search.dpr) / search.dpr : 1;
    expect(parseFloat(search.borderTopWidth)).toBeCloseTo(usedBorder, 2);
    const listCss = readFileSync('src/components/list/list.css', 'utf8');
    expect(listCss).toMatch(/\.search\{[^}]*border:1\.5px solid var\(--line-strong\)/);
    expect(listCss).toMatch(/\.lp \.pill,\.lp \.chip\{[^}]*border:1\.5px solid var\(--line-strong\)/);
    expect(search.radius).toBe('4px');
    if (desktop) {
      const row = await page.evaluate(() => {
        const s = document.querySelector('.search.srch-d')!.getBoundingClientRect();
        const t = [...document.querySelectorAll<HTMLButtonElement>('.lp .pill')].find((el) => /^Today/.test(el.textContent ?? ''))!.getBoundingClientRect();
        const sw = document.querySelector('.switches')!.getBoundingClientRect();
        const find = document.querySelector('section.find') as HTMLElement;
        const cs = getComputedStyle(find);
        return {
          topDiff: Math.abs(s.top - t.top),
          swBelow: sw.top > s.bottom,
          bg: cs.backgroundColor,
          borderBottom: cs.borderBottomWidth,
        };
      });
      expect(row.topDiff).toBeLessThanOrEqual(4);
      expect(row.swBelow).toBe(true);
      expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(row.bg);
      expect(row.borderBottom).toBe('1px');
      const line = await tokenColor(page, 'line');
      const findBorder = await page.locator('section.find').evaluate((el) => getComputedStyle(el).borderBottomColor);
      expect(findBorder).toBe(line);
    }
  });

  test('BR-F2 When pill pressed styles', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('desktop'), 'desktop only');
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const pill = page.locator('.when-in button.pill').filter({ hasText: 'Today' });
    await pill.click();
    await expect(pill).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(250);
    const m = await pill.evaluate((pressed) => {
      const probe = document.createElement('span');
      const on = (n: string) => {
        probe.style.color = `var(--${n})`;
        document.documentElement.appendChild(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      };
      const un = [...document.querySelectorAll<HTMLElement>('.when-in button.pill[aria-pressed="false"]')].find((el) => el.querySelector('.n'));
      const pcs = getComputedStyle(pressed);
      const ncs = getComputedStyle(pressed.querySelector('.n')!);
      const uncs = getComputedStyle(un!.querySelector('.n')!);
      return {
        bg: pcs.backgroundColor,
        river: on('river'),
        nColor: ncs.color,
        onRiver: on('on-river'),
        unN: uncs.color,
        inkMuted: on('ink-muted'),
        radius: pcs.borderRadius,
      };
    });
    expect(m.bg).toBe(m.river);
    expect(m.nColor).toBe(m.onRiver);
    expect(m.unN).toBe(m.inkMuted);
    expect(m.radius).toBe('4px');
  });

  test('BR-F3 Pick-a-date input font size', async ({ page }) => {
    await page.goto('/');
    const fs = await page.locator('.datepick input').evaluate((el) => getComputedStyle(el).fontSize);
    expect(fs).toBe('16px');
  });
});

async function tokenBg(page: Page, name: string) {
  return page.evaluate((n) => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = `var(--${n})`;
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, name);
}

const TONE_TOKENS: Record<string, { bg: string; fg: string }> = {
  'tone-art': { bg: 'tint-art', fg: 'lupine' },
  'tone-music': { bg: 'tint-music', fg: 'river' },
  'tone-21-plus': { bg: 'tint-21', fg: 'alpenglow-ink' },
  'tone-kids': { bg: 'tint-kids', fg: 'aspen-ink' },
  'tone-family': { bg: 'tint-family', fg: 'lake' },
  'tone-outdoors': { bg: 'tint-outdoors', fg: 'pine' },
  'tone-food-drink': { bg: 'tint-food', fg: 'cocoa' },
  'tone-other': { bg: 'surface-raised', fg: 'ink' },
};

test.describe('Brand refresh: days and rows', () => {
  test('BR-D1 day heads and date chips', async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const desk = info.project.name.startsWith('desktop');
    const chipSz = desk ? 48 : 40;
    const chipRad = desk ? 10 : 8;
    const ghFs = desk ? '20px' : '18px';
    const first = page.locator('.day .dchip.day').first();
    const second = page.locator('.day .dchip.day').nth(1);
    await expect(first).toHaveClass(/today/);
    const alpenglow = await tokenBg(page, 'alpenglow');
    const onAlp = await tokenColor(page, 'on-alpenglow');
    const surf = await tokenBg(page, 'surface-raised');
    const river = await tokenColor(page, 'river');
  const ink = await tokenColor(page, 'ink');
    const m0 = await first.evaluate((el) => {
      const cs = getComputedStyle(el);
      const mo = getComputedStyle(el.querySelector('.mo')!);
      const dd = getComputedStyle(el.querySelector('.dd')!);
      const box = el.getBoundingClientRect();
      return { bg: cs.backgroundColor, mo: mo.color, dd: dd.color, w: box.width, h: box.height, rad: cs.borderRadius };
    });
    expect(m0.bg).toBe(alpenglow);
    expect(m0.mo).toBe(onAlp);
    expect(m0.dd).toBe(onAlp);
    expect(Math.round(m0.w)).toBe(chipSz);
    expect(Math.round(m0.h)).toBe(chipSz);
    expect(parseFloat(m0.rad)).toBe(chipRad);
    const m1 = await second.evaluate((el) => {
      const cs = getComputedStyle(el);
      const mo = getComputedStyle(el.querySelector('.mo')!);
      return { bg: cs.backgroundColor, mo: mo.color };
    });
    expect(m1.bg).toBe(surf);
    expect(m1.mo).toBe(river);
    const gh = await page.locator('.day .dayh .gh').first().evaluate((el) => getComputedStyle(el).fontSize);
    expect(gh).toBe(ghFs);
    const rule = await page.locator('.day .dayh').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { w: cs.borderBottomWidth, c: cs.borderBottomColor };
    });
    expect(rule.w).toBe('2px');
    expect(rule.c).toBe(ink);
  });

  test('BR-D2 row glyph tones', async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const desk = info.project.name.startsWith('desktop');
    if (desk) {
      const glyphs = page.locator('.drow .glyph');
      const count = await glyphs.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        const g = glyphs.nth(i);
        if (!(await g.isVisible())) continue;
        const m = await g.evaluate((el) => {
          const cs = getComputedStyle(el);
          const tones = [...el.classList].filter((c) => c.startsWith('tone-'));
          return { tones, bg: cs.backgroundColor, color: cs.color, w: el.getBoundingClientRect().width };
        });
        expect(m.tones).toHaveLength(1);
        const map = TONE_TOKENS[m.tones[0]];
        expect(map).toBeTruthy();
        expect(m.bg).toBe(await tokenBg(page, map.bg));
        expect(m.color).toBe(await tokenColor(page, map.fg));
        expect(Math.round(m.w)).toBe(36);
      }
      await page.locator('.tiles').getByRole('link', { name: /^Music/ }).click();
      await page.waitForTimeout(250);
      const after = await page.locator('.drow .glyph:visible').evaluateAll((els) =>
        els.map((el) => [...el.classList].filter((c) => c.startsWith('tone-'))),
      );
      expect(after.length).toBeGreaterThan(0);
      expect(after.every((t) => t.length === 1 && t[0] === 'tone-music')).toBe(true);
    } else {
      await expect(page.locator('.drow .glyph:visible')).toHaveCount(0);
      await expect(page.locator('.drow .chev').first()).toBeVisible();
    }
  });

  test('BR-D3 sheet date chip display numeral', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/?event=00000000-0000-4000-8000-000000000005');
    await page.waitForLoadState('networkidle');
    const m = await page.locator('.dchip.x2 .dd').evaluate((el) => {
      const cs = getComputedStyle(el);
      const box = (el.parentElement as HTMLElement).getBoundingClientRect();
      return { fs: cs.fontSize, fw: cs.fontWeight, fam: cs.fontFamily, w: box.width, h: box.height };
    });
    expect(m.fs).toBe('44px');
    expect(m.fw).toBe('800');
    expect(m.fam).toMatch(/Bricolage/i);
    expect(Math.round(m.w)).toBe(104);
    expect(Math.round(m.h)).toBe(112);
  });

  test('BR-D4 row spacing and title type', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const gap = await page.evaluate(() => {
      for (const day of document.querySelectorAll('.day')) {
        const rows = [...day.querySelectorAll('.rows > li')].filter((li) => li.querySelector('.drow'));
        if (rows.length < 2) continue;
        const a = rows[0].getBoundingClientRect();
        const b = rows[1].getBoundingClientRect();
        return Math.round(b.top - a.bottom);
      }
      return null;
    });
    expect(gap).toBe(6);
    const title = await page.locator('.drow .i strong').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { fs: cs.fontSize, lh: cs.lineHeight };
    });
    expect(title.fs).toBe('16px');
    expect(title.lh).toBe('20px');
  });
});

const isPhoneProject = (name: string) => name.startsWith('phone');

test.describe('Brand refresh: phone header B', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(!isPhoneProject(info.project.name), 'phone projects only');
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
  });

  test('BR-P1 closed layout', async ({ page }) => {
    const m = await page.evaluate(() => {
      const search = document.querySelector('.srow-p .search')!;
      const when = document.querySelector('button.whenbtn')!;
      const tiles = [...document.querySelectorAll('[aria-label="Lists"] .tile')] as HTMLElement[];
      const row = document.querySelector('[aria-label="Lists"]') as HTMLElement;
      const lbl = document.querySelector('.tiles-lbl')!;
      const all = document.querySelector('[aria-label="Lists"] .tile.on') as HTMLElement;
      const csRow = getComputedStyle(row);
      const mask = csRow.maskImage !== 'none' ? csRow.maskImage : csRow.webkitMaskImage;
      const probe = document.createElement('span');
      probe.style.color = 'var(--river)';
      document.documentElement.appendChild(probe);
      const river = getComputedStyle(probe).color;
      probe.style.color = 'var(--wash)';
      const wash = getComputedStyle(probe).color;
      probe.remove();
      const allCs = getComputedStyle(all);
      const nCs = getComputedStyle(all.querySelector('.n')!);
      return {
        searchTop: search.getBoundingClientRect().top,
        whenTop: when.getBoundingClientRect().top,
        searchH: search.getBoundingClientRect().height,
        whenH: when.getBoundingClientRect().height,
        tileTops: tiles.map((t) => t.getBoundingClientRect().top),
        snap: csRow.scrollSnapType,
        padL: csRow.scrollPaddingLeft,
        padR: csRow.scrollPaddingRight,
        mask,
        rowClass: row.className,
        lblW: lbl.getBoundingClientRect().width,
        allBorder: allCs.borderColor,
        allBg: allCs.backgroundColor,
        allShadow: allCs.boxShadow,
        nColor: nCs.color,
        river,
        wash,
      };
    });
    expect(Math.abs(m.searchTop - m.whenTop)).toBeLessThanOrEqual(2);
    expect(m.searchH).toBeGreaterThanOrEqual(44);
    expect(m.whenH).toBeGreaterThanOrEqual(44);
    expect(new Set(m.tileTops).size).toBe(1);
    expect(m.snap).toContain('x');
    expect(m.padL).toBe('48px');
    expect(m.padR).toBe('64px');
    expect(m.mask).not.toBe('none');
    expect(m.rowClass).not.toMatch(/\b(mid|end)\b/);
    expect(m.lblW).toBeLessThanOrEqual(1);
    await expect(page.getByRole('paragraph').filter({ hasText: 'Pick a list' })).toHaveCount(1);
    expect(m.allBorder).toBe(m.river);
    expect(m.allBg).toBe(m.wash);
    expect(m.allShadow).toContain('inset');
    expect(m.allShadow).toContain('-3px');
    expect(m.nColor).toBe(m.river);
    const row = page.locator('[aria-label="Lists"]');
    await row.evaluate((el) => {
      el.scrollLeft = 100;
    });
    await expect.poll(() => row.evaluate((el) => el.className), { timeout: 1000 }).toMatch(/\bmid\b/);
    await row.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect.poll(() => row.evaluate((el) => el.className), { timeout: 1000 }).toMatch(/\bend\b/);
  });

  test('BR-P2 disclosure', async ({ page }) => {
    const t = page.locator('button.whenbtn');
    await expect(t).toHaveAttribute('aria-expanded', 'false');
    await expect(t).toHaveAttribute('aria-controls', 'find-panel');
    const panelDisplay = await page.locator('#find-panel').evaluate((el) => getComputedStyle(el).display);
    expect(panelDisplay).toBe('none');
    expect(await page.getByRole('button', { name: /^Today/ }).count()).toBe(0);
    await t.focus();
    await page.keyboard.press('Space');
    await expect(t).toHaveAttribute('aria-expanded', 'true');
    expect(await page.locator('#find-panel').evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
    expect(await page.evaluate(() => document.activeElement?.classList.contains('whenbtn'))).toBe(true);
    await page.keyboard.press('Enter');
    await expect(t).toHaveAttribute('aria-expanded', 'false');
    expect(await page.evaluate(() => document.activeElement?.classList.contains('whenbtn'))).toBe(true);
    await t.click();
    await page.keyboard.press('Escape');
    await expect(t).toHaveAttribute('aria-expanded', 'true');
  });

  test('BR-P3 bands', async ({ page }) => {
    await openWhen(page);
    const bands = await page.evaluate(() => {
      const probe = (v: string, prop: 'color' | 'backgroundColor') => {
        const p = document.createElement('span');
        p.style[prop] = `var(--${v})`;
        document.documentElement.appendChild(p);
        const c = getComputedStyle(p)[prop];
        p.remove();
        return c;
      };
      const lists = document.querySelector('.find.open .tiles-sec') as HTMLElement;
      const dates = document.querySelector('.b-dates') as HTMLElement;
      const filters = document.querySelector('.b-filters') as HTMLElement;
      const lblLists = document.querySelector('.find.open .tiles-lbl') as HTMLElement;
      const lblWhen = document.querySelector('.b-dates .band-lbl') as HTMLElement;
      const lblQf = document.querySelector('.b-filters .band-lbl') as HTMLElement;
      const toggle = document.querySelector('button.whenbtn[aria-expanded="true"] .cv') as HTMLElement;
      const readLbl = (el: HTMLElement) => {
        const cs = getComputedStyle(el);
        return {
          text: el.textContent?.trim() ?? '',
          textTransform: cs.textTransform,
          fontSize: cs.fontSize,
          letterSpacing: cs.letterSpacing,
          color: cs.color,
        };
      };
      const vw = document.documentElement.clientWidth;
      const bandEdge = (el: HTMLElement) => ({ left: el.getBoundingClientRect().left, w: el.getBoundingClientRect().width });
      const chipBg = getComputedStyle(document.querySelector('.b-filters .chip')!).backgroundColor;
      const surf = probe('surface', 'backgroundColor');
      const tCs = getComputedStyle(document.querySelector('button.whenbtn[aria-expanded="true"]')!);
      const cv = getComputedStyle(toggle).transform;
      return {
        listsBg: getComputedStyle(lists).backgroundColor,
        datesBg: getComputedStyle(dates).backgroundColor,
        filtersBg: getComputedStyle(filters).backgroundColor,
        bandLists: probe('band-lists', 'backgroundColor'),
        bandDates: probe('band-dates', 'backgroundColor'),
        bandFilters: probe('band-filters', 'backgroundColor'),
        lblLists: readLbl(lblLists),
        lblWhen: readLbl(lblWhen),
        lblQf: readLbl(lblQf),
        river: probe('river', 'color'),
        inkMuted: probe('ink-muted', 'color'),
        pine: probe('pine', 'color'),
        listsEdge: bandEdge(lists),
        datesEdge: bandEdge(dates),
        filtersEdge: bandEdge(filters),
        vw,
        chipBg,
        surf,
        toggleBg: tCs.backgroundColor,
        toggleBorder: tCs.borderColor,
        wash: probe('wash', 'backgroundColor'),
        riverB: probe('river', 'backgroundColor'),
        cv,
      };
    });
    expect(bands.listsBg).toBe(bands.bandLists);
    expect(bands.datesBg).toBe(bands.bandDates);
    expect(bands.filtersBg).toBe(bands.bandFilters);
    expect(bands.lblLists.text.toUpperCase()).toBe('PICK A LIST');
    expect(bands.lblWhen.text).toBe('When');
    expect(bands.lblQf.text).toBe('Quick filters');
    expect(bands.lblLists.textTransform).toBe('uppercase');
    for (const lbl of [bands.lblLists, bands.lblWhen, bands.lblQf]) {
      expect(lbl.fontSize).toBe('12px');
      expect(Math.abs(parseFloat(lbl.letterSpacing) - 0.12 * parseFloat(lbl.fontSize))).toBeLessThanOrEqual(0.05);
    }
    expect(bands.lblLists.color).toBe(bands.river);
    expect(bands.lblWhen.color).toBe(bands.inkMuted);
    expect(bands.lblQf.color).toBe(bands.pine);
    expect(Math.round(bands.listsEdge.left)).toBe(0);
    expect(Math.round(bands.datesEdge.left)).toBe(0);
    expect(Math.round(bands.filtersEdge.left)).toBe(0);
    expect(Math.abs(bands.listsEdge.w - bands.vw)).toBeLessThanOrEqual(1);
    expect(bands.chipBg).toBe(bands.surf);
    expect(bands.toggleBg).toBe(bands.wash);
    expect(bands.toggleBorder).toBe(bands.riverB);
    expect(bands.cv).toMatch(/matrix/);
    const rot = bands.cv.match(/matrix\(([^)]+)\)/);
    expect(rot).toBeTruthy();
    const nums = rot![1].split(',').map((x) => parseFloat(x.trim()));
    expect(nums.map((n) => Math.round(n))).toEqual([-1, 0, 0, -1, 0, 0]);
  });

  test('BR-P4 picked chip into view', async ({ page }) => {
    await page.locator('[aria-label="Lists"]').evaluate((el) => {
      el.scrollLeft = 0;
    });
    await page.evaluate(() => (document.querySelectorAll('[aria-label="Lists"] .tile')[7] as HTMLElement).click());
    await expect.poll(async () => {
      return page.evaluate(() => {
        const row = document.querySelector('[aria-label="Lists"]') as HTMLElement;
        const chip = document.querySelectorAll('[aria-label="Lists"] .tile')[7] as HTMLElement;
        const rr = row.getBoundingClientRect();
        const cr = chip.getBoundingClientRect();
        const end = row.classList.contains('end');
        const okRight = end ? cr.right <= rr.right + 0.5 : cr.right <= rr.right - 56 + 0.5;
        return okRight && window.scrollY === 0;
      });
    }, { timeout: 2000 }).toBe(true);
  });

  test('BR-P5 keyboard and fades', async ({ page, browserName }) => {
    await page.clock.resume(); // frozen clock blocks native scrollIntoView on focus (Playwright)
    const chipClearance = async () => {
      await expect.poll(
        async () =>
          page.evaluate(() => {
            const row = document.querySelector('[aria-label="Lists"]') as HTMLElement;
            const chip = document.activeElement as HTMLElement;
            if (!chip?.classList.contains('tile')) return false;
            const rr = row.getBoundingClientRect();
            const cr = chip.getBoundingClientRect();
            const mid = row.classList.contains('mid') || row.classList.contains('end');
            const end = row.classList.contains('end');
            const leftFade = mid ? 40 : 0;
            const rightFade = end ? 0 : 56;
            return cr.left - 6 >= rr.left + leftFade - 0.5 && cr.right + 6 <= rr.right - rightFade + 0.5 && cr.top - 6 >= rr.top && cr.bottom + 6 <= rr.bottom;
          }),
        { timeout: 2000 },
      ).toBe(true);
    };
    await page.locator('[aria-label="Lists"]').evaluate((el) => {
      el.scrollLeft = 0;
    });
    const search = page.locator('.srow-p .search input');
    await search.focus();
    const key: string = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    if (browserName === 'webkit') {
      test.info().annotations.push({
        type: 'fixme',
        description: 'Playwright WebKit Tab gap: buttons skipped; closed and open walks use Alt+Tab (issue 119)',
      });
    }
    await page.keyboard.press(key);
    await expect(page.locator('button.whenbtn')).toBeFocused();
    const listRow = page.locator('[aria-label="Lists"]');
    for (let i = 0; i < 8; i++) {
      const before = await listRow.evaluate((el) => {
        const row = el as HTMLElement;
        const tiles = [...row.querySelectorAll('.tile')];
        const ae = document.activeElement;
        const idx = tiles.indexOf(ae as Element);
        const next = tiles[idx + 1] as HTMLElement | undefined;
        const off =
          !!next &&
          (() => {
            const rr = row.getBoundingClientRect();
            const cr = next.getBoundingClientRect();
            const end = row.classList.contains('end');
            return end ? cr.right > rr.right + 0.5 : cr.right > rr.right - 56 + 0.5;
          })();
        return { scrollLeft: row.scrollLeft, off };
      });
      await page.keyboard.press(key);
      await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('tile') ?? false), { timeout: 1000 }).toBe(true);
      if (before.off) {
        await expect
          .poll(async () => listRow.evaluate((el) => (el as HTMLElement).scrollLeft), { timeout: 2000 })
          .toBeGreaterThan(before.scrollLeft);
      }
      await page.clock.runFor(50);
      await chipClearance();
    }
    await page.keyboard.press(key);
    const inside = await page.evaluate(() => {
      const find = document.querySelector('section.find')!;
      const el = document.activeElement;
      return el !== null && find.contains(el);
    });
    expect(inside).toBe(false);
    const row = page.locator('[aria-label="Lists"]');
    await row.evaluate((el) => {
      el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    });
    await expect.poll(() => row.evaluate((el) => el.classList.contains('mid')), { timeout: 1000 }).toBe(true);
    await page.locator('[aria-label="Lists"] .tile').nth(3).focus();
    await page.keyboard.press(`Shift+${key}`);
    await chipClearance();
    await openWhen(page);
    await search.focus();
    await page.keyboard.press(key);
    await expect(page.locator('button.whenbtn')).toBeFocused();
    for (let i = 0; i < 8; i++) await page.keyboard.press(key);
    for (const re of [/^Today 1$/, /^Tonight$/, /^Weekend 5$|^This weekend 5$/, /^Next 7 days 9$/]) {
      await page.keyboard.press(key);
      await expect(page.getByRole('button', { name: re })).toBeFocused();
    }
    await page.keyboard.press(key);
    await expect(page.locator('input[type="date"]')).toBeFocused();
    const qf = page.getByRole('group', { name: 'Quick filters' });
    const dateInput = page.locator('input[type="date"]');
    const advancePastDate = async () => {
      for (let n = 0; n < 12; n++) {
        if (!(await dateInput.evaluate((el) => el === document.activeElement))) return;
        await page.keyboard.press(key);
      }
    };
    for (const re of [/^Free/, /^Kids/, /^Truckee/, /^Incline/, /^More areas$/]) {
      if (re.source.startsWith('^Free')) {
        await advancePastDate();
      } else {
        await page.keyboard.press(key);
      }
      await expect(qf.getByRole('button', { name: re })).toBeFocused();
    }
  });

  test.describe('BR-P6 reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });
    test('instant scroll and no transitions', async ({ page }) => {
      const cv = await page.locator('.whenbtn .cv').evaluate((el) => getComputedStyle(el).transitionDuration);
      const tile = await page.locator('[aria-label="Lists"] .tile').first().evaluate((el) => getComputedStyle(el).transitionDuration);
      expect(cv).toBe('0s');
      expect(tile).toBe('0s');
      await page.locator('[aria-label="Lists"]').evaluate((el) => {
        el.scrollLeft = 0;
      });
      const t0 = Date.now();
      await page.evaluate(() => (document.querySelectorAll('[aria-label="Lists"] .tile')[7] as HTMLElement).click());
      await expect.poll(
        async () =>
          page.evaluate(() => {
            const row = document.querySelector('[aria-label="Lists"]') as HTMLElement;
            const chip = document.querySelectorAll('[aria-label="Lists"] .tile')[7] as HTMLElement;
            const rr = row.getBoundingClientRect();
            const cr = chip.getBoundingClientRect();
            return cr.left >= rr.left && cr.right <= rr.right;
          }),
        { timeout: 300 },
      ).toBe(true);
      expect(Date.now() - t0).toBeLessThan(400);
    });
  });

  test('BR-P7 fold', async ({ page }) => {
    await page.goto('/?when=7d');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const find = document.querySelector('section.find') as HTMLElement;
      const day = document.querySelector('.day') as HTMLElement;
      return {
        findH: find.getBoundingClientRect().height,
        findBottom: find.getBoundingClientRect().bottom,
        dayTop: day.getBoundingClientRect().top,
      };
    });
    expect(Math.abs(m.findH - 109)).toBeLessThanOrEqual(2);
    expect(Math.abs(m.dayTop - m.findBottom - 16)).toBeLessThanOrEqual(2);
    test.info().annotations.push({ type: 'first-event-top', description: String(Math.round(m.dayTop)) });
  });

  test('BR-P8 one search state', async ({ page }) => {
    const search = page.locator('.srow-p .search input');
    await search.fill('Sunday');
    await page.waitForTimeout(300);
    const vals = await page.locator('input[type="search"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(vals).toEqual(['Sunday', 'Sunday']);
    await expect(page).toHaveURL(/q=Sunday/);
  });

  test('AC-S5-Q1-01 When hint', async ({ page }) => {
    await page.goto('/?free=1&when=weekend');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    await expect(page.getByRole('button', { name: 'When 2 filters on' })).toBeVisible();
  });
});

test.describe('Brand refresh: phone header B desktop neutral', () => {
  test('BR-P9 desktop neutral', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('desktop'), 'desktop only');
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    await page.evaluate(() => document.querySelector('section.find')!.classList.add('open'));
    const m = await page.evaluate(() => {
      const band = getComputedStyle(document.querySelector('.band')!);
      const panel = getComputedStyle(document.querySelector('.fpanel')!);
      const lbl = getComputedStyle(document.querySelector('.band-lbl')!);
      const ts = getComputedStyle(document.querySelector('.find.open .tiles-sec')!);
      const s = document.querySelector('.search.srch-d')!.getBoundingClientRect();
      const t = [...document.querySelectorAll<HTMLElement>('.lp .pill')].find((el) => /^Today/.test(el.textContent ?? ''))!.getBoundingClientRect();
      const sw = document.querySelector('.switches')!.getBoundingClientRect();
      return {
        band: band.display,
        panel: panel.display,
        lbl: lbl.display,
        tilesBg: ts.backgroundColor,
        topDiff: Math.abs(s.top - t.top),
        swBelow: sw.top > s.bottom,
      };
    });
    expect(m.band).toBe('contents');
    expect(m.panel).toBe('contents');
    expect(m.lbl).toBe('none');
    expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(m.tilesBg);
    expect(m.topDiff).toBeLessThanOrEqual(4);
    expect(m.swBelow).toBe(true);
  });
});

// Spec_Brand_Refresh_Build Amendment H1, Hero height jumps when switching lists (#141): the page head keeps one height across every list, so nothing below it jumps.
test.describe('Amendment H1 fixed hero height', () => {
  test('AC-H1-01..04 hero height and everything below it stay put across every list', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const lists: [string, string][] = [
      ['Art', 'Art around Truckee'],
      ['Music', 'Music around Truckee'],
      ['21+', '21+ around Truckee'],
      ['Kids', "Kids' events around Truckee"],
      ['Family friendly', 'Family friendly around Truckee'],
      ['Outdoors', 'Outdoors around Truckee'],
      ['Food & drink', 'Food & drink around Truckee'],
      ['All', 'Events in Truckee this week'],
    ];
    const read = () =>
      page.evaluate(() => {
        const sec = document.querySelector('.hero-sec')!;
        const cur = sec.querySelector('.hero-cur') ?? sec;
        const stack = sec.querySelector('.hero-stack');
        const shown = [...cur.querySelectorAll<HTMLElement>('h1, p')].filter((e) => getComputedStyle(e).display !== 'none');
        const textBottom = Math.max(...shown.map((e) => e.getBoundingClientRect().bottom));
        return {
          h: sec.getBoundingClientRect().height,
          below: document.querySelector('.tiles-sec')!.getBoundingClientRect().top + window.scrollY,
          // AC-H1-03: nothing is clipped (no clamp, no hidden overflow) and the visible text ends inside the block.
          clipped: shown.some((e) => getComputedStyle(e).overflow !== 'visible' || getComputedStyle(e).webkitLineClamp !== 'none'),
          inside: textBottom <= sec.getBoundingClientRect().bottom + 0.5,
          // The copies overlap in one cell (not stacked in flow): their heights add up to far more than the cell.
          overlap: stack ? [...stack.children].reduce((a, c) => a + c.getBoundingClientRect().height, 0) >= 2 * stack.getBoundingClientRect().height : false,
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
        };
      });
    const first = await read();
    for (const [label, title] of lists) {
      await page.locator('.tiles').getByRole('link', { name: new RegExp(`^${label.replace(/[+&]/g, (c) => `\\${c}`)}`) }).first().click();
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('h1')).toHaveText(title);
      const m = await read();
      expect.soft(m.h, `${label}: hero height`).toBe(first.h);
      expect.soft(m.below, `${label}: tiles top`).toBe(first.below);
      expect.soft(m.clipped, `${label}: clipped text`).toBe(false);
      expect.soft(m.inside, `${label}: text inside the block`).toBe(true);
      expect.soft(m.overlap, `${label}: copies share one cell`).toBe(true);
      expect.soft(m.sw, `${label}: sideways scroll`).toBe(m.iw);
      if (label === 'Music') {
        // AC-H1-04 on a list (the home copy with the proof line is hidden now): 7 hidden copies, nothing focusable or read in them.
        const ghosts = page.locator('.hero-ghost');
        await expect(ghosts).toHaveCount(7);
        expect(await ghosts.evaluateAll((els) => els.every((e) => e.getAttribute('aria-hidden') === 'true' && getComputedStyle(e).visibility === 'hidden'))).toBe(true);
        await expect(page.locator('.hero-ghost a, .hero-ghost button, .hero-ghost [tabindex]')).toHaveCount(0);
        const aria = await page.locator('.hero-sec').ariaSnapshot();
        expect(aria).toContain('Music around Truckee');
        // Exactly the eyebrow, the h1 and the lede: no hidden copy's text and no link reach the accessibility tree.
        expect(aria.split('\n').map((l) => l.replace(/:.*$/, ''))).toEqual(['- paragraph', '- heading "Music around Truckee" [level=1]', '- paragraph']);
        for (const hidden of ['Art around Truckee', 'Outdoors around Truckee', 'this week', 'local calendar', '- link']) expect(aria).not.toContain(hidden);
        const axe = await new AxeBuilder({ page }).include('.hero-sec').analyze();
        expect(axe.violations.map((v) => v.id)).toEqual([]);
      }
    }
  });

  // AC-SEO-S5-06: route pages (no hidden copies) hold the hero with a per-range min-height (--hero-h, SD7). Switching every list in
  // place on /music/ keeps .hero-sec and the top of .lp .cols put, the area page has the same height, and the reserved height is at
  // least the tallest head (every list head, every area head and the home head) measured at this width.
  test('AC-SEO-S5-06 /music/ and /area/truckee/ keep one hero height', async ({ page }) => {
    // Pin newsletter enrollment closed (as look.spec.ts does): the All list's banner then never races the measurement.
    await page.route('**/rest/v1/rpc/public_nl_enroll_open', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: 'false' }));
    await page.clock.install({ time: NOW });
    const settle = async (url: string) => {
      await page.goto(url);
      await page.waitForSelector('.lp[data-hydrated="1"]');
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
    };
    const read = () =>
      page.evaluate(() => {
        const sec = document.querySelector('.hero-sec')!;
        const stack = sec.querySelector<HTMLElement>('.hero-stack')!;
        const h = sec.getBoundingClientRect().height;
        const heroTop = sec.getBoundingClientRect().top + window.scrollY;
        const cols = document.querySelector('.lp .cols')!.getBoundingClientRect().top + window.scrollY;
        // The head's own height: lift the reserved min-height for one measurement.
        stack.style.minHeight = '0px';
        const natural = stack.getBoundingClientRect().height;
        stack.style.minHeight = '';
        // The stack is in flow (A3-10: the class is is-fixed, never Tailwind's `fixed`) and its text ends inside the hero block.
        const inFlow = getComputedStyle(stack).position === 'static' && stack.getBoundingClientRect().bottom <= sec.getBoundingClientRect().bottom + 0.5;
        return { h, heroTop, cols, natural, inFlow, reserved: parseFloat(getComputedStyle(stack).minHeight), fixed: stack.classList.contains('is-fixed') && !stack.classList.contains('fixed'), ghosts: sec.querySelectorAll('.hero-ghost').length };
      });
    const labels = ['Art', 'Music', '21+', 'Kids', 'Family friendly', 'Outdoors', 'Food & drink', 'All'];
    await settle('/music/');
    const first = await read();
    expect(first.fixed).toBe(true);
    expect(first.ghosts).toBe(0);
    expect(first.inFlow, 'hero stack in flow, inside .hero-sec').toBe(true);
    let tallest = first.natural;
    for (const label of labels) {
      await page.locator('.tiles').getByRole('link', { name: new RegExp(`^${label.replace(/[+&]/g, (c) => `\\${c}`)}`) }).first().click();
      await expect(page.locator('h1')).toHaveCount(1);
      await page.waitForTimeout(100);
      const m = await read();
      tallest = Math.max(tallest, m.natural);
      expect.soft(Math.abs(m.h - first.h), `${label}: hero height`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(m.cols - first.cols), `${label}: .cols top`).toBeLessThanOrEqual(1);
      expect.soft(m.inFlow, `${label}: hero stack in flow, inside .hero-sec`).toBe(true);
    }
    // A3-1: the loop ended on All (URL /), where the visible crumb keeps its box hidden; Music → All → Art leaves the hero and the rows put.
    for (const label of ['Music', 'All', 'Art']) {
      await page.locator('.tiles').getByRole('link', { name: new RegExp(`^${label}`) }).first().click();
      await page.waitForTimeout(100);
      const m = await read();
      const heroTop = await page.locator('.hero-sec').evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      expect.soft(Math.abs(m.h - first.h), `crumb pass ${label}: hero height`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(m.cols - first.cols), `crumb pass ${label}: .cols top`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(heroTop - first.heroTop), `crumb pass ${label}: hero top`).toBeLessThanOrEqual(1);
    }
    await settle('/area/truckee/');
    const area = await read();
    expect(area.fixed).toBe(true);
    expect(area.inFlow, 'area hero stack in flow').toBe(true);
    expect(Math.abs(area.h - first.h), 'area hero height = list hero height').toBeLessThanOrEqual(1);
    expect(Math.abs(area.cols - first.cols), 'area .cols top = list .cols top').toBeLessThanOrEqual(1);
    // Every area head (title + intro) in the same cell.
    const areaHeads: [string, string][] = [
      ['Events in Truckee', 'Downtown Truckee, the river corridor and the neighborhoods around them.'],
      ['Events in Donner Lake', 'Donner Lake and Donner Summit.'],
      ['Events in Tahoe City & West Shore', 'Tahoe City and the West Shore down to Homewood.'],
      ['Events in Olympic Valley & Northstar', 'Palisades Tahoe, Olympic Valley and Northstar.'],
      ['Events in Kings Beach & North Shore', 'Kings Beach, Tahoe Vista and Carnelian Bay.'],
      ['Events in Incline & Crystal Bay', 'Incline Village and Crystal Bay on the Nevada side of the North Shore.'],
      ['Events in Reno & Carson', 'Reno and Carson City, worth the drive.'],
    ];
    const areaMax = await page.evaluate((heads) => {
      const stack = document.querySelector<HTMLElement>('.hero-sec .hero-stack')!;
      const h1 = stack.querySelector('h1')!;
      const lede = stack.querySelector('p.lede')!;
      const keep = [h1.textContent, lede.textContent];
      stack.style.minHeight = '0px';
      let max = 0;
      for (const [t, l] of heads) {
        h1.textContent = t;
        lede.textContent = l;
        max = Math.max(max, stack.getBoundingClientRect().height);
      }
      [h1.textContent, lede.textContent] = keep;
      stack.style.minHeight = '';
      return max;
    }, areaHeads);
    tallest = Math.max(tallest, areaMax);
    expect(first.reserved, 'reserved hero height >= tallest head').toBeGreaterThanOrEqual(tallest - 0.5);
  });
});
