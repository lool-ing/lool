// Authored for lool. Not ported from upstream.
//
// The nerdy prognosis page: a row per guessing runner with the prognosis,
// its spread, the guess and the live deviations; a runner without data
// says why; the fetch is started by a button.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { PrognosDTO } from '@lool-ing/shared-types';
import PrognosView from './PrognosView.svelte';

const PAGE: PrognosDTO = {
  race_started_at_ms: 1,
  fetch: {
    running: false,
    done: 2,
    total: 2,
    failed: 0,
    finished_at_ms: Date.UTC(2026, 11, 12, 9, 5),
  },
  rows: [
    {
      competitor_id: 'r1',
      name: 'Ada Prov',
      club: 'OK Test',
      class_name: 'Kort 3,3 km',
      prognos: { ms: 1_980_000, low_ms: 1_800_000, high_ms: 2_160_000, races: 12 },
      missing: null,
      guess_ms: 1_680_000,
      guess_draft: false,
      guess_vs_prognos_s: -300,
      time_ms: 1_920_000,
      status: 'OK',
      no_timing: false,
      vs_guess_s: 240,
      vs_prognos_s: -60,
    },
    {
      competitor_id: 'r2',
      name: 'Bo Prov',
      club: null,
      class_name: 'Kort 3,3 km',
      prognos: null,
      missing: 'too_few',
      guess_ms: null,
      guess_draft: false,
      guess_vs_prognos_s: null,
      time_ms: null,
      status: 'PEND',
      no_timing: false,
      vs_guess_s: null,
      vs_prognos_s: null,
    },
  ],
  summary: {
    most_optimistic: { competitor_id: 'r1', name: 'Ada Prov', pct: -15.2 },
    duel: {
      runners: 1,
      prognos_closer: 1,
      guess_closer: 0,
      prognos_median_s: 60,
      guess_median_s: 240,
    },
  },
};

/** What GET prognos answers; a test may change it. */
let page: PrognosDTO = PAGE;

function edge(fetchAnswer: () => Response = () => json({ started: true }, 202)) {
  const posts: string[] = [];
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? 'GET') === 'POST') {
      posts.push(url);
      return fetchAnswer();
    }
    return json(page);
  }) as unknown as typeof fetch;
  return posts;
}
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('PrognosView', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    page = PAGE;
    vi.restoreAllMocks();
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const $ = (sel: string) => document.querySelector<HTMLElement>(sel);
  const open = async () => {
    component = mount(PrognosView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
  };

  it('a row per runner: prognosis with spread, guess, time and both deviations', async () => {
    edge();
    await open();
    const cells = [...$('[data-id="r1"]')!.querySelectorAll('td')].map((td) =>
      td.textContent!.replace(/\s+/g, ' ').trim()
    );
    expect(cells).toEqual([
      'Ada Prov OK Test',
      'Kort 3,3 km',
      '33:00 30:00–36:00 12 lopp',
      '28:00',
      '−5:00',
      '32:00',
      '+4:00',
      '−1:00',
    ]);
  });

  it('an unconfirmed web guess is shown, marked and fainter', async () => {
    page = {
      ...PAGE,
      rows: PAGE.rows.map((r) => (r.competitor_id === 'r1' ? { ...r, guess_draft: true } : r)),
    };
    edge();
    await open();
    const cell = $('[data-id="r1"]')!.querySelectorAll('td')[3]!;
    expect(cell.textContent!.replace(/\s+/g, ' ').trim()).toBe('28:00 webbgissning, ej bekräftad');
    expect(cell.classList.contains('draft')).toBe(true);
    expect($('[data-id="r2"]')!.querySelectorAll('td')[3]!.classList.contains('draft')).toBe(false);
  });

  it('no prognosis says why; a runner still out says so', async () => {
    edge();
    await open();
    const row = $('[data-id="r2"]')!.textContent!.replace(/\s+/g, ' ');
    expect(row).toContain('ingen prognos för få lopp med km-tid');
    expect(row).toContain('I skogen');
  });

  it('before the start nobody is out; a mispunch shows its status, not its time', async () => {
    page = {
      ...PAGE,
      race_started_at_ms: null,
      rows: [
        { ...PAGE.rows[0]!, status: 'MP', vs_guess_s: null, vs_prognos_s: null },
        PAGE.rows[1]!,
      ],
    };
    edge();
    await open();
    expect($('[data-id="r2"]')!.textContent).toContain('Väntar på start');
    const r1 = $('[data-id="r1"]')!.textContent!;
    expect(r1).not.toContain('32:00');
    expect(r1).toContain('Ej godkänd');
  });

  it('a finisher in a class without timing is Deltagit, as on the result list', async () => {
    page = {
      ...PAGE,
      rows: [
        { ...PAGE.rows[0]!, time_ms: null, vs_guess_s: null, vs_prognos_s: null, no_timing: true },
      ],
    };
    edge();
    await open();
    expect($('[data-id="r1"]')!.textContent).toContain('Deltagit');
  });

  it('the key figures: the optimist and who hit best', async () => {
    edge();
    await open();
    expect($('[data-testid="prognos-optimist"]')!.textContent).toContain('Ada Prov');
    expect($('[data-testid="prognos-optimist"]')!.textContent).toContain('15,2 % under');
    expect($('[data-testid="prognos-duel"]')!.textContent).toContain('Prognosen leder');
  });

  it('the button starts the fetch; without a key it says what to do', async () => {
    const posts = edge(() => json({ error: 'eventor_no_key' }, 503));
    await open();
    $('[data-testid="prognos-fetch"]')!.click();
    await settle();
    expect(posts).toEqual(['/api/competitions/c1/prognos/fetch']);
    expect($('[data-testid="prognos-error"]')!.textContent).toContain('Eventor-nyckel saknas');
  });
});
