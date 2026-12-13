// Authored for lool. Not ported from upstream.
//
// The "Gissa din tid" competition form: each runner guesses their own
// running time before the start, and the closest guess wins the class.
// These are the contracts the edge, the web app and the public mirror
// share; the rule itself is described in the ADR for the form.

const MIN_GUESS_MS = 60_000;
const MAX_GUESS_MS = 4 * 3_600_000;

/** A guess as typed: `m` (minutes), `m:ss` or `h:mm:ss`. A dot or comma
 * may stand for the colon. Returns milliseconds, or null when the input
 * is not one of those forms or is outside 1:00 to 4:00:00. */
export function parseGuess(input: string): number | null {
  const parts = input.trim().replace(/[.,]/g, ':').split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const n = parts.map(Number);
  let sec: number;
  if (n.length === 1) {
    sec = n[0]! * 60;
  } else {
    // Every field after the first must be two digits: "32:5" is not 32:05.
    if (parts.slice(1).some((p) => p.length !== 2) || n.slice(1).some((v) => v > 59)) return null;
    sec = n.length === 2 ? n[0]! * 60 + n[1]! : n[0]! * 3600 + n[1]! * 60 + n[2]!;
  }
  const ms = sec * 1000;
  return ms >= MIN_GUESS_MS && ms <= MAX_GUESS_MS ? ms : null;
}

/** `m:ss` under an hour, `h:mm:ss` from an hour. */
export function formatGuess(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export const FIKA_ITEMS = ['pepparkaka', 'grot', 'glogg', 'mandlar_russin', 'lussebulle'] as const;
export type FikaItem = (typeof FIKA_ITEMS)[number];

/** How many portions a fika guest thinks they have time for. */
export const MAX_FIKA_GUESS = 999;
export const validFikaCount = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_FIKA_GUESS;
/** A fika guess as typed, or null. */
export const parseFikaCount = (input: string): number | null =>
  /^\d{1,3}$/.test(input.trim()) && validFikaCount(Number(input)) ? Number(input) : null;

export type ResultForm = 'standard' | 'guess_time';
export type CompetitionTheme = 'none' | 'jul';

/** Who organises next year's race: the furthest from their guess, the
 * closest, or nobody. */
export const ORGANISER_RULES = ['furthest', 'closest', 'none'] as const;
export type OrganiserRule = (typeof ORGANISER_RULES)[number];
/** The organisers' label, unless the competition has its own. */
export const ORGANISER_LABEL: Record<OrganiserRule, string> = {
  furthest: 'Längst ifrån',
  closest: 'Arrangerar nästa år',
  none: 'Längst ifrån',
};
/** Named in each class, or once over every class that counts. */
export const GUESS_SCOPES = ['class', 'race'] as const;
export type GuessScope = (typeof GUESS_SCOPES)[number];
export interface GuessRules {
  organiser: OrganiserRule;
  organiser_scope: GuessScope;
  winner_scope: GuessScope;
}

/** One runner in a guessing class, as public pages may show them: the
 * name and club have been through publicIdentity(). */
export interface GuessEntrantDTO {
  competitor_id: string;
  name: string;
  club: string | null;
  class_id: string;
  class_name: string;
  /** A fika guest: guesses a number of portions, not a time. */
  fika?: true;
}

export interface GuessRunnerDTO {
  competitor_id: string;
  name: string;
  club: string | null;
  /** Null before the race has started in the app, and when there is no guess. */
  guess_ms: number | null;
  /** Official elapsed time from the projection; null until finished. */
  time_ms: number | null;
  /** Running time minus guess, whole seconds; null unless both exist. */
  deviation_s: number | null;
  /** By absolute deviation, in the class or, when the winner is named over
   * the whole race, among every class that counts. */
  place: number | null;
  winner: boolean;
  /** Furthest from their guess, and so an organiser; never set when the
   * closest organise, or nobody. */
  worst: boolean;
  /** Start plus guess; null before the race has started in the app. */
  expected_finish_ms: number | null;
  status: string;
  /** Place by running time, ties shared; only in hidden results, where
   * it stands in for `place`. */
  time_place?: number;
}

export interface GuessClassDTO {
  id: string;
  name: string;
  guesses: boolean;
  counts_worst: boolean;
  /** OK with a time: placed ones by absolute deviation, then unplaced. */
  finished: GuessRunnerDTO[];
  /** Still racing, by expected finish, unknown last. */
  out: GuessRunnerDTO[];
  /** DNF, DSQ and other final statuses; never placed. */
  other: GuessRunnerDTO[];
  /** Staff only: hideGuessResults drops it, revealed or not. */
  no_guess_count?: number;
}

/** A runner on the organisers list: placed in a class that counts, and
 * named by the competition's rule (GuessRules). */
export interface GuessOrganiserDTO {
  competitor_id: string;
  name: string;
  club: string | null;
  class_id: string;
  class_name: string;
  guess_ms: number;
  time_ms: number;
  deviation_s: number;
  /** The runner's `place`. */
  place: number;
  /** Among the competition's organiser count, everyone tied at it too. */
  marked: boolean;
}

export interface GuessResultsDTO {
  competition_id: string;
  name: string;
  theme: CompetitionTheme;
  /** The label for the organisers, also the heading of their list. Unless
   * set: "Längst ifrån", or "Arrangerar nästa år" when the closest do. */
  worst_label: string;
  /** Only in revealed results and on the staff route: some clubs keep the
   * rule itself a secret until the prize-giving. */
  rules?: GuessRules;
  planned_start_ms: number | null;
  race_started_at_ms: number | null;
  server_time_ms: number;
  latest_read: { competitor_id: string; at_ms: number } | null;
  classes: GuessClassDTO[];
  /** The runners who arrange next year's race, in class order. */
  organisers: GuessOrganiserDTO[];
  /** False until the prize-giving; until then the public get only what
   * hideGuessResults leaves. Missing (an older edge) counts as false. */
  results_revealed?: boolean;
  /** Staff only (guess-results/full): hideGuessResults drops it, revealed
   * or not. */
  fika_guesses?: Array<{ competitor_id: string; fika_count: number }>;
}

/** Only guesses confirmed at the desk count: a public count would tell a
 * runner who guessed on the web that theirs never arrived. */
function uncounted(c: GuessClassDTO): GuessClassDTO {
  const copy = { ...c };
  delete copy.no_guess_count;
  return copy;
}

/** What the public may see before the prize-giving: a plain result list,
 * the finishers by running time with its place (`time_place`), and who is
 * still out, by name. Nothing of the guess: no guess, deviation, place by
 * deviation, winner, worst, expected finish (start plus guess) or
 * organiser. Revealed results pass whole; hiding hidden results changes
 * nothing. Never, revealed or not, the count of runners without a guess. */
export function hideGuessResults(r: GuessResultsDTO): GuessResultsDTO {
  const open = { ...r };
  delete open.fika_guesses;
  if (r.results_revealed === true) return { ...open, classes: r.classes.map(uncounted) };
  delete open.rules;
  // A default label would tell the rule: until the reveal, the one that fits any.
  if (Object.values(ORGANISER_LABEL).includes(r.worst_label))
    open.worst_label = ORGANISER_LABEL.closest;
  const hide = (x: GuessRunnerDTO): GuessRunnerDTO => ({
    ...x,
    guess_ms: null,
    deviation_s: null,
    place: null,
    winner: false,
    worst: false,
    expected_finish_ms: null,
  });
  // Ties go by name, then id: never by the order the ranking gave them.
  const byName = (a: GuessRunnerDTO, b: GuessRunnerDTO) =>
    a.name.localeCompare(b.name, 'sv') || a.competitor_id.localeCompare(b.competitor_id);
  // Rows without a time go last.
  const byTime = (a: GuessRunnerDTO, b: GuessRunnerDTO) =>
    a.time_ms === null || b.time_ms === null
      ? Number(a.time_ms === null) - Number(b.time_ms === null)
      : a.time_ms - b.time_ms || byName(a, b);
  // Competition ranking over the sorted list: an equal time shares the
  // place, the next is skipped. No time (an untimed class, or a snapshot
  // hidden before times were public): no place.
  const timePlaces = (list: GuessRunnerDTO[]) => {
    let place = 0;
    return list.map((x, i) => {
      if (x.time_ms === null) return hide(x);
      if (i === 0 || list[i - 1]!.time_ms !== x.time_ms) place = i + 1;
      return { ...hide(x), time_place: place };
    });
  };
  return {
    ...open,
    results_revealed: false,
    classes: r.classes.map((c) => ({
      ...uncounted(c),
      finished: timePlaces([...c.finished].sort(byTime)),
      out: [...c.out].sort(byName).map((x) => ({ ...hide(x), time_ms: null })),
      other: [...c.other].sort(byName).map((x) => ({ ...hide(x), time_ms: null })),
    })),
    organisers: [],
  };
}

export interface FikaGuestDTO {
  competitor_id: string;
  name: string;
  counts: Record<FikaItem, number>;
  total: number;
}

export interface FikaBoardDTO {
  items: readonly FikaItem[];
  /** By total, then name. */
  guests: FikaGuestDTO[];
}

/** What the mirror's poller writes for its public server. Every part
 * comes from a public edge route; a part the edge does not offer yet is
 * null. */
export interface MirrorSnapshot {
  written_at_ms: number;
  competition: {
    id: string;
    name: string;
    theme: CompetitionTheme;
    planned_start_ms: number | null;
    race_started_at_ms: number | null;
  } | null;
  entrants: GuessEntrantDTO[] | null;
  results: GuessResultsDTO | null;
  fika: FikaBoardDTO | null;
}
