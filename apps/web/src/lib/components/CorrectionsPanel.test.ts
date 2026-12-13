// Authored for lool. Not ported from upstream.
//
// The mounted CorrectionsPanel (jsdom, routed fake fetch): a finish time by
// hand (SOFT TR 4.20.6) is placed after the start and saved with its
// reason, shown with a "Ta bort" that removes it, and a time before the
// start is refused without a request.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { clockToEpochMs, parseTimeOfDay } from '@lool-ing/shared-types';

import CorrectionsPanel from './CorrectionsPanel.svelte';
import type { CorrectionsDTO } from '#lib/api/client.ts';
import { panelProps } from './CorrectionsPanel.testprops.svelte.ts';

const at = (text: string): number => clockToEpochMs('2026-10-03', parseTimeOfDay(text)!, 120);

describe('CorrectionsPanel (mounted)', () => {
  let component: ReturnType<typeof mount> | null = null;
  let state: CorrectionsDTO;
  let posts: Array<{ url: string; body: unknown }>;
  let offset: number;
  // Answers a save or the load with a raw server error.
  let failPosts: boolean;
  let failLoad: boolean;
  const onChanged = vi.fn();

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 12; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const $ = <T extends HTMLElement>(id: string): T | null =>
    document.querySelector<T>(`[data-testid="${id}"]`);
  const type = (id: string, value: string): void => {
    const input = $<HTMLInputElement>(id)!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };

  beforeEach(() => {
    state = {
      status: 'DNF',
      elapsed_time_ms: null,
      start_ms: at('10:00'),
      read_at_ms: null,
      drawn_start_ms: null,
      late_start_ms: null,
      read_count: 0,
      start_source: null,
      latest_read: null,
      missing_codes: [],
      manual_finish_ms: null,
      manual_finish_reason: null,
      manual_punches: [],
      time_addition_min: 0,
      time_addition_reason: null,
      start_method: 'start_time',
    };
    posts = [];
    offset = 120;
    failPosts = false;
    failLoad = false;
    onChanged.mockReset();
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (init?.method === 'POST' && failPosts)
        return json({ error: 'SQLITE_BUSY: db locked' }, 500);
      if (url.endsWith('/corrections') && failLoad)
        return json({ error: 'SQLITE_BUSY: db locked' }, 500);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { finish_ms?: number; reason?: string };
        posts.push({ url, body });
        if (url.endsWith('/manual-finish')) {
          state = {
            ...state,
            status: 'OK',
            elapsed_time_ms: body.finish_ms! - state.start_ms!,
            manual_finish_ms: body.finish_ms!,
            manual_finish_reason: body.reason!,
          };
        } else if (url.endsWith('/manual-punch')) {
          const b = body as unknown as { control_code: number; reason: string };
          state = {
            ...state,
            missing_codes: state.missing_codes.filter((c) => c !== b.control_code),
            manual_punches: [...state.manual_punches, b],
          };
        } else if (url.endsWith('/remove-manual-punch')) {
          state = { ...state, manual_punches: [] };
        } else if (url.endsWith('/time-addition')) {
          const b = body as unknown as { minutes: number; reason: string };
          state = { ...state, time_addition_min: b.minutes, time_addition_reason: b.reason };
        } else if (url.endsWith('/clear-time-addition')) {
          state = { ...state, time_addition_min: 0, time_addition_reason: null };
        } else if (url.endsWith('/clear-manual-finish')) {
          state = { ...state, status: 'DNF', elapsed_time_ms: null, manual_finish_ms: null };
        }
        return json({ local_seq: posts.length }, 201);
      }
      if (url.endsWith('/corrections')) return json(state);
      return json({ competition: { date: '2026-10-03', clock_offset_min: offset } });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
  });

  const mountIt = async () => {
    component = mount(CorrectionsPanel, {
      target: document.body,
      props: { competitionId: 'c1', competitorId: 'r1', onChanged },
    });
    await settle();
  };

  /** Mounts with the two bindable props read back into a plain object. */
  const mountBound = async () => {
    const bound = { hasDraft: false, saving: false };
    component = mount(CorrectionsPanel, {
      target: document.body,
      props: {
        competitionId: 'c1',
        competitorId: 'r1',
        onChanged,
        get hasDraft() {
          return bound.hasDraft;
        },
        set hasDraft(v: boolean) {
          bound.hasDraft = v;
        },
        get saving() {
          return bound.saving;
        },
        set saving(v: boolean) {
          bound.saving = v;
        },
      },
    });
    await settle();
    return bound;
  };

  it('ADR-0011 rule 3: any typed correction is a draft until it is set', async () => {
    const bound = await mountBound();
    expect(bound.hasDraft).toBe(false);
    type('corr-addition-reason', 'Juryns beslut');
    await settle();
    expect(bound.hasDraft).toBe(true);
    $<HTMLButtonElement>('corr-addition-set')!.click();
    await settle();
    expect(bound.hasDraft).toBe(false);
    type('corr-finish-reason', 'Annan orsak');
    await settle();
    expect(bound.hasDraft).toBe(true);
  });

  it('says it is saving while a correction is under way', async () => {
    const answer = global.fetch;
    let release = (): void => {};
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') await new Promise<void>((r) => (release = r));
      return answer(input, init);
    }) as unknown as typeof fetch;
    const bound = await mountBound();
    type('corr-addition-reason', 'Juryns beslut');
    $<HTMLButtonElement>('corr-addition-set')!.click();
    await settle();
    expect(bound.saving).toBe(true);
    release();
    await settle();
    expect(bound.saving).toBe(false);
  });

  it('the control field says it takes a code number', async () => {
    await mountIt();
    expect($('corr-punch-input')!.closest('label')!.textContent).toContain('kodnummer');
  });

  it('sets a finish time with its reason, shows it, and removes it', async () => {
    await mountIt();
    type('corr-finish-input', '10:42:30');
    $<HTMLButtonElement>('corr-finish-set')!.click();
    await settle();
    expect(posts).toEqual([
      {
        url: '/api/competitions/c1/competitors/r1/manual-finish',
        body: { finish_ms: at('10:42:30'), reason: 'Målenheten fungerade inte' },
      },
    ]);
    expect(onChanged).toHaveBeenCalledOnce();
    expect($('corr-finish-time')!.textContent).toBe('10:42:30');
    expect($('corr-now')!.textContent).toContain('42:30');

    $<HTMLButtonElement>('corr-finish-remove')!.click();
    await settle();
    expect(posts[1]!.url).toBe('/api/competitions/c1/competitors/r1/clear-manual-finish');
    expect($('corr-finish-input')).not.toBeNull();
  });

  it('a failed save says so in plain words, never the server text', async () => {
    failPosts = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mountIt();
    type('corr-finish-input', '10:42:30');
    $<HTMLButtonElement>('corr-finish-set')!.click();
    await settle();
    const text = $('corr-error')!.textContent!;
    expect(text).toContain('Kunde inte spara');
    expect(text).toContain('Något gick fel');
    expect(text).not.toContain('SQLITE_BUSY');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('a failed load says so in plain words, never the server text', async () => {
    failLoad = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mountIt();
    const text = document.body.textContent!;
    expect(text).toContain('Kunde inte hämta rättningar');
    expect(text).toContain('Något gick fel');
    expect(text).not.toContain('SQLITE_BUSY');
    log.mockRestore();
  });

  it('offers the one-minute false start unless the class runs from the start punch (TR 4.18.14)', async () => {
    await mountIt();
    expect($('corr-false-start')).not.toBeNull();
    void unmount(component!);
    document.body.innerHTML = '';
    for (const m of ['start_punch', 'free_start'] as const) {
      state = { ...state, start_method: m };
      await mountIt();
      expect($('corr-false-start'), m).toBeNull();
      expect($('corr-addition-select'), m).not.toBeNull();
      void unmount(component!);
      document.body.innerHTML = '';
    }
  });

  it('a time before the start is refused without a request', async () => {
    await mountIt();
    type('corr-finish-input', '09:59');
    $<HTMLButtonElement>('corr-finish-set')!.click();
    await settle();
    expect(posts).toEqual([]);
    expect(document.body.textContent).toContain('Måltiden är före starttiden.');
    expect($('corr-finish-input')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('offers the missing controls; adds a punch with its reason and removes it', async () => {
    state.missing_codes = [32, 35];
    await mountIt();
    const picks = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="corr-punch-pick"]'),
    ];
    expect(picks.map((b) => b.textContent?.trim())).toEqual(['32', '35']);
    picks[1]!.click();
    flushSync();
    expect($<HTMLInputElement>('corr-punch-input')!.value).toBe('35');
    $<HTMLButtonElement>('corr-punch-add')!.click();
    await settle();
    expect(posts).toEqual([
      {
        url: '/api/competitions/c1/competitors/r1/manual-punch',
        body: { control_code: 35, reason: 'Stiftklämma på startkortet' },
      },
    ]);
    expect($('corr-punch')!.textContent).toContain('35');
    $<HTMLButtonElement>('corr-punch-remove')!.click();
    await settle();
    expect(posts[1]).toEqual({
      url: '/api/competitions/c1/competitors/r1/remove-manual-punch',
      body: { control_code: 35 },
    });
    expect($('corr-punch')).toBeNull();
  });

  it('a code that is not a number is refused without a request', async () => {
    await mountIt();
    type('corr-punch-input', '3x');
    $<HTMLButtonElement>('corr-punch-add')!.click();
    await settle();
    expect(posts).toEqual([]);
    expect(document.body.textContent).toContain('Skriv kontrollens kodsiffra.');
  });

  it('a false start gives one minute in one click; removing it takes it away', async () => {
    await mountIt();
    $<HTMLButtonElement>('corr-false-start')!.click();
    await settle();
    expect(posts).toEqual([
      {
        url: '/api/competitions/c1/competitors/r1/time-addition',
        body: { minutes: 1, reason: 'Tjuvstart' },
      },
    ]);
    expect($('corr-addition-min')!.textContent?.trim()).toBe('1 min');
    $<HTMLButtonElement>('corr-addition-remove')!.click();
    await settle();
    expect(posts[1]!.url).toBe('/api/competitions/c1/competitors/r1/clear-time-addition');
    expect($('corr-addition-min')).toBeNull();
  });

  it('1 to 5 minutes with a reason', async () => {
    await mountIt();
    const select = $<HTMLSelectElement>('corr-addition-select')!;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      '1 min',
      '2 min',
      '3 min',
      '4 min',
      '5 min',
    ]);
    select.value = '3';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    type('corr-addition-reason', 'Förmildrande omständigheter');
    $<HTMLButtonElement>('corr-addition-set')!.click();
    await settle();
    expect(posts).toEqual([
      {
        url: '/api/competitions/c1/competitors/r1/time-addition',
        body: { minutes: 3, reason: 'Förmildrande omständigheter' },
      },
    ]);
  });

  it('places the typed finish on the clock the server has when saving', async () => {
    await mountIt();
    // Another tab corrects the offset to +180; the server shifts the start.
    offset = 180;
    state.start_ms = clockToEpochMs('2026-10-03', parseTimeOfDay('10:00')!, 180);
    type('corr-finish-input', '10:28');
    $<HTMLButtonElement>('corr-finish-set')!.click();
    await settle();
    expect((posts[0]!.body as { finish_ms: number }).finish_ms).toBe(
      clockToEpochMs('2026-10-03', parseTimeOfDay('10:28')!, 180)
    );
  });

  it('a new read of the same runner keeps what the operator is typing', async () => {
    panelProps.obj = { id: 'r1' };
    component = mount(CorrectionsPanel, {
      target: document.body,
      props: {
        competitionId: 'c1',
        get competitorId() {
          return panelProps.obj.id;
        },
        onChanged,
      },
    });
    await settle();
    type('corr-finish-input', '10:42');
    type('corr-punch-input', '35');
    // The readout refetches its competitors after a read: a new object.
    panelProps.obj = { id: 'r1' };
    await settle();
    expect($<HTMLInputElement>('corr-finish-input')!.value).toBe('10:42');
    expect($<HTMLInputElement>('corr-punch-input')!.value).toBe('35');
    // Another runner still starts blank.
    panelProps.obj = { id: 'r2' };
    await settle();
    expect($<HTMLInputElement>('corr-finish-input')!.value).toBe('');
  });

  it('a new read of the runner reloads what the panel shows and keeps the typing', async () => {
    panelProps.obj = { id: 'r1' };
    panelProps.readKey = 'k1';
    state.missing_codes = [32, 35];
    component = mount(CorrectionsPanel, {
      target: document.body,
      props: {
        competitionId: 'c1',
        get competitorId() {
          return panelProps.obj.id;
        },
        get reloadKey() {
          return panelProps.readKey;
        },
        onChanged,
      },
    });
    await settle();
    expect(document.querySelectorAll('[data-testid="corr-punch-pick"]')).toHaveLength(2);
    type('corr-finish-input', '10:42');
    // A reread finds every control: the server has no missing ones now.
    state = { ...state, missing_codes: [] };
    panelProps.obj = { id: 'r1' };
    panelProps.readKey = 'k2';
    await settle();
    expect(document.querySelectorAll('[data-testid="corr-punch-pick"]')).toHaveLength(0);
    expect($<HTMLInputElement>('corr-finish-input')!.value).toBe('10:42');
  });
});
