import { expect, test, type Locator } from '@playwright/test';
import { openWhen } from './finder';

async function expectChoiceOrder(group: Locator, names: string[]) {
  const choices = group.getByRole('checkbox');
  await expect(choices).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    await expect(choices.nth(index)).toHaveAccessibleName(name);
  }
}

test('Area and Kind rank positive counts and rerank when another filter changes', async ({ page }, info) => {
  await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
  await page.goto('/');
  await page.locator('.lp[data-hydrated="1"]').waitFor();
  const phone = info.project.name.startsWith('phone');
  const filters = phone ? page.getByRole('dialog', { name: 'Filters' }) : page.getByRole('complementary', { name: 'Filters' });
  if (phone) {
    await openWhen(page);
    await page.getByRole('button', { name: 'More areas' }).click();
  }
  const areas = filters.getByRole('group', { name: 'Area' });
  const kinds = filters.getByRole('group', { name: 'Kind' });
  const allKinds = ['Food & drink 23', 'Nightlife 22', 'Arts 11', 'Music 10', 'Outdoors 6', 'Learning 6', 'Halloween 6', 'Sports 4', 'Markets 1'];
  await expectChoiceOrder(areas, ['Truckee 22', 'Incline & Crystal Bay 13']);
  await filters.getByRole('button', { name: 'Kind', exact: true }).click();
  await expectChoiceOrder(kinds, allKinds);
  await areas.getByRole('checkbox', { name: 'Truckee 22' }).check();
  await expectChoiceOrder(kinds, ['Nightlife 14', 'Food & drink 13', 'Arts 8', 'Music 6', 'Outdoors 6', 'Halloween 5', 'Learning 3', 'Markets 1', 'Sports 1']);
  // A group's own selections do not discard its remaining available choices.
  await expectChoiceOrder(areas, ['Truckee 22', 'Incline & Crystal Bay 13']);
  await filters.getByRole('button', { name: 'Clear all' }).click();
  await expectChoiceOrder(kinds, allKinds);
  await expect(areas.getByRole('checkbox', { name: 'Truckee 22' })).not.toBeChecked();
});
