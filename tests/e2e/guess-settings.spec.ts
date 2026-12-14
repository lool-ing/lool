// Authored for lool. Not ported from upstream.
//
// "Gissa din tid" on Tävlingsinfo against the real edge (ADR-0019): the
// form saves and shows the class rules, a class rule saves, and the block
// keeps the ADR-0011 floors at 1366×768. Synthetic data only.
import { test, expect } from './helpers/test.ts';
import { BASE } from './helpers/seed.ts';
import { openInfo } from './helpers/info.ts';
import { smallTargets, smallText } from './helpers/floors.ts';

test('the form, a class rule and the floors of the block', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const id = await openInfo(page, request);
  await page.getByTestId('guess-form-guess_time').check();
  await expect(page.getByTestId('guess-classes')).toBeVisible();
  await expect
    .poll(async () => {
      const res = await request.get(`${BASE}/api/competitions/${id}`);
      return ((await res.json()) as { competition: { result_form: string } }).competition
        .result_form;
    })
    .toBe('guess_time');

  const first = page.locator('[data-testid^=guess-guesses-]').first();
  const classId = (await first.getAttribute('data-testid'))!.replace('guess-guesses-', '');
  await first.uncheck();
  await expect(page.getByTestId(`guess-class-${classId}`)).toContainText('Fikaklass');
  await expect(page.getByTestId(`guess-class-${classId}`)).toContainText('Sparat');
  await expect
    .poll(async () => {
      const res = await request.get(`${BASE}/api/competitions/${id}/classes`);
      const { classes } = (await res.json()) as {
        classes: Array<{ id: string; guesses: boolean }>;
      };
      return classes.find((c) => c.id === classId)?.guesses;
    })
    .toBe(false);

  const root = '[data-testid=guess-settings]';
  expect(await smallText(page, { root })).toEqual([]);
  expect(await smallTargets(page, { root })).toEqual([]);
});
