// Authored for lool. Not ported from upstream.
//
// Who gets a guess receipt, and what it says.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { CompetitorView } from '../projection/types.ts';
import { GARLANDS, MOTIFS } from './guessArt.ts';
import { guessLayout, guessReceipt, type GuessReceiptInput } from './guessReceipt.ts';

const START = Date.UTC(2099, 11, 31, 9, 0, 0);
const MIN = 60_000;

function runner(
  id: string,
  status: CompetitorView['status'],
  elapsedMs: number | null,
  readAt: number | null = START + (elapsedMs ?? 0),
  classId = 'kort'
): CompetitorView {
  return {
    id,
    name: `Löpare ${id}`,
    club: null,
    protected: false,
    class_id: classId,
    status,
    no_timing: false,
    elapsed_time_ms: elapsedMs,
    start_time_ms: START,
    manual_finish_ms: null,
    card_read_history:
      readAt === null
        ? []
        : [
            {
              event_time_ms: readAt,
              card_type: 'SI10',
              start: null,
              // The finish punch on the card's clock (local time, UTC+1 here).
              finish:
                elapsedMs === null
                  ? null
                  : {
                      seconds_in_half_day: 10 * 3600 + elapsedMs / 1000,
                      half_day: 0,
                      weekday: null,
                    },
            } as never,
          ],
  } as unknown as CompetitorView;
}

const KORT = {
  id: 'kort',
  name: 'Kort',
  guesses: true,
  countsWorst: true,
  startMethod: 'start_time' as const,
};
const FIKA = { ...KORT, id: 'fika', name: 'Fika', guesses: false, countsWorst: false };

function receipt(view: CompetitorView, over: Partial<GuessReceiptInput> = {}) {
  return guessReceipt({
    competition: {
      id: 'c',
      name: 'Skinkloppet',
      resultForm: 'guess_time',
      theme: 'jul',
      worstLabel: null,
      organiserRule: 'furthest',
      organiserScope: 'class',
      winnerScope: 'class',
      plannedStartMs: START,
      resultsRevealed: false,
      raceStartedAtMs: START,
      date: '2099-12-31',
      clockOffsetMin: 60,
    },
    cls: KORT,
    view,
    guesses: new Map(
      Object.entries({ a: 32 * MIN, b: 31 * MIN, c: 30 * MIN }).map(([id, ms]) => [
        id,
        [{ guess_ms: ms, node_id: 'n', local_seq: 1 }],
      ])
    ),
    mascot: null,
    random: () => 0,
    ...over,
  });
}

test('a runner read out after the finish gets the guess and the deviation, no place', () => {
  // 33:15 against 32:00: 75 s too slow. Nobody learns who wins before the prize giving.
  const r = receipt(runner('a', 'OK', 33 * MIN + 15_000));
  assert.deepEqual(r, {
    layout: 'meos',
    start_clock: '10:00:00',
    finish_clock: '10:33:15',
    guess_ms: 32 * MIN,
    deviation_s: 75,
    garland: GARLANDS[0],
    motif: { art: MOTIFS[0] },
  });
});

test('the start is the race start when the runner has none; a finish by hand wins', () => {
  const view = runner('a', 'OK', 33 * MIN + 15_000);
  view.start_time_ms = null;
  view.manual_finish_ms = START + 40 * MIN;
  const r = receipt(view);
  assert.equal(r?.start_clock, '10:00:00');
  assert.equal(r?.finish_clock, '10:40:00');
});

test('a card read without a finish punch has no finish time', () => {
  assert.equal(receipt(runner('a', 'DNF', null, START + 33 * MIN))?.finish_clock, null);
});

test('the start is the one the running time is measured from', () => {
  // Free start: the start punch, 10:05, not the race start.
  const view = runner('a', 'OK', 28 * MIN + 15_000);
  view.start_time_ms = null;
  const read = view.card_read_history[0]!;
  read.start = { seconds_in_half_day: 10 * 3600 + 5 * 60, half_day: 0, weekday: null };
  const r = receipt(view, { cls: { ...KORT, startMethod: 'free_start' } });
  assert.equal(r?.start_clock, '10:05:00');
});

test('an SI5 finish in the afternoon is in the afternoon', () => {
  // An SI5 has no PM bit: 14:30 is stored as 2:30.
  const view = runner('a', 'OK', 4.5 * 60 * MIN, START + 4.5 * 60 * MIN + MIN);
  const read = view.card_read_history[0]!;
  read.card_type = 'SI5';
  read.finish = { seconds_in_half_day: 2 * 3600 + 30 * 60, half_day: 0, weekday: null };
  assert.equal(receipt(view)?.finish_clock, '14:30:00');
});

test('a class without timing gets no start or finish clock', () => {
  const view = runner('a', 'OK', 33 * MIN);
  view.no_timing = true;
  const r = receipt(view);
  assert.equal(r?.start_clock, null);
  assert.equal(r?.finish_clock, null);
});

test('the scoreboard layout needs a printer that prints pictures', () => {
  assert.equal(
    guessLayout({ LOOL_GUESS_RECEIPT_LAYOUT: 'scoreboard', LOOL_PRINTER: 'direct' }),
    'scoreboard'
  );
  assert.equal(
    guessLayout({ LOOL_GUESS_RECEIPT_LAYOUT: 'scoreboard', LOOL_PRINTER: 'escpos' }),
    'scoreboard'
  );
  assert.equal(
    guessLayout({ LOOL_GUESS_RECEIPT_LAYOUT: 'scoreboard' }),
    'meos',
    'CUPS prints no pictures'
  );
  assert.equal(guessLayout({ LOOL_PRINTER: 'direct' }), 'meos');
});

test('faster than the guess is a negative deviation', () => {
  assert.equal(receipt(runner('a', 'OK', 31 * MIN))?.deviation_s, -60);
});

test('no receipt for a fika guest', () => {
  assert.equal(receipt(runner('a', 'OK', 33 * MIN, undefined, 'fika'), { cls: FIKA }), null);
});

test('no receipt for a read before the start, nor before the race has started', () => {
  assert.equal(receipt(runner('a', 'PEND', null, START - MIN)), null);
  assert.equal(receipt(runner('a', 'PEND', null, null)), null);
  const comp = {
    id: 'c',
    name: 'Skinkloppet',
    resultForm: 'guess_time' as const,
    theme: 'jul' as const,
    worstLabel: null,
    organiserRule: 'furthest' as const,
    organiserScope: 'class' as const,
    winnerScope: 'class' as const,
    plannedStartMs: START,
    resultsRevealed: false,
    raceStartedAtMs: null,
    date: '2099-12-31',
    clockOffsetMin: 60,
  };
  assert.equal(receipt(runner('a', 'OK', 33 * MIN), { competition: comp }), null);
});

test('no receipt outside a guess competition', () => {
  const comp = {
    id: 'c',
    name: 'Klubbmästerskap',
    resultForm: 'standard' as const,
    theme: 'none' as const,
    worstLabel: null,
    organiserRule: 'furthest' as const,
    organiserScope: 'class' as const,
    winnerScope: 'class' as const,
    plannedStartMs: START,
    resultsRevealed: false,
    raceStartedAtMs: START,
    date: '2099-12-31',
    clockOffsetMin: 60,
  };
  assert.equal(receipt(runner('a', 'OK', 33 * MIN), { competition: comp }), null);
});

test('a runner who did not get approved still gets a receipt, with no deviation', () => {
  const r = receipt(runner('a', 'MP', 33 * MIN));
  assert.equal(r?.guess_ms, 32 * MIN);
  assert.equal(r?.deviation_s, null);
});

test('a runner without a guess gets a receipt with no guess', () => {
  const r = receipt(runner('a', 'OK', 33 * MIN), { guesses: new Map() });
  assert.equal(r?.guess_ms, null);
  assert.equal(r?.deviation_s, null);
});

test('the pictures are drawn at random for each receipt', () => {
  const last = receipt(runner('a', 'OK', 33 * MIN), { random: () => 0.999 });
  assert.equal(last?.garland, GARLANDS.at(-1));
  assert.deepEqual(last?.motif, { art: MOTIFS.at(-1) });
});

test("the operator's mascot is one of the motifs, for everyone alike", () => {
  const mascot = '/data/kvitto-maskot.png';
  // a, 32:30 against 32:00, is closest in the class: no picture of its own.
  const closest = receipt(runner('a', 'OK', 32 * MIN + 30_000), { mascot, random: () => 0 });
  assert.deepEqual(closest?.motif, { art: MOTIFS[0] });
  const last = receipt(runner('a', 'OK', 33 * MIN + 15_000), { mascot, random: () => 0.999 });
  assert.deepEqual(last?.motif, { file: mascot });
});

test('the scoreboard layout is chosen by the operator, the MeOS one by default', () => {
  const view = runner('a', 'OK', 33 * MIN);
  assert.equal(receipt(view, { layout: 'scoreboard' })?.layout, 'scoreboard');
});
