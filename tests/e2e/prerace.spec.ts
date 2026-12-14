// Authored for lool. Not ported from upstream.
//
// "Kontroll inför tävlingen" e2e: the check lists what is wrong (no card,
// SI5 on a long course, no club), a fix in the edit modal clears the row,
// the Brickregister finds a card by number and name and keeps the search
// in the URL, and the screen passes the contrast and target-size scan.
// The Anmälda list filters on projected status.
// Synthetic data only (seed.ts plus one walk-up).

import { test, expect } from './helpers/test.ts';
import AxeBuilder from '@axe-core/playwright';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';
import { addStartChoiceConflicts, seedNoStartTimes } from './helpers/prerace.ts';

// The refused free start this spec provokes.
test.use({ expectedErrors: /^PATCH \S+\/classes\/[^/]+ → 409$/ });

test.describe.configure({ mode: 'serial' });

test('the pre-race check lists problems, a fix clears them, and the card register searches', async ({
  page,
  request,
}) => {
  // H21 runs 37 controls: more than an SI5 holds.
  const { competitionId: id } = await seedCompetition(request, { controls: 37 });
  const classes = (await (await request.get(`${BASE}/api/competitions/${id}/classes`)).json()) as {
    classes: Array<{ id: string; name: string }>;
  };
  const h21 = classes.classes.find((c) => c.name === 'H21')!;
  const walkup = await request.post(`${BASE}/api/competitors`, {
    data: {
      competition_id: id,
      name: 'Eva Femma',
      class_id: h21.id,
      card_number: 12345,
      consent: true,
    },
  });
  expect(walkup.status(), await walkup.text()).toBe(201);

  await page.goto(`/competition/${id}/kontroll`);
  const noCard = page.getByTestId('prerace-section-noCard');
  // The first visit compiles the route and runs four requests; under a
  // parallel run that can take longer than the default 5 s.
  await expect(noCard.getByTestId('prerace-count')).toHaveText('1', { timeout: 20_000 });
  await expect(noCard).toContainText('Bo Berg');
  const small = page.getByTestId('prerace-section-cardTooSmall');
  await expect(small).toContainText('Eva Femma');
  await expect(small).toContainText('36 platser, banan har 37 kontroller');
  await expect(page.getByTestId('prerace-section-noClub')).toContainText('Eva Femma');
  await expect(
    page.getByTestId('prerace-section-noCourse').getByTestId('prerace-count')
  ).toHaveText('0');

  const axe = await new AxeBuilder({ page }).withRules(['color-contrast', 'target-size']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  // Fix: give Bo a card in the edit modal; the check runs again.
  await noCard.getByRole('button', { name: /Bo Berg/ }).click();
  await page.getByTestId('edit-card').fill('8000123');
  await page.getByTestId('edit-save-btn').click();
  await expect(noCard.getByTestId('prerace-count')).toHaveText('0');

  await page.getByTestId('prerace-tab-cards').click();
  await expect(page).toHaveURL(/vy=brickor/);
  const rows = page.getByTestId('prerace-card-row');
  await expect(rows).toHaveCount(4);
  await page.getByTestId('prerace-cards-search').fill('8000123');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Bo Berg');
  await page.reload();
  await expect(page.getByTestId('prerace-cards-search')).toHaveValue('8000123');
  await expect(rows).toHaveCount(1);
  await page.getByTestId('prerace-cards-search').fill('cia');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('1083339');
});

test('the runners list filters on projected status and keeps the filter in the URL', async ({
  page,
  request,
}) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 4 });
  // Anna (H21) skips control 33: Felstämplad. Bo and Cia are not read out.
  await simulateRead(request, id, 7_524_126, [31, 32, 34]);

  await page.goto(`/competition/${id}/runners`);
  await expect(page.getByTestId('runners-row')).toHaveCount(3, { timeout: 20_000 });
  await expect(page.getByTestId('runners-status-mp')).toContainText('1');
  await expect(page.getByTestId('runners-status-notRead')).toContainText('2');
  await page.getByTestId('runners-status-mp').click();
  await expect(page).toHaveURL(/status=mp/);
  await expect(page.getByTestId('runners-row')).toHaveCount(1);
  await expect(page.getByTestId('runners-row')).toContainText('Anna Andersson');
  await expect(page.getByTestId('runners-row')).toContainText('Felstämplad');
  await page.reload();
  await expect(page.getByTestId('runners-row')).toHaveCount(1);
});

test.describe('classes without start times', () => {
  const HELP = 'Öppen klass: välj Fri start om klassen inte ska lottas.';

  test('each class links to Lotta klassen, and Fri start is offered before the race', async ({
    page,
    request,
  }) => {
    const { id, ids } = await seedNoStartTimes(request);
    await page.goto(`/competition/${id}/kontroll`);
    const links = page.getByTestId('prerace-class-link');
    await expect(links).toHaveCount(2, { timeout: 20_000 });
    for (const name of ['H21', 'D21']) {
      const link = links.filter({ hasText: name }).getByRole('link', { name: /Lotta klassen/ });
      await expect(link).toHaveAttribute('href', `/competition/${id}/lottning?klass=${ids[name]}`);
    }
    await expect(links.getByRole('button', { name: 'Fri start' })).toHaveCount(2);
    await expect(links.first()).toContainText(
      'Fri start: tiden räknas från startstämplingen och klassen behöver ingen startlista.'
    );
  });

  test('Fri start sets free start, says so with a link back, and the class leaves the list', async ({
    page,
    request,
  }) => {
    const { id, ids } = await seedNoStartTimes(request);
    const patches: unknown[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/classes/')) patches.push(r.postDataJSON());
    });
    await page.goto(`/competition/${id}/kontroll`);
    const links = page.getByTestId('prerace-class-link');
    await expect(links).toHaveCount(2, { timeout: 20_000 });
    await links
      .filter({ hasText: 'H21' })
      .getByRole('button', { name: /Fri start/ })
      .click();
    const done = page.getByTestId('prerace-free-start-done');
    await expect(done).toContainText('H21 har nu fri start.');
    await expect(done.getByRole('link', { name: 'Ändra i Lottning' })).toHaveAttribute(
      'href',
      `/competition/${id}/lottning?klass=${ids['H21']}`
    );
    await expect(links).toHaveCount(1);
    await expect(links).toContainText('D21');
    expect(patches).toEqual([{ start_method: 'free_start', only_if_offered: true }]);
  });

  test('a class the race has already read says so when Fri start is refused', async ({
    page,
    request,
  }) => {
    const { id } = await seedNoStartTimes(request);
    await page.route('**/api/competitions/*/classes/*', (route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill({ status: 409, json: { error: 'class_has_results' } })
        : route.continue()
    );
    await page.goto(`/competition/${id}/kontroll`);
    const links = page.getByTestId('prerace-class-link');
    await expect(links).toHaveCount(2, { timeout: 20_000 });
    await links
      .filter({ hasText: 'H21' })
      .getByRole('button', { name: /Fri start/ })
      .click();
    await expect(links.filter({ hasText: 'H21' })).toContainText(
      'Klassen har redan avläsningar eller resultat. Ändra i Lottning.'
    );
    await expect(page.getByTestId('prerace-free-start-done')).toHaveText('');
  });

  test('classes whose stored start choice the rules refuse are listed with a way out', async ({
    page,
    request,
  }) => {
    const { id, ids } = await seedNoStartTimes(request);
    await addStartChoiceConflicts(request, id, ids);
    await page.goto(`/competition/${id}/kontroll`);
    const section = page.getByTestId('prerace-section-startChoice');
    await expect(section).toContainText(
      'H16: fri start är inte tillåten i åldersklass på nivå 1–3 (TR 7.4.2). Välj Lottad starttid.',
      { timeout: 20_000 }
    );
    await expect(section).toContainText(
      'D21: öppen klass ska ha fri starttid på nivå 1–3 (TR 7.4.3). Välj Fri start.'
    );
    await expect(section.getByRole('link', { name: /Ändra i Lottning/ })).toHaveCount(2);
    await section.getByRole('button', { name: /Fri start/ }).click();
    await expect(page.getByTestId('prerace-free-start-done')).toContainText(
      'D21 har nu fri start.'
    );
    await expect(section).not.toContainText('D21');
  });

  test('an open class says to choose Fri start; a timed class does not', async ({
    page,
    request,
  }) => {
    const { id } = await seedNoStartTimes(request);
    await page.goto(`/competition/${id}/kontroll`);
    const links = page.getByTestId('prerace-class-link');
    await expect(links).toHaveCount(2, { timeout: 20_000 });
    await expect(links.filter({ hasText: 'D21' })).toContainText(HELP);
    await expect(links.filter({ hasText: 'H21' })).not.toContainText('Öppen klass');
  });
});
