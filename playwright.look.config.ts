// Pixel baselines (e2e/look.spec.ts). Made and compared ONLY inside the pinned Playwright container (CI `look` job or
// scripts/look-docker.sh). Never on a Mac or the bare ubuntu runner: font rasterization differs.
import { defineConfig } from '@playwright/test';

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const phone360 = { ...phone, viewport: { width: 360, height: 780 } };
const desktop = { viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/look.spec.ts',
  // no globalSetup: the empty/error variant builds are not shot
  reporter: [['list']],
  use: { trace: 'retain-on-failure', baseURL: 'http://127.0.0.1:4173' },
  expect: { toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css', maxDiffPixelRatio: 0.002, threshold: 0.2 } },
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
    { name: 'phone360-webkit-light', use: { ...phone360, browserName: 'webkit', colorScheme: 'light' } },
    { name: 'phone360-webkit-dark', use: { ...phone360, browserName: 'webkit', colorScheme: 'dark' } },
  ],
  webServer: { command: 'node scripts/serve-out.mjs --port 4173', port: 4173, reuseExistingServer: !process.env.CI },
});