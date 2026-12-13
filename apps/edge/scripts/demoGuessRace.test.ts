// Authored for lool. Not ported from upstream.
//
// The demo race (demoGuessRace.ts), played fast: every runner reaches the
// guess results through the bridge.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

import type { FikaBoardDTO, GuessResultsDTO } from '@lool-ing/shared-types';

import { openDemo } from './demoGuessRace.ts';

test('the demo race fills the guess results and the fika board', { timeout: 30_000 }, async (t) => {
  const demo = await openDemo({ speed: 600 });
  t.after(() => demo.close());
  const portions = (): number =>
    demo.handle.sqlite
      .prepare(`SELECT count(*) AS n FROM events WHERE event_type = 'fika_item_added'`)
      .pluck()
      .get() as number;
  const before = portions();
  await demo.play();
  const fetchPart = (path: string) =>
    fetch(`${demo.url}/api/competitions/${demo.competitionId}/${path}`);
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetchPart(path);
    assert.equal(res.status, 200);
    return (await res.json()) as T;
  };
  // The staff route where the edge has one: the public results may be
  // hidden until the prize-giving.
  const full = async (): Promise<GuessResultsDTO> => {
    const res = await fetchPart('guess-results/full');
    return res.status === 404 ? get('guess-results') : ((await res.json()) as GuessResultsDTO);
  };
  // The projection recomputes a moment after the last read.
  let results = await full();
  while (results.classes.some((c) => c.guesses && c.out.length > 0)) {
    await sleep(20);
    results = await full();
  }
  const classes = results.classes.filter((c) => c.guesses);
  const count = (key: 'finished' | 'out' | 'other') =>
    classes.reduce((n, c) => n + c[key].length, 0);

  assert.deepEqual(classes.map((c) => c.name).sort(), ['Gul', 'Kort', 'Lång', 'Mellan']);
  assert.equal(count('out'), 0);
  assert.equal(count('finished'), 28);
  assert.deepEqual(classes.flatMap((c) => c.other.map((r) => r.status)).sort(), [
    'DNF',
    'MP',
    'MP',
  ]);
  assert.ok(classes.every((c) => c.finished.some((r) => r.place === 1)));
  assert.equal(
    classes.reduce((n, c) => n + (c.no_guess_count ?? 0), 0),
    3
  );
  // Running time as scripted: Bo guessed 3:30 and ran 3:33.
  const bo = classes.flatMap((c) => c.finished).find((r) => r.name === 'Bo Almfors')!;
  assert.equal(bo.deviation_s, 3);
  // One furthest from their guess in each class but the children's.
  const worst = Object.fromEntries(
    classes.map((c) => [c.name, c.finished.filter((r) => r.worst).map((r) => r.name)])
  );
  assert.deepEqual(worst, {
    Gul: [],
    Kort: ['Alva Granlid'],
    Mellan: ['Vera Almfors'],
    Lång: ['Carl Furudal'],
  });
  // Gul's closest and fastest are different children, so all three get a
  // prize of their own.
  const gul = classes.find((c) => c.name === 'Gul')!;
  assert.deepEqual(
    gul.finished.map((r) => [r.name, r.place]),
    [
      ['Nea Ekfors', 1],
      ['Pim Hedmyr', 2],
      ['My Granlid', 3],
    ]
  );

  const board = await get<FikaBoardDTO>('fika-board');
  assert.equal(board.guests.length, 6);
  assert.ok(board.guests.every((g) => g.total > 0));
  // The last finisher runs 455 s: a click every 12 s until then.
  assert.equal(portions() - before, 37);
});
