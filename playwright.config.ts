import { defineConfig } from '@playwright/test';

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const phone360 = { ...phone, viewport: { width: 360, height: 780 } };
const desktop = { viewport: { width: 1440, height: 900 } };
const BASE = process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173'; // R live check sets PW_BASE_URL
const PHONE360_WEBKIT =
  /VC (home(-open)?|event(-price|-noevent|-cancelled|-ended|-allday)?|notfound|music|area-truckee|area-thin|this-week|this-weekend)$|phone header B/;

export default defineConfig({
  testDir: 'e2e',
  testIgnore: '**/look.spec.ts', // pixel baselines run only in the pinned container (playwright.look.config.ts)
  globalSetup: process.env.PW_BASE_URL ? undefined : './e2e/global-setup.mjs',
  reporter: [['list']],
  use: { trace: 'retain-on-failure', baseURL: BASE },
  ...(process.env.NEXT_PUBLIC_CLARITY_ENABLED === '1' ? {} : { grepInvert: /@clarity/ }),
  projects: [
    { name: 'phone-light', use: { ...phone, colorScheme: 'light' } },
    { name: 'phone-dark', use: { ...phone, colorScheme: 'dark' } },
    { name: 'phone360-light', use: { ...phone360, colorScheme: 'light' } },
    { name: 'phone360-dark', use: { ...phone360, colorScheme: 'dark' } },
    { name: 'desktop-light', use: { ...desktop, colorScheme: 'light' } },
    { name: 'desktop-dark', use: { ...desktop, colorScheme: 'dark' } },
    { name: 'phone-webkit-light', use: { ...phone, browserName: 'webkit', colorScheme: 'light' } },
    { name: 'phone-webkit-dark', use: { ...phone, browserName: 'webkit', colorScheme: 'dark' } },
    { name: 'desktop-webkit-light', use: { ...desktop, browserName: 'webkit', colorScheme: 'light' } },
    { name: 'desktop-webkit-dark', use: { ...desktop, browserName: 'webkit', colorScheme: 'dark' } },
    // 360 in WebKit: only the protocol routes for home and the header-B suite (scroll width, taps, axe, keyboard), not every spec again.
    { name: 'phone360-webkit-light', grep: PHONE360_WEBKIT, use: { ...phone360, browserName: 'webkit', colorScheme: 'light' } },
    { name: 'phone360-webkit-dark', grep: PHONE360_WEBKIT, use: { ...phone360, browserName: 'webkit', colorScheme: 'dark' } },
    // §16.16 AC-N1-47: WebKit (Chromium is covered by the projects above).
    {
      name: 'webkit-newsletter-analytics',
      testMatch: /newsletter-analytics\.spec\.ts/,
      use: { browserName: 'webkit', ...desktop },
    },
  ],
  webServer: process.env.PW_BASE_URL ? undefined : { command: 'node scripts/serve-out.mjs --port 4173', port: 4173, reuseExistingServer: !process.env.CI },
});