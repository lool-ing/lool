// Authored for lool. Not ported from upstream.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GuessResultsDTO, GuessRunnerDTO } from '@lool-ing/shared-types';

import { estimate, prognosReport, type PrognosInput } from './prognos.ts';

const run = (pace: number, length = 4000) => ({ pace_s_per_km: pace, length_m: length });

test('estimate: median pace times the length, quartiles as the spread', () => {
  assert.deepEqual(estimate([run(600), run(500), run(700), run(800)], 3000), {
    ms: 1_800_000, // 600 s/km × 3 km; the weighted median is the lower middle
    low_ms: 1_500_000,
    high_ms: 2_100_000,
    races: 4,
  });
});

test('estimate: fewer than three races give none', () => {
  assert.equal(estimate([run(600), run(500)], 3000), null);
});

test('estimate: races near the course length weigh more', () => {
  // Two long races at 9 min/km against one sprint and one race of the
  // same length at 6 min/km: plain median would be 7:30.
  const runs = [run(540, 10_000), run(540, 10_000), run(360, 2000), run(360, 3000)];
  assert.equal(estimate(runs, 3000)!.ms, 1_080_000);
  assert.equal(estimate(runs, 10_000)!.ms, 5_400_000);
});

const runner = (id: string, extra: Partial<GuessRunnerDTO> = {}): GuessRunnerDTO => ({
  competitor_id: id,
  name: id.toUpperCase(),
  club: null,
  guess_ms: null,
  time_ms: null,
  deviation_s: null,
  place: null,
  winner: false,
  worst: false,
  expected_finish_ms: null,
  status: 'PEND',
  ...extra,
});

const results = (finished: GuessRunnerDTO[], out: GuessRunnerDTO[] = []): GuessResultsDTO => ({
  competition_id: 'c',
  organisers: [],
  name: 'C',
  theme: 'none',
  worst_label: 'Längst ifrån',
  planned_start_ms: null,
  race_started_at_ms: 0,
  server_time_ms: 0,
  latest_read: null,
  classes: [
    {
      id: 'k',
      name: 'Kort',
      guesses: true,
      counts_worst: true,
      finished,
      out,
      other: [],
      no_guess_count: 0,
    },
  ],
});

const fetchState = { running: false, done: 0, total: 0, failed: 0, finished_at_ms: null };
const steady = [run(600, 3000), run(600, 3000), run(600, 3000)]; // 30:00 over 3 km

function input(over: Partial<PrognosInput>): PrognosInput {
  return {
    raceStartedAtMs: 0,
    results: results([]),
    classLengthM: new Map([['k', 3000]]),
    people: new Map(),
    noTiming: new Set(),
    runs: new Map(),
    fetch: fetchState,
    ...over,
  };
}

test('report: why a runner has no prognosis', () => {
  const ids = ['prot', 'noid', 'todo', 'fail', 'few'];
  const report = prognosReport(
    input({
      results: results(
        [],
        ids.map((id) => runner(id))
      ),
      people: new Map(
        ids.map((id) => [
          id,
          { eventorPersonId: id === 'noid' ? null : 1, protected: id === 'prot' },
        ])
      ),
      runs: new Map<string, ReturnType<typeof run>[] | 'failed'>([
        ['prot', steady],
        ['fail', 'failed'],
        ['few', [run(600)]],
      ]),
    })
  );
  assert.deepEqual(Object.fromEntries(report.rows.map((r) => [r.competitor_id, r.missing])), {
    prot: 'protected',
    noid: 'no_eventor_id',
    todo: 'not_fetched',
    fail: 'failed',
    few: 'too_few',
  });
  const noLength = prognosReport(
    input({
      results: results([], [runner('a')]),
      classLengthM: new Map([['k', null]]),
      people: new Map([['a', { eventorPersonId: 1, protected: false }]]),
      runs: new Map([['a', steady]]),
    })
  );
  assert.equal(noLength.rows[0]!.missing, 'no_course_length');
  const zero = prognosReport({ ...noLengthInput(), classLengthM: new Map([['k', 0]]) });
  assert.equal(zero.rows[0]!.missing, 'no_course_length', 'a zero length is no length');
});

const noLengthInput = () =>
  input({
    results: results([], [runner('a', { guess_ms: 1_000_000 })]),
    people: new Map([['a', { eventorPersonId: 1, protected: false }]]),
    runs: new Map([['a', steady]]),
  });

test('report: the optimist is chosen before the percentage is rounded', () => {
  // A 60:00 prognosis; 6:00 and 6:01 under both round to −10.0 %.
  const report = prognosReport(
    input({
      classLengthM: new Map([['k', 6000]]),
      results: results(
        [],
        [runner('a', { guess_ms: 3_240_000 }), runner('b', { guess_ms: 3_239_000 })]
      ),
      people: new Map(['a', 'b'].map((id) => [id, { eventorPersonId: 1, protected: false }])),
      runs: new Map(['a', 'b'].map((id) => [id, steady])),
    })
  );
  assert.deepEqual(report.summary.most_optimistic, { competitor_id: 'b', name: 'B', pct: -10 });
});

test('report: deviations against guess and prognosis, the optimist and the duel', () => {
  const report = prognosReport(
    input({
      results: results(
        [
          // Guessed 25:00, ran 29:00: the prognosis (30:00) was closer.
          runner('a', { status: 'OK', guess_ms: 1_500_000, time_ms: 1_740_400, deviation_s: 240 }),
          // Guessed 33:00, ran 33:10: the guess was closer.
          runner('b', { status: 'OK', guess_ms: 1_980_000, time_ms: 1_990_000, deviation_s: 10 }),
        ],
        [runner('c', { guess_ms: 1_800_000 })]
      ),
      people: new Map(['a', 'b', 'c'].map((id) => [id, { eventorPersonId: 1, protected: false }])),
      noTiming: new Set(['c']),
      runs: new Map(['a', 'b', 'c'].map((id) => [id, steady])),
    })
  );
  const a = report.rows.find((r) => r.competitor_id === 'a')!;
  assert.equal(a.prognos!.ms, 1_800_000);
  assert.equal(a.guess_vs_prognos_s, -300);
  assert.equal(a.vs_guess_s, 240);
  assert.equal(a.vs_prognos_s, -60);
  const c = report.rows.find((r) => r.competitor_id === 'c')!;
  assert.equal(c.vs_prognos_s, null, 'still out');
  assert.equal(c.no_timing, true);
  assert.equal(a.no_timing, false);
  assert.deepEqual(report.summary.most_optimistic, { competitor_id: 'a', name: 'A', pct: -16.7 });
  assert.deepEqual(report.summary.duel, {
    runners: 2,
    prognos_closer: 1,
    guess_closer: 1,
    prognos_median_s: 125, // |−60| and |190|
    guess_median_s: 125, // |240| and |10|
  });
});

test('report: nobody finished, nobody fetched → no duel, no optimist', () => {
  const report = prognosReport(input({ results: results([], [runner('a', { guess_ms: 1 })]) }));
  assert.equal(report.summary.duel, null);
  assert.equal(report.summary.most_optimistic, null);
});
