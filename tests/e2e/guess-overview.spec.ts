// Authored for lool. Not ported from upstream.
//
// The "Gissa din tid" overview screen against the real edge (ADR-0019):
// the guessing classes in panels with their leader beside the fika board,
// the text floor from a phone to 1920×1080 with every label on screen,
// whole fika segments, and settings that live in the link so a reload
// keeps them. Synthetic data: the IOF sample entry list, D21 as fika.
import { test, expect, type APIRequestContext, type Page } from './helpers/test.ts';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';
import { smallText, smallTargets } from './helpers/floors.ts';

type Competitor = { id: string; class_id: string | null; card_number: number | null };

/** H21 guesses, starts together at 10:00 and two runners finish; D21 is
 * the fika class and one guest has eaten. */
async function raceUnderWay(
  request: APIRequestContext,
  more: { runners: number; guests: number } = { runners: 0, guests: 0 }
): Promise<string> {
  const { competitionId: id } = await seedCompetition(request, { controls: 2, start: false });
  const ok = async (res: Awaited<ReturnType<APIRequestContext['get']>>) =>
    expect(res.ok(), await res.text()).toBe(true);
  await ok(
    await request.patch(`${BASE}/api/competitions/${id}`, { data: { result_form: 'guess_time' } })
  );
  const { classes } = (await (
    await request.get(`${BASE}/api/competitions/${id}/classes`)
  ).json()) as {
    classes: Array<{ id: string; name: string }>;
  };
  const classId = (name: string) => classes.find((c) => c.name === name)!.id;
  await ok(
    await request.patch(`${BASE}/api/competitions/${id}/classes/${classId('D21')}`, {
      data: { guesses: false },
    })
  );
  // The sample list has one H21 runner with a card: one more, so there is a
  // leader and a worst.
  await ok(
    await request.post(`${BASE}/api/competitors`, {
      data: {
        competition_id: id,
        name: 'Prov Löparsson',
        club: 'Provklubben',
        class_id: classId('H21'),
        card_number: 8123456,
        consent: true,
      },
    })
  );
  // More than a panel holds: runners out in H21, fika guests in D21.
  for (const [n, name, cls] of [
    [more.runners, 'Löpare', 'H21'],
    [more.guests, 'Fikagäst', 'D21'],
  ] as const)
    for (let i = 1; i <= n; i++)
      await ok(
        await request.post(`${BASE}/api/competitors`, {
          data: { competition_id: id, name: `${name} ${i}`, class_id: classId(cls), consent: true },
        })
      );
  const { competitors } = (await (
    await request.get(`${BASE}/api/competitions/${id}/competitors`)
  ).json()) as { competitors: Competitor[] };
  const h21 = competitors.filter((c) => c.class_id === classId('H21') && c.card_number !== null);
  for (const [i, c] of h21.entries())
    await ok(
      await request.post(`${BASE}/api/competitions/${id}/guesses`, {
        data: { competitor_id: c.id, guess_ms: (30 + i) * 60_000 },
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
  // 31:00 and 33:30 after 10:00.
  for (const [c, s] of [
    [h21[0]!, 31 * 60],
    [h21[1]!, 33 * 60 + 30],
  ] as const)
    await simulateRead(request, id, c.card_number!, [31, 32], { start: 36000, finish: 36000 + s });
  const board = (await (await request.get(`${BASE}/api/competitions/${id}/fika-board`)).json()) as {
    guests: Array<{ competitor_id: string }>;
  };
  for (const item of ['pepparkaka', 'pepparkaka', 'glogg', 'lussebulle'])
    await ok(
      await request.post(`${BASE}/api/competitions/${id}/fika`, {
        data: { competitor_id: board.guests[0]!.competitor_id, item },
      })
    );
  // The prize-giving is over: the screens show the results.
  await ok(
    await request.patch(`${BASE}/api/competitions/${id}`, { data: { results_revealed: true } })
  );
  return id;
}

test('until the prize-giving the overview is a plain result list by time, nothing of the guess', async ({
  page,
  request,
}) => {
  const id = await raceUnderWay(request);
  const hide = await request.patch(`${BASE}/api/competitions/${id}`, {
    data: { results_revealed: false },
  });
  expect(hide.ok(), await hide.text()).toBe(true);
  const body = await (await request.get(`${BASE}/api/competitions/${id}/guess-results`)).json();
  const json = JSON.stringify(body);
  expect(json).not.toMatch(/"(guess_ms|deviation_s|place|expected_finish_ms)":\d/);
  expect(json).toMatch(/"time_place":1/);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/competition/${id}/storskarm/oversikt`);
  const panel = page.getByTestId('ov-class');
  await expect(panel).toContainText('Prov Löparsson', { timeout: 20_000 });
  await expect(panel.locator('[data-testid^=ov-secret-]')).toContainText(
    'Resultaten avslöjas på prisutdelningen'
  );
  await expect(panel.locator('[data-testid^=ov-fastest-]')).toContainText('Snabbast hittills');
  await expect(panel).not.toContainText('Närmast');
  await expect(panel).not.toContainText('+');
});

test('panels beside the fika board, the floors, and settings kept in the link', async ({
  page,
  request,
}) => {
  const id = await raceUnderWay(request);
  const root = '[data-testid=ov-screen]';
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [1024, 768],
    // Opened on a phone to set it up: one column, the same floors.
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`/competition/${id}/storskarm/oversikt`);
    const panel = page.getByTestId('ov-class');
    await expect(panel).toContainText('H21', { timeout: 20_000 });
    await expect(panel.locator('[data-testid^=ov-leader-]')).toContainText('Närmast');
    await expect(panel.locator('[data-testid^=ov-worst-]')).toBeVisible();
    await expect(page.getByTestId('fika-seg').first()).toBeVisible();
    await expect(page.getByTestId('ov-screen')).not.toContainText('D21');
    // Every width a segment can take, with a two- and a three-digit count:
    // the label is whole or left out, never cut.
    const cut = await page
      .getByTestId('fika-seg')
      .first()
      .evaluate((seg) => {
        const n = seg.querySelector('.n')!;
        const out: string[] = [];
        // The bar grows with an animation; measure the width set, not a frame of it.
        seg.style.transition = 'none';
        for (const count of ['88', '888'])
          for (let w = 20; w <= 200; w += 2) {
            n.textContent = count;
            seg.style.flex = `0 0 ${w}px`;
            if (seg.scrollWidth > seg.clientWidth + 1) out.push(`${count} at ${w}px`);
          }
        seg.style.flex = '';
        seg.style.transition = '';
        return out;
      });
    expect(cut).toEqual([]);
    expect(await smallText(page, { root })).toEqual([]);
    expect(await smallTargets(page, { root })).toEqual([]);
    // A fika label is whole or left out: never cut by its segment.
    const clipped = await page
      .getByTestId('fika-seg')
      .evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.dataset['item'])
      );
    expect(clipped).toEqual([]);
    // Nothing runs off the side of the screen.
    expect(
      await page.getByTestId('ov-screen').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    ).toBe(true);
  }

  await page.getByTestId('ov-settings-open').click();
  expect(await smallText(page, { root: '[data-testid=ov-settings]' })).toEqual([]);
  expect(await smallTargets(page, { root: '[data-testid=ov-settings]' })).toEqual([]);
  await page.getByTestId('ov-set-fika').uncheck();
  await expect(page).toHaveURL(/\?fika=0$/);
  await expect(page.getByTestId('ov-fika')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('ov-class')).toContainText('H21', { timeout: 20_000 });
  await expect(page.getByTestId('ov-fika')).toHaveCount(0);
});

/** Lines and fika rows that reach below their panel: cut off on a TV. */
const cutOff = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const below = (el: Element, box: Element) =>
      el.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom + 1;
    const body = document.querySelector('[data-testid=ov-fika] .fika-body')!;
    for (const r of document.querySelectorAll('[data-testid=fika-row]'))
      if (below(r, body)) out.push(`fika: ${r.textContent!.trim().slice(0, 20)}`);
    for (const lines of document.querySelectorAll('[data-testid^=ov-lines-]'))
      for (const l of lines.querySelectorAll('.line'))
        if (below(l, lines)) out.push(`line: ${l.textContent!.trim().slice(0, 20)}`);
    return out;
  });

for (const [width, height] of [
  [1920, 1080],
  [1366, 768],
] as const)
  test(`at ${width}×${height} a long class and fika board page by what fits`, async ({
    page,
    request,
  }) => {
    const id = await raceUnderWay(request, { runners: 20, guests: 12 });
    await page.setViewportSize({ width, height });
    await page.goto(`/competition/${id}/storskarm/oversikt`);
    const fikaMark = page.getByTestId('ov-page-fika');
    const classMark = page.locator('[data-testid^=ov-page-]:not([data-testid=ov-page-fika])');
    await expect(fikaMark).toHaveText(/^1\/[2-9]$/, { timeout: 20_000 });
    await expect(classMark).toHaveText(/^1\/[2-9]$/);
    // Full pages, and nothing below the panel's edge.
    await expect.poll(() => cutOff(page)).toEqual([]);
    expect(await page.getByTestId('fika-row').count()).toBeGreaterThan(4);
    expect(await page.locator('[data-testid^=ov-lines-] .line').count()).toBeGreaterThan(8);
    // The next turn shows the next page, measured the same way.
    await expect(fikaMark).toHaveText(/^2\//, { timeout: 20_000 });
    await expect(classMark).toHaveText(/^2\//);
    await expect.poll(() => cutOff(page)).toEqual([]);
  });
