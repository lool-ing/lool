// Authored for lool. Not ported from upstream.
//
// A synthetic race in progress, typed against the shared contracts: the
// mirror's pages are built and checked against it before the edge
// routes exist. All names are made up.

import {
  FIKA_ITEMS,
  type GuessOrganiserDTO,
  type GuessRunnerDTO,
  type MirrorSnapshot,
} from '@lool-ing/shared-types';

const ID = '0b7f6d0e-9a43-4f7e-8f3c-2b1a5d6c7e8f';
const MIN = 60_000;

function runner(
  id: string,
  name: string,
  club: string | null,
  over: Partial<GuessRunnerDTO>
): GuessRunnerDTO {
  return {
    competitor_id: id,
    name,
    club,
    guess_ms: null,
    time_ms: null,
    deviation_s: null,
    place: null,
    winner: false,
    worst: false,
    expected_finish_ms: null,
    status: 'OK',
    ...over,
  };
}

function organiser(
  id: string,
  name: string,
  club: string | null,
  times: { guess_ms: number; time_ms: number; deviation_s: number },
  place: number
): GuessOrganiserDTO {
  return {
    competitor_id: id,
    name,
    club,
    class_id: 'c-kort',
    class_name: 'Kort 3 km',
    ...times,
    place,
    marked: true,
  };
}

/** The race started 35 minutes before `now`. */
export function raceFixture(now: number): MirrorSnapshot {
  const start = now - 35 * MIN;
  const done = (guess: number, time: number) => ({
    guess_ms: guess * 1000,
    time_ms: time * 1000,
    deviation_s: time - guess,
  });
  const out = (guessMin: number) => ({
    guess_ms: guessMin * MIN,
    expected_finish_ms: start + guessMin * MIN,
    status: 'PEND',
  });
  const competition = {
    id: ID,
    name: 'Klubbträning i december',
    theme: 'jul' as const,
    planned_start_ms: start,
    race_started_at_ms: start,
    clock_offset_min: 60,
  };
  return {
    written_at_ms: now,
    competition,
    entrants: [],
    results: {
      competition_id: ID,
      name: competition.name,
      theme: 'jul',
      worst_label: 'Längst ifrån',
      planned_start_ms: start,
      race_started_at_ms: start,
      server_time_ms: now,
      latest_read: { competitor_id: 'k2', at_ms: now - 2 * MIN },
      classes: [
        {
          id: 'c-kort',
          name: 'Kort 3 km',
          guesses: true,
          counts_worst: true,
          finished: [
            runner('k1', 'Alva Testsson', 'Exempelklubben', {
              ...done(1500, 1492),
              place: 1,
              winner: true,
            }),
            runner('k2', 'Bertil Prov', 'OK Påhitt', {
              ...done(1800, 1848),
              place: 2,
            }),
            runner('k3', 'Cecilia Exempel', null, { ...done(1320, 1513), place: 3, worst: true }),
            runner('k4', 'David Utan', 'Exempelklubben', { time_ms: 1_700_000 }),
          ],
          out: [runner('k5', 'Eva Skog', 'OK Påhitt', out(40))],
          other: [runner('k6', 'Filip Bruten', null, { status: 'DNF' })],
          no_guess_count: 1,
        },
        {
          id: 'c-lang',
          name: 'Lång 7 km',
          guesses: true,
          counts_worst: true,
          finished: [],
          out: [
            runner('l1', 'Greta Långt', 'Exempelklubben', out(33)),
            runner('l2', 'Hugo Ännu', null, out(55)),
          ],
          other: [],
          no_guess_count: 0,
        },
        {
          id: 'c-gul',
          name: 'Gul 2 km',
          guesses: true,
          counts_worst: false,
          finished: [
            runner('g1', 'Ines Liten', 'OK Påhitt', {
              ...done(1200, 1230),
              place: 1,
              winner: true,
            }),
          ],
          out: [],
          other: [],
          no_guess_count: 0,
        },
        {
          id: 'c-fika',
          name: 'Bara fika',
          guesses: false,
          counts_worst: false,
          finished: [],
          out: [],
          other: [],
          no_guess_count: 0,
        },
      ],
      // One per class that counts it (Gul does not): the furthest in Kort.
      organisers: [organiser('k3', 'Cecilia Exempel', null, done(1320, 1513), 3)],
      results_revealed: true,
    },
    fika: {
      items: FIKA_ITEMS,
      guests: [
        {
          competitor_id: 'f1',
          name: 'Johan Kaka',
          counts: { pepparkaka: 4, grot: 1, glogg: 2, mandlar_russin: 1, lussebulle: 1 },
          total: 9,
        },
        {
          competitor_id: 'f2',
          name: 'Karin Kanel',
          counts: { pepparkaka: 1, grot: 2, glogg: 1, mandlar_russin: 0, lussebulle: 2 },
          total: 6,
        },
        {
          competitor_id: 'f3',
          name: 'Lars Lugn',
          counts: { pepparkaka: 0, grot: 0, glogg: 0, mandlar_russin: 0, lussebulle: 0 },
          total: 0,
        },
      ],
    },
  };
}
