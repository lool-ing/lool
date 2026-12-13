// Authored for lool. Not ported from upstream.
//
// The prognosis page of a "Gissa din tid" competition: what each runner
// should run, from their own Eventor races, beside their guess and the
// live time. Pure; routes/prognos.ts feeds it.
//
// The estimate is a weighted median of the runner's paces (min/km) times
// the course length of their class. A race of the same length weighs 1,
// one half or twice as long weighs (1/2)² = 1/4. Leaving one race out at
// a time and predicting it from the others, on a real club's year of
// results, the median time error was about 13.7 % unweighted and 12.7 %
// with this weight, and 46 % of the races fell inside the p25–p75 spread.

import type {
  GuessResultsDTO,
  PrognosDTO,
  PrognosEstimateDTO,
  PrognosRowDTO,
} from '@lool-ing/shared-types';

import type { PastRun } from '../eventor/personResults.ts';

/** Fewer races than this give no prognosis. */
export const MIN_RACES = 3;

export function estimate(runs: readonly PastRun[], lengthM: number): PrognosEstimateDTO | null {
  if (runs.length < MIN_RACES) return null;
  const paces = runs
    .map((r) => ({
      pace: r.pace_s_per_km,
      w: (Math.min(r.length_m, lengthM) / Math.max(r.length_m, lengthM)) ** 2,
    }))
    .sort((a, b) => a.pace - b.pace);
  const total = paces.reduce((s, p) => s + p.w, 0);
  const quantile = (q: number) => {
    let acc = 0;
    for (const p of paces) if ((acc += p.w) >= q * total) return p.pace;
    return paces.at(-1)!.pace;
  };
  const time = (pace: number) => Math.round((pace * lengthM) / 1000) * 1000;
  return {
    ms: time(quantile(0.5)),
    low_ms: time(quantile(0.25)),
    high_ms: time(quantile(0.75)),
    races: runs.length,
  };
}

export interface PrognosInput {
  raceStartedAtMs: number | null;
  /** guessResults() with the guesses shown. */
  results: GuessResultsDTO;
  classLengthM: ReadonlyMap<string, number | null>;
  people: ReadonlyMap<string, { eventorPersonId: number | null; protected: boolean }>;
  /** Runners in a class without timing (the result list says Deltagit). */
  noTiming: ReadonlySet<string>;
  /** Fetched races per competitor; absent = not fetched (yet). */
  runs: ReadonlyMap<string, readonly PastRun[] | 'failed'>;
  fetch: PrognosDTO['fetch'];
  /** Runners whose guess is an unconfirmed web guess. */
  drafts?: ReadonlySet<string>;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
};

/** A fika guest runs no course, so just their typical pace. */
export const medianPace = (runs: readonly PastRun[]): number | null =>
  runs.length < MIN_RACES ? null : median(runs.map((r) => r.pace_s_per_km));

export function prognosReport(input: PrognosInput): PrognosDTO {
  const rows: PrognosRowDTO[] = [];
  for (const cls of input.results.classes) {
    const lengthM = input.classLengthM.get(cls.id) ?? null;
    for (const r of [...cls.finished, ...cls.out, ...cls.other]) {
      const person = input.people.get(r.competitor_id);
      const runs = input.runs.get(r.competitor_id);
      let prognos: PrognosEstimateDTO | null = null;
      let missing: PrognosRowDTO['missing'] = null;
      if (person?.protected) missing = 'protected';
      else if (person?.eventorPersonId == null) missing = 'no_eventor_id';
      else if (lengthM === null || lengthM <= 0) missing = 'no_course_length';
      else if (runs === undefined) missing = 'not_fetched';
      else if (runs === 'failed') missing = 'failed';
      else if ((prognos = estimate(runs, lengthM)) === null) missing = 'too_few';
      const p = prognos === null ? null : prognos.ms / 1000;
      rows.push({
        competitor_id: r.competitor_id,
        name: r.name,
        club: r.club,
        class_name: cls.name,
        prognos,
        missing,
        guess_ms: r.guess_ms,
        guess_draft: r.guess_ms !== null && (input.drafts?.has(r.competitor_id) ?? false),
        guess_vs_prognos_s:
          r.guess_ms !== null && p !== null ? Math.floor(r.guess_ms / 1000) - p : null,
        time_ms: r.time_ms,
        status: r.status,
        no_timing: input.noTiming.has(r.competitor_id),
        vs_guess_s: r.deviation_s,
        vs_prognos_s:
          r.status === 'OK' && r.time_ms !== null && p !== null
            ? Math.floor(r.time_ms / 1000) - p
            : null,
      });
    }
  }
  rows.sort(
    (a, b) => a.class_name.localeCompare(b.class_name, 'sv') || a.name.localeCompare(b.name, 'sv')
  );

  let optimist: { row: PrognosRowDTO; ratio: number } | null = null;
  for (const r of rows) {
    if (r.guess_vs_prognos_s === null || r.prognos === null) continue;
    const ratio = r.guess_vs_prognos_s / (r.prognos.ms / 1000);
    if (optimist === null || ratio < optimist.ratio) optimist = { row: r, ratio };
  }

  const both = rows.filter((r) => r.vs_guess_s !== null && r.vs_prognos_s !== null);
  const g = both.map((r) => Math.abs(r.vs_guess_s!));
  const p = both.map((r) => Math.abs(r.vs_prognos_s!));
  return {
    race_started_at_ms: input.raceStartedAtMs,
    fetch: input.fetch,
    rows,
    summary: {
      most_optimistic:
        optimist === null
          ? null
          : {
              competitor_id: optimist.row.competitor_id,
              name: optimist.row.name,
              pct: Math.round(optimist.ratio * 1000) / 10,
            },
      duel:
        both.length === 0
          ? null
          : {
              runners: both.length,
              prognos_closer: both.filter((_, i) => p[i]! < g[i]!).length,
              guess_closer: both.filter((_, i) => g[i]! < p[i]!).length,
              prognos_median_s: median(p),
              guess_median_s: median(g),
            },
    },
  };
}
