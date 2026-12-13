// Authored for lool. Not ported from upstream.
//
// The prize-giving presentation (ADR-0019): keys and clicks move through
// the deck, reaching the last slide publishes the results once, and a
// reload at the last step does not.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { GuessResultsDTO, GuessRunnerDTO } from '@lool-ing/shared-types';
import PrizeGivingView from './PrizeGivingView.svelte';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 9, 15);
const runner = (id: string, name: string, place: number): GuessRunnerDTO => ({
  competitor_id: id,
  name,
  club: null,
  guess_ms: 30 * MIN,
  time_ms: 30 * MIN + place * 1000,
  deviation_s: place,
  place,
  winner: place === 1,
  worst: false,
  expected_finish_ms: null,
  status: 'OK',
});
// title, 3rd and who, 2nd and who, 1st and who, the winners, drum roll,
// Kort's organiser and who, the organisers together, results, last
const LAST = 13;
const RESULTS: GuessResultsDTO = {
  competition_id: 'c1',
  name: 'Prov',
  theme: 'jul',
  worst_label: 'Arrangör',
  planned_start_ms: T0,
  race_started_at_ms: T0,
  server_time_ms: T0 + 90 * MIN,
  latest_read: null,
  results_revealed: false,
  organisers: [
    {
      competitor_id: 'c',
      name: 'Cia Prov',
      club: null,
      class_id: 'k',
      class_name: 'Kort',
      guess_ms: 30 * MIN,
      time_ms: 30 * MIN + 3000,
      deviation_s: 3,
      place: 1,
      marked: true,
    },
  ],
  classes: [
    {
      id: 'k',
      name: 'Kort',
      guesses: true,
      counts_worst: true,
      finished: [
        runner('a', 'Anna Prov', 1),
        runner('b', 'Bo Prov', 2),
        runner('c', 'Cia Prov', 3),
      ],
      out: [],
      other: [],
      no_guess_count: 0,
    },
  ],
};

describe('PrizeGivingView', () => {
  let component: ReturnType<typeof mount> | null = null;
  let patches: unknown[] = [];
  beforeEach(() => {
    patches = [];
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)));
      const body = url.endsWith('/guess-results/full')
        ? RESULTS
        : url.includes('fika-board')
          ? { items: [], guests: [] }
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
    vi.restoreAllMocks();
  });

  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const open = async (initialStep = 0, onStep: (n: number) => void = () => {}) => {
    component = mount(PrizeGivingView, {
      target: document.body,
      props: { competitionId: 'c1', initialStep, onStep },
    });
    await settle();
  };
  const press = async (key: string) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await settle();
  };
  const kind = () =>
    document.querySelector<HTMLElement>('[data-testid="prize-slide"]')?.dataset['kind'];

  it('moves forward and back with the keys a presenter clicker sends', async () => {
    await open();
    expect(kind()).toBe('title');
    await press('ArrowRight');
    expect(kind()).toBe('place');
    // Third place alone, then who.
    expect(document.body.textContent).not.toContain('Cia Prov');
    await press('PageDown');
    expect(document.body.textContent).toContain('Cia Prov');
    // With the details: guessed 30:00, ran 30:03, three seconds slow.
    expect(document.querySelector('[data-testid="prize-detail"]')!.textContent).toBe(
      'gissade 30:00 · sprang 30:03 · 0:03 ifrån, för långsam'
    );
    await press(' ');
    expect(document.body.textContent).not.toContain('Cia Prov');
    await press('ArrowLeft');
    expect(document.body.textContent).toContain('Cia Prov');
    await press('PageUp');
    await press('PageUp');
    expect(kind()).toBe('title');
  });

  it('publishes exactly once when the last slide is reached by key', async () => {
    await open();
    for (let i = 0; i < LAST; i++) await press('ArrowRight');
    expect(kind()).toBe('last');
    expect(patches).toEqual([{ results_revealed: true }]);
    expect(document.querySelector('[data-testid="prize-last"]')!.textContent).toContain(
      'Resultaten är publicerade'
    );
    await press('ArrowRight');
    await press('ArrowLeft');
    await press('ArrowRight');
    expect(patches).toHaveLength(1);
  });

  it('does not publish when it opens at the last step from the link', async () => {
    const steps: number[] = [];
    await open(LAST, (n) => steps.push(n));
    expect(kind()).toBe('last');
    await press('ArrowRight');
    expect(patches).toEqual([]);
    // It says so, rather than that they are out.
    expect(document.querySelector('[data-testid="prize-last"]')!.textContent).toContain(
      'inte publicerade'
    );
  });

  it('clamps a step beyond the deck to the last slide, still without publishing', async () => {
    await open(99);
    expect(kind()).toBe('last');
    expect(patches).toEqual([]);
  });
});
