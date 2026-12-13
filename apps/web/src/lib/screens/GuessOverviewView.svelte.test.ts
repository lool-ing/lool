// Authored for lool. Not ported from upstream.
//
// The overview screen for "Gissa din tid" (ADR-0019): every guessing
// class in its own panel at once with its leader, the fika board always
// beside them, turning only what does not fit, and set up per screen
// from the address.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import {
  FIKA_ITEMS,
  type FikaBoardDTO,
  type GuessClassDTO,
  type GuessOrganiserDTO,
  type GuessResultsDTO,
  type GuessRunnerDTO,
} from '@lool-ing/shared-types';

vi.mock('#lib/ws/client.ts', () => ({
  WsClient: class {
    preSubscribe() {}
    connect() {}
    close() {}
  },
}));

import GuessOverviewView from './GuessOverviewView.svelte';

// jsdom has no layout: panels are not measured and keep their default.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 9, 15);

const runner = (id: string, name: string, over: Partial<GuessRunnerDTO> = {}): GuessRunnerDTO => ({
  competitor_id: id,
  name,
  club: 'Testklubben',
  guess_ms: 32 * MIN,
  time_ms: null,
  deviation_s: null,
  place: null,
  winner: false,
  worst: false,
  expected_finish_ms: null,
  status: 'PEND',
  ...over,
});
const done = (id: string, name: string, place: number, over: Partial<GuessRunnerDTO> = {}) =>
  runner(id, name, {
    time_ms: 31 * MIN + place * 1000,
    deviation_s: place * 10,
    place,
    winner: place === 1,
    status: 'OK',
    ...over,
  });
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

const results = (over: Partial<GuessResultsDTO> = {}): GuessResultsDTO => ({
  competition_id: 'c1',
  name: 'Prov',
  theme: 'none',
  worst_label: 'Längst bort',
  planned_start_ms: T0,
  race_started_at_ms: T0,
  server_time_ms: T0 + 40 * MIN,
  latest_read: null,
  organisers: [],
  results_revealed: true,
  classes: [
    cls('k', 'Kort', {
      finished: [done('a', 'Anna Prov', 1), done('b', 'Bo Prov', 2, { worst: true })],
    }),
    cls('l', 'Lång', { finished: [done('d', 'Dan Prov', 1)] }),
    cls('f', 'Fika', { guesses: false }),
  ],
  ...over,
});

const org = (id: string, name: string, place: number, marked: boolean): GuessOrganiserDTO => ({
  competitor_id: id,
  name,
  club: 'Testklubben',
  class_id: 'l',
  class_name: 'Lång',
  guess_ms: 32 * MIN,
  time_ms: 40 * MIN - place * 1000,
  deviation_s: 480 - place,
  place,
  marked,
});

const counts = Object.fromEntries(FIKA_ITEMS.map((i) => [i, 1])) as Record<
  (typeof FIKA_ITEMS)[number],
  number
>;
const FIKA: FikaBoardDTO = {
  items: FIKA_ITEMS,
  guests: [{ competitor_id: 'g', name: 'Gäst Prov', counts, total: 5 }],
};

describe('GuessOverviewView', () => {
  let component: ReturnType<typeof mount> | null = null;
  let current: GuessResultsDTO;
  const props = $state({ query: '' });
  let written: string[];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 40 * MIN);
    current = results();
    written = [];
    props.query = '';
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('guess-results') ? current : url.includes('fika-board') ? FIKA : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const settle = async (ms = 0): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const panels = () =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="ov-class"]')].map(
      (p) => p.dataset['id']
    );
  const open = async (query = '') => {
    props.query = query;
    component = mount(GuessOverviewView, {
      target: document.body,
      props: {
        competitionId: 'c1',
        get query() {
          return props.query;
        },
        onQuery: (next: string) => {
          written.push(next);
          props.query = next;
        },
      },
    });
    await settle();
  };

  it('shows every guessing class at once with its leader, and the fika board beside them', async () => {
    await open();
    expect(panels()).toEqual(['k', 'l']);
    expect(el('ov-leader-k')!.textContent).toContain('Anna Prov');
    expect(el('ov-leader-l')!.textContent).toContain('Dan Prov');
    expect(el('ov-worst-k')!.textContent).toContain('Bo Prov');
    expect(el('ov-fika')).not.toBeNull();
    expect(el('fika-bars')).not.toBeNull();
    // Everything fits: nothing turns.
    await settle(15_000);
    expect(panels()).toEqual(['k', 'l']);
  });

  it('the address chooses the classes and their order, the fika panel and the columns', async () => {
    await open('?klasser=l,k&fika=0&kolumner=1');
    expect(panels()).toEqual(['l', 'k']);
    expect(el('ov-fika')).toBeNull();
    expect(el('ov-grid')!.style.gridTemplateColumns).toBe('repeat(1, minmax(0px, 1fr))');
  });

  it('more classes than the grid holds turn in groups every 15 s', async () => {
    current = results({
      classes: ['a', 'b', 'c', 'd', 'e'].map((id) => cls(id, id.toUpperCase())),
    });
    await open();
    expect(panels()).toEqual(['a', 'b', 'c', 'd']);
    await settle(15_000);
    expect(panels()).toEqual(['e']);
    // A short last group spreads over the whole grid.
    expect(el('ov-grid')!.style.gridTemplateColumns).toBe('repeat(1, minmax(0px, 1fr))');
    expect(el('ov-grid')!.style.gridTemplateRows).toBe('repeat(1, minmax(0px, 1fr))');
    await settle(15_000);
    expect(panels()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('three classes in two rows leave no empty cell: the last takes both rows', async () => {
    current = results({ classes: ['a', 'b', 'c'].map((id) => cls(id, id.toUpperCase())) });
    await open();
    const cells = [...document.querySelectorAll<HTMLElement>('[data-testid="ov-class"]')];
    expect(cells.map((c) => c.style.gridRow)).toEqual(['', '', 'span 2']);
  });

  it('a class longer than its panel turns through its pages', async () => {
    const many = Array.from({ length: 14 }, (_, i) => done(`r${i}`, `Löpare ${i + 1}`, i + 1));
    current = results({ classes: [cls('k', 'Kort', { finished: many })] });
    await open();
    const names = () => [...el('ov-lines-k')!.querySelectorAll('.nm')].map((n) => n.textContent);
    expect(names()).toHaveLength(10);
    expect(names()[0]).toBe('Löpare 1');
    // Nothing is left out without a word: the panel says which page it shows.
    expect(el('ov-page-k')!.textContent).toBe('1/2');
    await settle(15_000);
    expect(names()).toEqual(['Löpare 11', 'Löpare 12', 'Löpare 13', 'Löpare 14']);
    expect(el('ov-page-k')!.textContent).toBe('2/2');
    // A class that fits has no page mark.
    expect(el('ov-page-fika')).toBeNull();
  });

  it('the Christmas decorations follow the theme, and the address can turn them on or off', async () => {
    const decorated = () => document.querySelectorAll('[data-testid="julpynt"]').length > 0;
    await open();
    expect(decorated()).toBe(false);
    void unmount(component!);
    component = null;
    document.body.innerHTML = '';
    current = results({ theme: 'jul' });
    await open();
    expect(decorated()).toBe(true);
    void unmount(component!);
    component = null;
    document.body.innerHTML = '';
    await open('?jul=0');
    expect(decorated()).toBe(false);
  });

  it("at Christmas shows the organiser's mascot by the title, and the pig when there is none", async () => {
    const pig = () => document.querySelector<HTMLImageElement>('img.pig');
    await open();
    expect(pig()).toBeNull();
    void unmount(component!);
    component = null;
    document.body.innerHTML = '';
    await open('?jul=1');
    expect(pig()!.getAttribute('src')).toBe('/api/maskot');
    pig()!.dispatchEvent(new Event('error'));
    flushSync();
    expect(pig()!.getAttribute('src')).toBe('/jul/grislopare.webp');
  });

  it('the settings box writes the choices into the address, as a link for this screen', async () => {
    await open();
    el('ov-settings-open')!.click();
    await settle();
    (el('ov-set-fika') as HTMLInputElement).click();
    await settle();
    expect(written.at(-1)).toBe('?fika=0');
    expect(el('ov-fika')).toBeNull();
    el('ov-set-down-k')!.click();
    await settle();
    expect(written.at(-1)).toBe('?klasser=l%2Ck&fika=0');
    expect(panels()).toEqual(['l', 'k']);
    (el('ov-set-class-k') as HTMLInputElement).click();
    await settle();
    expect(panels()).toEqual(['l']);
    expect((el('ov-set-link') as HTMLInputElement).value).toMatch(
      /\/storskarm\/oversikt\?klasser=l&fika=0$/
    );
  });

  it('the address adds the organisers list as a panel: the label, the marked ones on top, the rest after', async () => {
    current = results({
      organisers: [
        org('x', 'Xena Prov', 1, true),
        org('y', 'Yngve Prov', 1, true),
        org('z', 'Zack Prov', 3, false),
      ],
    });
    await open();
    expect(el('ov-organisers')).toBeNull();
    el('ov-settings-open')!.click();
    await settle();
    (el('ov-set-organisers') as HTMLInputElement).click();
    await settle();
    expect(written.at(-1)).toBe('?arrangorer=1');
    expect(el('ov-grid')!.querySelectorAll('section').length).toBe(3);
    expect(el('ov-organisers')!.querySelector('h2')!.textContent).toContain('Längst bort');
    const marked = el('ov-organisers-marked')!.textContent!;
    expect(marked).toContain('Xena Prov');
    expect(marked).toContain('Yngve Prov');
    expect(marked).toContain('Lång');
    expect(marked).not.toContain('Zack Prov');
    const rest = el('ov-lines-organisers')!.textContent!;
    expect(rest).toContain('Zack Prov');
    expect(rest).toContain('+7:57');
  });

  it('the organisers panel says so while nobody is on the list', async () => {
    await open('?arrangorer=1');
    expect(el('ov-organisers')!.textContent).toContain('Ingen på listan än');
  });

  it('until the prize-giving: a plain result list by time, and no guess, deviation, place by deviation, leader or organiser', async () => {
    // Even if a full answer came with the flag off, the screen hides it.
    current = results({
      results_revealed: false,
      latest_read: { competitor_id: 'b', at_ms: T0 + 35 * MIN },
      organisers: [org('b', 'Bo Prov', 2, true)],
    });
    await open('?arrangorer=1');
    const screen = document.body.textContent!;
    expect(el('ov-secret-k')!.textContent).toContain('Resultaten avslöjas på prisutdelningen');
    expect(el('ov-organisers')!.textContent).toContain('Resultaten avslöjas på prisutdelningen');
    expect(
      [...el('ov-lines-k')!.querySelectorAll('.line')].map((l) =>
        [...l.querySelectorAll('span.plc, span.nm, span.num')].map((x) => x.textContent!.trim())
      )
    ).toEqual([
      ['1', 'Anna Prov', '31:01', ''],
      ['2', 'Bo Prov', '31:02', ''],
    ]);
    expect(el('ov-fastest-k')!.textContent).toContain('Snabbast hittills');
    expect(el('ov-fastest-k')!.textContent).toContain('Anna Prov');
    expect(el('ov-fastest-k')!.textContent).toContain('31:01');
    expect(screen).toContain('sprang 31:02');
    for (const leak of ['32:00', '+', 'Närmast', 'Ingen placerad'])
      expect(el('ov-grid')!.textContent).not.toContain(leak);
    expect(el('ov-worst-k')).toBeNull();
    expect(el('ov-organisers-marked')).toBeNull();
  });

  it('turning fika on drops a third column the screen cannot show', async () => {
    await open('?fika=0&kolumner=3');
    el('ov-settings-open')!.click();
    await settle();
    (el('ov-set-fika') as HTMLInputElement).click();
    await settle();
    expect(written.at(-1)).toBe('');
    expect((el('ov-set-cols') as HTMLSelectElement).value).toBe('');
  });

  it('every tied worst carries the label in the list, not only the first', async () => {
    const worst = { worst: true };
    current = results({
      classes: [
        cls('k', 'Kort', {
          finished: [
            done('a', 'Anna Prov', 1),
            done('b', 'Bo Prov', 2, worst),
            done('c', 'Cia Prov', 2, worst),
          ],
        }),
      ],
    });
    await open();
    const tagged = [...el('ov-lines-k')!.querySelectorAll('.line')]
      .filter((l) => l.textContent!.includes('Längst bort'))
      .map((l) => l.querySelector('.nm')!.textContent);
    expect(tagged).toEqual(['Bo Prov', 'Cia Prov']);
  });

  it('with two organisers in a class, the furthest one is named above the list', async () => {
    current = results({
      classes: [
        cls('k', 'Kort', {
          finished: [
            done('a', 'Anna Prov', 1),
            done('b', 'Bo Prov', 2, { worst: true }),
            done('c', 'Cia Prov', 3, { worst: true }),
          ],
        }),
      ],
    });
    await open();
    expect(el('ov-worst-k')!.querySelector('.nm')!.textContent).toBe('Cia Prov');
  });

  it('says what it is driven by, without a link', async () => {
    await open();
    const line = [...document.querySelectorAll('p')].find((p) => p.textContent === 'Drivs av ⅃ooL');
    expect(line).toBeDefined();
    expect(line!.closest('a')).toBeNull();
  });

  it('says nothing about the competition until the results have come', async () => {
    global.fetch = vi.fn(
      async () => new Response('{}', { status: 500 })
    ) as unknown as typeof fetch;
    await open();
    expect(el('ov-screen')!.textContent).not.toContain('Tävlingsinfo');
    expect(el('ov-screen')!.textContent).not.toContain('Inga klasser valda');
  });

  it('a screen for some classes announces only their finishes', async () => {
    current = results({
      latest_read: { competitor_id: 'd', at_ms: T0 + 39 * MIN },
      classes: [
        cls('k', 'Kort', {
          out: [runner('o1', 'Kort Ute', { expected_finish_ms: T0 + 45 * MIN })],
        }),
        cls('l', 'Lång', {
          finished: [done('d', 'Dan Prov', 1)],
          out: [runner('o2', 'Lång Ute', { expected_finish_ms: T0 + 41 * MIN })],
        }),
      ],
    });
    await open('?klasser=k');
    expect(el('ov-latest')).toBeNull();
    expect(el('ov-next')!.textContent).toContain('Kort Ute');
  });

  it('tied leaders take two lines and say how many more; the rest are in the list', async () => {
    const tied = ['a', 'b', 'c'].map((id) => done(id, `Delad ${id}`, 1));
    current = results({ classes: [cls('k', 'Kort', { finished: tied })] });
    await open();
    const leader = el('ov-leader-k')!;
    expect(leader.querySelectorAll('.nm')).toHaveLength(2);
    expect(leader.textContent).toContain('+1');
    expect(el('ov-lines-k')!.textContent).toContain('Delad c');
  });

  it('a screen with every class unticked says so, not that the competition lacks them', async () => {
    await open('?klasser=');
    expect(el('ov-screen')!.textContent).toContain('Inga klasser valda');
    expect(el('ov-screen')!.textContent).not.toContain('Tävlingsinfo');
  });

  it('a screen without the fika panel does not ask for the fika board', async () => {
    await open('?fika=0');
    await settle(30_000);
    const asked = vi.mocked(global.fetch).mock.calls.map(([u]) => String(u));
    expect(asked.some((u) => u.includes('guess-results'))).toBe(true);
    expect(asked.some((u) => u.includes('fika-board'))).toBe(false);
  });

  it('a phone scrolls every chosen class at once instead of turning groups', async () => {
    const wide = window.innerWidth;
    window.innerWidth = 390;
    try {
      current = results({
        classes: ['a', 'b', 'c', 'd', 'e'].map((id) => cls(id, id.toUpperCase())),
      });
      await open();
      expect(panels()).toEqual(['a', 'b', 'c', 'd', 'e']);
      await settle(15_000);
      expect(panels()).toEqual(['a', 'b', 'c', 'd', 'e']);
    } finally {
      window.innerWidth = wide;
    }
  });

  it('a link copied on this computer says it will not work on another screen', async () => {
    await open();
    el('ov-settings-open')!.click();
    await settle();
    expect(window.location.hostname).toBe('localhost');
    expect(el('ov-settings')!.textContent).toContain('nätverksadress');
  });

  it('an older answer does not hide that the newest one failed', async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    let release: () => void = () => {};
    let calls = 0;
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      if (!String(input).includes('guess-results')) return json(FIKA);
      const n = ++calls;
      if (n === 2) await new Promise<void>((r) => (release = r));
      if (n === 3) return new Response('{}', { status: 500 });
      return json(current);
    }) as unknown as typeof fetch;
    await open();
    await settle(10_000);
    await settle(10_000);
    const failed = () => el('ov-screen')!.textContent!.includes('gick inte att hämta');
    expect(failed()).toBe(true);
    release();
    await settle();
    expect(failed()).toBe(true);
  });
});
