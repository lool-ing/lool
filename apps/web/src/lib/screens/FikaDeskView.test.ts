// Authored for lool. Not ported from upstream.
//
// The fika buttons (ADR-0019): a row per fika guest with +1 for each of
// the five items; every press can be undone (ADR-0011 rule 2).

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { FIKA_ITEMS, type FikaBoardDTO } from '@lool-ing/shared-types';
import FikaDeskView from './FikaDeskView.svelte';

const zero = Object.fromEntries(
  FIKA_ITEMS.map((i) => [i, 0])
) as FikaBoardDTO['guests'][number]['counts'];
const BOARD: FikaBoardDTO = {
  items: FIKA_ITEMS,
  guests: [
    { competitor_id: 'g2', name: 'Örjan Prov', counts: { ...zero, glogg: 3 }, total: 3 },
    { competitor_id: 'g1', name: 'Ada Prov', counts: zero, total: 0 },
  ],
};

/** What GET fika-board answers; a test may change it. */
let board: FikaBoardDTO = BOARD;
/** What GET prognos/fika answers: g1 has a prognosis, g2 none. */
let paces: object | Response;
const PACES = (startedAtMs: number | null, ahead = 0) => ({
  ahead,
  race_started_at_ms: startedAtMs,
  guests: [
    { competitor_id: 'g1', pace_s_per_km: 420 },
    { competitor_id: 'g2', pace_s_per_km: null },
  ],
});
paces = PACES(null);

function edge(
  undo: () => Response | object = () => ({ node_id: 'n', local_seq: 9 }),
  add: () => Response | object | null = () => null
) {
  const calls: Array<[string, string, unknown]> = [];
  let seq = 0;
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== 'GET') calls.push([method, url, body]);
    const r = url.endsWith('/prognos/fika')
      ? paces instanceof Response
        ? paces
        : { ...paces, now_ms: Date.now() + ((paces as { ahead?: number }).ahead ?? 0) }
      : url.endsWith('/fika/undo')
        ? undo()
        : url.endsWith('/fika')
          ? (add() ?? { node_id: 'n', local_seq: ++seq })
          : board;
    return r instanceof Response
      ? r.clone()
      : new Response(JSON.stringify(r), {
          status: method === 'POST' ? 201 : 200,
          headers: { 'content-type': 'application/json' },
        });
  }) as unknown as typeof fetch;
  return calls;
}

describe('FikaDeskView', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    board = BOARD;
    paces = PACES(null);
    vi.useRealTimers();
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
    component = mount(FikaDeskView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
  };

  it('a row per guest, by name, with +1 for each item', async () => {
    edge();
    await open();
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="fika-guest"]')];
    expect(rows.map((r) => r.dataset['id'])).toEqual(['g1', 'g2']);
    expect(rows[0]!.querySelectorAll('button')).toHaveLength(5);
  });

  it('+1 adds a portion and Ångra takes that one back', async () => {
    const calls = edge();
    await open();
    $('[data-testid="fika-add-g2-glogg"]')!.click();
    await settle();
    expect($('[data-testid="fika-done"]')!.textContent).toContain('Glögg');
    expect($('[data-testid="fika-done"]')!.textContent).toContain('Örjan Prov');
    $('[data-testid="fika-undo"]')!.click();
    await settle();
    expect(calls).toEqual([
      ['POST', '/api/competitions/c1/fika', { competitor_id: 'g2', item: 'glogg' }],
      ['POST', '/api/competitions/c1/fika/undo', { node_id: 'n', local_seq: 1 }],
    ]);
    expect($('[data-testid="fika-done"]')!.textContent).toContain('Ångrat');
    expect($('[data-testid="fika-undo"]')).toBeNull();
  });

  it('a portion already taken back says so', async () => {
    edge(() => new Response(JSON.stringify({ error: 'already_undone' }), { status: 409 }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    $('[data-testid="fika-add-g1-grot"]')!.click();
    await settle();
    $('[data-testid="fika-undo"]')!.click();
    await settle();
    expect($('[data-testid="fika-done"]')!.textContent).toContain('redan');
  });

  it('a press keeps naming the guest as the board does now', async () => {
    edge();
    await open();
    $('[data-testid="fika-add-g2-glogg"]')!.click();
    await settle();
    // Protected since: the board masks the name, so does the list of presses.
    board = {
      ...BOARD,
      guests: BOARD.guests.map((g) =>
        g.competitor_id === 'g2' ? { ...g, name: 'Skyddad gäst' } : g
      ),
    };
    $('[data-testid="fika-add-g1-grot"]')!.click();
    await settle();
    const presses = [...document.querySelectorAll('[data-testid="fika-done"]')].map(
      (li) => li.textContent
    );
    expect(presses[1]).toContain('Skyddad gäst');
    expect(presses[1]).not.toContain('Örjan Prov');
  });

  it('a guest no longer on the board is not named by the old name', async () => {
    edge();
    await open();
    $('[data-testid="fika-add-g2-glogg"]')!.click();
    await settle();
    board = { ...BOARD, guests: BOARD.guests.filter((g) => g.competitor_id !== 'g2') };
    $('[data-testid="fika-add-g1-grot"]')!.click();
    await settle();
    const presses = [...document.querySelectorAll('[data-testid="fika-done"]')].map(
      (li) => li.textContent
    );
    expect(presses[1]).not.toContain('Örjan Prov');
    expect(presses[1]).toContain('fikagäst');
  });

  it('an older read of the board never replaces a newer one', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    edge();
    await open();
    const fast = global.fetch;
    let release: (() => void) | null = null;
    const old = { ...BOARD, guests: BOARD.guests.map((g) => ({ ...g, total: 0 })) };
    let reads = 0;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/fika-board') && ++reads === 1) {
        await new Promise<void>((r) => (release = r));
        return new Response(JSON.stringify(old), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return (fast as typeof fetch)(input, init);
    }) as unknown as typeof fetch;
    // The 10 s poll is slow to answer; a +1 and its read come back first.
    vi.advanceTimersByTime(10_000);
    await settle();
    $('[data-testid="fika-add-g2-glogg"]')!.click();
    await settle();
    release!();
    await settle();
    vi.useRealTimers();
    const orjan = document.querySelector('[data-testid="fika-guest"][data-id="g2"]')!;
    expect(orjan.textContent).toContain('3');
  });

  it('a helper without the event code is sent to enter it', async () => {
    edge(
      undefined,
      () => new Response(JSON.stringify({ error: 'event_code_required' }), { status: 403 })
    );
    await open();
    $('[data-testid="fika-add-g2-glogg"]')!.click();
    await settle();
    const err = $('[data-testid="fika-error"]')!;
    expect(err.textContent).toContain('kod');
    expect(err.querySelector('a')!.getAttribute('href')).toBe('/access');
  });

  /** The desk on a stubbed clock, started `startedAgoMs` ago (null: not). */
  const openAuto = async (startedAgoMs: number | null) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    paces = PACES(startedAgoMs === null ? null : Date.now() - startedAgoMs);
    const calls = edge();
    await open();
    return calls;
  };
  const toggle = async () => {
    $('[data-testid="fika-auto"]')!.click();
    await settle();
  };
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      vi.advanceTimersByTime(1000);
      await settle();
    }
  };
  const posted = (calls: Array<[string, string, unknown]>) =>
    calls.map((c) => (c[2] as { competitor_id: string }).competitor_id);

  it('each guest says if the rate is from the prognosis or the average', async () => {
    await openAuto(0);
    const row = (id: string) => $(`[data-testid="fika-guest"][data-id="${id}"]`)!.textContent;
    expect(row('g1')).toContain('prognosen');
    expect(row('g2')).toContain('medeltakt');
    expect(document.body.textContent).not.toContain('7:00');
  });

  it('auto-fika is off until pressed', async () => {
    const calls = await openAuto(1000);
    await wait(200);
    expect(calls).toEqual([]);
  });

  it('auto-fika serves each guest at their rate, through the same POST, with undo', async () => {
    const calls = await openAuto(1000);
    await toggle();
    // Random 0: the first serving is due at once; then 84 s and 120 s.
    await wait(1);
    expect(calls[0]).toEqual([
      'POST',
      '/api/competitions/c1/fika',
      { competitor_id: 'g1', item: 'pepparkaka' },
    ]);
    expect(posted(calls)).toEqual(['g1', 'g2']);
    await wait(84);
    expect(posted(calls)).toEqual(['g1', 'g2', 'g1']);
    await wait(36);
    expect(posted(calls)).toEqual(['g1', 'g2', 'g1', 'g2']);
    expect($('[data-testid="fika-undo"]')).not.toBeNull();
  });

  it('auto-fika waits for the start', async () => {
    const calls = await openAuto(null);
    await toggle();
    await wait(200);
    expect(calls).toEqual([]);
    expect($('[data-testid="fika-auto-state"]')!.textContent).toContain('start');
  });

  it('off means off', async () => {
    const calls = await openAuto(1000);
    await toggle();
    await wait(1);
    await toggle();
    await wait(300);
    expect(calls).toHaveLength(2);
  });

  it('a serving that fails switches auto-fika off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    paces = PACES(Date.now());
    const calls = edge(
      undefined,
      () => new Response(JSON.stringify({ error: 'event_code_required' }), { status: 403 })
    );
    await open();
    await toggle();
    await wait(300);
    expect(calls.length).toBeLessThanOrEqual(2);
    expect($('[data-testid="fika-auto"]')!.getAttribute('aria-pressed')).toBe('false');
    expect($('[data-testid="fika-error"]')).not.toBeNull();
  });

  it('auto servings never push a hand press off its Ångra', async () => {
    await openAuto(1000);
    $('[data-testid="fika-add-g2-glogg"]')!.click();
    await settle();
    await toggle();
    await wait(600);
    const presses = [...document.querySelectorAll('[data-testid="fika-done"]')];
    expect(presses[0]!.textContent).toContain('Glögg');
    expect(presses.length).toBeLessThanOrEqual(10);
  });

  it('the start counts on the edge clock, not the device clock', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    // The device is ten minutes behind: by its clock the start is ahead.
    paces = PACES(Date.now() + 600_000 - 1000, 600_000);
    const calls = edge();
    await open();
    await toggle();
    await wait(1);
    expect(posted(calls)).toEqual(['g1', 'g2']);
  });

  it('after six hours it says the serving is over, not that it waits', async () => {
    await openAuto(7 * 3_600_000);
    await toggle();
    await wait(1);
    expect($('[data-testid="fika-auto-state"]')!.textContent).toContain('slut');
  });

  it('a pace read that fails stops the serving', async () => {
    const calls = await openAuto(1000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await toggle();
    await wait(1);
    paces = new Response('{}', { status: 500 });
    vi.advanceTimersByTime(10_000);
    await settle();
    await wait(300);
    expect(calls).toHaveLength(2);
  });

  it('an older pace read never brings back a start that was reset', async () => {
    const calls = await openAuto(1000);
    await toggle();
    const fast = global.fetch as typeof fetch;
    const started = paces;
    let release: (() => void) | null = null;
    let reads = 0;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/prognos/fika') && ++reads === 1) {
        await new Promise<void>((r) => (release = r));
        return new Response(JSON.stringify({ ...started, now_ms: Date.now() }));
      }
      return fast(input, init);
    }) as unknown as typeof fetch;
    vi.advanceTimersByTime(10_000); // this read hangs
    paces = PACES(null);
    vi.advanceTimersByTime(10_000); // this one says the race is reset
    await settle();
    const before = calls.length;
    release!();
    await settle();
    await wait(5);
    vi.advanceTimersByTime(200_000);
    await settle();
    expect(calls).toHaveLength(before);
  });

  it('a guest moved out of the fika class does not stop the others', async () => {
    await openAuto(1000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    edge(
      undefined,
      () => new Response(JSON.stringify({ error: 'not_fika_guest' }), { status: 409 })
    );
    await toggle();
    await wait(1);
    expect($('[data-testid="fika-auto"]')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-testid="fika-error"]')).toBeNull();
  });

  it('pace reads slower than the poll still count', async () => {
    const calls = await openAuto(null);
    await toggle();
    paces = PACES(Date.now());
    const fast = global.fetch as typeof fetch;
    const held: Array<() => void> = [];
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/prognos/fika')) await new Promise<void>((r) => held.push(r));
      return fast(input, init);
    }) as unknown as typeof fetch;
    vi.advanceTimersByTime(20_000); // two reads out, neither answered
    held[0]!();
    await settle();
    await wait(1);
    expect(posted(calls)).toEqual(['g1', 'g2']);
  });

  it('switching on again clears the old error; no code gets the way to enter it', async () => {
    await openAuto(1000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    edge(undefined, () => new Response('{}', { status: 500 }));
    await toggle();
    await wait(1);
    expect($('[data-testid="fika-error"]')).not.toBeNull();
    paces = new Response(JSON.stringify({ error: 'event_code_required' }), { status: 403 });
    edge();
    await toggle();
    expect($('[data-testid="fika-error"]')).toBeNull();
    expect($('[data-testid="fika-auto-state"] a')!.getAttribute('href')).toBe('/access');
  });
});
