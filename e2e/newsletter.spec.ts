// AC-N1-42…46 Playwright checks for newsletter pages (fixture build). The fixture build points the Supabase URL at
// serve-out's local stub (http://127.0.0.1:4173/__sb), so every Supabase call is real code and page.route mocks it.
import { expect, test, type Page } from '@playwright/test';
import { FRAGMENT_BOOT } from '../src/lib/newsletter/fragmentBoot';

const BASE = 'http://127.0.0.1:4173';
const NOW = new Date('2026-10-15T15:00:00Z'); // the visual fixture's week, so the home list (and its banner) has rows
const ENROLL = '**/rest/v1/rpc/public_nl_enroll_open';
const MANAGE = /\/functions\/v1\/newsletter-manage(\?|$)/;

/** Opens the sheet the way a visitor at this width can: the phone menu below 760 px, the header link above. */
async function openSubscribeSheet(page: Page) {
  const width = page.viewportSize()?.width ?? 1280;
  if (width < 760) {
    await page.locator('summary[aria-label="Menu"]').click();
    await page.locator('details.menu nav[aria-label="Site menu"]').getByRole('button', { name: 'Get our picks', exact: true }).click();
  } else {
    await page.locator('header .nav-links').getByRole('button', { name: 'Get our picks', exact: true }).click();
  }
}

async function mockEnroll(page: Page, mode: 'true' | 'false' | 'error') {
  await page.route(ENROLL, (route) =>
    mode === 'error'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"down"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: mode }),
  );
}

async function stubTurnstile(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { turnstile?: unknown }).turnstile = {
      render: (_: unknown, o: { callback?: (t: string) => void }) => {
        o.callback?.('tok');
        return 'w';
      },
      remove: () => {},
    };
  });
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);

for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`newsletter sheet route ${viewport.width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      if (theme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
      await mockEnroll(page, 'true');
      await page.goto(`${BASE}/`);
      await openSubscribeSheet(page);
      const dialog = page.getByRole('dialog', { name: 'Get our picks by email' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Free · email only')).toBeVisible();
      await expect(dialog.getByText('picked by a local')).toBeVisible();
      await expect(dialog.locator('details input[type=checkbox]')).toHaveCount(2);
      // Amendment N1d-2 #7: "More options" is a plain river link, not the menu pill.
      const summary = dialog.locator('details > summary');
      const s = await summary.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { border: cs.borderTopWidth, bg: cs.backgroundColor, h: el.getBoundingClientRect().height };
      });
      expect(s.border).toBe('0px');
      expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(s.bg);
      expect(s.h).toBeGreaterThanOrEqual(44);
      if (viewport.width === 390) expect(await noOverflow(page)).toBe(true);
    });
  }
}

// Amendment N1d-2 #4: the sheet is the same modal sheet on pages that do not load the list stylesheet.
for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }]) {
  test(`newsletter sheet on /about/ ${viewport.width}px is a fixed modal sheet with a scrim`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockEnroll(page, 'true');
    await page.goto(`${BASE}/about/`);
    await openSubscribeSheet(page);
    const dialog = page.getByRole('dialog', { name: 'Get our picks by email' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveClass(/\bin\b/);
    // The sheet slides in over the motion tokens: measure until it rests against the viewport's bottom-right corner.
    // One evaluate per attempt, so the corner check and the asserted numbers come from the same frame (WebKit after a
    // viewport resize could pass a separate poll and then read a different innerHeight; issue 138).
    const measure = () =>
      page.evaluate(() => {
        const sheet = document.querySelector('.sheet') as HTMLElement;
        const scrim = document.querySelector('.scrim') as HTMLElement;
        const r = sheet.getBoundingClientRect();
        return {
          pos: getComputedStyle(sheet).position,
          z: getComputedStyle(sheet).zIndex,
          scrim: scrim ? getComputedStyle(scrim).position : null,
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          w: Math.round(r.width),
          vw: window.innerWidth,
          vh: window.innerHeight,
        };
      });
    let m = await measure();
    for (let i = 0; i < 30 && (m.right !== m.vw || m.bottom !== m.vh); i++) {
      await page.waitForTimeout(100);
      m = await measure();
    }
    expect(m.pos).toBe('fixed');
    expect(m.z).toBe('50');
    expect(m.scrim).toBe('fixed');
    expect(m.right).toBe(m.vw);
    expect(m.bottom).toBe(m.vh);
    if (viewport.width >= 760) expect(m.w).toBe(520);
    else expect(await noOverflow(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
}

for (const status of [202, 403, 413, 500, 'network'] as const) {
  test(`AC-N1-43 Check your email after subscribe status ${status}`, async ({ page }) => {
    await mockEnroll(page, 'true');
    const posts: string[] = [];
    await page.route('**/functions/v1/newsletter-subscribe', (route) => {
      posts.push(route.request().postData() ?? '');
      if (status === 'network') return route.abort('failed');
      if (status === 202) return route.fulfill({ status: 202, contentType: 'application/json', body: '{"ok":true}' });
      return route.fulfill({ status, body: status === 413 ? '' : 'err' });
    });
    await stubTurnstile(page);
    await page.goto(`${BASE}/`);
    await openSubscribeSheet(page);
    await page.getByLabel('Your email').fill('you@example.test');
    await page.getByRole('button', { name: 'Subscribe' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 15000 });
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0])).toMatchObject({ email: 'you@example.test', source: 'sheet', prefs: { weekly: true, monthly: true } });
    if ((page.viewportSize()?.width ?? 1280) < 760) expect(await noOverflow(page)).toBe(true);
  });
}

// AC-N1-46: every entry point is hidden when the enroll RPC answers false or errors.
for (const mode of ['false', 'error'] as const) {
  test(`AC-N1-46 no subscribe entry points when enroll is ${mode}`, async ({ page }) => {
    await page.clock.install({ time: NOW });
    await mockEnroll(page, mode);
    const asked = page.waitForRequest((r) => r.url().includes('/rest/v1/rpc/public_nl_enroll_open'));
    await page.goto(`${BASE}/`);
    await asked;
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('button', { name: /^(Get our picks|Get our picks by email|Subscribe)$/ })).toHaveCount(0);
    await expect(page.locator('.nl-banner, .nl-entry')).toHaveCount(0);
  });
}

test('AC-N1-46 control: entry points show when enroll is true', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await expect(page.locator('.nl-banner')).toHaveCount(1);
  await expect(page.locator('footer .nl-entry')).toHaveCount(1);
});

// Amendment N1d-2 #5: a 44 x 44 hit area holding the 46 x 28 track, the knob centered vertically and moving on toggle.
test('Manage switches look like switches', async ({ page }) => {
  await page.route(MANAGE, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, purpose: 'prefs', masked: 'y•••@example.test', status: 'active', prefs: { weekly: true, monthly: false }, paused_until: null }),
    }),
  );
  await page.goto(`${BASE}/newsletter/manage/#t=abc`);
  const sws = page.getByRole('switch');
  await expect(sws).toHaveCount(2);
  for (const i of [0, 1]) {
    const g = await sws.nth(i).evaluate((b) => {
      const tr = b.querySelector('.tr') as HTMLElement;
      const bb = b.getBoundingClientRect();
      const tb = tr.getBoundingClientRect();
      const knob = getComputedStyle(tr, '::after');
      return { bw: bb.width, bh: bb.height, bbg: getComputedStyle(b).backgroundColor, tw: tb.width, th: tb.height, kt: knob.top, kh: knob.height, tf: knob.transform };
    });
    expect(g.bw).toBeGreaterThanOrEqual(44);
    expect(g.bh).toBeGreaterThanOrEqual(44);
    expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(g.bbg);
    expect([g.tw, g.th]).toEqual([46, 28]);
    expect([g.kt, g.kh]).toEqual(['3px', '22px']);
    expect(g.tf === 'none').toBe(i === 1); // weekly on (moved), monthly off (rest)
  }
  await sws.nth(1).click();
  await expect(sws.nth(1)).toHaveAttribute('aria-checked', 'true');
  if ((page.viewportSize()?.width ?? 1280) < 760) expect(await noOverflow(page)).toBe(true);
});

test('Confirm reads intent.prefs from the stored challenge shape', async ({ page }) => {
  await page.route(MANAGE, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs: { weekly: false, monthly: true } } }),
    }),
  );
  await page.goto(`${BASE}/newsletter/confirm/#c=abc`);
  await expect(page.getByText('Monthly picks', { exact: true })).toBeVisible();
});

test('Unsubscribed: an already-unsubscribed unsub token offers the fresh link, never Undo', async ({ page }) => {
  const posts: string[] = [];
  await page.route(MANAGE, (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postData() ?? '');
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, purpose: 'unsub', masked: 'y•••@example.test', status: 'unsubscribed' }) });
  });
  await page.goto(`${BASE}/newsletter/unsubscribed/#t=unsubtok`);
  await expect(page.getByRole('heading', { name: "You're unsubscribed" })).toBeVisible();
  await expect(page.getByRole('button', { name: /Undo/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Email me a link to change what I get' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  expect(posts.map((p) => JSON.parse(p).op)).toEqual(['fresh_link']);
});

test('Unsubscribed: no credential shows the explanation and no action buttons', async ({ page }) => {
  let calls = 0;
  await page.route(MANAGE, (route) => {
    calls += 1;
    return route.fulfill({ status: 403, body: '{"ok":false,"code":"forbidden"}' });
  });
  await page.goto(`${BASE}/newsletter/unsubscribed/`);
  await expect(page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible();
  await expect(page.locator('main button')).toHaveCount(0);
  expect(calls).toBe(0);
});

test('AC-N1-42 fragment clears hash and stores sessionStorage', async ({ page }) => {
  await page.goto(`${BASE}/newsletter/manage/#t=abc`);
  expect(await page.evaluate(() => location.hash)).toBe('');
  expect(await page.evaluate(() => sessionStorage.getItem('nl:cred'))).toBe('t=abc');
});

test('AC-N1-42 exported boot script text', async ({ page }) => {
  await page.goto(`${BASE}/newsletter/confirm/`);
  const first = await page.evaluate(() => document.querySelector('#nl-fragment-boot')?.textContent?.trim() ?? '');
  expect(first).toBe(FRAGMENT_BOOT);
});

test('AC-N1-42 newsletter response headers', async ({ request }) => {
  const res = await request.get(`${BASE}/newsletter/manage/`);
  expect(res.headers()['cache-control']).toBe('no-store');
  expect(res.headers()['referrer-policy']).toBe('no-referrer');
  expect(res.headers()['x-robots-tag']).toBe('noindex');
});
