// tests/e2e/helpers/clocks.ts
// Authored for lool. Not ported from upstream.
//
// Setting control clocks needs a reader, so the station-clock routes are
// mocked with synthetic controls. prepareClocks lists three controls (one
// set, one only read and off, one unknown), sets a fourth and leaves the
// result, the reader warning and the list showing; prepareClocksAsleep
// answers a read with a control that is asleep.
import { expect, type Page } from '@playwright/test';

const AT = Date.UTC(2026, 11, 13, 8, 30);
const base = { uncertainty_ms: 40, clock_offset_min: 60 };
const ENTRIES = [
  {
    ...base,
    event_type: 'station_clock_set',
    station_code: 31,
    offset_before_ms: 3_200,
    offset_ms: 20,
    outcome: 'set',
    at_ms: AT,
  },
  {
    ...base,
    event_type: 'station_clock_checked',
    station_code: 32,
    offset_ms: -64_000,
    at_ms: AT + 60_000,
  },
  {
    ...base,
    event_type: 'station_clock_set',
    station_code: 33,
    offset_before_ms: 900,
    offset_ms: null,
    uncertainty_ms: null,
    outcome: 'unknown',
    at_ms: AT + 120_000,
  },
];
const SET = {
  ...base,
  event_type: 'station_clock_set',
  station_code: 34,
  offset_before_ms: -1_500,
  offset_ms: 10,
  outcome: 'set',
  at_ms: AT + 180_000,
  reader_mode_unknown: true,
};

async function mock(page: Page, post: { status: number; json: object }): Promise<void> {
  await page.route(/\/api\/competitions\/[^/]+\/station-clock/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { entries: ENTRIES, clock_offset_min: 60 } })
      : route.fulfill(post)
  );
  await page.reload();
  await expect(page.getByTestId('clocks-row')).toHaveCount(3);
}

export async function prepareClocks(page: Page): Promise<void> {
  await mock(page, { status: 200, json: SET });
  await page.getByTestId('clocks-set').click();
  await expect(page.getByTestId('clocks-result')).toContainText('Klockan stämmer');
  await expect(page.getByTestId('clocks-reader-mode')).toBeVisible();
  await expect(page.getByTestId('clocks-row')).toHaveCount(4);
}

export async function prepareClocksAsleep(page: Page): Promise<void> {
  await mock(page, { status: 503, json: { error: 'station_asleep' } });
  await page.getByTestId('clocks-check').click();
  await expect(page.getByTestId('clocks-error')).toContainText('Kontrollen svarar inte');
}
