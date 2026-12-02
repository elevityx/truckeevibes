import { expect, type Page } from '@playwright/test';
/** Phone header B: the When panel starts closed; open it before using a control inside it. No-op from 760 px (toggle hidden). */
export async function openWhen(page: Page) {
  const t = page.locator('button.whenbtn');
  if ((await t.count()) === 0 || !(await t.isVisible())) return;
  if ((await t.getAttribute('aria-expanded')) !== 'true') {
    await t.click();
    await page.waitForTimeout(200); // chevron rotation (var(--motion-duration))
  }
  await expect(t).toHaveAttribute('aria-expanded', 'true');
}