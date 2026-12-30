// Authored for lool. Not ported from upstream.
//
// Issue #37: opening a competition never moves the card readers from another
// one. A simulated read or punch without competition_id is stored where a
// reader's would be. The readers' competition is one value for the whole
// server, so this file runs serially and after the others
// (playwright.config.ts).

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { BASE, seedCompetition } from './helpers/seed.ts';
import { readoutSubscribed } from './helpers/readout.ts';

test.describe.configure({ mode: 'serial' });

const ACTIVE = `${BASE}/api/sessions/active-competition`;
const ANNA = 7_524_126;
const CIA = 1_083_339;

async function active(request: APIRequestContext): Promise<string | null> {
  const res = await request.get(ACTIVE);
  return ((await res.json()) as { competition_id: string | null }).competition_id;
}

/** Two stages, started, with the readers on A. */
async function twoStages(request: APIRequestContext) {
  const stamp = Date.now();
  const names = { a: `Etapp ett ${stamp}`, b: `Etapp två ${stamp}` };
  const b = (await seedCompetition(request, { controls: 3, name: names.b })).competitionId;
  const a = (await seedCompetition(request, { controls: 3, name: names.a })).competitionId;
  return { a, b, names };
}

/** Open a page and let it say what it wants of the readers. */
async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
}

/** A card put in the reader: no competition named. */
async function readCard(request: APIRequestContext, card: number): Promise<string> {
  const res = await request.post(`${BASE}/api/__dev/simulate-read`, {
    data: { card_number: card, card_type: 'SI10', punches: [] },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { competition_id: string }).competition_id;
}

async function punchRadio(request: APIRequestContext, card: number): Promise<string> {
  const res = await request.post(`${BASE}/api/__dev/simulate-radio`, {
    data: { card_number: card, control_code: 31, time_ms: Date.now() },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { competition_id: string }).competition_id;
}

test('opening and reloading another competition leaves reads and punches in A', async ({
  page,
  context,
  request,
}) => {
  const { a, b } = await twoStages(request);
  const subscribed = readoutSubscribed(page);
  await open(page, `/competition/${a}/readout`);
  await subscribed;

  const other = await context.newPage();
  await open(other, `/competition/${b}/runners`);
  expect(await readCard(request, ANNA)).toBe(a);
  expect(await punchRadio(request, CIA)).toBe(a);
  await expect(page.getByTestId('card-number').first()).toHaveText(String(ANNA));

  await other.reload();
  await other.waitForLoadState('networkidle');
  expect(await active(request)).toBe(a);
  await expect(page.getByTestId('readers-elsewhere')).toHaveCount(0);
});

test('readout for B says the readers are on A; switching moves them and A says so', async ({
  page,
  context,
  request,
}) => {
  const { a, b, names } = await twoStages(request);
  await open(page, `/competition/${a}/readout`);

  const other = await context.newPage();
  const subscribed = readoutSubscribed(other);
  await open(other, `/competition/${b}/readout`);
  await subscribed;
  const notice = other.getByTestId('readers-elsewhere');
  await expect(notice).toContainText(names.a);
  // The header keeps showing the competition on screen.
  await expect(other.getByTestId('active-comp-pill')).toContainText(names.b);
  await expect(other.getByTestId('active-comp-readers')).toContainText(names.a);

  await other.getByTestId('readers-switch').click();
  await expect(notice).toHaveCount(0);
  expect(await readCard(request, ANNA)).toBe(b);
  await expect(other.getByTestId('card-number').first()).toHaveText(String(ANNA));
  // The tab already open for A notices by itself.
  await expect(page.getByTestId('readers-elsewhere')).toContainText(names.b);
});

test('registration and the guess desk say so too', async ({ page, request }) => {
  const { a, b, names } = await twoStages(request);
  for (const screen of ['registration', 'gissa']) {
    await open(page, `/competition/${b}/${screen}`);
    await expect(page.getByTestId('readers-elsewhere')).toContainText(names.a);
    expect(await active(request)).toBe(a);
  }
});

test('with no active competition, opening one makes it active', async ({ page, request }) => {
  const { b } = await twoStages(request);
  expect((await request.delete(ACTIVE)).status()).toBe(200);
  await open(page, `/competition/${b}/readout`);
  await expect.poll(() => active(request)).toBe(b);
  await expect(page.getByTestId('readers-elsewhere')).toHaveCount(0);
});

test('a computer that may not switch: no button, and Starta acts on the one on screen', async ({
  page,
  request,
}) => {
  const { a, b, names } = await twoStages(request);
  // A third stage, not yet started.
  const c = (await seedCompetition(request, { controls: 3, start: false, name: `${names.b} c` }))
    .competitionId;
  await request.post(ACTIVE, { data: { competition_id: a } });
  await page.route('**/api/sessions/active-competition', (r) =>
    r.request().method() === 'GET'
      ? r.continue()
      : r.fulfill({ status: 403, json: { error: 'operator_only' } })
  );
  await open(page, `/competition/${c}/readout`);
  await page.getByTestId('start-race-btn').click();
  const started = page.waitForResponse((r) => r.url().endsWith('/start-race'));
  await page.getByTestId('start-race-confirm').click();
  expect((await started).url()).toContain(`/competitions/${c}/start-race`);
  await expect(page.getByTestId('readers-elsewhere')).toContainText(names.a);
  await expect(page.getByTestId('readers-switch')).toHaveCount(0);
});

test('at 375 px the notice fits and its button is a full target', async ({
  page,
  request,
}, testInfo) => {
  const { b } = await twoStages(request);
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page, `/competition/${b}/readout`);
  const notice = page.getByTestId('readers-elsewhere');
  await expect(notice).toBeVisible();
  const box = (await notice.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  const button = (await page.getByTestId('readers-switch').boundingBox())!;
  expect(button.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath('notice-375.png') });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath('notice-1280.png') });
});
