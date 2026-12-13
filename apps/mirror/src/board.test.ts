// Authored for lool. Not ported from upstream.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GuessClassDTO, GuessOrganiserDTO, GuessRunnerDTO } from '@lool-ing/shared-types';
import {
  HIDDEN_NOTE,
  organiserList,
  organisersProvisional,
  podium,
  revealed,
} from '../public/board.js';

const runner = (id: string, extra: Partial<GuessRunnerDTO> = {}): GuessRunnerDTO => ({
  competitor_id: id,
  name: id,
  club: null,
  guess_ms: 1_800_000,
  time_ms: null,
  deviation_s: null,
  place: null,
  winner: false,
  worst: false,
  expected_finish_ms: null,
  status: 'OK',
  ...extra,
});
const klass = (finished: GuessRunnerDTO[], out: GuessRunnerDTO[] = []): GuessClassDTO => ({
  id: 'c',
  name: 'Kort',
  guesses: true,
  counts_worst: true,
  finished,
  out,
  other: [],
  no_guess_count: 0,
});
const best = runner('best', { deviation_s: 8, place: 1, winner: true });
const far = runner('far', { deviation_s: -312, place: 2, worst: true });

test('podium names the closest and the furthest, for now while runners are out', () => {
  assert.deepEqual(podium(klass([best, far], [runner('out')])), {
    winners: [best],
    worst: [far],
    provisional: true,
  });
  assert.deepEqual(podium(klass([best, far])), {
    winners: [best],
    worst: [far],
    provisional: false,
  });
});

test('podium is empty until someone has placed, and never names one runner twice', () => {
  assert.equal(podium(klass([], [runner('out')])), null);
  const only = runner('only', { deviation_s: 3, place: 1, winner: true, worst: true });
  assert.deepEqual(podium(klass([only])), { winners: [only], worst: [], provisional: false });
});

test('podium names the organiser of a class without a winner: one winner over the whole race', () => {
  assert.deepEqual(podium(klass([runner('second', { deviation_s: 9, place: 2 }), far])), {
    winners: [],
    worst: [far],
    provisional: false,
  });
});

test('podium names everyone who shares the closest or the furthest guess', () => {
  const tie = runner('tie', { deviation_s: -8, place: 1, winner: true });
  const far2 = runner('far2', { deviation_s: 312, place: 3, worst: true });
  assert.deepEqual(podium(klass([best, tie, far, far2])), {
    winners: [best, tie],
    worst: [far, far2],
    provisional: false,
  });
});

const organiser = (
  id: string,
  place: number,
  marked: boolean,
  cls = 'Kort'
): GuessOrganiserDTO => ({
  competitor_id: id,
  name: id,
  club: null,
  class_id: cls,
  class_name: cls,
  guess_ms: 1_800_000,
  time_ms: 2_000_000,
  deviation_s: 200 - place,
  place,
  marked,
});

test('organiserList keeps one marked entry per class, in the order the edge sent them', () => {
  const [kort, lang] = [organiser('a', 3, true, 'Kort'), organiser('b', 2, true, 'Lång')];
  assert.deepEqual(organiserList([kort, lang]), { marked: [kort, lang], rest: [] });
});

test('results are public only when revealed is exactly true; missing counts as hidden', () => {
  assert.equal(revealed({ results_revealed: true }), true);
  for (const r of [{ results_revealed: false }, {}, null, undefined, { results_revealed: 'true' }])
    assert.equal(revealed(r), false);
  assert.match(HIDDEN_NOTE, /prisutdelningen/);
});

test('organiserList puts the marked ones first and the rest after, or nothing until someone is on it', () => {
  const [a, b, c] = [organiser('a', 1, true), organiser('b', 1, true), organiser('c', 3, false)];
  assert.deepEqual(organiserList([a, b, c]), { marked: [a, b], rest: [c] });
  assert.equal(organiserList([]), null);
  assert.equal(organiserList(undefined), null);
});

test('the organisers are provisional while anyone is out in a class that counts, in any class', () => {
  const kortDone = klass([best, far]);
  const langOut = { ...klass([], [runner('out')]), id: 'l' };
  const gulOut = { ...klass([], [runner('out')]), id: 'g', counts_worst: false };
  assert.equal(organisersProvisional([kortDone, langOut]), true);
  assert.equal(organisersProvisional([kortDone, gulOut]), false);
  assert.equal(organisersProvisional([kortDone]), false);
});
