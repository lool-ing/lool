// tests/e2e/helpers/clocks.ts
// Authored for lool. Not ported from upstream.
//
// Setting control clocks needs a reader, so the station-clock routes are
// mocked with synthetic controls. prepareClocks lists five course controls
// (one set, one only read and off, one unknown, one set two days ago and so
// due, one not read) and a start unit, starts the
// automatic mode, which sets the fourth, and leaves it running with the
// result and the list showing; prepareClocksAsleep answers a read with a
// control that is asleep, and the reader not confirmed back.
import { expect, type Page } from '@playwright/test';

// Recent: a set more than a day old is due, not agreeing.
const AT = Date.now() - 30 * 60_000;
const base = { uncertainty_ms: 40, clock_offset_min: 60 };
const ENTRIES = [
  {
    ...base,
    event_type: 'station_clock_checked',
    station_code: 1,
    serial_number: 500_101,
    mode: 0x03,
    offset_ms: 40,
    at_ms: AT - 60_000,
  },
  {
    ...base,
    event_type: 'station_clock_set',
    station_code: 31,
    serial_number: 500_131,
    mode: 0x32,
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
  {
    ...base,
    event_type: 'station_clock_set',
    station_code: 35,
    serial_number: 500_135,
    mode: 0x32,
    offset_before_ms: 2_000,
    offset_ms: 30,
    outcome: 'set',
    at_ms: AT - 2 * 86_400_000,
  },
];
const SET = {
  ...base,
  event_type: 'station_clock_set',
  station_code: 34,
  serial_number: 500_134,
  mode: 0x32,
  offset_before_ms: -1_500,
  offset_ms: 10,
  outcome: 'set',
  at_ms: AT + 180_000,
  reader_mode_unknown: false,
};

const PROBE = {
  station_code: 34,
  serial_number: 500_134,
  mode: 0x32,
  offset_ms: 10,
  uncertainty_ms: 40,
  clock_offset_min: 60,
  reader_mode_unknown: false,
};

async function mock(page: Page, post: { status: number; json: object }): Promise<void> {
  await page.route(/\/api\/competitions\/[^/]+\/station-clock/, (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const json = {
        entries: ENTRIES,
        clock_offset_min: 60,
        course_controls: [31, 32, 33, 34, 35],
      };
      return route.fulfill({ json });
    }
    return route.fulfill(req.url().endsWith('/probe') ? { json: PROBE } : post);
  });
  await page.reload();
  await expect(page.getByTestId('clocks-row')).toHaveCount(6);
  await expect(page.getByTestId('clocks-list')).toContainText('Start 1');
  await expect(page.getByTestId('clocks-list')).toContainText('dags att ställa');
}

export async function prepareClocks(page: Page): Promise<void> {
  await mock(page, { status: 200, json: SET });
  await page.getByTestId('clocks-start').click();
  await expect(page.getByTestId('clocks-result')).toContainText('Ställningen är bekräftad');
  await expect(page.getByTestId('clocks-auto')).toContainText('Kontroll 34 är klar');
  await expect(page.getByTestId('clocks-progress')).toContainText('2 av 5');
  await expect(page.getByTestId('clocks-stop')).toBeVisible();
}

export async function prepareClocksAsleep(page: Page): Promise<void> {
  await mock(page, { status: 503, json: { error: 'station_asleep', reader_mode_unknown: true } });
  await page.getByTestId('clocks-check').click();
  await expect(page.getByTestId('clocks-error')).toContainText('Kontrollen svarar inte');
  await expect(page.getByTestId('clocks-reader-mode')).toBeVisible();
}
