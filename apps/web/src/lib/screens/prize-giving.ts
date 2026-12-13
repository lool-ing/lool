// Authored for lool. Not ported from upstream.
//
// The prize-giving presentation's deck (ADR-0019): what each click shows.
// Pure. It computes no results: places, winners and organisers come from
// the edge's guess-results; this only orders them for the reveal and
// shares the children's awards out.

import type {
  FikaBoardDTO,
  FikaGuestDTO,
  GuessClassDTO,
  GuessResultsDTO,
  GuessRunnerDTO,
} from '@lool-ing/shared-types';

/** Rows a results slide holds on a 1080p TV. */
export const RESULT_ROWS = 10;
const FUN_AWARDS = 5;
const FIKA_TOP = 5;

export type Award = 'best' | 'fastest' | `fun${number}`;
export type ResultRow = GuessRunnerDTO & { award?: Award };
/** A runner as a slide names them: with the guess, time and deviation. */
export type Who = Pick<
  GuessRunnerDTO,
  'competitor_id' | 'name' | 'guess_ms' | 'time_ms' | 'deviation_s'
>;
/** `className` null: the whole race, not one class. */
export type ClassWho = { className: string | null; who: Who[] };

/** `who` null: the heading alone, before anyone is named. */
export type PrizeSlide =
  | { kind: 'title' }
  | { kind: 'award'; className: string; award: Award; who: Who[] | null }
  | { kind: 'place'; className: string | null; place: 1 | 2 | 3; who: Who[] | null }
  | { kind: 'winners'; classes: ClassWho[] }
  | { kind: 'drum' }
  | { kind: 'organiser'; className: string | null; who: Who[] | null }
  | { kind: 'organisers'; classes: ClassWho[] }
  | { kind: 'fika-title' }
  | { kind: 'fika-bars'; guests: FikaGuestDTO[] }
  | { kind: 'fika-champion'; names: string[] }
  | { kind: 'fika-guess'; who: { name: string; guess: number; eaten: number }[] }
  | { kind: 'results'; cls: GuessClassDTO; rows: ResultRow[]; page: number; pages: number }
  | {
      kind: 'last';
      /** Null: not named for this row. */
      summary: {
        className: string | null;
        winners: string[] | null;
        organisers: string[] | null;
      }[];
    };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'sv');

/** "0:04": how far from the guess, whole seconds, either way. */
export function offBy(s: number): string {
  const abs = Math.abs(s);
  return `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

/** The year of the next race: the one after this race's. */
export function prizeYear(r: GuessResultsDTO): number {
  const at = r.race_started_at_ms ?? r.planned_start_ms ?? r.server_time_ms;
  return new Date(at).getFullYear() + 1;
}

/** Every child of the class gets exactly one award: the closest guess,
 * then the fastest of those left, then a fun one each in name order. */
export function childAwards(c: GuessClassDTO): Array<Who & { award: Award }> {
  const all = [...c.finished, ...c.out, ...c.other];
  const out: Array<Who & { award: Award }> = [];
  const give = (r: GuessRunnerDTO, award: Award) => out.push({ ...who(r), award });
  const left = all.filter((r) => !r.winner);
  for (const r of all.filter((r) => r.winner)) give(r, 'best');
  const times = left.filter((r) => r.status === 'OK' && r.time_ms !== null).map((r) => r.time_ms!);
  const fastest = times.length > 0 ? Math.min(...times) : null;
  const rest = left.filter((r) => fastest === null || r.status !== 'OK' || r.time_ms !== fastest);
  for (const r of left.filter((r) => !rest.includes(r))) give(r, 'fastest');
  rest.sort(byName).forEach((r, i) => give(r, `fun${i % FUN_AWARDS}`));
  return out;
}

const who = (r: Who): Who => ({
  competitor_id: r.competitor_id,
  name: r.name,
  guess_ms: r.guess_ms,
  time_ms: r.time_ms,
  deviation_s: r.deviation_s,
});

const pageOf = <T>(list: T[]): T[][] =>
  Array.from({ length: Math.max(1, Math.ceil(list.length / RESULT_ROWS)) }, (_, i) =>
    list.slice(i * RESULT_ROWS, (i + 1) * RESULT_ROWS)
  );

function childSlides(c: GuessClassDTO): PrizeSlide[] {
  const awards = childAwards(c);
  const reveal = (award: Award, list: Who[]): PrizeSlide[] => [
    { kind: 'award', className: c.name, award, who: null },
    { kind: 'award', className: c.name, award, who: list.map(who) },
  ];
  // Each fun award to one child, then the fastest, the closest last; only
  // a tie shares a slide.
  const shared = (award: Award) => {
    const list = awards.filter((a) => a.award === award);
    return list.length > 0 ? reveal(award, list) : [];
  };
  return [
    ...awards.filter((a) => a.award.startsWith('fun')).flatMap((a) => reveal(a.award, [a])),
    ...shared('fastest'),
    ...shared('best'),
  ];
}

/** 3rd, 2nd and 1st, the place alone and then who: one click each. */
function placeSlides(className: string | null, classes: GuessClassDTO[]): PrizeSlide[] {
  return ([3, 2, 1] as const).flatMap((place) => {
    const list = classes
      .flatMap((c) => c.finished)
      .filter((r) => r.place === place)
      .map(who);
    return list.length > 0
      ? [
          { kind: 'place' as const, className, place, who: null },
          { kind: 'place' as const, className, place, who: list },
        ]
      : [];
  });
}

/** The guest closest to their own guess of how much they would eat; a tie
 * shares it. Nobody on the board with a guess: no slide. */
function fikaGuessSlides(
  guests: FikaGuestDTO[],
  guesses: NonNullable<GuessResultsDTO['fika_guesses']>
): PrizeSlide[] {
  const guessed = guests.flatMap((g) => {
    const guess = guesses.find((x) => x.competitor_id === g.competitor_id)?.fika_count;
    return guess === undefined ? [] : [{ name: g.name, guess, eaten: g.total }];
  });
  if (guessed.length === 0) return [];
  const off = (g: { guess: number; eaten: number }) => Math.abs(g.eaten - g.guess);
  const best = Math.min(...guessed.map(off));
  return [{ kind: 'fika-guess', who: guessed.filter((g) => off(g) === best).sort(byName) }];
}

function fikaSlides(
  fika: FikaBoardDTO | null,
  guesses: GuessResultsDTO['fika_guesses'] = []
): PrizeSlide[] {
  const eaten = [...(fika?.guests ?? [])]
    .filter((g) => g.total > 0)
    .sort((a, b) => b.total - a.total || byName(a, b));
  if (eaten.length === 0) return [];
  // Every guest tied at the top is a champion, however many; the rest of
  // the top five count down to them, each click adding one name.
  const best = eaten[0]!.total;
  const champions = eaten.filter((g) => g.total === best).map((g) => g.name);
  const rest = eaten.filter((g) => g.total < best).slice(0, FIKA_TOP - 1);
  const bars: PrizeSlide[] = [];
  for (let r = rest.length; r >= 1; r--)
    bars.push({ kind: 'fika-bars', guests: rest.slice(r - 1) });
  return [
    { kind: 'fika-title' },
    ...bars,
    { kind: 'fika-champion', names: champions },
    ...fikaGuessSlides(fika!.guests, guesses),
  ];
}

const winnersOf = (classes: GuessClassDTO[]) =>
  classes.flatMap((c) => c.finished.filter((x) => x.winner).map((x) => x.name));

export function buildDeck(r: GuessResultsDTO, fika: FikaBoardDTO | null): PrizeSlide[] {
  const guessing = r.classes.filter((c) => c.guesses);
  const counting = guessing.filter((c) => c.counts_worst);
  const organisersOf = (c: GuessClassDTO) =>
    r.organisers.filter((o) => o.class_id === c.id).map(who);
  // An older edge sends no rules: the ones it had.
  const rules = r.rules ?? {
    organiser: 'furthest',
    organiser_scope: 'class',
    winner_scope: 'class',
  };
  const oneWinner = rules.winner_scope === 'race';
  const oneOrganiser = rules.organiser_scope === 'race';
  const nobody = rules.organiser === 'none';
  // The children, the fika league, then 3-2-1 in each counting class, or once
  // over them all.
  const deck: PrizeSlide[] = [
    { kind: 'title' },
    ...guessing.filter((c) => !c.counts_worst).flatMap(childSlides),
    ...fikaSlides(fika, r.fika_guesses),
    ...(oneWinner
      ? placeSlides(null, counting)
      : counting.flatMap((c) => placeSlides(c.name, [c]))),
  ];
  // The winners side by side, then next year's organisers, last of all.
  if (counting.length > 0 && !oneWinner)
    deck.push({
      kind: 'winners',
      classes: counting.map((c) => ({
        className: c.name,
        who: c.finished.filter((x) => x.winner).map(who),
      })),
    });
  const organisers: ClassWho[] = (
    oneOrganiser
      ? [{ className: null, who: r.organisers.map(who) }]
      : counting.map((c) => ({ className: c.name, who: organisersOf(c) }))
  ).filter((o) => o.who.length > 0);
  // The closest organise and were just named as the winners: no second reveal.
  const named = rules.organiser === 'closest' && oneOrganiser === oneWinner;
  if (organisers.length > 0 && !named)
    deck.push(
      { kind: 'drum' },
      ...organisers.flatMap((o): PrizeSlide[] => [
        { kind: 'organiser', className: o.className, who: null },
        { kind: 'organiser', className: o.className, who: o.who },
      ])
    );
  if (organisers.length > 0) deck.push({ kind: 'organisers', classes: organisers });

  for (const c of guessing) {
    if (c.counts_worst) {
      const pages = pageOf<ResultRow>(c.finished);
      pages.forEach((rows, i) =>
        deck.push({ kind: 'results', cls: c, rows, page: i + 1, pages: pages.length })
      );
    } else {
      const awards = new Map(childAwards(c).map((a) => [a.competitor_id, a.award]));
      const rows = [...c.finished, ...c.out, ...c.other]
        .sort(byName)
        .map((x): ResultRow => ({ ...x, place: null, award: awards.get(x.competitor_id)! }));
      const pages = pageOf(rows);
      pages.forEach((p, i) =>
        deck.push({ kind: 'results', cls: c, rows: p, page: i + 1, pages: pages.length })
      );
    }
  }
  deck.push({
    kind: 'last',
    summary: [
      ...guessing.map((c) => ({
        className: c.name,
        winners: oneWinner && c.counts_worst ? null : winnersOf([c]),
        organisers:
          c.counts_worst && !oneOrganiser && !nobody ? organisersOf(c).map((o) => o.name) : null,
      })),
      {
        className: null,
        winners: oneWinner ? winnersOf(counting) : null,
        organisers: oneOrganiser && !nobody ? r.organisers.map((o) => o.name) : null,
      },
    ].filter((s) => s.winners !== null || s.organisers !== null),
  });
  return deck;
}
