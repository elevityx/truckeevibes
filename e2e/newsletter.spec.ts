// AC-N1-42…46 Playwright checks for newsletter pages (fixture build). The fixture build points the Supabase URL at
// serve-out's local stub (http://127.0.0.1:4173/__sb), so every Supabase call is real code and page.route mocks it.
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { FRAGMENT_BOOT } from '../src/lib/newsletter/fragmentBoot';

const BASE = 'http://127.0.0.1:4173';
const NOW = new Date('2026-10-15T15:00:00Z'); // the visual fixture's week, so the home list (and its banner) has rows
const ENROLL = '**/rest/v1/rpc/public_nl_enroll_open';
const MANAGE = /\/functions\/v1\/newsletter-manage(\?|$)/;

/** The footer opens the shared signup popup independently of the calendar rows. */
async function openSignupPopup(page: Page) {
  await page.locator('footer').getByRole('button', { name: 'Get our picks by email', exact: true }).click();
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

/** Challenge UI with a focusable iframe (keyboard reachability for interaction-only Turnstile). */
async function stubTurnstileChallengeIframe(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { turnstile?: unknown }).turnstile = {
      render: (container: HTMLElement) => {
        const iframe = document.createElement('iframe');
        iframe.title = 'Cloudflare challenge';
        iframe.setAttribute('tabindex', '0');
        iframe.setAttribute('data-turnstile-challenge-iframe', '');
        container.appendChild(iframe);
        return 'w';
      },
      remove: () => {},
    };
  });
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);

const forbiddenInPopup = ['A taste of the email', 'Weekly:', 'Monthly:', "We'll email once", 'Three of'];

for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`AC-UB4-04 signup popup on / ${viewport.width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      if (theme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
      await mockEnroll(page, 'true');
      await page.goto(`${BASE}/`);
      await openSignupPopup(page);
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(page.locator('[data-nl-fold-slot]')).toHaveCount(0);
      await expect(dialog.getByRole('heading', { name: 'Get our picks' })).toBeVisible();
      await expect(dialog.getByText('Our local picks by email. Free, no account.')).toBeVisible();
      for (const text of forbiddenInPopup) {
        await expect(dialog.getByText(text, { exact: false })).toHaveCount(0);
      }
      await expect(dialog.getByRole('radiogroup', { name: 'How often?' }).getByRole('radio')).toHaveCount(3);
      await expect(dialog.getByRole('radio', { name: /Weekly$/ })).toBeChecked();
      await expect(dialog.getByText('Our pick', { exact: true })).toHaveCount(0);
      if (viewport.width >= 760) {
        const box = await dialog.boundingBox();
        const vw = page.viewportSize()?.width ?? 1280;
        expect(box).toBeTruthy();
        const centerX = box!.x + box!.width / 2;
        expect(Math.abs(centerX - vw / 2)).toBeLessThan(80);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      if (viewport.width === 390) expect(await noOverflow(page)).toBe(true);
    });
  }
}

test('Calendar invitation opens the signup popup', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  const banner = page.locator('.nl-banner');
  const mobile = (page.viewportSize()?.width ?? 1280) < 760;
  const trigger = banner.getByRole('button', { name: 'Get our picks', exact: true });
  await expect(trigger).toBeVisible();
  await expect(banner.getByRole('heading', { name: 'Free local picks by email' })).toBeVisible();
  await expect(banner.getByText('Weekly or monthly. No account.', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const cardBox = (await banner.boundingBox())!;
  const buttonBox = (await trigger.boundingBox())!;
  const headingBox = (await banner.getByRole('heading').boundingBox())!;
  if (mobile) {
    expect(buttonBox.width).toBeCloseTo(cardBox.width - 34, 0);
    expect(buttonBox.y).toBeGreaterThan(headingBox.y + headingBox.height);
  } else {
    expect(buttonBox.x).toBeGreaterThanOrEqual(headingBox.x + headingBox.width);
    expect(buttonBox.y).toBeLessThan(headingBox.y + headingBox.height);
  }
  await trigger.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('Calendar invitation follows the third event across dates and Later and updates with filters', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  const rows = page.locator('.days .drow');
  const invite = page.locator('.days .nl-banner');
  const sequence = page.locator('.days :is(.drow, .nl-banner)');
  const search = page.getByRole('searchbox', { name: 'Search events' });
  await expect(invite).toHaveCount(1);
  await expect(sequence.nth(3)).toHaveClass('nl-banner'); // the first three events span two dates
  const audit = await new AxeBuilder({ page }).include('.days').withRules(['aria-required-children', 'list']).analyze();
  expect(audit.violations.map((violation) => violation.id)).toEqual([]);

  await search.fill('Example Sunday Market');
  await expect(rows).toHaveCount(4);
  await expect(invite).toHaveCount(1);
  await expect(page.locator('.later .nl-banner')).toHaveCount(1);
  await expect(sequence.nth(3)).toHaveClass('nl-banner');

  await search.fill('Example Event 30');
  await expect(rows).toHaveCount(1);
  await expect(invite).toHaveCount(1);
  await expect(sequence.nth(1)).toHaveClass('nl-banner');

  await search.fill('no matching fixture events');
  await expect(rows).toHaveCount(0);
  await expect(invite).toHaveCount(0);

  await search.fill('');
  await page.getByRole('button', { name: /Show the rest/ }).click();
  await expect(rows).toHaveCount(35);
  await expect(invite).toHaveCount(1);
  await expect(sequence.nth(3)).toHaveClass('nl-banner');
});

test('Newsletter header link supports keyboard navigation and browser history', async ({ page }) => {
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  const link = page.getByRole('link', { name: 'Newsletter', exact: true });
  await expect(link).toHaveAttribute('href', '/newsletter/');
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${BASE}/newsletter/`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Get our picks' })).toBeVisible();
  await expect(main.getByRole('radio', { name: /Weekly$/ })).toBeChecked();
  await expect(link).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(`${BASE}/`);
  await expect(link).toBeVisible();
  await page.goForward();
  await expect(main.getByRole('heading', { name: 'Get our picks' })).toBeVisible();
});

test('Direct newsletter preview shows the form with no popup when enrollment is closed', async ({ page }) => {
  await mockEnroll(page, 'false');
  await page.goto(`${BASE}/newsletter/?nl=preview`);
  const main = page.getByRole('main');
  await expect(main.getByLabel('Your email')).toBeVisible();
  await expect(main.getByText("Preview: sign-up isn't open yet. Only test addresses get an email.")).toBeVisible();
  await expect(page.getByRole('link', { name: 'Newsletter', exact: true })).toHaveAttribute('href', '/newsletter/?nl=preview');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto(`${BASE}/newsletter/`);
  await expect(main.getByText('Newsletter sign-up is currently closed.')).toBeVisible();
  await expect(main.getByLabel('Your email')).toHaveCount(0);
});

for (const width of [320, 390, 1440]) {
  test(`Newsletter header link fits alongside the site controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockEnroll(page, 'true');
    await page.goto(`${BASE}/`);
    const header = page.locator('header.nav');
    const link = header.getByRole('link', { name: 'Newsletter', exact: true });
    await expect(link).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const linkBox = (await link.boundingBox())!;
    const lock = (await header.locator('.lock').boundingBox())!;
    expect(linkBox.x).toBeGreaterThanOrEqual(lock.x + lock.width);
    expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(width);
    expect(linkBox.height).toBeGreaterThanOrEqual(44);
    if (width < 760) {
      const menu = (await header.locator('summary[aria-label="Menu"]').boundingBox())!;
      expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(menu.x);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
    }
    expect(await noOverflow(page)).toBe(true);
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
    await openSignupPopup(page);
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Your email').fill('you@example.test');
    await dialog.getByRole('button', { name: /Send my confirmation link/ }).click();
    if (status === 'network') {
      await expect(dialog.getByText("We couldn't reach our server")).toBeVisible({ timeout: 15000 });
      expect(posts).toHaveLength(1);
    } else {
      await expect(dialog.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 15000 });
      expect(posts).toHaveLength(1);
      expect(JSON.parse(posts[0])).toMatchObject({ email: 'you@example.test', source: 'footer', prefs: { weekly: true, monthly: false } });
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
    await expect(page.locator('.nl-banner, .nl-entry, .nav-newsletter')).toHaveCount(0);
  });
}

test('AC-N1-46 control: entry points show when enroll is true', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await expect(page.locator('.nl-banner')).toHaveCount(1);
  await expect(page.locator('footer .nl-entry')).toHaveCount(1);
  await expect(page.locator('header .nav-newsletter')).toHaveCount(1);
});

// AC-UB3-02: rehearsal preview link with enroll closed.
test('AC-UB3-02 ?nl=preview opens popup with preview note when enroll is false', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'false');
  await stubTurnstile(page);
  await page.goto(`${BASE}/?nl=preview`);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Preview: sign-up isn't open yet. Only test addresses get an email.")).toBeVisible();
});

test('AC-UB3-02 home without preview hides entries when enroll is false', async ({ page }) => {
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'false');
  await page.goto(`${BASE}/`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.nl-banner, footer .nl-entry, header .nav-newsletter')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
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

test('AC-UB5-04 one-step confirm lands on manage with welcome status', async ({ page }) => {
  const posts: { op: string }[] = [];
  await page.route(MANAGE, (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const auth = req.headers().authorization ?? '';
      if (auth.includes('Nl t=')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            purpose: 'prefs',
            masked: 'a•••@example.test',
            status: 'active',
            prefs: { weekly: true, monthly: true },
            paused_until: null,
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          masked: 'a•••@example.test',
          intent: { kind: 'subscribe', prefs: { weekly: true, monthly: true } },
        }),
      });
    }
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() ?? '{}') as { op: string };
      posts.push(body);
      if (body.op === 'confirm') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, prefs_token: 'prefs-tok' }),
        });
      }
    }
    return route.fulfill({ status: 400, body: '{}' });
  });
  await page.route('**/rest/v1/rpc/public_nl_next_sends', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ weekly: null, monthly: null }) }),
  );
  await page.goto(`${BASE}/newsletter/confirm/#c=fake`);
  await expect(page).toHaveURL(/\/newsletter\/manage\/?$/);
  await expect(page.getByRole('status').filter({ hasText: /^You're in\./ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Change what I get' })).toBeVisible();
  expect(posts.filter((p) => p.op === 'confirm')).toHaveLength(1);
});

test('AC-UB6-03 used confirm link lands on manage with already in status', async ({ page }) => {
  await page.route(MANAGE, (route) => {
    const req = route.request();
    const auth = req.headers().authorization ?? '';
    if (req.method() === 'GET' && auth.includes('Nl c=')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'used' }),
      });
    }
    if (req.method() === 'GET' && auth.includes('Nl t=')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          purpose: 'prefs',
          masked: 'a•••@example.test',
          status: 'active',
          prefs: { weekly: true, monthly: true },
          paused_until: null,
        }),
      });
    }
    if (req.method() === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, prefs_token: 'prefs-tok', already: true }),
      });
    }
    return route.fulfill({ status: 400, body: '{}' });
  });
  await page.goto(`${BASE}/newsletter/confirm/#c=used`);
  await expect(page).toHaveURL(/\/newsletter\/manage\/?$/);
  await expect(page.getByRole('status').filter({ hasText: /^You're already in\.$/ })).toBeVisible();
});

test('AC-UB6-03 expired peek shows resend link view', async ({ page }) => {
  await page.route(MANAGE, (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'expired' }),
      });
    }
    return route.fulfill({ status: 400, body: '{}' });
  });
  await page.goto(`${BASE}/newsletter/confirm/#c=expired`);
  await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send me a new link' })).toBeVisible();
  await page.getByRole('button', { name: 'Send me a new link' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Get our picks' })).toBeVisible();
});

test('AC-UB5-04 confirm with JavaScript disabled sends no POST', async ({ browser }) => {
  let postCount = 0;
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.route(MANAGE, (route) => {
    if (route.request().method() === 'POST') postCount += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto(`${BASE}/newsletter/confirm/#c=fake`);
  expect(postCount).toBe(0);
  await context.close();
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

test('AC-UB4-04 fold open hides Filters on phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.clock.install({ time: NOW });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await page.waitForSelector('.lp[data-hydrated="1"]');
  const fab = page.getByRole('button', { name: /^Filters/ });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(fab).toBeVisible();
  await openSignupPopup(page);
  await expect(fab).not.toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(fab).toBeVisible();
});

/** §16.24 / AC-UB4-02: click outside the card (backdrop) closes the dialog. */
for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }] as const) {
  test(`AC-UB4-02 backdrop click closes signup popup ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockEnroll(page, 'true');
    await page.goto(`${BASE}/`);
    await openSignupPopup(page);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const vp = page.viewportSize()!;
    await page.mouse.click(5, vp.height - 10);
    await expect(dialog).toHaveCount(0);
  });
}

for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }] as const) {
  test(`AC-UB4-02 focus returns to opener after Esc and Close ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockEnroll(page, 'true');
    await page.goto(`${BASE}/`);
    await openSignupPopup(page);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const opener = page.locator('footer .nl-entry');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await openSignupPopup(page);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
}

for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }] as const) {
  test(`AC-UB4-02 Tab reaches Turnstile challenge iframe ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockEnroll(page, 'true');
    await stubTurnstileChallengeIframe(page);
    await page.goto(`${BASE}/`);
    await openSignupPopup(page);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const iframe = dialog.locator('[data-turnstile-challenge-iframe]');
    await expect(iframe).toBeVisible();
    let hit = false;
    for (let i = 0; i < 16; i += 1) {
      await page.keyboard.press('Tab');
      if (await iframe.evaluate((el) => el === document.activeElement)) {
        hit = true;
        break;
      }
    }
    expect(hit).toBe(true);
  });
}

test('AC-UB4-02 panel text drag to backdrop does not close', async ({ page }) => {
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await openSignupPopup(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const title = dialog.getByRole('heading', { name: 'Get our picks' });
  const box = await dialog.boundingBox();
  expect(box).toBeTruthy();
  const titleBox = await title.boundingBox();
  expect(titleBox).toBeTruthy();
  await page.mouse.move(titleBox!.x + titleBox!.width / 2, titleBox!.y + titleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + 4, box!.y + box!.height - 4);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
});

test('AC-UB4-02 Tab cycle never focuses body (WebKit)', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'WebKit-specific tab behavior');
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await openSignupPopup(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const d = document.querySelector('[role=dialog]');
      const active = document.activeElement;
      if (!active || active === document.body) return false;
      return Boolean(d?.contains(active));
    });
    expect(inside).toBe(true);
  }
});

test('AC-UB2-07 Checked frequency pill has check/label separation', async ({ page }) => {
  await mockEnroll(page, 'true');
  await page.goto(`${BASE}/`);
  await openSignupPopup(page);
  const pill = page.locator('.nl-freq input:checked + .nl-freq-pill');
  await expect(pill).toBeVisible();
  const gap = await pill.evaluate((el) => parseFloat(getComputedStyle(el).gap || '0'));
  const text = await pill.innerText();
  expect(gap > 0 || /\s/.test(text)).toBe(true);
});
