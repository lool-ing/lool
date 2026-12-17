// Authored for lool. Not ported from upstream.
//
// The prize-giving presentation against the real edge (ADR-0019): clicking
// through to the last slide publishes the results. Synthetic data: the IOF
// sample entry list, H21 guessing, D21 as the fika class.
import { test, expect } from './helpers/test.ts';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';

test('clicking through to the last slide publishes the results', async ({ page, request }) => {
  const { competitionId: id } = await seedCompetition(request, { controls: 2, start: false });
  const ok = async (res: Awaited<ReturnType<typeof request.get>>) =>
    expect(res.ok(), await res.text()).toBe(true);
  await ok(
    await request.patch(`${BASE}/api/competitions/${id}`, {
      data: { result_form: 'guess_time', theme: 'jul' },
    })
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
  const { competitors } = (await (
    await request.get(`${BASE}/api/competitions/${id}/competitors`)
  ).json()) as {
    competitors: Array<{ id: string; class_id: string | null; card_number: number | null }>;
  };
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
  await ok(
    await request.post(`${BASE}/api/competitions/${id}/common-start`, {
      data: { start_time_ms: Date.UTC(2026, 9, 9, 10) - competition.clock_offset_min * 60_000 },
    })
  );
  await ok(await request.post(`${BASE}/api/competitions/${id}/start-race`));
  for (const [c, s] of [
    [h21[0]!, 31 * 60],
    [h21[1]!, 33 * 60 + 30],
  ] as const)
    await simulateRead(request, id, c.card_number!, [31, 32], { start: 36000, finish: 36000 + s });

  const results = async () =>
    (await (await request.get(`${BASE}/api/competitions/${id}/guess-results`)).json()) as {
      results_revealed?: boolean;
    };
  expect((await results()).results_revealed).toBeFalsy();

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/competition/${id}/prisutdelning`);
  const slide = page.getByTestId('prize-slide');
  await expect(slide).toHaveAttribute('data-kind', 'title', { timeout: 20_000 });
  // The order the organiser asked for: places, the winners together, then
  // next year's organisers last, before the numbers.
  const kinds: string[] = [];
  for (let i = 0; i < 40 && (await slide.getAttribute('data-kind')) !== 'last'; i++) {
    const kind = (await slide.getAttribute('data-kind'))!;
    if (kinds.at(-1) !== kind) kinds.push(kind);
    await (i % 2 === 0 ? slide.click() : page.keyboard.press('ArrowRight'));
  }
  expect(kinds.filter((k) => k !== 'fika-title' && !k.startsWith('fika'))).toEqual([
    'title',
    'place',
    'winners',
    'drum',
    'organiser',
    'organisers',
    'results',
  ]);
  await expect(page.getByTestId('prize-last')).toBeVisible();
  await expect(page.getByTestId('prize-published')).toBeVisible();
  expect((await results()).results_revealed).toBe(true);
});
