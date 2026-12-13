// Authored for lool. Not ported from upstream.
//
// node:test coverage for detectStatus. The 10 LOCKED scenarios from plan
// verify gate. Test 2b is the explicit regression
// gate: finish=null → DNF regardless of how many control punches were
// collected (a clean run with no finish stamp is genuinely DNF, NOT MP).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import type { HalfDayClock } from '@lool-ing/sportident';
import type { StoredPunch } from '@lool-ing/shared-types';
import {
  detectStatus,
  matchCourse,
  startMs,
  startPunchWarning,
  type StartMethod,
} from './dnfMp.ts';
import {
  clockToEpochMs,
  competitionClockOffsetMin,
  localToEpochMs,
} from '../time/competitionClock.ts';

/** Build a HalfDayClock from a "seconds since the day's midnight" scalar.
 * Wraps modulo 24h. */
function hd(totalSeconds: number): HalfDayClock {
  const wrapped = ((totalSeconds % (24 * 3600)) + 24 * 3600) % (24 * 3600);
  return {
    seconds_in_half_day: wrapped % (12 * 3600),
    half_day: wrapped < 12 * 3600 ? 0 : 1,
    weekday: null,
  };
}

/** Minimal NdjsonPunch — only `code` matters for MP detection. */
function p(code: number): StoredPunch {
  return { code, seconds_in_half_day: 0, half_day: 0, weekday: null };
}

const COURSE = [31, 32, 33, 34] as const;

/** Card-clock context — a SIAC (PM bit trusted) read at
 * 13:00 on the race day, no drawn start. Tests override as needed. */
const DAY = '2026-10-03';
const CTX = {
  cardType: 'SIAC',
  readAtMs: localToEpochMs(DAY, 13 * 3600),
  drawnStartMs: null as number | null,
  clockOffsetMin: 120, // CEST, DAY's default
  startMethod: 'auto' as StartMethod,
};

// SI5 punches 31-36 are code only (time null): they still count for the course.
test('code-only punches (no time) do not make the run MP', () => {
  const codeOnly = (code: number): StoredPunch => ({
    code,
    seconds_in_half_day: null,
    half_day: null,
    weekday: null,
  });
  const result = detectStatus(
    {
      ...CTX,
      cardType: 'SI5',
      start: hd(10 * 3600),
      finish: hd(10 * 3600 + 600),
      punches: [p(31), p(32), codeOnly(33), codeOnly(34)],
    },
    COURSE
  );
  assert.equal(result.status, 'OK');
  assert.deepEqual(result.missing_codes, []);
});

describe('detectStatus — OK / MP / DNF + elapsed', () => {
  test('test 1 OK: 4 controls in order with finish stamped → status=OK, elapsed=600s', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: hd(10 * 3600 + 600),
        punches: [p(31), p(32), p(33), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'OK');
    assert.equal(result.elapsed_time_ms, 600 * 1000);
    assert.deepEqual(result.missing_codes, []);
    assert.deepEqual(result.extra_codes, []);
    assert.deepEqual(result.out_of_order_codes, []);
  });

  test('test 2 DNF (finish=null) — incomplete punches → DNF gate fires', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: null,
        punches: [p(31), p(32)],
      },
      COURSE
    );
    assert.equal(result.status, 'DNF');
    assert.equal(result.elapsed_time_ms, null);
    assert.deepEqual(result.missing_codes, [31, 32, 33, 34]);
    assert.deepEqual(result.extra_codes, [31, 32]);
    assert.deepEqual(result.out_of_order_codes, []);
  });

  test('test 2b NEW (explicit gate): finish=null trumps a FULL set of punches', () => {
    // All 4 controls present in the right order, but no finish stamp →
    // DNF, NOT OK. This is the explicit regression gate against the
    // revision-1 bug where the reducer would have read "finish punch =
    // code 2 OR 3 in punches[]" and emitted MP.
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: null,
        punches: [p(31), p(32), p(33), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'DNF');
    assert.equal(result.elapsed_time_ms, null);
    assert.deepEqual(result.missing_codes, [31, 32, 33, 34]);
    assert.deepEqual(result.extra_codes, [31, 32, 33, 34]);
  });

  test('test 3 MP missing-middle: punches [31,33,34] missing 32', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: hd(10 * 3600 + 600),
        punches: [p(31), p(33), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'MP');
    assert.deepEqual(result.missing_codes, [32]);
    assert.deepEqual(result.extra_codes, []);
    assert.deepEqual(result.out_of_order_codes, []);
    assert.equal(result.elapsed_time_ms, 600 * 1000);
  });

  // rewritten. The old expectation (stray punch → MP) encoded
  // the exact-sequence rule this plan replaces with the orienteering rule:
  // course controls in order as a subsequence, extra punches allowed.
  test('test 4 OK extra: a stray code 99 is listed in extra_codes but is not MP', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: hd(10 * 3600 + 600),
        punches: [p(31), p(32), p(99), p(33), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'OK');
    assert.deepEqual(result.extra_codes, [99]);
    assert.deepEqual(result.missing_codes, []);
    assert.deepEqual(result.out_of_order_codes, []);
  });

  // expectations updated. Under the subsequence rule 32 is
  // matched after 31, so 33 (punched only before 32) is missing; it is also
  // reported as out-of-order and its unused punch as extra.
  test('test 5 MP out-of-order: punches [31,33,32,34] flag 33 as out-of-order', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: hd(10 * 3600 + 600),
        punches: [p(31), p(33), p(32), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'MP');
    assert.deepEqual(result.out_of_order_codes, [33]);
    assert.deepEqual(result.missing_codes, [33]);
    assert.deepEqual(result.extra_codes, [33]);
  });

  test('test 6: elapsed=null when no start', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: null,
        finish: hd(10 * 3600 + 600),
        punches: [p(31), p(32), p(33), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'OK');
    assert.equal(result.elapsed_time_ms, null);
  });

  test('test 7: empty punches AND finish=null → DNF, elapsed=null', () => {
    const result = detectStatus({ ...CTX, start: null, finish: null, punches: [] }, COURSE);
    assert.equal(result.status, 'DNF');
    assert.equal(result.elapsed_time_ms, null);
    assert.deepEqual(result.missing_codes, [31, 32, 33, 34]);
  });

  test('test 8: empty punches but finish present → MP (all controls missing)', () => {
    const result = detectStatus(
      {
        ...CTX,
        start: hd(10 * 3600),
        finish: hd(10 * 3600 + 5),
        punches: [],
      },
      COURSE
    );
    assert.equal(result.status, 'MP');
    assert.deepEqual(result.missing_codes, [31, 32, 33, 34]);
    assert.equal(result.elapsed_time_ms, 5000);
  });

  test('test 9: elapsed across midnight wrap (23:50 → 00:10 next day = 20 min)', () => {
    // Construct HalfDayClocks explicitly (hd() wraps modulo 24h so we
    // build them by hand to keep the cross-midnight semantics explicit).
    const start: HalfDayClock = {
      seconds_in_half_day: 11 * 3600 + 50 * 60,
      half_day: 1,
      weekday: null,
    };
    const finish: HalfDayClock = {
      seconds_in_half_day: 10 * 60,
      half_day: 0,
      weekday: null,
    };
    // read after midnight so the 23:50 start is placed on the previous day.
    const result = detectStatus(
      {
        ...CTX,
        readAtMs: localToEpochMs('2026-10-04', 15 * 60),
        start,
        finish,
        punches: [p(31), p(32), p(33), p(34)],
      },
      COURSE
    );
    assert.equal(result.status, 'OK');
    assert.equal(result.elapsed_time_ms, 20 * 60 * 1000);
  });

  test('test 10: elapsed across AM/PM half-day boundary (11:50 → 12:10 = 20 min)', () => {
    const start = hd(11 * 3600 + 50 * 60);
    const finish = hd(12 * 3600 + 10 * 60);
    const result = detectStatus(
      { ...CTX, start, finish, punches: [p(31), p(32), p(33), p(34)] },
      COURSE
    );
    assert.equal(result.status, 'OK');
    assert.equal(result.elapsed_time_ms, 20 * 60 * 1000);
  });

  // course controls in order as a subsequence of the punches.
  const FIN = { ...CTX, start: hd(10 * 3600), finish: hd(10 * 3600 + 600) };

  test('subsequence: extras anywhere (before, between, after) → OK', () => {
    const result = detectStatus(
      { ...FIN, punches: [p(99), p(31), p(32), p(98), p(33), p(34), p(97)] },
      COURSE
    );
    assert.equal(result.status, 'OK');
    assert.deepEqual(result.missing_codes, []);
    assert.deepEqual(result.extra_codes, [99, 98, 97]);
  });

  test('subsequence: double punch at a control → OK', () => {
    const result = detectStatus({ ...FIN, punches: [p(31), p(32), p(32), p(33), p(34)] }, COURSE);
    assert.equal(result.status, 'OK');
    assert.deepEqual(result.extra_codes, [32]);
  });

  test('subsequence: butterfly [31,32,31,33] punched 31,32,31,33 → OK', () => {
    const result = detectStatus(
      { ...FIN, punches: [p(31), p(32), p(31), p(33)] },
      [31, 32, 31, 33]
    );
    assert.equal(result.status, 'OK');
    assert.deepEqual(result.missing_codes, []);
    assert.deepEqual(result.extra_codes, []);
  });

  test('subsequence: butterfly [31,32,31,33] punched 31,32,33 → MP missing [31]', () => {
    const result = detectStatus({ ...FIN, punches: [p(31), p(32), p(33)] }, [31, 32, 31, 33]);
    assert.equal(result.status, 'MP');
    assert.deepEqual(result.missing_codes, [31]);
  });

  test('subsequence: wrong order [32,31] for course [31,32] → MP, 32 missing/out-of-order/extra', () => {
    const result = detectStatus({ ...FIN, punches: [p(32), p(31)] }, [31, 32]);
    assert.equal(result.status, 'MP');
    assert.deepEqual(result.missing_codes, [32]);
    assert.deepEqual(result.out_of_order_codes, [32]);
    assert.deepEqual(result.extra_codes, [32]);
  });

  // (Decision 2026-10-05, follows SOFT): the
  // class's start method decides the start. These tests said "the start
  // punch wins" before; with the default method 'auto' a
  // runner with a start time is timed from it (SOFT TR 4.18.9 (2026-07-01)).
  const RUN = [p(31), p(32), p(33), p(34)];

  test('auto: drawn start 10:00 + start punch 10:01 + finish 10:45 → 45 min (start time)', () => {
    const result = detectStatus(
      {
        ...CTX,
        drawnStartMs: localToEpochMs(DAY, 10 * 3600),
        start: hd(10 * 3600 + 60),
        finish: hd(10 * 3600 + 45 * 60),
        punches: RUN,
      },
      COURSE
    );
    assert.equal(result.elapsed_time_ms, 45 * 60 * 1000);
  });

  test('Championship day 1, SOFT TR 4.18.9: moved to 10:22:00, punched 10:22:06 → from 10:22:00', () => {
    const result = detectStatus(
      {
        ...CTX,
        drawnStartMs: localToEpochMs(DAY, 10 * 3600 + 22 * 60),
        start: hd(10 * 3600 + 22 * 60 + 6),
        finish: hd(10 * 3600 + 52 * 60),
        punches: RUN,
      },
      COURSE
    );
    assert.equal(result.elapsed_time_ms, 30 * 60 * 1000);
  });

  test('same with start_punch (MeOS) → timed from the punch 10:22:06', () => {
    const result = detectStatus(
      {
        ...CTX,
        startMethod: 'start_punch',
        drawnStartMs: localToEpochMs(DAY, 10 * 3600 + 22 * 60),
        start: hd(10 * 3600 + 22 * 60 + 6),
        finish: hd(10 * 3600 + 52 * 60),
        punches: RUN,
      },
      COURSE
    );
    assert.equal(result.elapsed_time_ms, (30 * 60 - 6) * 1000);
  });

  test('no start punch → the drawn start', () => {
    const result = detectStatus(
      {
        ...CTX,
        drawnStartMs: localToEpochMs(DAY, 10 * 3600),
        start: null,
        finish: hd(10 * 3600 + 45 * 60),
        punches: RUN,
      },
      COURSE
    );
    assert.equal(result.elapsed_time_ms, 45 * 60 * 1000);
  });

  test('no drawn start + start punch 10:01 + finish 10:45 → 44 min', () => {
    const result = detectStatus(
      { ...CTX, start: hd(10 * 3600 + 60), finish: hd(10 * 3600 + 45 * 60), punches: RUN },
      COURSE
    );
    assert.equal(result.elapsed_time_ms, 44 * 60 * 1000);
  });

  test('neither drawn start nor start punch → elapsed null, status still OK / MP', () => {
    const ok = detectStatus(
      { ...CTX, start: null, finish: hd(10 * 3600 + 45 * 60), punches: RUN },
      COURSE
    );
    assert.equal(ok.status, 'OK');
    assert.equal(ok.elapsed_time_ms, null);
    const mp = detectStatus(
      { ...CTX, start: null, finish: hd(10 * 3600 + 45 * 60), punches: [p(31)] },
      COURSE
    );
    assert.equal(mp.status, 'MP');
    assert.equal(mp.elapsed_time_ms, null);
  });

  // Running time on the competition clock (one fixed offset), like MeOS
  // (oEvent::convertTimes): SI stations don't switch DST, so the times on
  // the card are what count.
  const onCard = (startSec: number, finishSec: number, readIso: string): number | null =>
    detectStatus(
      {
        ...CTX,
        readAtMs: Date.parse(readIso),
        clockOffsetMin: competitionClockOffsetMin(readIso.slice(0, 10), null),
        start: hd(startSec),
        finish: hd(finishSec),
        punches: RUN,
      },
      COURSE
    ).elapsed_time_ms;

  test('2026-10-25: station clock 02:50 → 03:10, read 03:15 CET → 20 min', () => {
    const t = onCard(2 * 3600 + 50 * 60, 3 * 3600 + 10 * 60, '2026-10-25T02:15:00Z');
    assert.equal(t, 20 * 60 * 1000);
  });

  test('2026-03-29: station clock 01:50 → 03:10, read 03:20 CEST → 80 min', () => {
    const t = onCard(1 * 3600 + 50 * 60, 3 * 3600 + 10 * 60, '2026-03-29T01:20:00Z');
    assert.equal(t, 80 * 60 * 1000);
  });

  test('over midnight: 23:50 → 00:20, read 00:30 → 30 min', () => {
    const t = onCard(23 * 3600 + 50 * 60, 20 * 60, '2026-10-03T22:30:00Z');
    assert.equal(t, 30 * 60 * 1000);
  });

  for (const day of ['2026-10-03', '2026-10-25', '2026-03-29']) {
    test(`${day}: drawn start 10:00 + finish 10:45 → 45 min`, () => {
      const offset = competitionClockOffsetMin(day, null);
      const result = detectStatus(
        {
          ...CTX,
          clockOffsetMin: offset,
          readAtMs: clockToEpochMs(day, 10 * 3600 + 50 * 60, offset),
          drawnStartMs: clockToEpochMs(day, 10 * 3600, offset),
          start: null,
          finish: hd(10 * 3600 + 45 * 60),
          punches: RUN,
        },
        COURSE
      );
      assert.equal(result.elapsed_time_ms, 45 * 60 * 1000);
    });
  }

  test('SI5 start 11:50 + finish 00:20 (half_day 0) read at 12:25 → 30 min', () => {
    const raw = (sec: number): HalfDayClock => ({
      seconds_in_half_day: sec,
      half_day: 0,
      weekday: null,
    });
    const result = detectStatus(
      {
        ...CTX,
        cardType: 'SI5',
        readAtMs: localToEpochMs(DAY, 12 * 3600 + 25 * 60),
        start: raw(11 * 3600 + 50 * 60),
        finish: raw(20 * 60),
        punches: RUN,
      },
      COURSE
    );
    assert.equal(result.elapsed_time_ms, 30 * 60 * 1000);
  });
});

// the three start methods × {start time, punch, both,
// neither}. Start time 10:00:00, punch 10:00:30 (SIAC, read at 13:00).
describe('startMs — start method per class (SOFT TR 4.18.9 (2026-07-01))', () => {
  const DRAWN = clockToEpochMs(DAY, 10 * 3600, CTX.clockOffsetMin);
  const PUNCH = DRAWN + 30_000;
  const at = (startMethod: StartMethod, drawn: boolean, punch: boolean): number | null =>
    startMs({
      cardType: 'SIAC',
      readAtMs: CTX.readAtMs,
      clockOffsetMin: CTX.clockOffsetMin,
      startMethod,
      drawnStartMs: drawn ? DRAWN : null,
      start: punch ? hd(10 * 3600 + 30) : null,
    });
  const cases: Array<[StartMethod, boolean, boolean, number | null]> = [
    // method, start time?, punch?, expected start
    ['start_time', true, false, DRAWN],
    ['start_time', false, true, null], // punch ignored → missing start
    ['start_time', true, true, DRAWN],
    ['start_time', false, false, null],
    ['start_punch', true, false, DRAWN], // no punch → start time
    ['start_punch', false, true, PUNCH],
    ['start_punch', true, true, PUNCH],
    ['start_punch', false, false, null],
    ['auto', true, false, DRAWN],
    ['auto', false, true, PUNCH], // open class / fri starttid (SOFT TR 7.4.3 (2026-07-01))
    ['auto', true, true, DRAWN],
    ['auto', false, false, null],
    ['free_start', true, false, DRAWN],
    ['free_start', false, true, PUNCH],
    ['free_start', true, true, PUNCH],
    ['free_start', false, false, null], // compatibility: null on old code too
  ];
  for (const [method, drawn, punch, want] of cases) {
    test(`${method}: start time ${drawn ? 'yes' : 'no'}, punch ${punch ? 'yes' : 'no'} → ${want === null ? 'none' : want === DRAWN ? 'start time' : 'punch'}`, () => {
      assert.equal(at(method, drawn, punch), want);
    });
  }

  test('free_start: a punch 3 min after the drawn time is no late start', () => {
    const warn = (startMethod: StartMethod) =>
      startPunchWarning({
        cardType: 'SIAC',
        readAtMs: CTX.readAtMs,
        clockOffsetMin: CTX.clockOffsetMin,
        startMethod,
        drawnStartMs: DRAWN,
        start: hd(10 * 3600 + 180),
      });
    assert.deepEqual(warn('free_start'), { late_start_ms: null, early_start_ms: null });
    assert.equal(warn('start_time').late_start_ms, 180_000); // contrast: a timed-from-drawn class warns
  });
});

// SOFT TR 8.1.4 (kommentar): a punch entered by hand has no time. As MeOS
// (oRunner.cpp:1500-1508) it takes the first course position of its code
// no card punch fits, without moving the match on.
describe('matchCourse — punches entered by hand', () => {
  test('fills the missing position; later card punches still match', () => {
    const m = matchCourse([31, 33], [31, 32, 33], undefined, [32]);
    assert.deepEqual(m.missing, []);
    assert.deepEqual(m.manual, [1]);
    assert.deepEqual(m.matched, [0, -1, 1]);
    assert.deepEqual(m.extra, []);
  });

  test('a butterfly: the punch takes the first unpunched 32 only', () => {
    const m = matchCourse([31, 32, 33], [31, 32, 33, 32], undefined, [32]);
    assert.deepEqual(m.manual, [3]);
    assert.deepEqual(m.missing, []);
    assert.deepEqual(matchCourse([31, 33], [31, 32, 33, 32], undefined, [32]).missing, [32]);
  });

  test('a punch of a control not on the course, or already punched, changes nothing', () => {
    const m = matchCourse([31, 32], [31, 32], undefined, [32, 99]);
    assert.deepEqual(m.manual, []);
    assert.deepEqual(m.extra, []);
  });
});
