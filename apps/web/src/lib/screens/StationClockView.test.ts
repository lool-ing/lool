// Authored for lool. Not ported from upstream.
//
// A clock write the control never confirmed reads as unknown, never as set,
// even when the clock read back afterwards agrees; the automatic mode stops
// at once and says so, with no beep and no second write.

import { describe, it, expect, vi, afterEach, onTestFinished } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import { t } from '#lib/i18n/index.ts';
import StationClockView from './StationClockView.svelte';

describe('StationClockView', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('an unconfirmed set says unknown and asks to read again', async () => {
    const unknown = {
      event_type: 'station_clock_set',
      station_code: 31,
      serial_number: 7,
      mode: 0x32,
      offset_before_ms: 4_000,
      offset_ms: 10,
      uncertainty_ms: 40,
      outcome: 'unknown',
      clock_offset_min: 60,
      at_ms: Date.UTC(2026, 11, 13, 9, 0),
      reader_mode_unknown: false,
    };
    const probe = {
      station_code: 31,
      serial_number: 7,
      mode: 0x32,
      offset_ms: 4_000,
      clock_offset_min: 60,
    };
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const list = { entries: [], clock_offset_min: 60, course_controls: [31, 45] };
      const url = String(input);
      const body =
        init?.method !== 'POST'
          ? list
          : url.endsWith('/probe')
            ? { ...probe, uncertainty_ms: 40, reader_mode_unknown: false }
            : unknown;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(StationClockView, { target: document.body, props: { competitionId: 'c1' } });
    // The buttons wait for the list to load.
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await tick();
    }
    document.querySelector<HTMLElement>('[data-testid="clocks-start"]')!.click();
    for (let i = 0; i < 40; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
    const result = document.querySelector('[data-testid="clocks-result"]')!.textContent!;
    expect(result).toContain('Kontroll 31, serienr 7:');
    expect(result).toContain('Okänt om klockan ställdes');
    expect(result).not.toContain('Klockan stämmer');
    // Not shown as set: no time in Ställd, only "okänt".
    const row = document.querySelector('[data-testid="clocks-row"]')!.textContent!;
    expect(row).not.toContain('10:00:00');
    expect(row).toContain('okänt, läs igen');
    expect(document.querySelector('[data-testid="clocks-ended"]')!.textContent).toContain(
      'Automatiskt läge har stoppat'
    );
    const sets = vi.mocked(global.fetch).mock.calls.filter(([url]) => String(url).endsWith('/set'));
    expect(sets).toHaveLength(1);
    expect(JSON.parse(String(sets[0]![1]!.body))).toEqual({
      expect_serial: 7,
      expect_clock_offset_min: 60,
    });
    expect(document.body.textContent).toContain('inte ställd'); // 45, on a course
  });

  it('leaving the screen while Start loads the list sends no probe or set', async () => {
    let gets = 0;
    let release: () => void = () => {};
    const list = { entries: [], clock_offset_min: 60, course_controls: [31] };
    global.fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'POST' && ++gets === 2) {
        await new Promise<void>((resolve) => (release = resolve)); // Start's reload, held
      }
      return new Response(JSON.stringify(list), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(StationClockView, { target: document.body, props: { competitionId: 'c1' } });
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await tick();
    }
    document.querySelector<HTMLElement>('[data-testid="clocks-start"]')!.click();
    await tick();
    void unmount(component);
    component = null;
    release();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const posts = vi.mocked(global.fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(gets).toBe(2);
    expect(posts).toHaveLength(0);
  });

  it('a done unit that then reads off is recorded by that probe: its row and the count follow', async () => {
    const base = { station_code: 31, serial_number: 7, mode: 0x32, uncertainty_ms: 40 };
    const set = {
      ...base,
      event_type: 'station_clock_set',
      offset_before_ms: 4_000,
      offset_ms: 10,
      outcome: 'set',
      clock_offset_min: 60,
      at_ms: Date.UTC(2026, 11, 13, 9, 0),
      reader_mode_unknown: false,
    };
    const off = 3_600_000;
    const check = {
      ...base,
      event_type: 'station_clock_checked',
      offset_ms: off,
      clock_offset_min: 60,
    };
    let probes = 0;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body =
        init?.method !== 'POST'
          ? { entries: [], clock_offset_min: 60, course_controls: [31] }
          : url.endsWith('/probe')
            ? probes++ === 0
              ? { ...base, offset_ms: 4_000, clock_offset_min: 60 }
              : { ...check, at_ms: set.at_ms + 2_000 } // the edge recorded this read
            : set;
      return new Response(JSON.stringify({ reader_mode_unknown: false, ...body }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(StationClockView, { target: document.body, props: { competitionId: 'c1' } });
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await tick();
    }
    document.querySelector<HTMLElement>('[data-testid="clocks-start"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 1_300)); // one pause between probes
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
    const posts = vi
      .mocked(global.fetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([url, init]) => [String(url).split('/').pop(), JSON.parse(String(init!.body))]);
    expect(posts).toEqual([
      ['probe', { done_serials: [] }],
      ['set', { expect_serial: 7, expect_clock_offset_min: 60 }],
      ['probe', { done_serials: [7] }],
    ]);
    expect(document.querySelector('[data-testid="clocks-row"]')!.textContent).toContain('går fel');
    expect(document.querySelector('[data-testid="clocks-progress"]')!.textContent).toContain(
      '0 av 1'
    );
  });

  it.each([60, 120])('a recorded read with the competition clock now at %i', async (nowMin) => {
    const base = { station_code: 31, serial_number: 7, mode: 0x32, uncertainty_ms: 40 };
    const set = {
      ...base,
      event_type: 'station_clock_set',
      offset_before_ms: 4_000,
      offset_ms: 10,
      outcome: 'set',
      clock_offset_min: 60,
      at_ms: Date.UTC(2026, 11, 13, 9, 0),
      reader_mode_unknown: false,
    };
    const off = 3_600_000;
    const check = {
      ...base,
      event_type: 'station_clock_checked',
      offset_ms: off,
      clock_offset_min: 60,
    };
    let probes = 0;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body =
        init?.method !== 'POST'
          ? { entries: [], clock_offset_min: 60, course_controls: [31] }
          : url.endsWith('/probe')
            ? probes++ === 0
              ? { ...base, offset_ms: 4_000, clock_offset_min: 60 }
              : { ...check, at_ms: set.at_ms + 2_000, clock_offset_min_now: nowMin }
            : set;
      return new Response(JSON.stringify({ reader_mode_unknown: false, ...body }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(StationClockView, { target: document.body, props: { competitionId: 'c1' } });
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await tick();
    }
    document.querySelector<HTMLElement>('[data-testid="clocks-start"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 1_300)); // one pause between probes
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
    const text = document.body.textContent ?? '';
    expect(text.includes(t('clocks.offsetChanged'))).toBe(nowMin !== 60);
  });

  it('Ny omgång: what was set before shows as earlier, and the count starts again', async () => {
    // Midday, so "i dag" holds: near midnight a minute ago is yesterday.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 14, 11, 0));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const at = Date.now() - 60_000;
    const set = {
      event_type: 'station_clock_set',
      station_code: 31,
      serial_number: 7,
      mode: 0x32,
      offset_before_ms: 4_000,
      offset_ms: 10,
      uncertainty_ms: 40,
      outcome: 'set',
      clock_offset_min: 60,
      at_ms: at,
    };
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const body =
        init?.method === 'POST'
          ? { event_type: 'station_clock_round_started', at_ms: at + 1_000 }
          : { entries: [set], clock_offset_min: 60, course_controls: [31] };
      expect(init?.method !== 'POST' || String(input).endsWith('/station-clock/round')).toBe(true);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(StationClockView, { target: document.body, props: { competitionId: 'c1' } });
    const settle = async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        await tick();
      }
      flushSync();
    };
    await settle();
    const progress = () => document.querySelector('[data-testid="clocks-progress"]')!.textContent;
    const row = () => document.querySelector('[data-testid="clocks-row"]')!.textContent;
    expect(progress()).toContain('1 av 1');
    expect(row()).toContain('serienr 7');
    expect(row()).toContain('i dag');
    document.querySelector<HTMLElement>('[data-testid="clocks-round"]')!.click();
    await settle();
    expect(progress()).toContain('0 av 1');
    expect(progress()).toContain('Omgången startade i dag');
    expect(row()).toContain('tidigare, i dag');
  });

  it("ages readings by the edge's clock, measured again with each answer", async () => {
    const at = Date.now() - 60_000; // a minute ago here, three days ago on the edge
    const set = {
      event_type: 'station_clock_set',
      station_code: 31,
      serial_number: 7,
      mode: 0x32,
      offset_before_ms: 4_000,
      offset_ms: 10,
      uncertainty_ms: 40,
      outcome: 'set',
      clock_offset_min: 60,
      at_ms: at,
    };
    const list = {
      entries: [set],
      clock_offset_min: 60,
      course_controls: [31],
      now_ms: Date.now() + 3 * 86_400_000,
    };
    // Another unit read later: its time says the edge's clock was set right.
    const other = { ...set, event_type: 'station_clock_checked', serial_number: 8 };
    global.fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = init?.method === 'POST' ? { ...other, at_ms: Date.now() } : list;
      return new Response(JSON.stringify({ reader_mode_unknown: false, ...body }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(StationClockView, { target: document.body, props: { competitionId: 'c1' } });
    const settle = async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        await tick();
      }
      flushSync();
    };
    await settle();
    const first = () => document.querySelector('[data-testid="clocks-row"]')!.textContent;
    expect(first()).toContain('dags att ställa');
    document.querySelector<HTMLElement>('[data-testid="clocks-check"]')!.click();
    await settle();
    expect(first()).toContain('stämmer');
  });
});
