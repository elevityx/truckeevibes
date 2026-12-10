// AC-N1-42…46 Playwright checks for newsletter pages (fixture build). The fixture build points the Supabase URL at
// serve-out's local stub (http://127.0.0.1:4173/__sb), so every Supabase call is real code and page.route mocks it.
import { expect, test, type Page } from '@playwright/test';
import { FRAGMENT_BOOT } from '../src/lib/newsletter/fragmentBoot';

const BASE = 'http://127.0.0.1:4173';
const NOW = new Date('2026-10-15T15:00:00Z'); // the visual fixture's week, so the home list (and its banner) has rows
const ENROLL = '**/rest/v1/rpc/public_nl_enroll_open';
const MANAGE = /\/functions\/v1\/newsletter-manage(\?|$)/;

/** Opens the signup fold (AC-UB-01): phone menu below 760 px, header pill above. */
async function openSubscribeFold(page: Page) {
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
    test(`AC-UB-01 newsletter fold on / ${viewport.width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      if (theme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
      await mockEnroll(page, 'true');
      await page.goto(`${BASE}/`);
      await openSubscribeFold(page);
      const slot = page.locator('[data-nl-fold-slot] .nl-fold');
      await expect(slot).toBeVisible();
      await expect(slot.getByRole('heading', { name: 'Get our picks' })).toBeVisible();
      await expect(slot.getByText('A recent week, around here.')).toBeVisible();
      await expect(slot.getByRole('radiogroup', { name: 'How often?' }).getByRole('radio')).toHaveCount(3);
      await expect(slot.getByRole('radio', { name: /Both/ })).toBeChecked();
      await expect(slot.getByText('Our pick', { exact: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(slot).toHaveCount(0);
      if (viewport.width === 390) expect(await noOverflow(page)).toBe(true);
    });
  }
}

for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }] as const) {
  test(`AC-UB-01 fold portals to main first child on /about/ ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockEnroll(page, 'true');
    await page.goto(`${BASE}/about/`);
    await openSubscribeFold(page);
    const fold = page.locator('.nl-fold');
    await expect(fold).toBeVisible();
    const placement = await page.evaluate(() => {
      const main = document.querySelector('main');
      const root = main?.firstElementChild;
      const foldEl = document.querySelector('.nl-fold');
      return {
        rootIsFoldHost: root?.hasAttribute('data-nl-fold-root') === true,
        rootContainsFold: Boolean(root && foldEl && root.contains(foldEl)),
      };
    });
    expect(placement.rootIsFoldHost).toBe(true);
    expect(placement.rootContainsFold).toBe(true);
    if (viewport.width === 390) expect(await noOverflow(page)).toBe(true);
    await fold.getByRole('button', { name: 'Close' }).click();
    await expect(fold).toHaveCount(0);
  });
}

for (const status of [202, 403, 413, 500, 'network'] as const) {
  test(`AC-UB-03/04 Check your email after subscribe status ${status}`, async ({ page }) => {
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
    await openSubscribeFold(page);
    await page.getByLabel('Your email').fill('you@example.test');
    await page.getByRole('button', { name: /Send my confirmation link/ }).click();
    if (status === 'network') {
      await expect(page.getByText("We couldn't reach our server")).toBeVisible({ timeout: 15000 });
      expect(posts).toHaveLength(1);
    } else {
      await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 15000 });
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0])).toMatchObject({ email: 'you@example.test', source: 'sheet', prefs: { weekly: true, monthly: true } });
    }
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

// AC-UB3-02: rehearsal preview link with enroll closed.
test('AC-UB3-02 ?nl=preview opens fold with preview note when enroll is false', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'false');
  await stubTurnstile(page);
  await page.goto(`${BASE}/?nl=preview`);
  const slot = page.locator('[data-nl-fold-slot] .nl-fold');
  await expect(slot).toBeVisible();
  await expect(slot.getByText("Preview: sign-up isn't open yet. Only test addresses get an email.")).toBeVisible();
  await expect(page.locator('.nl-banner')).toHaveCount(0);
});

test('AC-UB3-02 home without preview hides entries when enroll is false', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'false');
  await page.goto(`${BASE}/`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.nl-banner, footer .nl-entry, header .nl-entry')).toHaveCount(0);
  await expect(page.locator('[data-nl-fold-slot] .nl-fold')).toHaveCount(0);
});

test('AC-UB-06 Manage frequency radiogroup', async ({ page }) => {
  await page.route(MANAGE, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, purpose: 'prefs', masked: 'y•••@example.test', status: 'active', prefs: { weekly: true, monthly: false }, paused_until: null }),
    }),
  );
  await page.goto(`${BASE}/newsletter/manage/#t=abc`);
  const rg = page.getByRole('radiogroup', { name: 'How often?' });
  await expect(rg.getByRole('radio')).toHaveCount(3);
  await expect(rg.getByRole('radio', { name: /Weekly/ })).toBeChecked();
  await rg.getByRole('radio', { name: /Monthly/ }).click();
  await expect(rg.getByRole('radio', { name: /Monthly/ })).toBeChecked();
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

test('AC-UB2-07 fold open hides Filters on phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await page.waitForSelector('.lp[data-hydrated="1"]');
  const fab = page.getByRole('button', { name: /^Filters/ });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(fab).toBeVisible();
  await openSubscribeFold(page);
  await expect(fab).not.toBeVisible();
  await page.locator('[data-nl-fold-slot] .nl-fold-close').click();
  // Close returns focus to the trigger near the top, where the finder is in view and the FAB is not shown by design;
  // scroll back to the same state as before opening.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(fab).toBeVisible();
});

test('AC-UB2-07 Both frequency pill has check/label separation', async ({ page }) => {
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await openSubscribeFold(page);
  const pill = page.locator('.nl-freq input:checked + .nl-freq-pill');
  await expect(pill).toBeVisible();
  const gap = await pill.evaluate((el) => parseFloat(getComputedStyle(el).gap || '0'));
  const text = await pill.innerText();
  expect(gap > 0 || /\s/.test(text)).toBe(true);
});
