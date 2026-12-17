// Authored for lool. Not ported from upstream.
//
// "Gissa din tid" against the real edge (ADR-0019): Sätt gives every runner
// the common start, the big screen shows the guessing classes at 1920×1080
// and keeps the text floor, and the fika buttons add a portion and take it
// back. Synthetic data: the IOF sample entry list, D21 as the fika class.
import { test, expect, type APIRequestContext } from './helpers/test.ts';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';
import { smallText, smallTargets } from './helpers/floors.ts';

/** A guess competition with H21 guessing and D21 as the fika class. */
async function guessCompetition(request: APIRequestContext): Promise<string> {
  const { competitionId: id } = await seedCompetition(request, { controls: 2, start: false });
  const form = await request.patch(`${BASE}/api/competitions/${id}`, {
    data: { result_form: 'guess_time', theme: 'jul' },
  });
  expect(form.status(), await form.text()).toBe(200);
  const res = await request.get(`${BASE}/api/competitions/${id}/classes`);
  const { classes } = (await res.json()) as { classes: Array<{ id: string; name: string }> };
  const d21 = classes.find((c) => c.name === 'D21')!;
  const fika = await request.patch(`${BASE}/api/competitions/${id}/classes/${d21.id}`, {
    data: { guesses: false },
  });
  expect(fika.status(), await fika.text()).toBe(200);
  return id;
}

test('Sätt gives every runner of a guessing class the common start', async ({ page, request }) => {
  const id = await guessCompetition(request);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/competition/${id}/info`);
  await page.getByTestId('guess-start-input').fill('23:45:00', { timeout: 20_000 });
  await page.getByTestId('guess-start-set').click();
  await expect(page.getByTestId('guess-start-done')).toContainText('23:45:00');
  const res = await request.get(`${BASE}/api/competitions/${id}/competitors`);
  const { competitors } = (await res.json()) as {
    competitors: Array<{ class_id: string | null; start_time_ms: number | null }>;
  };
  const cls = await request.get(`${BASE}/api/competitions/${id}/classes`);
  const { classes } = (await cls.json()) as { classes: Array<{ id: string; name: string }> };
  const classId = (name: string) => classes.find((c) => c.name === name)!.id;
  // The guessing class starts together; the fika guests do not run.
  const starts = (name: string) =>
    new Set(competitors.filter((c) => c.class_id === classId(name)).map((c) => c.start_time_ms));
  expect(starts('H21').size).toBe(1);
  expect([...starts('H21')][0]).not.toBeNull();
  expect([...starts('D21')]).toEqual([null]);
});

test('the big screen shows the guessing classes and keeps the text floor', async ({
  page,
  request,
}) => {
  const id = await guessCompetition(request);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/competition/${id}/storskarm`);
  await expect(page.getByTestId('big-slide')).toHaveAttribute('data-slide', /.+/, {
    timeout: 20_000,
  });
  await expect(page.getByTestId('big-slide')).toContainText('H21');
  await expect(page.getByTestId('guess-big-screen')).not.toContainText('D21');
  expect(await smallText(page, { root: '[data-testid=guess-big-screen]' })).toEqual([]);
});

test('a 1366 TV gives the standings the whole width, under the garland', async ({
  page,
  request,
}) => {
  const id = await guessCompetition(request);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/competition/${id}/storskarm`);
  await expect(page.getByTestId('big-slide')).toContainText('H21', { timeout: 20_000 });
  await expect(page.getByTestId('julpynt')).toBeVisible();
  // Three columns leave a name one letter wide; the leaders give way.
  await expect(page.locator('aside.leaders')).toBeHidden();
  const slide = await page.getByTestId('big-slide').boundingBox();
  expect(slide!.width).toBeGreaterThan(1200);
  expect(await smallText(page, { root: '[data-testid=guess-big-screen]' })).toEqual([]);
});

test('a 1366 TV pages a long class by the rows that fit, results hidden or not', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const id = await guessCompetition(request);
  const ok = async (res: Awaited<ReturnType<APIRequestContext['get']>>) =>
    expect(res.ok(), await res.text()).toBe(true);
  const { classes } = (await (
    await request.get(`${BASE}/api/competitions/${id}/classes`)
  ).json()) as {
    classes: Array<{ id: string; name: string }>;
  };
  const h21 = classes.find((c) => c.name === 'H21')!.id;
  // Twelve finishers: more than a 768-high slide holds.
  const names = Array.from({ length: 12 }, (_, i) => `Löpare ${String(i + 1).padStart(2, '0')}`);
  for (const [i, name] of names.entries())
    await ok(
      await request.post(`${BASE}/api/competitors`, {
        data: { competition_id: id, name, class_id: h21, card_number: 8200001 + i, consent: true },
      })
    );
  const { competition } = (await (await request.get(`${BASE}/api/competitions/${id}`)).json()) as {
    competition: { clock_offset_min: number };
  };
  const tenOClock = Date.UTC(2026, 9, 9, 10) - competition.clock_offset_min * 60_000;
  await ok(
    await request.post(`${BASE}/api/competitions/${id}/common-start`, {
      data: { start_time_ms: tenOClock },
    })
  );
  await ok(await request.post(`${BASE}/api/competitions/${id}/start-race`));
  for (const i of names.keys())
    await simulateRead(request, id, 8200001 + i, [31, 32], { start: 36000, finish: 37800 + i * 7 });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/competition/${id}/storskarm`);
  const slide = page.getByTestId('big-slide');
  await expect(slide).toHaveAttribute('data-slide', h21, { timeout: 20_000 });
  await expect(slide.getByTestId('big-finished')).toBeVisible();
  const shown = () =>
    page.evaluate(() => {
      const el = document.querySelector('[data-testid=big-slide]')!;
      const box = el.getBoundingClientRect();
      const rows = [...el.querySelectorAll('table tbody tr')];
      return {
        slide: el.getAttribute('data-slide'),
        names: rows.map((r) => r.querySelector('td.nm')!.textContent!.trim()),
        cut: rows.filter((r) => r.getBoundingClientRect().bottom > box.bottom + 1).length,
      };
    });
  // Each page of the class: no row below the slide's edge; together, all.
  const seen = new Set<string>();
  for (let turn = 0; turn < 8 && seen.size < names.length; turn++) {
    const before = (await shown()).names[0];
    await expect
      .poll(
        async () => {
          const s = await shown();
          return s.slide === h21 && s.names.length > 0 && (turn === 0 || s.names[0] !== before);
        },
        { timeout: 45_000 }
      )
      .toBe(true);
    const s = await shown();
    expect(s.cut, s.names.join(', ')).toBe(0);
    for (const n of s.names) seen.add(n);
  }
  expect([...seen].sort()).toEqual(names);
  // A runner's time is on the page; a guess is not.
  await expect(slide.getByTestId('big-finished')).toContainText(/\d+:\d\d/);

  // Revealed, the table has more columns and the same rule.
  await ok(
    await request.patch(`${BASE}/api/competitions/${id}`, { data: { results_revealed: true } })
  );
  await page.reload();
  await expect(slide).toHaveAttribute('data-slide', h21, { timeout: 20_000 });
  await expect(slide.getByTestId('big-standings')).toBeVisible();
  await expect.poll(async () => (await shown()).cut).toBe(0);
});

test('a fika segment never shows a cut icon or count', async ({ page, request }) => {
  const id = await guessCompetition(request);
  const res = await request.get(`${BASE}/api/competitions/${id}/fika-board`);
  const guest = ((await res.json()) as { guests: Array<{ competitor_id: string }> }).guests[0]!;
  const add = (item: string) =>
    request.post(`${BASE}/api/competitions/${id}/fika`, {
      data: { competitor_id: guest.competitor_id, item },
    });
  for (let i = 0; i < 20; i++) expect((await add('pepparkaka')).status()).toBe(201);
  expect((await add('glogg')).status()).toBe(201);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/competition/${id}/storskarm`);
  // The fika board is the slide after the one guessing class.
  await expect(page.locator('[data-testid=big-slide][data-slide=fika]')).toBeVisible({
    timeout: 30_000,
  });
  const seg = (item: string) => page.locator(`[data-testid=fika-seg][data-item=${item}]`).first();
  await expect(seg('pepparkaka')).toBeVisible();
  await expect(seg('glogg')).toBeVisible();
  await expect(seg('pepparkaka')).toContainText('20');
  await expect(seg('pepparkaka').locator('img')).toBeVisible();
  // A label is whole or left out: never cut by its segment.
  const clipped = await page
    .getByTestId('fika-seg')
    .evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.dataset['item'])
    );
  expect(clipped).toEqual([]);
});

test('a fika portion is added and taken back', async ({ page, request }) => {
  const id = await guessCompetition(request);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/competition/${id}/fika`);
  const row = page.getByTestId('fika-guest');
  await expect(row).toContainText('Cia Carlsson', { timeout: 20_000 });
  const total = async () => {
    const res = await request.get(`${BASE}/api/competitions/${id}/fika-board`);
    return ((await res.json()) as { guests: Array<{ total: number }> }).guests[0]!.total;
  };
  const before = await total();
  await row.locator('button').nth(2).click();
  await expect(page.getByTestId('fika-done')).toContainText('Glögg');
  await expect.poll(total).toBe(before + 1);
  expect(await smallTargets(page, { root: '[data-testid=fika-desk]' })).toEqual([]);
  await page.getByTestId('fika-undo').click();
  await expect(page.getByTestId('fika-done')).toContainText('Ångrat');
  await expect.poll(total).toBe(before);
});
