// Authored for lool. Not ported from upstream.
//
// Results of a "Gissa din tid" competition (ADR-0019), from the projection
// and the guesses in force: the runners ranked by how close they came to
// their own guess, and who organises next year's race by the competition's
// rule, each per class or over the whole race. Pure; the route feeds it.

import { ORGANISER_LABEL } from '@lool-ing/shared-types';
import type {
  GuessClassDTO,
  GuessOrganiserDTO,
  GuessResultsDTO,
  GuessRunnerDTO,
  GuessScope,
} from '@lool-ing/shared-types';

import type { Class, Competition } from '../db/types.ts';
import { publicIdentity } from '../privacy/protectedIdentity.ts';
import type { Guess } from './guesses.ts';
import type { CompetitorView } from './types.ts';

export interface GuessResultsInput {
  competition: Pick<
    Competition,
    | 'id'
    | 'name'
    | 'resultForm'
    | 'theme'
    | 'worstLabel'
    | 'organiserRule'
    | 'organiserScope'
    | 'winnerScope'
    | 'resultsRevealed'
    | 'plannedStartMs'
    | 'raceStartedAtMs'
  >;
  classes: ReadonlyArray<Pick<Class, 'id' | 'name' | 'guesses' | 'countsWorst'>>;
  competitors: Iterable<CompetitorView>;
  guesses: ReadonlyMap<string, readonly Guess[]>;
  nowMs: number;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'sv');

export function guessResults(input: GuessResultsInput): GuessResultsDTO {
  const c = input.competition;
  const started = c.raceStartedAtMs;
  const views = [...input.competitors];
  let latestRead: GuessResultsDTO['latest_read'] = null;

  const classOf = (cls: GuessResultsInput['classes'][number]): GuessClassDTO => {
    const runners = cls.guesses ? views.filter((v) => v.class_id === cls.id) : [];
    const finished: GuessRunnerDTO[] = [];
    const out: GuessRunnerDTO[] = [];
    const other: GuessRunnerDTO[] = [];
    let noGuess = 0;
    for (const v of runners) {
      const guessMs = input.guesses.get(v.id)?.at(-1)?.guess_ms ?? null;
      if (guessMs === null) noGuess++;
      if (started !== null) {
        const read = v.card_read_history.findLast((r) => r.event_time_ms >= started);
        if (read !== undefined && (latestRead === null || read.event_time_ms > latestRead.at_ms))
          latestRead = { competitor_id: v.id, at_ms: read.event_time_ms };
      }
      // A class without timing publishes no time (as the result list).
      const timeMs = v.status === 'PEND' || v.no_timing ? null : v.elapsed_time_ms;
      const startMs = v.start_time_ms ?? c.plannedStartMs;
      // Before the race has started in the app no guess is shown (ADR-0019).
      const shown = started === null ? null : guessMs;
      const row: GuessRunnerDTO = {
        competitor_id: v.id,
        ...publicIdentity(v),
        guess_ms: shown,
        time_ms: timeMs,
        deviation_s:
          v.status === 'OK' && timeMs !== null && shown !== null
            ? Math.floor(timeMs / 1000) - Math.floor(shown / 1000)
            : null,
        place: null,
        winner: false,
        worst: false,
        expected_finish_ms: shown !== null && startMs !== null ? startMs + shown : null,
        status: v.status,
      };
      if (v.status === 'OK') finished.push(row);
      else if (v.status === 'PEND') out.push(row);
      else other.push(row);
    }

    const placed = finished
      .filter((r) => r.deviation_s !== null)
      .sort((a, b) => abs(a) - abs(b) || byName(a, b));

    return {
      id: cls.id,
      name: cls.name,
      guesses: cls.guesses,
      counts_worst: cls.countsWorst,
      finished: [...placed, ...finished.filter((r) => r.deviation_s === null).sort(byName)],
      out: out.sort(
        (a, b) =>
          (a.expected_finish_ms ?? Infinity) - (b.expected_finish_ms ?? Infinity) || byName(a, b)
      ),
      other: other.sort(byName),
      no_guess_count: noGuess,
    };
  };

  const classes = c.resultForm === 'guess_time' ? input.classes.map(classOf) : [];

  // A class that does not count (every child gets a prize) is always on its own.
  const counting = classes.filter((cls) => cls.counts_worst);
  const groups = (scope: GuessScope) =>
    scope === 'race' ? [counting] : counting.map((cls) => [cls]);
  const placedIn = (group: GuessClassDTO[]) =>
    group.flatMap((cls) =>
      cls.finished.filter((r) => r.deviation_s !== null).map((r) => ({ cls, r }))
    );

  for (const group of [
    ...groups(c.winnerScope),
    ...classes.filter((cls) => !cls.counts_worst).map((cls) => [cls]),
  ]) {
    const placed = placedIn(group)
      .map(({ r }) => r)
      .sort((a, b) => abs(a) - abs(b));
    rank(placed);
    for (const r of placed) r.winner = r.place === 1;
  }

  // The closest of each group, or the furthest, all of a tie. The furthest
  // is never a winner, nor the closest of the group (one finisher, or
  // everyone equal).
  const organisers: GuessOrganiserDTO[] = [];
  const furthest = c.organiserRule === 'furthest';
  for (const group of c.organiserRule === 'none' ? [] : groups(c.organiserScope)) {
    const placed = placedIn(group);
    const closest = Math.min(...placed.map(({ r }) => abs(r)));
    const rest = placed.filter(({ r }) => !r.winner && abs(r) !== closest);
    const named = furthest ? Math.max(...rest.map(({ r }) => abs(r))) : closest;
    for (const { cls, r } of (furthest ? rest : placed).filter((p) => abs(p.r) === named)) {
      r.worst = furthest;
      organisers.push({
        competitor_id: r.competitor_id,
        name: r.name,
        club: r.club,
        class_id: cls.id,
        class_name: cls.name,
        guess_ms: r.guess_ms!,
        time_ms: r.time_ms!,
        deviation_s: r.deviation_s!,
        place: r.place!,
        marked: true,
      });
    }
  }

  return {
    competition_id: c.id,
    name: c.name,
    theme: c.theme,
    worst_label: c.worstLabel ?? ORGANISER_LABEL[c.organiserRule],
    rules: {
      organiser: c.organiserRule,
      organiser_scope: c.organiserScope,
      winner_scope: c.winnerScope,
    },
    planned_start_ms: c.plannedStartMs,
    race_started_at_ms: started,
    server_time_ms: input.nowMs,
    classes,
    latest_read: latestRead,
    organisers,
    results_revealed: c.resultsRevealed,
  };
}

const abs = (r: { deviation_s: number | null }) => Math.abs(r.deviation_s!);

/** Competition ranking on the absolute deviation of a sorted list: 1, 1, 3. */
function rank(list: Array<{ deviation_s: number | null; place: number | null }>): void {
  list.forEach((r, i) => {
    const prev = list[i - 1];
    r.place = prev !== undefined && abs(prev) === abs(r) ? prev.place : i + 1;
  });
}
