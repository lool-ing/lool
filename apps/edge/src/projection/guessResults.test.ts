// Authored for lool. Not ported from upstream.
//
// Results by deviation from the guess (ADR-0019).

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { GuessClassDTO, GuessResultsDTO } from '@lool-ing/shared-types';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { insertEvent } from '../si/eventInserter.ts';

import { guessResults, type GuessResultsInput } from './guessResults.ts';
import type { CompetitorView } from './types.ts';
import { PROTECTED_NAME } from '../privacy/protectedIdentity.ts';

const START = Date.UTC(2099, 11, 31, 9, 0, 0);
const MIN = 60_000;

/** The fields guessResults reads; the rest of the view does not matter here. */
function runner(
  id: string,
  classId: string,
  status: CompetitorView['status'],
  elapsedMs: number | null,
  extra: Partial<CompetitorView> = {}
): CompetitorView {
  return {
    id,
    name: `Löpare ${id}`,
    club: 'OK Test',
    protected: false,
    class_id: classId,
    status,
    elapsed_time_ms: elapsedMs,
    start_time_ms: START,
    card_read_history:
      status === 'PEND' ? [] : [{ event_time_ms: START + (elapsedMs ?? 0) } as never],
    ...extra,
  } as CompetitorView;
}

function results(
  competitors: CompetitorView[],
  guesses: Record<string, number>,
  over: Partial<GuessResultsInput['competition']> = {}
) {
  return guessResults({
    competition: {
      id: 'c',
      name: 'Träning',
      resultForm: 'guess_time',
      theme: 'jul',
      worstLabel: null,
      organiserRule: 'furthest',
      organiserScope: 'class',
      winnerScope: 'class',
      resultsRevealed: true,
      plannedStartMs: START,
      raceStartedAtMs: START,
      ...over,
    },
    classes: [
      { id: 'kort', name: 'Kort', guesses: true, countsWorst: true },
      { id: 'mellan', name: 'Mellan', guesses: true, countsWorst: true },
      { id: 'gul', name: 'Gul', guesses: true, countsWorst: false },
      { id: 'fika', name: 'Fika', guesses: false, countsWorst: false },
    ],
    competitors,
    guesses: new Map(
      Object.entries(guesses).map(([id, ms]) => [
        id,
        [{ guess_ms: ms, node_id: 'n', local_seq: 1 }],
      ])
    ),
    nowMs: START + 60 * MIN,
  });
}
const cls = (r: ReturnType<typeof results>, id: string) =>
  r.classes.find((c) => c.id === id) as GuessClassDTO;
const places = (c: GuessClassDTO) => c.finished.map((r) => [r.competitor_id, r.place]);

describe('guess results', () => {
  test('equal deviations share a place and the next is skipped: 1, 1, 3', () => {
    const r = results(
      [
        runner('a', 'kort', 'OK', 30 * MIN + 10_000), // +10 s
        runner('b', 'kort', 'OK', 30 * MIN - 10_000), // −10 s
        runner('c', 'kort', 'OK', 31 * MIN), // +60 s
      ],
      { a: 30 * MIN, b: 30 * MIN, c: 30 * MIN }
    );
    const kort = cls(r, 'kort');
    assert.deepEqual(places(kort), [
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ]);
    assert.deepEqual(
      kort.finished.map((x) => [x.deviation_s, x.winner]),
      [
        [10, true],
        [-10, true],
        [60, false],
      ]
    );
  });

  test('deviation is whole seconds: running time and guess each floored', () => {
    const r = results([runner('a', 'kort', 'OK', 30 * MIN + 59_000)], { a: 30 * MIN + 500 });
    assert.equal(cls(r, 'kort').finished[0]!.deviation_s, 59);
  });

  test('the largest deviation is marked only in a class that counts it; ties all get it', () => {
    const r = results(
      [
        runner('a', 'kort', 'OK', 30 * MIN),
        runner('b', 'kort', 'OK', 32 * MIN),
        runner('c', 'kort', 'OK', 28 * MIN),
        runner('d', 'gul', 'OK', 20 * MIN),
        runner('e', 'gul', 'OK', 25 * MIN),
      ],
      { a: 30 * MIN, b: 30 * MIN, c: 30 * MIN, d: 20 * MIN, e: 20 * MIN }
    );
    assert.deepEqual(
      cls(r, 'kort').finished.map((x) => [x.competitor_id, x.worst]),
      [
        ['a', false],
        ['b', true],
        ['c', true],
      ]
    );
    assert.ok(cls(r, 'gul').finished.every((x) => !x.worst));
    assert.equal(r.worst_label, 'Längst ifrån');
  });

  const organisers = (r: ReturnType<typeof results>) =>
    r.organisers.map((o) => [o.competitor_id, o.place, o.marked, o.class_name]);
  const worstOf = (r: ReturnType<typeof results>, id: string) =>
    cls(r, id)
      .finished.filter((x) => x.worst)
      .map((x) => x.competitor_id);

  test('the organisers are the furthest in each class that counts it, all of a tie, in class order', () => {
    const r = results(
      [
        runner('a', 'kort', 'OK', 30 * MIN + 10_000), // +10 s, wins Kort
        runner('b', 'kort', 'OK', 31 * MIN), // +60 s
        runner('c', 'kort', 'OK', 28 * MIN), // −120 s, furthest in Kort
        runner('d', 'mellan', 'OK', 40 * MIN + 5_000), // +5 s, wins Mellan
        runner('e', 'mellan', 'OK', 40 * MIN + 30_000), // +30 s, furthest in Mellan…
        runner('f', 'mellan', 'OK', 39 * MIN + 30_000), // −30 s, …tied
        runner('g', 'gul', 'OK', 20 * MIN), // wins Gul
        runner('h', 'gul', 'OK', 30 * MIN), // +600 s, but Gul does not count
      ],
      {
        a: 30 * MIN,
        b: 30 * MIN,
        c: 30 * MIN,
        d: 40 * MIN,
        e: 40 * MIN,
        f: 40 * MIN,
        g: 20 * MIN,
        h: 20 * MIN,
      }
    );
    // One class's 120 s does not crowd out another's 30 s: one per class.
    assert.deepEqual(organisers(r), [
      ['c', 3, true, 'Kort'],
      ['e', 2, true, 'Mellan'],
      ['f', 2, true, 'Mellan'],
    ]);
    assert.deepEqual(
      r.organisers.map((o) => o.deviation_s),
      [-120, 30, -30]
    );
    assert.deepEqual(
      [worstOf(r, 'kort'), worstOf(r, 'mellan'), worstOf(r, 'gul')],
      [['c'], ['e', 'f'], []]
    );
  });

  test('a class winner is never on the organisers list: one finisher, or everyone equal', () => {
    const r = results(
      [
        runner('a', 'kort', 'OK', 31 * MIN), // +60 s, alone
        runner('d', 'mellan', 'OK', 40 * MIN + 30_000), // +30 s
        runner('e', 'mellan', 'OK', 39 * MIN + 30_000), // −30 s
      ],
      { a: 30 * MIN, d: 40 * MIN, e: 40 * MIN }
    );
    assert.deepEqual(r.organisers, []);
    assert.ok(r.classes.every((c) => c.finished.every((x) => !x.worst)));
  });

  // Kort: a 10 s, b 60 s, c 120 s. Mellan: d 5 s, e 30 s, f 30 s. Gul, where
  // everyone gets a prize: g 0 s, h 600 s.
  const ruleRace = (over: Partial<GuessResultsInput['competition']>) =>
    results(
      [
        runner('a', 'kort', 'OK', 30 * MIN + 10_000),
        runner('b', 'kort', 'OK', 31 * MIN),
        runner('c', 'kort', 'OK', 28 * MIN),
        runner('d', 'mellan', 'OK', 30 * MIN + 5_000),
        runner('e', 'mellan', 'OK', 30 * MIN + 30_000),
        runner('f', 'mellan', 'OK', 29 * MIN + 30_000),
        runner('g', 'gul', 'OK', 30 * MIN),
        runner('h', 'gul', 'OK', 40 * MIN),
      ],
      Object.fromEntries([...'abcdefgh'].map((id) => [id, 30 * MIN])),
      over
    );
  const organiserIds = (r: ReturnType<typeof results>) => r.organisers.map((o) => o.competitor_id);
  const winners = (r: ReturnType<typeof results>) =>
    r.classes.flatMap((c) => c.finished.filter((x) => x.winner).map((x) => x.competitor_id));

  test('the closest organise: the winner of each class, and nobody is labelled furthest', () => {
    const r = ruleRace({ organiserRule: 'closest' });
    assert.deepEqual(organiserIds(r), ['a', 'd']);
    assert.ok(r.classes.every((c) => c.finished.every((x) => !x.worst)));
    assert.equal(r.worst_label, 'Arrangerar nästa år');
  });

  test('nobody organises: no list and no label on anyone', () => {
    const r = ruleRace({ organiserRule: 'none' });
    assert.deepEqual(r.organisers, []);
    assert.ok(r.classes.every((c) => c.finished.every((x) => !x.worst)));
    assert.deepEqual(winners(r), ['a', 'd', 'g']);
  });

  test('over the whole race one organiser, the furthest or the closest of every class that counts', () => {
    const furthest = ruleRace({ organiserScope: 'race' });
    assert.deepEqual(organiserIds(furthest), ['c']);
    assert.deepEqual([worstOf(furthest, 'kort'), worstOf(furthest, 'mellan')], [['c'], []]);
    assert.deepEqual(organiserIds(ruleRace({ organiserRule: 'closest', organiserScope: 'race' })), [
      'd',
    ]);
  });

  test('over the whole race one winner and one row of places; a class where everyone gets a prize keeps its own', () => {
    const r = ruleRace({ winnerScope: 'race' });
    assert.deepEqual(winners(r), ['d', 'g']);
    assert.deepEqual(
      [places(cls(r, 'kort')), places(cls(r, 'mellan')), places(cls(r, 'gul'))],
      [
        [
          ['a', 2],
          ['b', 5],
          ['c', 6],
        ],
        [
          ['d', 1],
          ['e', 3],
          ['f', 3],
        ],
        [
          ['g', 1],
          ['h', 2],
        ],
      ]
    );
    // Still one organiser a class, and never the winner.
    assert.deepEqual(organiserIds(r), ['c', 'e', 'f']);
  });

  test('one finisher in a class is not its furthest, also when the winner is in another class', () => {
    const r = results(
      [runner('a', 'kort', 'OK', 30 * MIN), runner('b', 'mellan', 'OK', 35 * MIN)],
      { a: 30 * MIN, b: 30 * MIN },
      { winnerScope: 'race' }
    );
    assert.deepEqual(r.organisers, []);
  });

  test('the organisers list names through publicIdentity and is empty in a standard competition', () => {
    const race = [
      runner('a', 'kort', 'OK', 30 * MIN),
      runner('b', 'kort', 'OK', 32 * MIN, { protected: true }),
    ];
    const r = results(race, { a: 30 * MIN, b: 30 * MIN });
    assert.deepEqual(
      r.organisers.map((o) => [o.name, o.club, o.guess_ms, o.time_ms]),
      [[PROTECTED_NAME, null, 30 * MIN, 32 * MIN]]
    );
    assert.deepEqual(
      results(race, { a: 30 * MIN, b: 30 * MIN }, { resultForm: 'standard' }).organisers,
      []
    );
  });

  test('a single finisher wins and is not named furthest away', () => {
    const r = results([runner('a', 'kort', 'OK', 31 * MIN)], { a: 30 * MIN });
    assert.deepEqual(
      cls(r, 'kort').finished.map((x) => [x.place, x.winner, x.worst]),
      [[1, true, false]]
    );
  });

  test('without a guess: finished but no place, and counted', () => {
    const r = results([runner('a', 'kort', 'OK', 30 * MIN), runner('b', 'kort', 'OK', 29 * MIN)], {
      a: 31 * MIN,
    });
    const kort = cls(r, 'kort');
    assert.deepEqual(places(kort), [
      ['a', 1],
      ['b', null],
    ]);
    assert.equal(kort.no_guess_count, 1);
  });

  test('DNF and other final statuses go in other, unplaced; runners still out by expected finish', () => {
    const r = results(
      [
        runner('a', 'kort', 'DNF', null),
        runner('b', 'kort', 'MP', 30 * MIN),
        runner('c', 'kort', 'PEND', null),
        runner('d', 'kort', 'PEND', null),
        runner('e', 'kort', 'PEND', null),
      ],
      { a: 30 * MIN, b: 30 * MIN, c: 40 * MIN, d: 35 * MIN }
    );
    const kort = cls(r, 'kort');
    assert.deepEqual(
      kort.other.map((x) => [x.competitor_id, x.place, x.status]),
      [
        ['a', null, 'DNF'],
        ['b', null, 'MP'],
      ]
    );
    assert.deepEqual(
      kort.out.map((x) => [x.competitor_id, x.expected_finish_ms]),
      [
        ['d', START + 35 * MIN],
        ['c', START + 40 * MIN],
        ['e', null],
      ]
    );
    assert.equal(kort.finished.length, 0);
  });

  test('names go through publicIdentity; the fika class has no runners', () => {
    const r = results(
      [runner('a', 'kort', 'OK', 30 * MIN, { protected: true }), runner('g', 'fika', 'PEND', null)],
      { a: 30 * MIN }
    );
    assert.deepEqual(
      [cls(r, 'kort').finished[0]!.name, cls(r, 'kort').finished[0]!.club],
      [PROTECTED_NAME, null]
    );
    const fika = cls(r, 'fika');
    assert.equal(fika.out.length + fika.finished.length + fika.other.length, 0);
  });

  test('before the race start no guess or expected finish is shown', () => {
    const r = results(
      [runner('c', 'kort', 'PEND', null)],
      { c: 30 * MIN },
      { raceStartedAtMs: null }
    );
    const row = cls(r, 'kort').out[0]!;
    assert.deepEqual([row.guess_ms, row.expected_finish_ms], [null, null]);
    assert.equal(r.latest_read, null);
  });

  test('latest_read is the newest read since the start', () => {
    const r = results([runner('a', 'kort', 'OK', 30 * MIN), runner('b', 'kort', 'OK', 33 * MIN)], {
      a: 30 * MIN,
    });
    assert.deepEqual(r.latest_read, { competitor_id: 'b', at_ms: START + 33 * MIN });
  });

  test('a class without timing shows no time, deviation or place', () => {
    const r = results([runner('a', 'kort', 'OK', 30 * MIN, { no_timing: true })], { a: 30 * MIN });
    const row = cls(r, 'kort').finished[0]!;
    assert.deepEqual([row.time_ms, row.deviation_s, row.place], [null, null, null]);
  });

  test('a standard competition has no guess classes', () => {
    assert.deepEqual(results([], {}, { resultForm: 'standard' }).classes, []);
  });
});

describe('guess results from real reads', () => {
  // 10:00:00 on the competition clock (+01:00 in January, ADR-0009).
  const PLANNED = Date.UTC(2026, 0, 15, 9, 0, 0);
  const COMP = 'comp-guess-results';
  const R = `/api/competitions/${COMP}`;
  let app: FastifyInstance;
  let handle: DbHandle;
  let nodeId: string;

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    nodeId = ensureNodeId(handle);
    app = await buildServer({ logger: false, dbHandle: handle, nodeId, projectionDebounceMs: 0 });
    const run = (sql: string) => handle.sqlite.prepare(sql).run();
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms, result_form) VALUES ('${COMP}', 'C', '2026-01-15', 0, 'guess_time')`
    );
    // A course with no controls between start and finish: only the finish is punched.
    run(`INSERT INTO courses (id, competition_id, name) VALUES ('bana', '${COMP}', 'Kort')`);
    run(
      `INSERT INTO classes (id, competition_id, name, course_id) VALUES ('kort', '${COMP}', 'Kort', 'bana')`
    );
    for (const [id, card] of [
      ['a', 9000001],
      ['b', 9000002],
    ] as const)
      run(
        `INSERT INTO competitors (id, competition_id, name, class_id, card_number) VALUES ('${id}', '${COMP}', 'Löpare ${id}', 'kort', ${card})`
      );
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  /** A read whose only punch is the finish, at `atMs` on the competition clock. */
  const finishRead = (card: number, atMs: number) => {
    const local = (atMs + 60 * MIN) % (12 * 3_600_000);
    insertEvent(
      handle,
      nodeId,
      'card_read',
      atMs + 30_000,
      {
        event_type: 'card_read',
        card_number: card,
        card_type: 'SI10',
        start: null,
        finish: { half_day: 0, seconds_in_half_day: Math.floor(local / 1000), weekday: null },
        check: null,
        clear: null,
        punch_count: 0,
        punches: [],
      },
      COMP,
      { source: 'readout', actor: null }
    );
    app.projectionStore.recomputeNow(COMP);
  };
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<GuessResultsDTO>();
  };
  // The staff route: everything, before the prize-giving too.
  const kort = async () =>
    (await get(`${R}/guess-results/full`)).classes.find((c) => c.id === 'kort')!;

  test('a finish punch alone, from the common start, is OK with the right time', async () => {
    assert.equal(
      (await post(`${R}/guesses`, { competitor_id: 'a', guess_ms: 30 * MIN })).statusCode,
      201
    );
    assert.equal((await post(`${R}/common-start`, { start_time_ms: PLANNED })).statusCode, 200);
    finishRead(9000001, PLANNED + 31 * MIN + 12_000);
    const row = (await kort()).finished[0]!;
    assert.deepEqual(
      [row.competitor_id, row.status, row.time_ms, row.deviation_s, row.place],
      ['a', 'OK', 31 * MIN + 12_000, 72, 1]
    );
  });

  test('moving the common start after two finishes recomputes times, deviations, places and worst', async () => {
    await post(`${R}/guesses`, { competitor_id: 'a', guess_ms: 30 * MIN });
    await post(`${R}/guesses`, { competitor_id: 'b', guess_ms: 33 * MIN });
    await post(`${R}/common-start`, { start_time_ms: PLANNED });
    finishRead(9000001, PLANNED + 31 * MIN); // a: +60 s
    finishRead(9000002, PLANNED + 33 * MIN + 30_000); // b: +30 s
    const before = await kort();
    assert.deepEqual(
      before.finished.map((r) => [r.competitor_id, r.deviation_s, r.place, r.worst]),
      [
        ['b', 30, 1, false],
        ['a', 60, 2, true],
      ]
    );

    // The start was really 90 s late.
    const moved = await post(`${R}/common-start`, {
      start_time_ms: PLANNED + 90_000,
      replaces_start_ms: PLANNED,
    });
    assert.equal(moved.statusCode, 200, moved.body);
    app.projectionStore.recomputeNow(COMP);
    const after = await kort();
    assert.deepEqual(
      after.finished.map((r) => [r.competitor_id, r.time_ms, r.deviation_s, r.place, r.worst]),
      [
        ['a', 29 * MIN + 30_000, -30, 1, false],
        ['b', 32 * MIN, -60, 2, true],
      ]
    );
  });

  test('until the reveal the public route, from the operator machine too, is a plain result list by time and nothing of the guess', async () => {
    await post(`${R}/guesses`, { competitor_id: 'a', guess_ms: 30 * MIN });
    await post(`${R}/guesses`, { competitor_id: 'b', guess_ms: 33 * MIN });
    await post(`${R}/common-start`, { start_time_ms: PLANNED });
    finishRead(9000001, PLANNED + 31 * MIN + 7_000); // a: +67 s, first in
    finishRead(9000002, PLANNED + 33 * MIN + 29_000); // b: +29 s, the winner

    const hidden = await get(`${R}/guess-results`);
    assert.equal(hidden.results_revealed, false);
    const k = hidden.classes.find((c) => c.id === 'kort')!;
    assert.deepEqual(
      k.finished.map((r) => [r.competitor_id, r.time_place, r.time_ms]),
      [
        ['a', 1, 31 * MIN + 7_000],
        ['b', 2, 33 * MIN + 29_000],
      ]
    );
    assert.deepEqual(hidden.organisers, []);
    const json = JSON.stringify(hidden);
    // No guess, expected finish (start plus guess) or deviation.
    for (const v of [30 * MIN, 33 * MIN, PLANNED + 30 * MIN, PLANNED + 33 * MIN, 67, 29])
      assert.ok(!json.includes(`:${v}`), `${v} is in the public results`);
    assert.ok(!/"(winner|worst)":true/.test(json));
    assert.ok(!/"place":\d/.test(json), 'a place by deviation is in the public results');
    // Nor a count of runners without a guess, which only the staff see.
    assert.ok(!json.includes('no_guess_count'));

    // The staff route has it all.
    const full = await get(`${R}/guess-results/full`);
    assert.deepEqual(
      full.classes[0]!.finished.map((r) => [r.competitor_id, r.place, r.deviation_s]),
      [
        ['b', 1, 29],
        ['a', 2, 67],
      ]
    );

    // The prize-giving reveals them to everyone, and can hide them again.
    const reveal = async (on: boolean) =>
      assert.equal(
        (
          await app.inject({
            method: 'PATCH',
            url: R,
            payload: { results_revealed: on },
          })
        ).statusCode,
        200
      );
    await reveal(true);
    const open = await get(`${R}/guess-results`);
    assert.equal(open.results_revealed, true);
    assert.deepEqual(
      open.classes.map((c) => c.finished),
      full.classes.map((c) => c.finished)
    );
    assert.ok(!JSON.stringify(open).includes('no_guess_count'));
    assert.ok(full.classes.every((c) => typeof c.no_guess_count === 'number'));
    assert.deepEqual(
      open.organisers.map((o) => o.competitor_id),
      ['a']
    );
    await reveal(false);
    assert.deepEqual((await get(`${R}/guess-results`)).organisers, []);
  });

  test('classes come by course length, shortest first, then the ones without a length by name', async () => {
    const run = (sql: string) => handle.sqlite.prepare(sql).run();
    run(`UPDATE courses SET length_m = 3300 WHERE id = 'bana'`);
    for (const [id, name, length] of [
      ['lang', 'Lång', 6900],
      ['mellan', 'Mellan', 4500],
    ] as const) {
      run(
        `INSERT INTO courses (id, competition_id, name, length_m) VALUES ('${id}-bana', '${COMP}', '${name}', ${length})`
      );
      run(
        `INSERT INTO classes (id, competition_id, name, course_id) VALUES ('${id}', '${COMP}', '${name}', '${id}-bana')`
      );
    }
    // Gul's course points at its class instead (no course_id on the class).
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('gul', '${COMP}', 'Gul')`);
    run(
      `INSERT INTO courses (id, competition_id, name, class_id, length_m) VALUES ('gul-bana', '${COMP}', 'Gul', 'gul', 2400)`
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('alfa', '${COMP}', 'Alfa')`);
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('bravo', '${COMP}', 'Bravo')`);
    assert.deepEqual(
      (await get(`${R}/guess-results`)).classes.map((c) => c.name),
      ['Gul', 'Kort', 'Mellan', 'Lång', 'Alfa', 'Bravo']
    );
  });
});
