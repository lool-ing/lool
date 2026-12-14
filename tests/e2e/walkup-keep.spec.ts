// Authored for lool. Not ported from upstream.
//
// ADR-0011 rule 3: an unknown card's direct entry is not lost to a tap
// outside or Escape, and after Avbryt the card stays on the readout to be
// entered later.

import { test, expect } from './helpers/test.ts';
import { seedCompetition, simulateRead } from './helpers/seed.ts';

test('a tap outside or Escape keeps the walk-up; after Avbryt the card can be entered again', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const { competitionId } = await seedCompetition(request, { controls: 4 });
  await simulateRead(request, competitionId, 7_600_001, [31, 32, 33, 34]);
  await page.goto(`/competition/${competitionId}/readout`);
  const modal = page.getByTestId('walkup-modal');
  const row = page.getByTestId('pending-unknown-row').filter({ hasText: '7600001' });
  await row.click({ timeout: 20_000 });
  await expect(modal).toBeVisible();

  await page.getByTestId('walkup-overlay').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();

  await page.getByTestId('walkup-cancel').click();
  await expect(modal).toBeHidden();
  await row.click();
  await expect(modal).toBeVisible();
});
