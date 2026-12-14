// Authored for lool. Not ported from upstream.
//
// Live-results view e2e.
//
//   1. **live update via WS**: navigate to /competition/:id/results,
//      simulate a card_read for an EntryList competitor, assert their row
//      shows up in the table with the right name + a .new flash class
//      within 5s. The projection store debounce is 50ms so the
//      results_update envelope lands almost immediately after the read.
//
//   2. **fullscreen toggle**: press F → the view gains data-fullscreen
//      ="true" + the res-fs class; the projector-mode layout is active.
//      Press F again → goes back to normal.
//
// Test isolation: serial (shares the bridge DB with the other e2e
// specs).

import { test, expect } from './helpers/test.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

// The failed results load this spec provokes.
test.use({ expectedErrors: /^GET \S+\/results → 500$|^GET \S+\/api\/competitions\/[^/]+ → 500$/ });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COURSEDATA_FIXTURE = path.resolve(
  __dirname,
  '../../apps/edge/test/fixtures/iof30-coursedata-sample.xml'
);
const ENTRYLIST_FIXTURE = path.resolve(
  __dirname,
  '../../apps/edge/test/fixtures/iof30-entrylist-sample.xml'
);

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:5174';

async function setup(
  request: import('@playwright/test').APIRequestContext
): Promise<{ competitionId: string }> {
  const created = await request.post(`${BASE}/api/competitions`, {
    data: { name: `Results E2E ${Date.now()}`, date: '2026-05-19' },
  });
  expect(created.status()).toBe(201);
  const competitionId = ((await created.json()) as { id: string }).id;

  const courseDataBuf = await readFile(COURSEDATA_FIXTURE);
  const cdRes = await request.post(`${BASE}/api/competitions/${competitionId}/import`, {
    multipart: {
      file: { name: 'coursedata.xml', mimeType: 'application/xml', buffer: courseDataBuf },
    },
  });
  expect(cdRes.status()).toBe(201);

  const entryListBuf = await readFile(ENTRYLIST_FIXTURE);
  const elRes = await request.post(`${BASE}/api/competitions/${competitionId}/import`, {
    multipart: {
      file: { name: 'entrylist.xml', mimeType: 'application/xml', buffer: entryListBuf },
    },
  });
  expect(elRes.status()).toBe(201);

  const setActive = await request.post(`${BASE}/api/sessions/active-competition`, {
    data: { competition_id: competitionId },
  });
  expect(setActive.status()).toBe(200);

  // Race-phase gate: flip out of pre-race so the
  // simulate-read events trigger the results_update broadcast we assert
  // on. Pre-race reads land in history as identity-only scans (status
  // PEND) and the projection's results channel stays quiet.
  const startRace = await request.post(`${BASE}/api/competitions/${competitionId}/start-race`);
  expect([200, 201]).toContain(startRace.status());

  return { competitionId };
}

async function simulateRead(
  request: import('@playwright/test').APIRequestContext,
  competitionId: string,
  cardNumber: number
): Promise<void> {
  const res = await request.post(`${BASE}/api/__dev/simulate-read`, {
    data: {
      competition_id: competitionId,
      card_number: cardNumber,
      card_type: 'SI10',
      punches: [
        { control_code: 31, time_ms: 35_000 },
        { control_code: 32, time_ms: 78_000 },
        { control_code: 33, time_ms: 140_000 },
      ],
    },
  });
  expect(res.status()).toBe(201);
}

test('live results update via WS results_update on simulate-read', async ({ page, request }) => {
  const { competitionId } = await setup(request);

  await page.goto(`/competition/${competitionId}/results`);
  await expect(page.getByTestId('results-view')).toBeVisible();
  await expect(page.getByTestId('results-table').first()).toBeVisible();

  // Capture the millisecond updatedAtMs hook before the read so we can
  // assert it changes on the live update. The visible header
  // label is HH:MM:SS only — an update arriving in the same wall-clock
  // second produces identical visible text and flakes. The
  // `data-updated-ms` attribute on `[data-testid=results-view]` carries
  // the underlying millisecond timestamp from `onResultsFull` /
  // `onResultsUpdate`, which always advances.
  const view = page.getByTestId('results-view');
  const updatedBefore = (await view.getAttribute('data-updated-ms')) ?? '';

  // Simulate-read Anna's card. The projection recomputes (50ms debounce)
  // and broadcasts results_update on results:<id>.
  await simulateRead(request, competitionId, 7_524_126);

  // Anna's row appears in the results table within 5s.
  const row = page.getByTestId('results-row-name').filter({ hasText: 'Anna' });
  await expect(row.first()).toBeVisible({ timeout: 5_000 });

  // The millisecond timestamp advanced.
  await expect
    .poll(async () => (await view.getAttribute('data-updated-ms')) ?? '', {
      timeout: 5_000,
    })
    .not.toBe(updatedBefore);
});

test('F key toggles fullscreen / projector mode', async ({ page, request }) => {
  const { competitionId } = await setup(request);

  await page.goto(`/competition/${competitionId}/results`);
  const view = page.getByTestId('results-view');
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute('data-fullscreen', 'false');
  // The key handler is attached on mount; the tabs show once the page loaded.
  await expect(page.getByTestId('class-tab').first()).toBeVisible({ timeout: 20_000 });

  // Press F → projector mode active. We focus the body first so the
  // keydown isn't routed to an input (none exist on this view but be
  // explicit about the contract).
  await page.locator('body').focus();
  await page.keyboard.press('f');

  await expect(view).toHaveAttribute('data-fullscreen', 'true', { timeout: 2_000 });

  // Press F again → exits projector mode.
  await page.keyboard.press('f');
  await expect(view).toHaveAttribute('data-fullscreen', 'false', { timeout: 2_000 });
});

test('a failed results load shows the error and a retry that loads', async ({ page, request }) => {
  const { competitionId } = await setup(request);
  let failing = true;
  await page.routeWebSocket(/\/ws/, () => {}); // a live push would clear the error itself
  await page.route('**/api/competitions/*/results', (route) =>
    failing ? route.fulfill({ status: 500, json: { error: 'boom' } }) : route.fallback()
  );
  await page.goto(`/competition/${competitionId}/results`);
  const alert = page.getByRole('alert').filter({ hasText: 'Kunde inte hämta resultaten.' });
  await expect(alert).toBeVisible({ timeout: 20_000 });
  failing = false;
  await alert.getByRole('button', { name: 'Försök igen' }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByTestId('results-row').first()).toBeVisible();
});

test('an empty class says so in plain words', async ({ page, request }) => {
  const { competitionId } = await setup(request);
  await page.routeWebSocket(/\/ws/, () => {}); // no live socket to fill the class
  await page.route('**/api/competitions/*/results', (route) =>
    route.fulfill({ json: { competition_id: competitionId, classes: [] } })
  );
  await page.goto(`/competition/${competitionId}/results`);
  await page.getByTestId('class-tab').first().click({ timeout: 20_000 });
  await expect(page.getByText('Inga löpare i klassen ännu.')).toBeVisible();
  await expect(page.getByText('Inga deltagare ännu.')).toHaveCount(0);
});

test('the class tab is kept in the url and survives a reload', async ({ page, request }) => {
  const { competitionId } = await setup(request);
  const info = (await (await request.get(`${BASE}/api/competitions/${competitionId}`)).json()) as {
    classes: { id: string; name: string }[];
  };
  const cls = info.classes[1]!;
  await page.goto(`/competition/${competitionId}/results`);
  const tab = page.getByTestId('class-tab').filter({ hasText: cls.name });
  await tab.click({ timeout: 20_000 });
  await expect(page).toHaveURL(new RegExp(`[?&]klass=${cls.id}`));
  await page.reload();
  await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
  await page.getByTestId('class-tab-all').click();
  await expect(page).not.toHaveURL(/klass=/);
  // An unknown class id falls back to all classes.
  await page.goto(`/competition/${competitionId}/results?klass=nope`);
  await expect(page.getByTestId('class-tab-all')).toHaveAttribute('aria-selected', 'true', {
    timeout: 20_000,
  });
});

test('Ctrl+F is left to the browser; F alone still toggles fullscreen', async ({
  page,
  request,
}) => {
  const { competitionId } = await setup(request);
  await page.goto(`/competition/${competitionId}/results`);
  const view = page.getByTestId('results-view');
  await expect(page.getByTestId('class-tab').first()).toBeVisible({ timeout: 20_000 });
  const prevented = await page.evaluate(() => {
    const ev = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await expect(view).not.toHaveAttribute('data-fullscreen', 'true');
  await page.locator('body').focus();
  await page.keyboard.press('f');
  await expect(view).toHaveAttribute('data-fullscreen', 'true', { timeout: 2_000 });
});

test('in fullscreen the status pill is at least 18 px', async ({ page, request }) => {
  const { competitionId } = await setup(request);
  await page.goto(`/competition/${competitionId}/results`);
  const view = page.getByTestId('results-view');
  await expect(view).toBeVisible();
  await expect(page.getByTestId('class-tab').first()).toBeVisible({ timeout: 20_000 });
  await page.locator('body').focus();
  await page.keyboard.press('f');
  await expect(view).toHaveAttribute('data-fullscreen', 'true', { timeout: 2_000 });
  const pill = page.locator('.res-table .status').first();
  await expect(pill).toBeVisible({ timeout: 20_000 });
  const px = await pill.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(px).toBeGreaterThanOrEqual(18);
  await expect(page.getByTestId('results-fullscreen-toggle')).toHaveText(/Avsluta helskärm/);
});

test('a live push after a failed load clears the error and shows the rows', async ({
  page,
  request,
}) => {
  const { competitionId } = await setup(request);
  await page.route('**/api/competitions/*/results', (route) =>
    route.fulfill({ status: 500, json: { error: 'boom' } })
  );
  await page.goto(`/competition/${competitionId}/results`);
  // The socket's first message (results_full) arrives after the failed load.
  await expect(page.getByTestId('results-row').first()).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole('alert').filter({ hasText: 'Kunde inte hämta resultaten.' })
  ).toHaveCount(0);
});

test('a live push cannot hide the retry when the class list failed to load', async ({
  page,
  request,
}) => {
  const { competitionId } = await setup(request);
  let toPage: ((msg: string) => void) | null = null;
  await page.routeWebSocket(/\/ws/, (ws) => {
    toPage = (msg) => ws.send(msg);
  });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  await page.route(new RegExp(`/api/competitions/${competitionId}$`), async (route) => {
    if (held) await gate;
    await route.fulfill({ status: 500, json: { error: 'boom' } });
  });
  await page.goto(`/competition/${competitionId}/results`);
  const alert = page.getByRole('alert').filter({ hasText: 'Kunde inte hämta resultaten.' });
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => toPage !== null).toBe(true);
  held = true;
  await alert.getByRole('button', { name: 'Försök igen' }).click();
  // A live push lands while the retry is in flight, then the retry fails.
  toPage!(
    JSON.stringify({
      type: 'results_full',
      channel: 'x',
      seq: 1,
      payload: { classes: [], pending_unknown_cards: [] },
    })
  );
  release();
  await expect(alert).toBeVisible();
});
