// Authored for lool. Not ported from upstream.
//
// The "Gissa tid" desk against the real edge (ADR-0019): a card read
// shows the runner, a typed guess is saved and shows in the list of
// runners, Ångra takes it back, and a row opens a runner without a card;
// the screen keeps the ADR-0011 floors at the desk laptop's 1366×768.
// Synthetic data: the IOF sample entry list.
import { test, expect } from './helpers/test.ts';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';
import { smallTargets, smallText } from './helpers/floors.ts';

test('a card, a guess, Ångra; the desk keeps the floors', async ({ page, request }) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 2, start: false });
  const form = await request.patch(`${BASE}/api/competitions/${id}`, {
    data: { result_form: 'guess_time' },
  });
  expect(form.status(), await form.text()).toBe(200);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/competition/${id}/gissa`);
  const anna = page.getByTestId('guess-row').filter({ hasText: 'Anna Andersson' });
  await expect(anna).toContainText('–', { timeout: 20_000 });

  // The page subscribes after it mounts: read again until the runner shows.
  await expect(async () => {
    await simulateRead(request, id, 7524126, []);
    await expect(page.getByTestId('guess-runner')).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByTestId('guess-runner')).toContainText('Anna Andersson');

  await page.getByTestId('guess-input').fill('32');
  await page.getByTestId('guess-input').press('Enter');
  await expect(page.getByTestId('guess-saved')).toContainText('32:00');
  await expect(page.getByTestId('guess-idle')).toBeVisible();
  await expect(anna).toContainText('32:00');

  const root = '[data-testid=guess-desk]';
  expect(await smallText(page, { root })).toEqual([]);
  expect(await smallTargets(page, { root })).toEqual([]);

  await page.getByTestId('guess-undo').click();
  await expect(page.getByTestId('guess-saved')).toContainText('ingen gissning');
  await expect(anna).toContainText('–');

  // No card at hand: the row opens the runner, and the guess is typed.
  const bo = page.getByTestId('guess-row').filter({ hasText: 'Bo Berg' });
  await bo.click();
  await expect(page.getByTestId('guess-name')).toHaveText('Bo Berg');
  await page.getByTestId('guess-input').fill('41');
  await page.getByTestId('guess-input').press('Enter');
  await expect(bo).toContainText('41:00');
});
