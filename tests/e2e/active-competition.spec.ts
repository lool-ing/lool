// Authored for lool. Not ported from upstream.
//
// Issue #37: opening a competition never moves the card readers from another
// one. A simulated read or punch without competition_id is stored where a
// reader's would be. The readers' competition is one value for the whole
// server, so this file runs serially and after the others
// (playwright.config.ts).

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { BASE, seedCompetition, simulateRead } from './helpers/seed.ts';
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

  await other.getByTestId('readers-switch').press('Enter');
  await expect(notice).toHaveCount(0);
  const here = other.getByTestId('readers-here');
  await expect(here).toHaveText('Avläsningar går nu hit.');
  // The button had the focus; it goes to what is said instead of the page's top.
  expect(await here.evaluate((el) => document.activeElement === el.parentElement)).toBe(true);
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

for (const [what, button, started] of [
  ['start-race', 'start-race', false],
  ['reset-race', 'reset-race', true],
] as const)
  test(`${what} during a slow start-up acts on the address, not on what the tab showed before`, async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    const seed = async (name: string) =>
      (await seedCompetition(request, { controls: 3, start: started, name: `${name} ${stamp}` }))
        .competitionId;
    const b = await seed('Etapp två');
    const a = await seed('Etapp ett');
    await page.addInitScript((id) => sessionStorage.setItem('lool.viewedCompetition', id), a);
    // Who has the readers is not answered until the end.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route('**/api/sessions/active-competition', async (r) => {
      await held;
      await r.continue();
    });
    await page.goto(`/competition/${b}/readout`);
    await page.getByTestId(`${button}-btn`).click();
    const sent = page.waitForRequest((r) => r.url().endsWith(`/${what}`) && r.method() === 'POST');
    await page.getByTestId(`${button}-confirm`).click();
    expect((await sent).url()).toContain(`/competitions/${b}/${what}`);
    await expect(page.getByTestId('active-comp-pill')).toContainText(`Etapp två ${stamp}`);
    release();
    await expect(page.getByTestId('readers-elsewhere')).toContainText(`Etapp ett ${stamp}`);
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

test('a bridge status that never answers does not stop the check of who has the readers', async ({
  page,
  request,
}) => {
  const { a, b, names } = await twoStages(request);
  await page.route('**/api/bridge/status', () => {
    /* never answered */
  });
  // The page's own first check is over: only the poll can see what comes next.
  const claimed = page.waitForResponse(
    (r) => r.url() === ACTIVE && r.request().method() === 'POST'
  );
  await page.goto(`/competition/${a}/readout`);
  await claimed;
  await expect(page.getByTestId('active-comp-pill')).toContainText(names.a);
  await request.post(ACTIVE, { data: { competition_id: b } });
  await expect(page.getByTestId('readers-elsewhere')).toContainText(names.b, { timeout: 15_000 });
});

/** Choose a competition in the sidebar pill: it goes to its readout. */
async function choose(page: Page, name: string): Promise<void> {
  await page.getByTestId('active-comp-pill').click();
  await page.getByTestId('active-comp-panel').getByRole('option', { name }).click();
  await expect(page.getByTestId('active-comp-pill')).toContainText(name);
}

/** Follow a link inside the app: the same route keeps its component. */
async function follow(page: Page, href: string): Promise<void> {
  await page.evaluate((to) => {
    const a = document.createElement('a');
    a.href = to;
    document.body.append(a);
    a.click();
  }, href);
  await page.waitForURL(`**${href}`);
  await page.waitForLoadState('networkidle');
}

test('one tab: the pill goes from A to B, Byt hit moves the readers, B shows the read', async ({
  page,
  request,
}) => {
  const { a, b, names } = await twoStages(request);
  await open(page, `/competition/${a}/readout`);
  // Before the click: B's socket opens with its page.
  const subscribed = readoutSubscribed(page);
  await choose(page, names.b);
  await page.waitForURL(`**/competition/${b}/readout`);
  // Choosing moved nothing.
  expect(await active(request)).toBe(a);
  await page.getByTestId('readers-switch').click();
  await expect(page.getByTestId('readers-elsewhere')).toHaveCount(0);
  await subscribed;
  expect(await readCard(request, ANNA)).toBe(b);
  await expect(page.getByTestId('card-number').first()).toHaveText(String(ANNA));
});

test('registration for another competition listens to that one', async ({ page, request }) => {
  const { a, b } = await twoStages(request);
  // An old read: the desk ignores it, but the server's replay of it says that
  // B's subscription is in place. A read before that never reaches the desk.
  await simulateRead(request, b, ANNA, []);
  await open(page, `/competition/${a}/registration`);
  const subscribed = readoutSubscribed(page);
  await follow(page, `/competition/${b}/registration`);
  await subscribed;
  await expect(page.getByTestId('walkup-modal')).toHaveCount(0);
  await simulateRead(request, b, 9_999_999, []);
  await expect(page.getByTestId('walkup-modal')).toBeVisible();
});

test('Ny tävling and Avbryt leaves the competition on screen', async ({ page, request }) => {
  const { b, names } = await twoStages(request);
  await open(page, `/competition/${b}/readout`);
  await page.locator('.sidebar').getByText('Tävlingar', { exact: true }).click();
  await page.getByTestId('open-wizard').first().click();
  await page.getByTestId('wiz-cancel').click();
  await expect(page.getByTestId('active-comp-pill')).toContainText(names.b);
});

test('a competition deleted elsewhere leaves none on screen, not another one', async ({
  page,
  request,
}) => {
  await twoStages(request);
  const name = `Tom ${Date.now()}`;
  const made = await request.post(`${BASE}/api/competitions`, {
    data: { name, date: '2026-10-09' },
  });
  const { id } = (await made.json()) as { id: string };
  await open(page, `/competition/${id}/readout`);
  await page.locator('.sidebar').getByText('Tävlingar', { exact: true }).click();
  await expect(page.getByTestId('active-comp-pill')).toContainText(name);
  expect((await request.delete(`${BASE}/api/competitions/${id}`)).status()).toBe(204);
  await expect(page.getByTestId('active-comp-pill').locator('.name')).toHaveText(
    'Ingen tävling vald',
    { timeout: 10_000 }
  );
});
