// Visual check protocol (VC): each web PR appends its routes and states here.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

const NOW = new Date('2026-10-15T15:00:00Z'); // Thu Oct 15, 8:00 am PDT

/** Routes covered so far. `admin` keeps its own look, so its focus ring is its own --focus token. */
const VARIANT = { empty: 'http://127.0.0.1:4174', error: 'http://127.0.0.1:4175' }; // R1b state builds (e2e/global-setup.mjs)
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
]);

const ROUTES: { path: string; name: string; admin?: boolean; hydrate?: boolean }[] = [
  { path: '/', name: 'home', hydrate: true },
  { path: '/?free=1&when=date:2026-10-17', name: 'home-noresults' },
  { path: '/?event=00000000-0000-4000-8000-000000000005', name: 'home-sheet' },
  { path: '/?q=nothing-matches-this', name: 'home-nosearch' },
  { path: `${VARIANT.empty}/`, name: 'home-empty' },
  { path: `${VARIANT.error}/`, name: 'home-error' },
  { path: '/about/', name: 'about' },
  { path: '/sources/', name: 'sources' },
  { path: '/bot/', name: 'bot' },
  { path: '/privacy/', name: 'privacy' },
  // The main fixture build has a (stub) database since Amendment N1d-2; the no-database admin screen lives on a variant build.
  { path: `${VARIANT.empty}/admin/`, name: 'admin', admin: true },
];

async function watch(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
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
    const problems = await watch(page);
    await page.goto(r.path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('h1, .adm').first()).toBeVisible();
    if (r.name.startsWith('home')) await page.waitForTimeout(250); // let the clock tick and the URL filters apply after hydration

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

    // (d) no CSP violations, no console errors
    expect(await page.evaluate(() => (window as unknown as { __csp: number }).__csp)).toBe(0);
    expect(problems).toEqual([]);

    // (f) hydration: a When pill responds (list pages)
    if (r.hydrate) {
      const pill = page.getByRole('button', { name: /^Today/ });
      await expect(pill).toHaveAttribute('aria-pressed', 'false');
      await pill.click();
      await expect(pill).toHaveAttribute('aria-pressed', 'true');
      await pill.click();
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
      const links = [...foot.querySelectorAll<HTMLElement>('nav a')];
      const pad = links.map((a) => [getComputedStyle(a).paddingLeft, getComputedStyle(a).paddingRight]);
      return {
        lockLeft: lock.getBoundingClientRect().left,
        firstLeft: links[0].getBoundingClientRect().left,
        lastRight: links.at(-1)!.getBoundingClientRect().right,
        footRight: foot.getBoundingClientRect().right,
        pad, n: links.length,
      };
    });
    expect(m.n).toBe(5);
    for (const [l, r] of m.pad) expect([l, r]).toEqual(['0px', '0px']);
    if (info.project.name.startsWith('phone')) expect(Math.abs(m.firstLeft - m.lockLeft)).toBeLessThanOrEqual(1);
    else expect(Math.abs(m.lastRight - m.footRight)).toBeLessThanOrEqual(1);
  });
});

test.describe('R1b home layout', () => {
  test('tiles: 8 in order, 4 columns from 760 px and 2 below; Kids shows a count (AC-K-41)', async ({ page }, info) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    const tiles = page.locator('[aria-label="Lists"] .tile');
    await expect(tiles).toHaveCount(8);
    await expect(tiles.nth(4)).not.toContainText('Soon');
    await expect(tiles.nth(4)).toContainText(/\d/);
    const lefts = await tiles.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(lefts).size).toBe(info.project.name.startsWith('phone') ? 2 : 4);
  });
  test('a tile toggles the in-page list and back (no navigation)', async ({ page }) => {
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await page.getByRole('button', { name: /^Music/ }).click();
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('button', { name: /^Music/ }).click();
    await expect(page.locator('h1')).toHaveText('Around Truckee this week');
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
    await page.locator('button.drow').first().click();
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
    const inputSize = await page.locator('input[type=search]').evaluate((el) => getComputedStyle(el).fontSize);
    expect(inputSize).toBe('16px');
    const search = await page.locator('.search').evaluate((el) => {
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
    if (info.project.name.startsWith('desktop')) {
      const row = await page.evaluate(() => {
        const s = document.querySelector('.search')!.getBoundingClientRect();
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
      await page.getByRole('button', { name: /^Music/ }).click();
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
