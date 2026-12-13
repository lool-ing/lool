// Authored for lool. Not ported from upstream.
//
// The prognosis page of a "Gissa din tid" competition: what each runner
// should run, from their own Eventor results, beside their guess and the
// live time. Staff only: it is personal data and never reaches the mirror.

/** Why a runner has no prognosis. */
export type PrognosMissing =
  'not_fetched' | 'no_eventor_id' | 'protected' | 'no_course_length' | 'too_few' | 'failed';

export interface PrognosEstimateDTO {
  /** The weighted median pace times the course length, whole seconds. */
  ms: number;
  /** Weighted 25th and 75th percentile of the pace, as times. */
  low_ms: number;
  high_ms: number;
  /** Races behind it. */
  races: number;
}

export interface PrognosRowDTO {
  competitor_id: string;
  name: string;
  club: string | null;
  class_name: string;
  prognos: PrognosEstimateDTO | null;
  missing: PrognosMissing | null;
  guess_ms: number | null;
  /** The guess is an unconfirmed web guess from the pre-guess file. */
  guess_draft: boolean;
  /** Guess minus prognosis, whole seconds: negative is optimistic. */
  guess_vs_prognos_s: number | null;
  time_ms: number | null;
  status: string;
  /** A class without timing: an OK runner is Deltagit (SOFT). */
  no_timing: boolean;
  /** Running time minus guess, whole seconds; null unless OK. */
  vs_guess_s: number | null;
  /** Running time minus prognosis, whole seconds; null unless OK. */
  vs_prognos_s: number | null;
}

export interface PrognosDTO {
  /** Null before the race has started: runners not read yet are waiting. */
  race_started_at_ms: number | null;
  fetch: {
    running: boolean;
    done: number;
    total: number;
    failed: number;
    finished_at_ms: number | null;
  };
  /** By class, then name. */
  rows: PrognosRowDTO[];
  summary: {
    /** Guessed furthest below the prognosis, relative to it. */
    most_optimistic: { competitor_id: string; name: string; pct: number } | null;
    /** Finished runners with both a guess and a prognosis. */
    duel: {
      runners: number;
      prognos_closer: number;
      guess_closer: number;
      /** Median absolute deviation, whole seconds. */
      prognos_median_s: number;
      guess_median_s: number;
    } | null;
  };
}

/** What auto-fika needs on the fika desk. Staff only, like the prognosis. */
export interface FikaPacesDTO {
  /** The edge's clock, which race_started_at_ms is on. */
  now_ms: number;
  race_started_at_ms: number | null;
  /** Null: no prognosis, so the middle rate. */
  guests: Array<{ competitor_id: string; pace_s_per_km: number | null }>;
}
