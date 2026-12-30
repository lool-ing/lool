// Authored for lool. Not ported from upstream.
//
// A guess competition starts on its own at the planned start (ADR-0019).
// A race was started by hand by mistake: the sidebar says when it starts
// by itself, and the manual Starta is the secondary choice.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { CompetitionDTO } from '@lool-ing/shared-types';

import RacePhaseControl from './RacePhaseControl.svelte';
import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';

// Saturday 2026-12-12 10:15 on a UTC+1 competition clock.
const PLANNED = Date.UTC(2026, 11, 12, 9, 15);
const comp = (over: Partial<CompetitionDTO>) =>
  ({
    id: 'c1',
    name: 'Prov',
    date: '2026-12-12',
    clock_offset_min: 60,
    race_started_at_ms: null,
    result_form: 'guess_time',
    planned_start_ms: PLANNED,
    ...over,
  }) as unknown as CompetitionDTO;

describe('RacePhaseControl in a guess competition', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
  });
  const open = async (c: CompetitionDTO) => {
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.endsWith('/sessions/active-competition')
        ? { competition_id: 'c1' }
        : url.endsWith('/api/competitions')
          ? { competitions: [c] }
          : { undo: null };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    await activeCompetition.refreshReader();
    activeCompetition.update(c);
    component = mount(RacePhaseControl, { target: document.body });
    await tick();
    flushSync();
  };
  const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = async (id: string) => {
    $(id)!.click();
    await tick();
    flushSync();
  };
  const startPosts = () =>
    vi.mocked(global.fetch).mock.calls.filter(([url]) => String(url).endsWith('/start-race'));

  it('says when the race starts by itself, and Starta is secondary', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PLANNED - 3_600_000);
    await open(comp({}));
    expect($('race-auto-start')!.textContent).toContain('Startar automatiskt lör 10:15');
    expect($('start-race-btn')!.classList.contains('secondary')).toBe(true);
  });

  it('a standard competition keeps Starta as the main action', async () => {
    await open(comp({ result_form: 'standard' }));
    expect($('race-auto-start')).toBeNull();
    expect($('start-race-btn')!.classList.contains('secondary')).toBe(false);
  });

  it('before the planned start, Starta says every runner gets the start now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PLANNED - 3_600_000);
    await open(comp({}));
    await click('start-race-btn');
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      'Starten är planerad till 10:15. Starta nu i stället? Alla löpare får starttiden nu.'
    );
    await click('start-race-cancel');
    expect(startPosts()).toHaveLength(0);
    await click('start-race-btn');
    await click('start-race-confirm');
    expect(startPosts()).toHaveLength(1);
    expect(JSON.parse(String(startPosts()[0]![1]!.body))).toEqual({ replaces_start_ms: PLANNED });
  });

  it('a standard competition with a planned start keeps the usual question', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PLANNED - 3_600_000);
    await open(comp({ result_form: 'standard' }));
    await click('start-race-btn');
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Klockan startar');
  });

  it('after the planned time without a start, Starta asks and names the start it replaces', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PLANNED + 7 * 60_000);
    await open(comp({}));
    await click('start-race-btn');
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      'Den planerade starten 10:15 har passerat. Starta nu? Alla löpare får starttiden nu (10:22).'
    );
    await click('start-race-confirm');
    expect(JSON.parse(String(startPosts()[0]![1]!.body))).toEqual({ replaces_start_ms: PLANNED });
  });
});
