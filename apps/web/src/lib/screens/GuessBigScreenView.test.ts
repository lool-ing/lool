// Authored for lool. Not ported from upstream.
//
// The "Gissa din tid" big screen (ADR-0019): the latest finisher comes
// from the newest results:<id> update (refetched, at most once a second),
// the slides turn every 15 s through the guessing classes and then the
// fika board, and each class shows its leader and its largest deviation.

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

const ws: {
  onMessage: ((env: { type: string; payload?: unknown }) => void) | null;
  channels: string[];
} = {
  onMessage: null,
  channels: [],
};
vi.mock('#lib/ws/client.ts', () => ({
  WsClient: class {
    constructor(_url: string, onMessage: (env: { type: string }) => void) {
      ws.onMessage = onMessage;
    }
    preSubscribe(c: string) {
      ws.channels.push(c);
    }
    connect() {}
    close() {}
  },
}));

import GuessBigScreenView from './GuessBigScreenView.svelte';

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
const done = (id: string, name: string, timeMs: number, place: number, over = {}) =>
  runner(id, name, {
    time_ms: timeMs,
    deviation_s: Math.floor(timeMs / 1000) - 32 * 60,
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

function results(over: Partial<GuessResultsDTO> = {}): GuessResultsDTO {
  return {
    competition_id: 'c1',
    name: 'Prov',
    theme: 'jul',
    worst_label: 'Längst bort',
    planned_start_ms: T0,
    race_started_at_ms: T0,
    server_time_ms: T0 + 40 * MIN,
    latest_read: null,
    organisers: [],
    results_revealed: true,
    classes: [
      cls('k', 'Kort', {
        finished: [
          done('a', 'Anna Prov', 31 * MIN + 12_000, 1),
          done('b', 'Bo Prov', 35 * MIN, 2, { worst: true }),
        ],
        out: [runner('c', 'Cia Prov', { expected_finish_ms: T0 + 42 * MIN })],
      }),
      cls('l', 'Lång'),
      cls('f', 'Fika', { guesses: false }),
    ],
    ...over,
  };
}

/** On the organisers list, furthest first: the place is the list's own. */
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

describe('GuessBigScreenView', () => {
  let component: ReturnType<typeof mount> | null = null;
  let current: GuessResultsDTO;
  let resultFetches = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 40 * MIN);
    ws.onMessage = null;
    ws.channels = [];
    resultFetches = 0;
    current = results();
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('guess-results')
        ? (resultFetches++, current)
        : url.includes('fika-board')
          ? FIKA
          : {};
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
  const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const open = async () => {
    component = mount(GuessBigScreenView, {
      target: document.body,
      props: { competitionId: 'c1' },
    });
    await settle();
  };

  it('the latest finisher comes from the newest results update, refetched once a second', async () => {
    current = results({ latest_read: { competitor_id: 'b', at_ms: T0 + 35 * MIN } });
    await open();
    expect(ws.channels).toEqual(['results:c1']);
    expect($('big-latest')!.textContent).toContain('Bo Prov');
    current = results({ latest_read: { competitor_id: 'a', at_ms: T0 + 39 * MIN } });
    const before = resultFetches;
    for (let i = 0; i < 5; i++) ws.onMessage!({ type: 'results_update', payload: {} });
    await settle(1000);
    expect(resultFetches - before).toBe(1);
    const latest = $('big-latest')!.textContent!;
    expect(latest).toContain('Anna Prov');
    expect(latest).toContain('Kort');
    expect(latest).toContain('gissade 32:00');
    expect(latest).toContain('sprang 31:12');
    expect(latest).toContain('48 s ifrån');
  });

  it('turns through the guessing classes, then the fika board, every 15 s', async () => {
    await open();
    const shown = () => $('big-slide')!.dataset['slide'];
    expect(shown()).toBe('k');
    await settle(15_000);
    expect(shown()).toBe('l');
    await settle(15_000);
    expect(shown()).toBe('fika');
    expect($('fika-bars')).not.toBeNull();
    await settle(15_000);
    expect(shown()).toBe('k');
  });

  it('shows the leader and the largest deviation of each class with the label', async () => {
    await open();
    const kort = $('big-leaders-k')!.textContent!;
    expect(kort).toContain('Anna Prov');
    expect(kort).toContain('Bo Prov');
    expect(kort).toContain('Längst bort');
  });

  it("shows the organiser's mascot, and the built-in pig when there is none", async () => {
    await open();
    const pig = document.querySelector<HTMLImageElement>('img.pig')!;
    expect(pig.getAttribute('src')).toBe('/api/maskot');
    pig.dispatchEvent(new Event('error'));
    flushSync();
    expect(pig.getAttribute('src')).toBe('/jul/grislopare.webp');
  });

  it('says what it is driven by, without a link', async () => {
    await open();
    const line = [...document.querySelectorAll('p')].find((p) => p.textContent === 'Drivs av ⅃ooL');
    expect(line).toBeDefined();
    expect(line!.closest('a')).toBeNull();
  });

  it('the standings say which time is the guess, the run and the deviation', async () => {
    await open();
    const heads = [...$('big-slide')!.querySelectorAll('th')].map((th) => th.textContent!.trim());
    expect(heads).toEqual(expect.arrayContaining(['Gissat', 'Sprang', 'Ifrån']));
    expect($('big-slide')!.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
  });

  it('a class too long for the screen turns through its pages', async () => {
    const many = Array.from({ length: 23 }, (_, i) =>
      done(`r${i + 1}`, `Löpare ${i + 1}`, 31 * MIN + i * 1000, i + 1)
    );
    current = results({ classes: [cls('k', 'Kort', { finished: many })] });
    await open();
    const places = () =>
      [...$('big-slide')!.querySelectorAll('tbody tr td:first-child')].map((td) =>
        Number(td.textContent)
      );
    expect(places()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await settle(15_000);
    expect(places()).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    await settle(15_000);
    expect(places()).toEqual([21, 22, 23]);
    await settle(15_000);
    expect($('big-slide')!.dataset['slide']).toBe('fika');
  });

  it('settles when two slides leave different room for rows', async () => {
    // The class on screen decides the room (a wrapped heading, say), the room
    // the number of pages, and the number of pages the class on screen.
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const shown = () => $('big-slide')?.querySelector('h2')?.textContent ?? '';
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      overflowY: 'hidden',
      paddingBottom: '0px',
    } as CSSStyleDeclaration);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const slide = this.dataset['testid'] === 'big-slide';
      const room = shown().includes('Kort') ? 400 : 80;
      return { top: slide ? 0 : 500 - room, bottom: 500 } as DOMRect;
    });
    const many = (id: string) =>
      Array.from({ length: 9 }, (_, i) =>
        done(`${id}${i}`, `Löpare ${id}${i}`, 31 * MIN + i * 1000, i + 1)
      );
    current = results({
      classes: [
        cls('k', 'Kort', { finished: many('k') }),
        cls('l', 'Lång', { finished: many('l') }),
      ],
    });
    await open();
    for (let i = 0; i < 12; i++) {
      await settle(15_000);
      expect($('big-slide')).not.toBeNull();
      expect($('big-slide')!.textContent).not.toBe('');
    }
    expect(log).not.toHaveBeenCalled();
    // The tightest slide decides: two rows on every page.
    expect($('big-slide')!.querySelectorAll('tbody tr').length).toBeLessThanOrEqual(2);
  });

  it('the organisers are a slide of their own after the classes: the label, the marked ones large, the rest after', async () => {
    current = results({
      organisers: [
        org('x', 'Xena Prov', 1, true),
        org('y', 'Yngve Prov', 2, true),
        org('z', 'Zack Prov', 3, false),
      ],
    });
    await open();
    const shown = () => $('big-slide')!.dataset['slide'];
    await settle(30_000);
    expect(shown()).toBe('organisers');
    expect($('big-slide')!.querySelector('h2')!.textContent).toContain('Längst bort');
    const marked = $('big-organisers-marked')!.textContent!;
    expect(marked).toContain('Xena Prov');
    expect(marked).toContain('Yngve Prov');
    expect(marked).toContain('Lång');
    expect(marked).toContain('+7:59');
    expect(marked).not.toContain('Zack Prov');
    expect($('big-organisers-rest')!.textContent).toContain('Zack Prov');
    await settle(15_000);
    expect(shown()).toBe('fika');
  });

  it('a long organisers list turns through pages and keeps the marked ones on each', async () => {
    current = results({
      organisers: Array.from({ length: 12 }, (_, i) =>
        org(`o${i + 1}`, `Löpare ${i + 1}`, i + 1, i < 2)
      ),
    });
    await open();
    await settle(30_000);
    const rest = () =>
      [...$('big-organisers-rest')!.querySelectorAll('tbody tr td:first-child')].map((td) =>
        Number(td.textContent)
      );
    expect(rest()).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    await settle(15_000);
    expect($('big-organisers-marked')!.textContent).toContain('Löpare 1');
    expect(rest()).toEqual([11, 12]);
  });

  it('until the prize-giving: a plain result list by time and who is out, and no guess, deviation, place by deviation or leader', async () => {
    // Even if a full answer came with the flag off, the screen hides it.
    current = results({
      results_revealed: false,
      latest_read: { competitor_id: 'b', at_ms: T0 + 35 * MIN },
      organisers: [org('b', 'Bo Prov', 2, true)],
    });
    await open();
    const screen = document.body.textContent!;
    expect($('big-secret')!.textContent).toContain('Resultaten avslöjas på prisutdelningen');
    expect(
      [...$('big-finished')!.querySelectorAll('tbody tr')].map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => td.textContent!.trim())
      )
    ).toEqual([
      ['1', 'Anna Prov', '31:12'],
      ['2', 'Bo Prov', '35:00'],
    ]);
    expect($('big-slide')!.textContent).toContain('Cia Prov');
    expect($('big-latest')!.textContent).toContain('Bo Prov, Kort:');
    expect($('big-latest')!.textContent).toContain('sprang 35:00');
    expect($('big-fastest-k')!.textContent).toContain('Snabbast hittills');
    expect($('big-fastest-k')!.textContent).toContain('Anna Prov');
    expect($('big-fastest-k')!.textContent).toContain('31:12');
    for (const leak of ['32:00', '+', '−', 'Närmast', 'Längst bort', 'Gissat'])
      expect(screen).not.toContain(leak);
    expect($('big-next')).toBeNull();
    expect($('big-leaders-k')).toBeNull();
    await settle(30_000);
    expect($('big-slide')!.dataset['slide']).toBe('fika');

    // The reveal reaches the screen on the next results message.
    current = results({ latest_read: { competitor_id: 'b', at_ms: T0 + 35 * MIN } });
    ws.onMessage!({ type: 'results_revealed', payload: {} });
    await settle(1000);
    expect($('big-secret')).toBeNull();
    expect($('big-fastest-k')).toBeNull();
    expect($('big-leaders-k')!.textContent).toContain('Anna Prov');
  });

  it('counts on the edge clock, not the TV clock', async () => {
    // The TV is two minutes fast; the edge says 40:00 since the start.
    vi.setSystemTime(T0 + 42 * MIN);
    await open();
    expect($('big-clock')!.textContent).toContain('40:00');
    // Cia is guessed to finish at 42:00: two minutes from now, not now.
    expect($('big-next')!.textContent).toContain('2:00');
  });

  it('a read that is not OK shows the public status', async () => {
    current = results({
      latest_read: { competitor_id: 'm', at_ms: T0 + 39 * MIN },
      classes: [
        cls('k', 'Kort', {
          other: [runner('m', 'Mia Prov', { time_ms: 31 * MIN, status: 'MP' })],
        }),
      ],
    });
    await open();
    expect($('big-latest')!.textContent).toContain('Ej godkänd');
    expect($('big-latest')!.textContent).not.toContain('sprang');
    expect($('big-slide')!.textContent).toContain('Ej godkänd');
    expect($('big-slide')!.textContent).not.toContain('Felstämplad');
  });

  it('an older answer never replaces a newer one', async () => {
    let releaseFirst: (() => void) | null = null;
    const reply = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const older = results({ latest_read: { competitor_id: 'b', at_ms: T0 + 35 * MIN } });
    const newer = results({ latest_read: { competitor_id: 'a', at_ms: T0 + 39 * MIN } });
    let n = 0;
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (!url.includes('guess-results')) return reply(FIKA);
      if (++n === 1) {
        await new Promise<void>((r) => (releaseFirst = r));
        return reply(older);
      }
      return reply(newer);
    }) as unknown as typeof fetch;
    await open();
    ws.onMessage!({ type: 'results_update', payload: {} });
    await settle(1000);
    expect($('big-latest')!.textContent).toContain('Anna Prov');
    releaseFirst!();
    await settle();
    expect($('big-latest')!.textContent).toContain('Anna Prov');
  });

  it('answers that come in order all count, also when each takes longer than a second', async () => {
    const releases: Array<() => void> = [];
    const reply = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const first = results({ latest_read: { competitor_id: 'b', at_ms: T0 + 35 * MIN } });
    const second = results({ latest_read: { competitor_id: 'a', at_ms: T0 + 39 * MIN } });
    let n = 0;
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (!url.includes('guess-results')) return reply(FIKA);
      const body = ++n === 1 ? first : second;
      await new Promise<void>((r) => releases.push(r));
      return reply(body);
    }) as unknown as typeof fetch;
    await open();
    ws.onMessage!({ type: 'results_update', payload: {} });
    await settle(1000);
    // Both in flight; the first comes back first and counts.
    releases[0]!();
    await settle();
    expect($('big-latest')!.textContent).toContain('Bo Prov');
    releases[1]!();
    await settle();
    expect($('big-latest')!.textContent).toContain('Anna Prov');
  });

  it('runners still out turn through pages too, and wait for the start before it', async () => {
    const out = Array.from({ length: 12 }, (_, i) =>
      runner(`o${i + 1}`, `Ute ${i + 1}`, { expected_finish_ms: T0 + (41 + i) * MIN })
    );
    current = results({ classes: [cls('k', 'Kort', { out })] });
    await open();
    expect($('big-slide')!.textContent).toContain('Kvar i skogen');
    expect($('big-slide')!.textContent).toContain('Ute 8');
    expect($('big-slide')!.textContent).not.toContain('Ute 9');
    await settle(15_000);
    expect($('big-slide')!.textContent).toContain('Ute 12');
    expect($('big-slide')!.textContent).not.toContain('Ute 8');
  });

  it('before the start the list says the runners wait for it', async () => {
    current = results({
      race_started_at_ms: null,
      planned_start_ms: T0 + 60 * MIN,
      classes: [cls('k', 'Kort', { out: [runner('c', 'Cia Prov')] })],
    });
    await open();
    expect($('big-slide')!.textContent).not.toContain('Kvar i skogen');
    expect($('big-slide')!.textContent).toContain('Väntar på start');
  });

  it('a fika board that never loaded says so', async () => {
    global.fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('fika-board')
        ? new Response('{}', { status: 503 })
        : new Response(JSON.stringify(current), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
    ) as unknown as typeof fetch;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect($('big-fika-stale')).not.toBeNull();
  });

  it('a new label reaches the screen without another read', async () => {
    await open();
    current = results({ worst_label: 'Mest vilse' });
    await settle(10_000);
    expect($('big-leaders-k')!.textContent).toContain('Mest vilse');
  });

  it('a fika board that cannot be read says so and keeps the last one', async () => {
    await open();
    await settle(30_000);
    expect($('big-slide')!.dataset['slide']).toBe('fika');
    const ok = global.fetch;
    global.fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('fika-board')
        ? new Response('{}', { status: 503 })
        : (ok as typeof fetch)(input)
    ) as unknown as typeof fetch;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await settle(10_000);
    expect($('fika-bars')).not.toBeNull();
    expect($('big-fika-stale')).not.toBeNull();
  });

  it('dresses up for Christmas: the garland, the pig runner, the julbock on the fika board', async () => {
    current = results({ latest_read: { competitor_id: 'a', at_ms: T0 + 39 * MIN } });
    await open();
    const pictures = () => [...document.querySelectorAll<HTMLImageElement>('img[src^="/jul/"]')];
    expect($('julpynt')).not.toBeNull();
    expect(pictures().map((i) => i.getAttribute('src'))).toEqual(
      expect.arrayContaining([
        '/jul/horn.webp',
        '/jul/kvist.webp',
        '/jul/bjallror.webp',
        '/jul/gran.webp',
      ])
    );
    await settle(30_000);
    expect($('big-slide')!.dataset['slide']).toBe('fika');
    expect(pictures().map((i) => i.getAttribute('src'))).toContain('/jul/julbock.webp');
    // Decoration only: nothing for a screen reader to announce.
    expect(pictures().every((i) => i.getAttribute('alt') === '')).toBe(true);
  });

  it('without the Christmas theme there is no garland and no picture', async () => {
    current = results({ theme: 'none' });
    await open();
    expect($('julpynt')).toBeNull();
    await settle(30_000);
    expect($('big-slide')!.dataset['slide']).toBe('fika');
    expect(document.querySelectorAll('img[src^="/jul/"]')).toHaveLength(0);
  });

  it('counts down to the next guessed finish', async () => {
    await open();
    expect($('big-next')!.textContent).toContain('Cia Prov');
    expect($('big-next')!.textContent).toContain('2:00');
    // The compact copy in the header, for a TV too narrow for the leaders.
    expect($('big-next-mini')!.textContent).toContain('Cia Prov');
    expect($('big-next-mini')!.textContent).toContain('2:00');
  });

  it('a planned start that has passed without a race start says so', async () => {
    current = results({ race_started_at_ms: null, planned_start_ms: T0 });
    await open();
    expect($('big-not-started')!.textContent).toContain('inte startat');
  });
});
