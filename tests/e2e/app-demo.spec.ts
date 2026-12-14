// Authored for lool. Not ported from upstream.
//
// The public app demo as built (docs/app, from
// `pnpm --filter @lool-ing/web build:demo`): the whole app on a recording
// of the real server. Every screen loads only what was recorded and logs no
// error, the readout shows each card as it comes, a write is refused in
// plain words, a reload of a screen comes back to it, and the speaker demo
// in another tab follows the cards. Served from disk as GitHub Pages serves
// docs/, with docs/404.html for any other address.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from './helpers/test.ts';

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs');
const APP = path.join(DOCS, 'app');
const SITE = 'http://demo.test';

interface Recording {
  competition_id: string;
  nodes: unknown[];
  bodies: unknown[];
  steps: Array<{ ws: number[] }>;
}

const expand = (r: Recording, v: unknown): unknown => {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => expand(r, x));
  const ref = (v as { $r?: unknown }).$r;
  if (typeof ref === 'number') return expand(r, r.nodes[ref]);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(r, x)]));
};

const recording = (): Recording =>
  JSON.parse(readFileSync(path.join(APP, 'recording.json'), 'utf-8')) as Recording;

/** What the shared fixture cannot see here: every answer is mocked, and the
 * demo answers the API inside the page. Files docs/ lacks (a page goes
 * through 404.html on purpose) and the screens' ApiError lines, but the
 * demo's own refusal of a write. */
const faults: string[] = [];
test.afterEach(() => expect(faults.splice(0)).toEqual([]));

/** The demo at `at` (under /app/), served as Pages serves docs/. */
async function open(page: Page, at: string): Promise<void> {
  faults.length = 0; // a late request of the test before
  await page.context().route(`${SITE}/**`, (route) => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.join(DOCS, p.endsWith('/') ? `${p}index.html` : p);
    if (existsSync(file)) return route.fulfill({ path: file });
    if (route.request().resourceType() !== 'document') faults.push(`missing from docs/: ${p}`);
    return route.fulfill({ status: 404, path: path.join(DOCS, '404.html') });
  });
  page.on('console', (m) => {
    const text = m.text();
    if (m.type() === 'error' && /\bApiError: /.test(text) && !text.includes('Demon sparar inget'))
      faults.push(text);
  });
  // ?to= as docs/404.html sends it; the reload test goes through the 404.
  await page.goto(`${SITE}/app/?to=${encodeURIComponent(`/${at}`)}`);
  await expect(page.getByTestId('demo-count')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('demo-play').click();
}

const misses = (page: Page): Promise<string[]> =>
  page.evaluate(
    () => (window as unknown as { demoReplay: { misses: string[] } }).demoReplay.misses
  );

test.skip(!existsSync(APP) && !process.env['CI'], 'build the demos first (build:demo)');

test('the readout shows every card of the day as it comes', async ({ page }) => {
  test.setTimeout(300_000);
  const rec = recording();
  const cards = rec.steps.slice(1).map((s) => {
    const read = s.ws
      .map((n) => expand(rec, rec.bodies[n]) as { type: string; payload: { card_number: number } })
      .find((e) => e.type === 'card_read')!;
    return read.payload.card_number;
  });
  await open(page, `competition/${rec.competition_id}/readout`);
  for (const [i, card] of cards.entries()) {
    await page.getByTestId('demo-next').click();
    await expect(page.getByTestId('demo-count')).toHaveText(`Bricka ${i + 1} av ${cards.length}`);
    await expect(page.getByTestId('card-number')).toHaveText(String(card));
  }
  await expect(page.getByTestId('demo-next')).toBeDisabled();
  // The server was recorded outside dev mode: no simulate button.
  await expect(page.getByTestId('simulate-btn')).toHaveCount(0);
  expect(await misses(page)).toEqual([]);
});

test('every screen loads only what was recorded, mid-day', async ({ page }) => {
  test.setTimeout(120_000);
  const rec = recording();
  await open(page, `competition/${rec.competition_id}/info`);
  for (let i = 0; i < 60; i++) await page.getByTestId('demo-next').click();
  await expect(page.getByTestId('demo-count')).toHaveText(/^Bricka 60 av/);
  const items = page.locator('.nav-item:not([disabled])');
  const n = await items.count();
  expect(n).toBeGreaterThan(10);
  for (let i = 0; i < n; i++) {
    await items.nth(i).click();
    await expect(items.nth(i)).toHaveAttribute('aria-current', 'page');
    await page.waitForLoadState('networkidle');
  }
  // Results and the speaker board come from the recording too.
  await page.getByRole('button', { name: 'Resultat' }).click();
  await expect(page.getByText('Godkänd').first()).toBeVisible();
  await page.getByRole('button', { name: 'Speaker' }).click();
  await page.getByRole('button', { name: 'D21', exact: true }).click();
  await expect(page.getByText('Välj en eller flera klasser.')).toHaveCount(0);
  expect(await misses(page)).toEqual([]);
});

test("a visitor's first clicks: into the competition, a runner, the card register", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, '');
  for (let i = 0; i < 60; i++) await page.getByTestId('demo-next').click();
  await page.locator('main').getByText('Demotävlingen').first().click();
  await expect(page).toHaveURL(/\/app\/competition\/[^/]+\/readout$/);
  await page.locator('.nav-item', { hasText: 'Anmälda' }).click();
  await page.getByRole('button', { name: /Ej utläst/ }).click();
  await page.locator('main').getByRole('button').filter({ hasText: /\d{7}/ }).first().click();
  // An open dialog covers the demo bar, so the bar never hides its buttons.
  await expect(page.getByRole('dialog')).toBeVisible();
  const covered = await page.getByTestId('demo-bar').evaluate((bar) => {
    const r = bar.getBoundingClientRect();
    return !bar.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  expect(covered).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('.nav-item', { hasText: 'Kontroll' }).click();
  await page.getByRole('tab', { name: 'Brickregister' }).click();
  await page.waitForLoadState('networkidle');
  expect(await misses(page)).toEqual([]);
});

test('a write is refused in plain words', async ({ page }) => {
  const rec = recording();
  await open(page, `competition/${rec.competition_id}/readout`);
  await page.getByTestId('demo-next').click();
  await expect(page.getByTestId('card-number')).toBeVisible();
  for (const tab of await page.locator('[data-testid^="tpl-tab-"]').all()) await tab.click();
  await page.getByRole('button', { name: 'Redigera' }).first().click();
  await expect(page.getByRole('dialog')).toContainText('Redigera deltagare');
  await page.keyboard.press('Escape');
  await page
    .getByRole('button', { name: /Ändra status/ })
    .first()
    .click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Skriv ut kvitto' }).first().click();
  await page.getByText('Visa orsak').click();
  await expect(page.getByText('Demon sparar inget och skriver inte ut.')).toBeVisible();
  expect(await misses(page)).toEqual([]);
});

test('a reload of a screen comes back to it', async ({ page }) => {
  const rec = recording();
  const at = `competition/${rec.competition_id}/results`;
  await open(page, at);
  await page.reload();
  await expect(page.getByTestId('demo-count')).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(`${SITE}/app/${at}`);
  await expect(page.getByRole('button', { name: 'Resultat' })).toHaveAttribute(
    'aria-current',
    'page'
  );
});

test('a speaker demo opened alongside follows the cards', async ({ page, context }) => {
  const rec = recording();
  await open(page, `competition/${rec.competition_id}/readout`);
  const [speaker] = await Promise.all([
    context.waitForEvent('page'),
    page.getByTestId('demo-speaker').click(),
  ]);
  await expect(speaker).toHaveURL(`${SITE}/speaker-demo/`);
  // Its own clock paused: only the app moves it.
  await speaker.getByTestId('demo-play').click();
  for (let i = 0; i < 3; i++) await page.getByTestId('demo-next').click();
  const clock = new Date(rec.steps[3]!.at_ms + 120 * 60_000).toISOString().slice(11, 19);
  await expect(speaker.getByTestId('demo-clock')).toHaveText(clock);
});
