// Authored for lool. Not ported from upstream.
//
// Guess-your-time input: what a runner types at the desk or on the
// pre-guess page, and how a guess is shown back.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FIKA_ITEMS,
  formatGuess,
  hideGuessResults,
  ORGANISER_LABEL,
  parseGuess,
  type GuessResultsDTO,
  type GuessRunnerDTO,
} from './guess.ts';

const s = (sec: number) => sec * 1000;

describe('parseGuess', () => {
  test('a bare number is minutes', () => {
    assert.equal(parseGuess('32'), s(32 * 60));
  });
  test('m:ss and mm:ss', () => {
    assert.equal(parseGuess('5:07'), s(5 * 60 + 7));
    assert.equal(parseGuess('32:05'), s(32 * 60 + 5));
  });
  test('h:mm:ss', () => {
    assert.equal(parseGuess('1:05:00'), s(3900));
  });
  test('surrounding spaces and a dot or comma as separator are accepted', () => {
    assert.equal(parseGuess(' 32:05 '), s(1925));
    assert.equal(parseGuess('32.05'), s(1925));
    assert.equal(parseGuess('32,05'), s(1925));
  });
  test('a single-digit seconds field is not guessed at', () => {
    assert.equal(parseGuess('32:5'), null);
  });
  test('seconds or minutes past 59 are rejected', () => {
    assert.equal(parseGuess('32:60'), null);
    assert.equal(parseGuess('1:60:00'), null);
  });
  test('outside 1:00 to 4:00:00 is rejected', () => {
    assert.equal(parseGuess('0:30'), null);
    assert.equal(parseGuess('0'), null);
    assert.equal(parseGuess('4:00:01'), null);
    assert.equal(parseGuess('1:00'), s(60));
    assert.equal(parseGuess('4:00:00'), s(4 * 3600));
  });
  test('anything else is rejected', () => {
    for (const bad of ['', '   ', 'abc', '32m', '-5', '1:2:3:4', '1e3', '32:05:']) {
      assert.equal(parseGuess(bad), null, bad);
    }
  });
});

describe('formatGuess', () => {
  test('under an hour is m:ss', () => {
    assert.equal(formatGuess(s(1925)), '32:05');
    assert.equal(formatGuess(s(65)), '1:05');
  });
  test('an hour or more is h:mm:ss', () => {
    assert.equal(formatGuess(s(3900)), '1:05:00');
  });
  test('round-trips through parseGuess', () => {
    for (const ms of [s(60), s(1925), s(3900), s(4 * 3600)]) {
      assert.equal(parseGuess(formatGuess(ms)), ms);
    }
  });
});

test('the fika items are fixed and ordered', () => {
  assert.deepEqual(FIKA_ITEMS, ['pepparkaka', 'grot', 'glogg', 'mandlar_russin', 'lussebulle']);
});

describe('hideGuessResults', () => {
  const MIN = 60_000;
  const START = Date.UTC(2099, 11, 31, 9, 0, 0);
  // Place order (b, c, a), finish order (c, a, b) and name order (a, b, c)
  // all differ, so an order that leaks the ranking shows.
  const row = (
    id: string,
    guess: number,
    time: number | null,
    place: number | null
  ): GuessRunnerDTO => ({
    competitor_id: id,
    name: `Löpare ${id}`,
    club: null,
    guess_ms: guess,
    time_ms: time,
    deviation_s: time === null ? null : (time - guess) / 1000,
    place,
    winner: place === 1,
    worst: place === 3,
    expected_finish_ms: START + guess,
    status: time === null ? 'PEND' : 'OK',
  });
  const full = (revealed: boolean | undefined): GuessResultsDTO =>
    ({
      competition_id: 'c',
      name: 'Träning',
      theme: 'jul',
      worst_label: 'Längst ifrån',
      planned_start_ms: START,
      race_started_at_ms: START,
      server_time_ms: START + 60 * MIN,
      latest_read: { competitor_id: 'b', at_ms: START + 41 * MIN },
      results_revealed: revealed,
      classes: [
        {
          id: 'kort',
          name: 'Kort',
          guesses: true,
          counts_worst: true,
          finished: [
            row('b', 40 * MIN + 7_000, 41 * MIN + 13_000, 1),
            row('c', 37 * MIN + 11_000, 35 * MIN + 17_000, 2),
            row('a', 33 * MIN + 19_000, 38 * MIN + 23_000, 3),
          ],
          out: [row('e', 31 * MIN + 29_000, null, null), row('d', 45 * MIN + 31_000, null, null)],
          other: [],
          no_guess_count: 2,
        },
      ],
      organisers: [
        {
          competitor_id: 'a',
          name: 'Löpare a',
          club: null,
          class_id: 'kort',
          class_name: 'Kort',
          guess_ms: 33 * MIN + 19_000,
          time_ms: 38 * MIN + 23_000,
          deviation_s: 304,
          place: 3,
          marked: true,
        },
      ],
      rules: { organiser: 'closest', organiser_scope: 'race', winner_scope: 'class' },
    }) as GuessResultsDTO;

  test('not revealed: a plain result list by time, the runners out by name, nothing of the guess', () => {
    for (const flag of [false, undefined]) {
      const hidden = hideGuessResults(full(flag));
      const kort = hidden.classes[0]!;
      assert.deepEqual(
        kort.finished.map((r) => r.competitor_id),
        ['c', 'a', 'b']
      );
      assert.deepEqual(
        kort.out.map((r) => r.competitor_id),
        ['d', 'e']
      );
      assert.deepEqual(hidden.organisers, []);
      assert.ok(!('rules' in hidden), 'the organiser rule leaked');
      assert.equal(hidden.results_revealed, false);
      // The running time and its place stay: what any result list shows.
      assert.deepEqual(
        kort.finished.map((r) => [r.time_ms, r.time_place]),
        [
          [35 * MIN + 17_000, 1],
          [38 * MIN + 23_000, 2],
          [41 * MIN + 13_000, 3],
        ]
      );
      for (const r of [...kort.finished, ...kort.out])
        assert.deepEqual(
          [r.guess_ms, r.deviation_s, r.place, r.winner, r.worst, r.expected_finish_ms],
          [null, null, null, false, false, null]
        );
      // No guess, expected finish or deviation is anywhere in it.
      const json = JSON.stringify(hidden);
      for (const c of full(true).classes)
        for (const r of [...c.finished, ...c.out])
          for (const v of [r.guess_ms, r.expected_finish_ms, r.deviation_s])
            if (v !== null) assert.ok(!json.includes(String(v)), `${v} leaked`);
      assert.ok(!json.includes('304'));
      assert.ok(!/"place":\d/.test(json), 'a guess place leaked');
    }
  });

  test('not revealed: the default label is the same for every rule, so it tells nobody the rule; a label of their own stays', () => {
    const label = (worst_label: string, flag = false) =>
      hideGuessResults({ ...full(flag), worst_label }).worst_label;
    const defaults = Object.values(ORGANISER_LABEL);
    assert.equal(new Set(defaults.map((l) => label(l))).size, 1);
    assert.notEqual(label(ORGANISER_LABEL.furthest), ORGANISER_LABEL.furthest);
    assert.equal(label('Arrangör 2027'), 'Arrangör 2027');
    for (const l of defaults) assert.equal(label(l, true), l);
  });

  test('equal times and equal names never keep the ranking order', () => {
    const r = full(false);
    const kort = r.classes[0]!;
    // b is placed first, c second, but both ran 41:13; e and d share a name.
    kort.finished[1] = { ...kort.finished[1]!, time_ms: 41 * MIN + 13_000, name: 'Ada' };
    kort.finished[0] = { ...kort.finished[0]!, name: 'Ö' };
    kort.out = kort.out.map((x) => ({ ...x, name: 'Same' }));
    const hidden = hideGuessResults(r).classes[0]!;
    assert.deepEqual(
      hidden.finished.map((x) => x.competitor_id),
      ['a', 'c', 'b']
    );
    // An equal time shares the place, and the next place is skipped.
    assert.deepEqual(
      hidden.finished.map((x) => x.time_place),
      [1, 2, 2]
    );
    assert.deepEqual(
      hidden.out.map((x) => x.competitor_id),
      ['d', 'e']
    );
  });

  test('places by time: a tie shares the place and skips the next; no time, no place', () => {
    const r = full(false);
    const kort = r.classes[0]!;
    // c and a tie for first; b is third. An untimed class, or a snapshot
    // hidden before the times were public, has finishers without a time.
    kort.finished[1] = { ...kort.finished[1]!, time_ms: 38 * MIN + 23_000 };
    const hidden = hideGuessResults(r).classes[0]!;
    assert.deepEqual(
      hidden.finished.map((x) => x.time_place),
      [1, 1, 3]
    );
    const untimed = (x: GuessRunnerDTO) => ({
      ...x,
      time_ms: null,
      deviation_s: null,
      place: null,
    });
    kort.finished = kort.finished.map(untimed);
    const none = hideGuessResults(r).classes[0]!.finished;
    assert.deepEqual(
      none.map((x) => x.competitor_id),
      ['b', 'c', 'a']
    );
    assert.ok(none.every((x) => !('time_place' in x)));
  });

  test('hiding twice keeps the finish order; revealed results pass unchanged but for the count', () => {
    const once = hideGuessResults(full(false));
    assert.deepEqual(hideGuessResults(once), once);
    const open = full(true);
    const shown = hideGuessResults(open);
    assert.deepEqual(shown.organisers, open.organisers);
    assert.deepEqual(
      shown.classes.map((c) => [c.finished, c.out, c.other]),
      open.classes.map((c) => [c.finished, c.out, c.other])
    );
  });

  test('no count of runners without a guess, before or after the reveal: a web guess counts only once confirmed at the desk', () => {
    for (const flag of [false, true, undefined])
      assert.ok(!JSON.stringify(hideGuessResults(full(flag))).includes('no_guess_count'));
  });
});
