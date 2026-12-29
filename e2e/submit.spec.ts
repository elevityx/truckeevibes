// Organizer form in a real browser (launch review F2, F5, F9, F13). The fixture build points Supabase at the local stub, so every
// call is real code and page.route answers it. Photos are synthetic and made in the page; addresses are example.test.
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.beforeEach(({}, info) => {
  test.skip(!['phone-light', 'desktop-dark', 'phone-webkit-light'].includes(info.project.name), 'phone and desktop, Chromium and WebKit');
});

type Call = { fn: string; body?: Record<string, unknown> };
const SID = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

async function open(page: Page, opts: { finalize?: () => { status: number; body: unknown } } = {}) {
  const calls: Call[] = [];
  await page.addInitScript(() => {
    (window as unknown as { turnstile?: unknown }).turnstile = {
      render: (_: unknown, o: { callback?: (t: string) => void }) => {
        o.callback?.('tok');
        return 'w';
      },
      remove: () => {},
    };
  });
  await page.route('**/functions/v1/organizer-submit', (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    calls.push({ fn: 'submit', body });
    const media = body.media as unknown[] | null;
    const submission_id = SID(calls.filter((c) => c.fn === 'submit').length);
    return route.fulfill({
      status: 201,
      json: media
        ? { submission_id, status: 'uploading', finalize_token: 'a'.repeat(32), uploads: media.map((_, i) => ({ path: `${submission_id}/${i + 1}`, token: 't' })) }
        : { submission_id, status: 'pending' },
    });
  });
  await page.route('**/storage/v1/object/upload/sign/**', (route) => {
    calls.push({ fn: 'upload' });
    return route.fulfill({ status: 200, json: { Key: 'k' } });
  });
  await page.route('**/functions/v1/organizer-submit-finalize', (route) => {
    calls.push({ fn: 'finalize' });
    const r = opts.finalize?.() ?? { status: 200, body: { status: 'pending' } };
    return route.fulfill({ status: r.status, json: r.body });
  });
  await page.goto('/submit/');
  await expect(page.locator('#ev-title')).toBeVisible();
  return calls;
}

const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function fillEvent(page: Page) {
  await page.fill('#ev-title', 'TEST lantern walk');
  await page.fill('#ev-venue', 'TEST Hall');
  await page.selectOption('#ev-area', 'truckee');
  await page.fill('#ev-start-date', day(14));
  await page.fill('#ev-start-time', '19:00');
  await page.fill('#ev-description', 'Synthetic text for a browser test.');
  await page.fill('#ev-organizer', 'TEST Org');
  await page.fill('#ev-contact', 'organizer@example.test');
}

/** A landscape JPEG as a phone stores a portrait shot: red on the left, blue on the right, orientation 6 and a GPS block. */
async function phonePhoto(page: Page, width: number, height: number): Promise<Buffer> {
  const b64 = await page.evaluate(async ([w, h]) => {
    const c = document.createElement('canvas');
    c.width = w!;
    c.height = h!;
    const x = c.getContext('2d')!;
    x.fillStyle = '#d00000';
    x.fillRect(0, 0, w! / 2, h!);
    x.fillStyle = '#0000d0';
    x.fillRect(w! / 2, 0, w! / 2, h!);
    const blob = await new Promise<Blob>((done) => c.toBlob((b) => done(b!), 'image/jpeg', 0.8));
    return await new Promise<string>((done) => {
      const r = new FileReader();
      r.onload = () => done(String(r.result).split(',')[1]!);
      r.readAsDataURL(blob);
    });
  }, [width, height]);
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38, 0, 0, 0, 0,
    0, 1, 0, 1, 0, 2, 0, 0, 0, 2, 0x4e, 0, 0, 0, 0, 0, 0, 0];
  const app1 = Buffer.from([0xff, 0xe1, 0, 8 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
  const jpg = Buffer.from(b64, 'base64');
  return Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]);
}

/** Tag numbers of the first Exif directory. WebKit writes a small block of its own (color space, size) into every canvas JPEG. */
function exifTags(jpg: Buffer): number[] {
  const at = jpg.indexOf('Exif\0\0', 0, 'latin1');
  if (at < 0) return [];
  const t = at + 6;
  const le = jpg.toString('latin1', t, t + 2) === 'II';
  const u16 = (o: number) => (le ? jpg.readUInt16LE(o) : jpg.readUInt16BE(o));
  const ifd = t + (le ? jpg.readUInt32LE(t + 4) : jpg.readUInt32BE(t + 4));
  return Array.from({ length: u16(ifd) }, (_, i) => u16(ifd + 2 + i * 12));
}
const GPS = 0x8825;

/** What the form holds for upload: the preview shows the same prepared file. */
const prepared = (page: Page) =>
  page.locator('.upload-thumb').first().evaluate(async (el) => {
    const blob = await (await fetch((el as HTMLImageElement).src)).blob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const x = c.getContext('2d')!;
    x.drawImage(bmp, 0, 0);
    const at = (px: number, py: number) => (x.getImageData(px, py, 1, 1).data[0]! > 128 ? 'red' : 'blue');
    return {
      size: blob.size, type: blob.type, width: bmp.width, height: bmp.height,
      top: at(bmp.width / 2, 20), bottom: at(bmp.width / 2, bmp.height - 20),
      head: Array.from(bytes.subarray(0, 4096)),
    };
  });

const submit = (page: Page) => page.getByRole('button', { name: 'Submit event' });
const inView = (page: Page, sel: string) => expect(page.locator(sel).first()).toBeInViewport({ ratio: 0.5 });

for (const [label, w, h] of [['12', 4032, 3024], ['48', 8064, 6048]] as const) {
  test(`F2 a ${label}-megapixel portrait phone photo is sent small, upright and without location`, async ({ page }) => {
    test.setTimeout(90_000);
    const calls = await open(page);
    const buffer = await phonePhoto(page, w, h);
    expect(exifTags(buffer)).toContain(GPS); // control: the original does carry a location
    await page.setInputFiles('.upload-box input[type=file]', { name: 'IMG_0042.JPG', mimeType: 'image/jpeg', buffer });
    await expect(page.locator('#ev-photos-count')).toHaveText('1 of 3 photos', { timeout: 60_000 });
    const p = await prepared(page);
    expect(p).toMatchObject({ type: 'image/jpeg', width: 1200, height: 1600, top: 'red', bottom: 'blue' });
    const tags = exifTags(Buffer.from(p.head));
    expect(tags).not.toContain(GPS);
    await fillEvent(page);
    await page.locator('#ev-listing-permission').check();
    await submit(page).click();
    await expect(page.locator('.submit-notice')).toBeVisible();
    expect(calls.map((c) => c.fn)).toEqual(['submit', 'upload', 'finalize']);
    expect(calls[0]!.body!.media).toEqual([{ name: 'IMG_0042.jpg', type: 'image/jpeg', size: p.size }]);
  });
}

test('F2 a damaged photo is refused when it is added, and the good one beside it stays', async ({ page }) => {
  await open(page);
  const good = await phonePhoto(page, 800, 600);
  const bad = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 7)]);
  await page.setInputFiles('.upload-box input[type=file]', [
    { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: bad },
    { name: 'good.jpg', mimeType: 'image/jpeg', buffer: good },
  ]);
  await expect(page.locator('#ev-photos-err')).toContainText('“broken.jpg” could not be opened');
  await expect(page.locator('.upload-preview')).toHaveCount(1);
});

test('F2 after the server refuses a photo, removing it lets the entry through as a new request', async ({ page }) => {
  const calls = await open(page, { finalize: () => ({ status: 400, body: { error: 'bad_upload' } }) });
  await page.setInputFiles('.upload-box input[type=file]', { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await phonePhoto(page, 800, 600) });
  await fillEvent(page);
  await page.locator('#ev-listing-permission').check();
  await submit(page).click();
  await expect(page.locator('.error-summary')).toContainText('A photo could not be used. Remove it');
  await inView(page, '.error-summary');
  await expect(page.locator('#ev-title')).toHaveValue('TEST lantern walk');
  await page.getByRole('button', { name: 'Remove a.jpg' }).click();
  await submit(page).click();
  await expect(page.locator('.submit-notice')).toBeVisible();
  const sent = calls.filter((c) => c.fn === 'submit').map((c) => c.body!);
  expect(sent).toHaveLength(2);
  expect(sent[1]!.media).toBeNull();
  expect(sent[1]!.client_request_id).not.toBe(sent[0]!.client_request_id);
});

test('F5 errors come to the person, F13 a sent form is empty', async ({ page }) => {
  const calls = await open(page);
  await submit(page).click();
  await inView(page, '.error-summary');
  await expect(page.locator('.error-summary')).toBeFocused();
  await page.locator('.error-summary a').first().click();
  await expect(page.locator('#ev-title')).toBeFocused();
  await fillEvent(page);
  await page.fill('#ev-event-url', 'http://example.test/walk');
  await submit(page).click();
  await inView(page, '.submit-notice');
  await expect(page.locator('.submit-notice')).toBeFocused();
  await expect(page.locator('#ev-title')).toHaveValue('');
  expect(calls[0]!.body!.event_url).toBe('https://example.test/walk');
  await submit(page).click();
  await expect(page.locator('.error-summary')).toBeFocused();
  expect(calls).toHaveLength(1);
});

test('F6 a date outside the series is refused when it is added', async ({ page }) => {
  await open(page);
  await page.fill('#ev-start-date', day(14));
  await page.getByText('Weekly recurring', { exact: true }).click();
  await page.locator('#ev-exclude-date').fill(day(15));
  await page.getByRole('button', { name: 'Exclude date' }).click();
  await expect(page.locator('#ev-exclude-add-err')).toContainText('is not one of the weekdays this event repeats on');
  await expect(page.locator('.date-chip-btn')).toHaveCount(0);
  await page.locator('#ev-exclude-date').fill(day(21));
  await page.getByRole('button', { name: 'Exclude date' }).click();
  await expect(page.locator('.date-chip-btn')).toHaveCount(1);
});

test('F9 required fields are announced, every control has a name, and nothing scrolls sideways', async ({ page }) => {
  await open(page);
  await page.getByText('Weekly recurring', { exact: true }).click();
  for (const name of ['Event title', 'Venue', 'Start date', 'Start time', 'Repeats through', 'Organizer', 'Contact email']) {
    await expect(page.getByRole('textbox', { name, exact: true })).toHaveAttribute('required', '');
  }
  await expect(page.getByRole('combobox', { name: 'Town / area', exact: true })).toHaveAttribute('required', '');
  await expect(page.getByRole('group', { name: 'Repeats on required, choose at least one' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Event title', exact: true })).toHaveAttribute('aria-invalid', 'false');
  for (const mode of ['event', 'calendar']) {
    if (mode === 'calendar') await page.getByText('Calendar only', { exact: true }).click();
    const r = await new AxeBuilder({ page }).include('.submit-page').analyze();
    expect(r.violations.map((v) => v.id)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth)).toBe(true);
  }
  await expect(page.getByRole('checkbox', { name: /Permission to check recurring source/ })).toHaveAttribute('required', '');
});
