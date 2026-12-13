// Authored for lool. Not ported from upstream.
//
// node:test coverage for halfDayClockToMs, cardClockToEpochMs and
// firstAndLastPunches.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import type { HalfDayClock } from '@lool-ing/sportident';
import { halfDayClockToMs, cardClockToEpochMs, firstAndLastPunches } from './halfDayClockMath.ts';
import { clockToEpochMs } from '../time/competitionClock.ts';

/** Build a HalfDayClock from a "seconds since the day's midnight" scalar.
 * Wraps modulo 24h so the helper is safe for values >= 24h. */
function hd(totalSeconds: number): HalfDayClock {
  const wrapped = ((totalSeconds % (24 * 3600)) + 24 * 3600) % (24 * 3600);
  return {
    seconds_in_half_day: wrapped % (12 * 3600),
    half_day: wrapped < 12 * 3600 ? 0 : 1,
    weekday: null,
  };
}

describe('halfDayClockToMs', () => {
  test('test 1: midnight (00:00) → 0 ms', () => {
    assert.equal(halfDayClockToMs(hd(0)), 0);
  });

  test('test 2: noon (12:00) → 12 * 3600 * 1000', () => {
    assert.equal(halfDayClockToMs(hd(12 * 3600)), 12 * 3600 * 1000);
  });

  test('test 3: 00:30 → 30 * 60 * 1000', () => {
    assert.equal(halfDayClockToMs(hd(30 * 60)), 30 * 60 * 1000);
  });
});

// Card clocks on the competition clock (one fixed offset), anchored on the
// read time — like MeOS, no DST arithmetic.
describe('cardClockToEpochMs', () => {
  const DAY = '2026-10-03';
  const OFFSET = 120; // CEST, the default for DAY
  /** The epoch ms for `sec` after midnight on `day`'s competition clock. */
  const at = (sec: number, day = DAY): number => clockToEpochMs(day, sec, OFFSET);
  const place = (clock: HalfDayClock, card: string, read: number): number =>
    cardClockToEpochMs(clock, card, read, OFFSET);
  /** Raw card clock as an SI5 stores it: seconds in the half day, no PM bit. */
  const si5 = (sec: number): HalfDayClock => ({
    seconds_in_half_day: sec % (12 * 3600),
    half_day: 0,
    weekday: null,
  });

  test('SIAC punches 11:58 (AM) and 12:03 (PM) are 5 min apart', () => {
    const read = at(12 * 3600 + 10 * 60);
    const am = place(hd(11 * 3600 + 58 * 60), 'SIAC', read);
    const pm = place(hd(12 * 3600 + 3 * 60), 'SIAC', read);
    assert.equal(am, at(11 * 3600 + 58 * 60));
    assert.equal(pm - am, 5 * 60 * 1000);
  });

  test('SI5 start 11:50 + finish 00:20 (half_day 0) read at 12:25 → 30 min', () => {
    const read = at(12 * 3600 + 25 * 60);
    const start = place(si5(11 * 3600 + 50 * 60), 'SI5', read);
    const finish = place(si5(20 * 60), 'SI5', read);
    assert.equal(start, at(11 * 3600 + 50 * 60));
    assert.equal(finish - start, 30 * 60 * 1000);
  });

  test('PM card time read after midnight lands on the previous day', () => {
    const read = at(15 * 60, '2026-10-04');
    assert.equal(place(hd(23 * 3600 + 50 * 60), 'SIAC', read), at(23 * 3600 + 50 * 60));
  });

  test('midnight: 23:50 → 00:10 read at 00:15 is 20 min', () => {
    const read = at(15 * 60, '2026-10-04');
    const run = place(hd(10 * 60), 'SIAC', read) - place(hd(23 * 3600 + 50 * 60), 'SIAC', read);
    assert.equal(run, 20 * 60 * 1000);
  });

  test('a finish stamped slightly after the read time (station clock ahead) is not a day early', () => {
    const read = at(10 * 3600);
    assert.equal(place(hd(10 * 3600 + 30), 'SIAC', read), at(10 * 3600 + 30));
    assert.equal(place(si5(10 * 3600 + 30), 'SI5', read), at(10 * 3600 + 30));
  });

  test('the read time itself places as the read time', () => {
    const read = at(13 * 3600);
    assert.equal(place(hd(13 * 3600), 'SIAC', read), read);
  });
});

// SI stations don't switch DST and the card has no date or time zone: the
// times on the card are what count (MeOS oEvent::convertTimes). A DST night
// only matters through the read time, which anchors the date; the fixed
// offset gives every card time exactly one instant.
describe('cardClockToEpochMs on DST nights (Europe/Stockholm)', () => {
  const utc = (iso: string): number => Date.parse(iso);
  const clk = (h: number, m: number): HalfDayClock => hd(h * 3600 + m * 60);
  const run = (
    start: HalfDayClock,
    finish: HalfDayClock,
    read: number,
    offset: number,
    card = 'SIAC'
  ): number =>
    cardClockToEpochMs(finish, card, read, offset) - cardClockToEpochMs(start, card, read, offset);

  test('2026-10-25: station clock 02:50 → 03:10, read 03:15 CET → 20 min', () => {
    assert.equal(run(clk(2, 50), clk(3, 10), utc('2026-10-25T02:15:00Z'), 60), 20 * 60 * 1000);
  });

  test('2026-10-25: 02:50 in the repeated hour is one instant (+01:00)', () => {
    const read = utc('2026-10-25T02:15:00Z');
    assert.equal(cardClockToEpochMs(clk(2, 50), 'SIAC', read, 60), utc('2026-10-25T01:50:00Z'));
  });

  test('2026-03-29: station clock 01:50 → 03:10, read 03:20 CEST → 80 min', () => {
    assert.equal(run(clk(1, 50), clk(3, 10), utc('2026-03-29T01:20:00Z'), 120), 80 * 60 * 1000);
  });

  test('2026-03-29 on SI5 (no PM bit): same run → 80 min', () => {
    const read = utc('2026-03-29T01:20:00Z');
    assert.equal(run(clk(1, 50), clk(3, 10), read, 120, 'SI5'), 80 * 60 * 1000);
  });

  test('2026-10-25 (25 h day): a 12:00 punch read at 10:30 is the day before', () => {
    // 12:00 is after the read (+ skew), so it is yesterday's 12:00 at +01:00.
    const read = utc('2026-10-25T09:30:00Z'); // 10:30 CET
    assert.equal(cardClockToEpochMs(clk(12, 0), 'SIAC', read, 60), utc('2026-10-24T11:00:00Z'));
  });
});

describe('subsecond (subsec_256, 1/256 s) of start/finish clocks', () => {
  const withSub = (sec: number, subsec_256?: number): HalfDayClock => ({
    ...hd(sec),
    ...(subsec_256 === undefined ? {} : { subsec_256 }),
  });

  // Floor, not round: SPORTident.Communication 2.59.0 gives floor(n × 1000 / 256)
  // for all 256 values (simulated readout of siac-bench-001, 2026-10-08).
  test('halfDayClockToMs adds n × 1000 / 256 ms, floored: 0 → 0, 1 → 3, 2 → 7, 128 → 500, 255 → 996', () => {
    assert.equal(halfDayClockToMs(withSub(3600, 0)), 3_600_000);
    assert.equal(halfDayClockToMs(withSub(3600, 1)), 3_600_003);
    assert.equal(halfDayClockToMs(withSub(3600, 2)), 3_600_007);
    assert.equal(halfDayClockToMs(withSub(3600, 128)), 3_600_500);
    assert.equal(halfDayClockToMs(withSub(3600, 255)), 3_600_996);
    assert.equal(halfDayClockToMs(withSub(3600)), 3_600_000);
  });

  test('cardClockToEpochMs places the fraction on SI5 and other cards alike', () => {
    const readAt = Date.UTC(2026, 9, 3, 12, 0, 0);
    const base = cardClockToEpochMs(hd(36_000), 'SI10', readAt, 0);
    assert.equal(cardClockToEpochMs(withSub(36_000, 128), 'SI10', readAt, 0), base + 500);
    assert.equal(cardClockToEpochMs(withSub(36_000, 0), 'SI10', readAt, 0), base);
    const base5 = cardClockToEpochMs(hd(36_000), 'SI5', readAt, 0);
    assert.equal(cardClockToEpochMs(withSub(36_000, 128), 'SI5', readAt, 0), base5 + 500);
  });
});

describe('firstAndLastPunches (ADR-0013 step 2)', () => {
  const readAt = Date.UTC(2026, 9, 3, 12, 0, 0);
  const at = (c: HalfDayClock) => cardClockToEpochMs(c, 'SIAC', readAt, 0);
  const withSub = (sec: number, subsec_256: number): HalfDayClock => ({ ...hd(sec), subsec_256 });
  const finishOf = (finish: HalfDayClock, finish_first?: HalfDayClock) =>
    firstAndLastPunches(
      { start: null, finish, ...(finish_first ? { finish_first } : {}), card_type: 'SIAC' },
      readAt,
      0
    ).finish;

  test('no reserve record: nothing (old reads, non-SIAC cards)', () => {
    assert.equal(finishOf({ ...hd(37_800), code: 100 }), null);
  });

  test('an empty reserve record (null): nothing new, like one not read', () => {
    const r = firstAndLastPunches(
      {
        start: hd(36_000),
        start_first: null,
        finish: { ...hd(37_800), code: 100 },
        finish_first: null,
        card_type: 'SIAC',
      },
      readAt,
      0
    );
    assert.deepEqual(r, { start: null, finish: null });
  });

  test('the same punch: nothing, also when the reserve has no code (its CN is a fraction)', () => {
    assert.equal(finishOf({ ...hd(37_800), code: 100 }, { ...hd(37_800), code: 100 }), null);
    assert.equal(finishOf({ ...withSub(37_800, 40), code: 100 }, withSub(37_800, 40)), null);
  });

  test('another second: both, with their codes', () => {
    const last = { ...hd(37_830), code: 100 };
    const first = { ...hd(37_800), code: 100 };
    assert.deepEqual(finishOf(last, first), {
      first: { ms: at(first), code: 100 },
      last: { ms: at(last), code: 100 },
    });
  });

  test('same whole second, another fraction or another code: both', () => {
    const f = finishOf(withSub(37_800, 41), withSub(37_800, 40));
    assert.deepEqual(f, {
      first: { ms: at(withSub(37_800, 40)), code: null },
      last: { ms: at(withSub(37_800, 41)), code: null },
    });
    assert.notEqual(finishOf({ ...hd(37_800), code: 100 }, { ...hd(37_800), code: 101 }), null);
  });

  test('a missing fraction is zero, as scoring takes it: a fraction on one side is a difference', () => {
    assert.notEqual(finishOf(withSub(37_800, 200), hd(37_800)), null);
    assert.notEqual(finishOf(hd(37_800), withSub(37_800, 200)), null);
    assert.equal(finishOf(withSub(37_800, 0), hd(37_800)), null);
  });

  test('start likewise', () => {
    const r = firstAndLastPunches(
      { start: hd(36_020), start_first: hd(36_010), finish: null, card_type: 'SIAC' },
      readAt,
      0
    );
    assert.deepEqual(r.start, {
      first: { ms: at(hd(36_010)), code: null },
      last: { ms: at(hd(36_020)), code: null },
    });
    assert.equal(r.finish, null);
  });
});
