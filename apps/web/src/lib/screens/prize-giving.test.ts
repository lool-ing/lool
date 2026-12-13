// Authored for lool. Not ported from upstream.
//
// The prize-giving deck (ADR-0019): what each click shows, from the
// results the edge computed. Invented data.

import { describe, it, expect } from 'vitest';
import {
  FIKA_ITEMS,
  type FikaBoardDTO,
  type GuessClassDTO,
  type GuessOrganiserDTO,
  type GuessResultsDTO,
  type GuessRules,
  type GuessRunnerDTO,
} from '@lool-ing/shared-types';
import {
  buildDeck,
  childAwards,
  offBy,
  prizeYear,
  type ClassWho,
  type PrizeSlide,
  type Who,
} from './prize-giving.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 9, 15);

const runner = (id: string, name: string, over: Partial<GuessRunnerDTO> = {}): GuessRunnerDTO => ({
  competitor_id: id,
  name,
  club: null,
  guess_ms: 30 * MIN,
  time_ms: 30 * MIN,
  deviation_s: 0,
  place: null,
  winner: false,
  worst: false,
  expected_finish_ms: null,
  status: 'OK',
  ...over,
});
const placed = (id: string, name: string, place: number, over: Partial<GuessRunnerDTO> = {}) =>
  runner(id, name, { place, winner: place === 1, ...over });
const cls = (id: string, name: string, over: Partial<GuessClassDTO> = {}): GuessClassDTO => ({
  id,
  name,
  guesses: true,
  counts_worst: true,
  finished: [],
  out: [],
  other: [],
  no_guess_count: 0,
  ...over,
});
const org = (id: string, name: string, class_id: string): GuessOrganiserDTO => ({
  competitor_id: id,
  name,
  club: null,
  class_id,
  class_name: class_id,
  guess_ms: 30 * MIN,
  time_ms: 40 * MIN,
  deviation_s: 600,
  place: 1,
  marked: true,
});
const results = (
  classes: GuessClassDTO[],
  organisers: GuessOrganiserDTO[] = []
): GuessResultsDTO => ({
  competition_id: 'c1',
  name: 'Julorienteringen',
  theme: 'jul',
  worst_label: 'Arrangör',
  planned_start_ms: T0,
  race_started_at_ms: T0,
  server_time_ms: T0 + 90 * MIN,
  latest_read: null,
  organisers,
  classes,
});
const counts = Object.fromEntries(FIKA_ITEMS.map((i) => [i, 1])) as Record<
  (typeof FIKA_ITEMS)[number],
  number
>;
const fikaOf = (totals: number[]): FikaBoardDTO => ({
  items: FIKA_ITEMS,
  guests: totals.map((total, i) => ({
    competitor_id: `g${i}`,
    name: `Gäst ${i + 1}`,
    counts,
    total,
  })),
});

const gul = cls('gul', 'Gul', {
  counts_worst: false,
  finished: [
    placed('a', 'Anna', 1, { time_ms: 20 * MIN }), // closest and fastest
    placed('b', 'Bo', 2, { time_ms: 22 * MIN }),
    placed('c', 'Cia', 3, { time_ms: 25 * MIN }),
  ],
});

/** A readable line per slide. */
const names = (who: Who[] | null) => (who ? who.map((w) => w.name).join('+') : '?');
const perClass = (classes: ClassWho[]) =>
  classes.map((c) => `${c.className}=${names(c.who)}`).join(',');
const describeSlide = (s: PrizeSlide): string => {
  switch (s.kind) {
    case 'title':
      return 'title';
    case 'award':
      return `${s.award}:${names(s.who)}`;
    case 'place':
      return `${s.place}:${names(s.who)}`;
    case 'winners':
      return `winners:${perClass(s.classes)}`;
    case 'drum':
      return 'drum';
    case 'organiser':
      return `org:${s.className}:${names(s.who)}`;
    case 'organisers':
      return `orgs:${perClass(s.classes)}`;
    case 'fika-title':
      return 'fika';
    case 'fika-bars':
      return `bars:${s.guests.map((g) => g.name).join(',')}`;
    case 'fika-champion':
      return `champ:${s.names.join('+')}`;
    case 'fika-guess':
      return `fikaguess:${s.who.map((w) => `${w.name}=${w.guess}/${w.eaten}`).join('+')}`;
    case 'results':
      return `res:${s.cls.name}:${s.page}`;
    case 'last':
      return 'last';
  }
};
const deck = (r: GuessResultsDTO, f: FikaBoardDTO | null) => buildDeck(r, f).map(describeSlide);

describe('childAwards', () => {
  it('gives the closest and fastest child three different awards', () => {
    const awards = Object.fromEntries(childAwards(gul).map((a) => [a.name, a.award]));
    expect(awards).toEqual({ Anna: 'best', Bo: 'fastest', Cia: 'fun0' });
  });

  it('gives a child with no guess, or not finished, a fun award in name order', () => {
    const c = cls('gul', 'Gul', {
      counts_worst: false,
      finished: [placed('a', 'Anna', 1)],
      out: [runner('z', 'Zoe', { guess_ms: null, time_ms: null, status: 'PEND' })],
      other: [runner('d', 'Dan', { time_ms: null, status: 'DNF' })],
    });
    const awards = Object.fromEntries(childAwards(c).map((a) => [a.name, a.award]));
    // Anna is closest; nobody else has a time, so there is no fastest.
    expect(awards).toEqual({ Anna: 'best', Dan: 'fun0', Zoe: 'fun1' });
  });

  it('two children with the same name each get their own award', () => {
    const c = cls('gul', 'Gul', {
      counts_worst: false,
      finished: [placed('a', 'Alva', 1), placed('b', 'Alva', 2)],
    });
    expect(childAwards(c).map((a) => [a.competitor_id, a.award])).toEqual([
      ['a', 'best'],
      ['b', 'fastest'],
    ]);
  });
});

describe('buildDeck', () => {
  const kort = cls('kort', 'Kort', {
    finished: [
      placed('k1', 'Kim', 1),
      placed('k2', 'Kai', 2),
      placed('k3', 'Kaj', 3),
      placed('k4', 'Kåre', 4),
    ],
  });
  const mellan = cls('mellan', 'Mellan', { finished: [placed('m1', 'Mia', 1)] });
  const fikaClass = cls('fika', 'Fika', { guesses: false });

  const fikaPart = (r: GuessResultsDTO, totals: number[]) =>
    deck(r, fikaOf(totals)).filter((s) => /^(fika|bars|champ)/.test(s));

  it('after the fika champion, the closest fika guess; a tie shares it', () => {
    const r = {
      ...results([fikaClass]),
      // g0 ate 9 and guessed 20; g1 ate 5, g2 ate 2: both one off.
      fika_guesses: [
        { competitor_id: 'g0', fika_count: 20 },
        { competitor_id: 'g1', fika_count: 6 },
        { competitor_id: 'g2', fika_count: 1 },
        // Withdrawn since: not on the board, never named.
        { competitor_id: 'gone', fika_count: 3 },
      ],
    };
    expect(fikaPart(r, [9, 5, 2]).slice(-2)).toEqual([
      'champ:Gäst 1',
      'fikaguess:Gäst 2=6/5+Gäst 3=1/2',
    ]);
  });

  it('no fika guesses, no guess slide', () => {
    expect(fikaPart(results([fikaClass]), [9, 5]).at(-1)).toBe('champ:Gäst 1');
  });

  it('runs Gul, fika, each counting class 3-2-1, the winners, and the organisers last', () => {
    const r = results(
      [gul, kort, mellan, fikaClass],
      [org('k4', 'Kåre', 'kort'), org('m1', 'Mia', 'mellan')]
    );
    expect(deck(r, fikaOf([9, 8, 7, 6, 5, 4]))).toEqual([
      'title',
      // Cia is the only child with a fun award.
      'fun0:?',
      'fun0:Cia',
      'fastest:?',
      'fastest:Bo',
      'best:?',
      'best:Anna',
      'fika',
      'bars:Gäst 5',
      'bars:Gäst 4,Gäst 5',
      'bars:Gäst 3,Gäst 4,Gäst 5',
      'bars:Gäst 2,Gäst 3,Gäst 4,Gäst 5',
      'champ:Gäst 1',
      '3:?',
      '3:Kaj',
      '2:?',
      '2:Kai',
      '1:?',
      '1:Kim',
      '1:?',
      '1:Mia',
      'winners:Kort=Kim,Mellan=Mia',
      'drum',
      'org:Kort:?',
      'org:Kort:Kåre',
      'org:Mellan:?',
      'org:Mellan:Mia',
      'orgs:Kort=Kåre,Mellan=Mia',
      'res:Gul:1',
      'res:Kort:1',
      'res:Mellan:1',
      'last',
    ]);
  });

  const rules = (over: Partial<GuessRules>): GuessRules => ({
    organiser: 'furthest',
    organiser_scope: 'class',
    winner_scope: 'class',
    ...over,
  });
  /** The slides after the title, without the result lists. */
  const reveals = (r: GuessResultsDTO) =>
    deck(r, null).filter((s) => !/^(title|res:|last)/.test(s));
  const summary = (r: GuessResultsDTO) => {
    const last = buildDeck(r, null).at(-1)!;
    return last.kind === 'last' ? last.summary : null;
  };

  it('the closest organise: named as winners once, then straight to next year', () => {
    const r = results([kort, mellan], [org('k1', 'Kim', 'kort'), org('m1', 'Mia', 'mellan')]);
    r.rules = rules({ organiser: 'closest' });
    expect(reveals(r).slice(-2)).toEqual([
      'winners:Kort=Kim,Mellan=Mia',
      'orgs:Kort=Kim,Mellan=Mia',
    ]);
  });

  it('a winner per class but one organiser, the closest of all: a reveal of its own', () => {
    const r = results([kort, mellan], [org('m1', 'Mia', 'mellan')]);
    r.rules = rules({ organiser: 'closest', organiser_scope: 'race' });
    expect(reveals(r).slice(-5)).toEqual([
      'winners:Kort=Kim,Mellan=Mia',
      'drum',
      'org:null:?',
      'org:null:Mia',
      'orgs:null=Mia',
    ]);
    expect(summary(r)).toEqual([
      { className: 'Kort', winners: ['Kim'], organisers: null },
      { className: 'Mellan', winners: ['Mia'], organisers: null },
      { className: null, winners: null, organisers: ['Mia'] },
    ]);
  });

  it('one winner over the whole race: 3-2-1 once, over every class that counts, and no winners side by side', () => {
    const one = cls('kort', 'Kort', { finished: [placed('k1', 'Kim', 2), placed('k2', 'Kai', 3)] });
    const two = cls('mellan', 'Mellan', { finished: [placed('m1', 'Mia', 1)] });
    const r = results([one, two]);
    r.rules = rules({ organiser: 'none', winner_scope: 'race' });
    expect(reveals(r)).toEqual(['3:?', '3:Kai', '2:?', '2:Kim', '1:?', '1:Mia']);
    expect(summary(r)).toEqual([{ className: null, winners: ['Mia'], organisers: null }]);
  });

  it('gives a shared place all its names in one click and skips a place nobody has', () => {
    const c = cls('kort', 'Kort', {
      finished: [placed('a', 'Ann', 1), placed('b', 'Bea', 1), placed('c', 'Cid', 3)],
    });
    expect(deck(results([c]), null)).toEqual([
      'title',
      '3:?',
      '3:Cid',
      '1:?',
      '1:Ann+Bea',
      'winners:Kort=Ann+Bea',
      'res:Kort:1',
      'last',
    ]);
  });

  it('skips the drum roll when a class has no organiser', () => {
    const c = cls('kort', 'Kort', { finished: [placed('a', 'Ann', 1)] });
    expect(deck(results([c]), null)).not.toContain('drum');
  });

  it('names each child with a fun award on a click of their own, also past five', () => {
    const kids = Array.from({ length: 7 }, (_, i) =>
      runner(`k${i}`, `Barn ${i}`, { guess_ms: null, status: 'PEND' })
    );
    const c = cls('gul', 'Gul', { counts_worst: false, out: kids });
    const named = deck(results([c]), null).filter((x) => x.startsWith('fun') && !x.endsWith('?'));
    expect(named).toEqual([
      'fun0:Barn 0',
      'fun1:Barn 1',
      'fun2:Barn 2',
      'fun3:Barn 3',
      'fun4:Barn 4',
      'fun0:Barn 5',
      'fun1:Barn 6',
    ]);
  });

  it('names every guest tied at the top fika champion, and none of them before', () => {
    const r = results([kort]);
    expect(deck(r, fikaOf([9, 9, 7])).filter((x) => /^(bars|champ)/.test(x))).toEqual([
      'bars:Gäst 3',
      'champ:Gäst 1+Gäst 2',
    ]);
    expect(deck(r, fikaOf([4, 4, 4, 4, 4, 4])).filter((x) => /^(bars|champ)/.test(x))).toEqual([
      'champ:Gäst 1+Gäst 2+Gäst 3+Gäst 4+Gäst 5+Gäst 6',
    ]);
  });

  it('has no fika part without fika data or when nobody has eaten', () => {
    const r = results([kort]);
    expect(deck(r, null)).not.toContain('fika');
    expect(deck(r, fikaOf([]))).not.toContain('fika');
    expect(deck(r, fikaOf([0, 0]))).not.toContain('fika');
  });

  it('pages a long results list and keeps the children in name order', () => {
    const many = cls('kort', 'Kort', {
      finished: Array.from({ length: 12 }, (_, i) => placed(`r${i}`, `Löpare ${i}`, i + 1)),
    });
    expect(deck(results([many]), null).filter((s) => s.startsWith('res:'))).toEqual([
      'res:Kort:1',
      'res:Kort:2',
    ]);
    const res = buildDeck(results([gul]), null).find((s) => s.kind === 'results');
    expect(res?.kind === 'results' && res.rows.map((r) => r.name)).toEqual(['Anna', 'Bo', 'Cia']);
  });

  it('puts the organiser year after the race year', () => {
    expect(prizeYear(results([]))).toBe(2027);
  });
});

describe('details', () => {
  it('every name on a place, winner or organiser slide carries its guess, time and deviation', () => {
    const r = results([kortWithTimes()], [org('c', 'Cid', 'kort')]);
    const named = buildDeck(r, null).flatMap((x) =>
      x.kind === 'place' || x.kind === 'organiser'
        ? (x.who ?? [])
        : x.kind === 'winners' || x.kind === 'organisers'
          ? x.classes.flatMap((c) => c.who)
          : []
    );
    expect(named.length).toBeGreaterThan(0);
    for (const w of named) expect([w.guess_ms, w.time_ms, w.deviation_s]).not.toContain(null);
  });

  it('says how far off in minutes and seconds, either way', () => {
    expect([offBy(4), offBy(-65), offBy(600)]).toEqual(['0:04', '1:05', '10:00']);
  });
});

function kortWithTimes(): GuessClassDTO {
  const withTime = (id: string, name: string, place: number, dev: number) =>
    placed(id, name, place, {
      guess_ms: 30 * MIN,
      time_ms: 30 * MIN + dev * 1000,
      deviation_s: dev,
    });
  return cls('kort', 'Kort', {
    finished: [
      withTime('a', 'Ann', 1, 2),
      withTime('b', 'Bea', 2, -9),
      withTime('c', 'Cid', 3, 40),
    ],
  });
}
