// Authored for lool. Not ported from upstream.
//
// The race starts and resets without a click on this page (the automatic
// start, ADR-0019, or another browser): the sidebar reads again, and the banner on Tävlingsinfo follows without a reload.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { CompetitionDTO } from '@lool-ing/shared-types';

import RacePhaseControl from './RacePhaseControl.svelte';
import GuessSettingsPanel from '#lib/components/GuessSettingsPanel.svelte';
import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';

describe('a start or reset that happens elsewhere', () => {
  const mounted: ReturnType<typeof mount>[] = [];
  afterEach(() => {
    for (const c of mounted.splice(0)) void unmount(c);
    document.body.innerHTML = '';
    vi.useRealTimers();
  });
  const $ = (id: string) => document.querySelector(`[data-testid="${id}"]`);

  it('takes the passed-start banner away at the start, and follows a reset', async () => {
    vi.useFakeTimers();
    let server = {
      id: 'c1',
      name: 'Prov',
      date: '2026-12-12',
      clock_offset_min: 60,
      race_started_at_ms: null,
      result_form: 'guess_time',
      planned_start_ms: Date.now() - 1000,
    } as unknown as CompetitionDTO;
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.endsWith('/sessions/active-competition')
        ? { competition_id: 'c1' }
        : url.endsWith('/api/competitions')
          ? { competitions: [server] }
          : { undo: null };
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    await activeCompetition.refreshReader();
    mounted.push(mount(RacePhaseControl, { target: document.body }));
    mounted.push(
      mount(GuessSettingsPanel, {
        target: document.body,
        props: { competitionId: 'c1', competition: server, classes: [], onChanged: () => {} },
      })
    );
    flushSync();
    expect($('guess-not-started')).not.toBeNull();

    const hear = async () => {
      await vi.advanceTimersByTimeAsync(3500);
      flushSync();
      await tick();
    };
    server = { ...server, race_started_at_ms: server.planned_start_ms! };
    await hear();
    expect($('guess-not-started')).toBeNull();
    expect($('reset-race-btn')).not.toBeNull();

    server = { ...server, race_started_at_ms: null, planned_start_ms: Date.now() + 3_600_000 };
    await hear();
    expect($('start-race-btn')).not.toBeNull();
    // The planned time moved elsewhere: no "not started" for the old one.
    expect($('guess-not-started')).toBeNull();
    expect($('guess-start-planned')!.textContent).not.toBe('');
  });

  it('follows a start elsewhere also when each list takes 4 s and the layout asks too', async () => {
    vi.useFakeTimers();
    const row = (id: string, race_started_at_ms: number | null) =>
      ({ id, name: id, date: '2026-12-12', clock_offset_min: 60, race_started_at_ms }) as unknown;
    let competitions = [row('c1', null)];
    let reader = 'c1';
    let slow = false;
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/sessions/active-competition'))
        return new Response(JSON.stringify({ competition_id: reader }));
      if (!url.endsWith('/api/competitions')) return new Response('{"undo":null}');
      const body = JSON.stringify({ competitions });
      if (slow) await new Promise((r) => setTimeout(r, 4000));
      return new Response(body);
    }) as unknown as typeof fetch;
    await activeCompetition.view('c1');
    await activeCompetition.refreshList();
    // Started elsewhere, and the readers moved to one this tab has not listed:
    // both periodic checks want the list, each asking while the other waits.
    competitions = [row('c1', Date.now()), row('c2', null)];
    reader = 'c2';
    await activeCompetition.refreshReader();
    slow = true;
    void activeCompetition.refreshReader();
    const poll = setInterval(() => void activeCompetition.refreshReader(), 3500);
    await vi.advanceTimersByTimeAsync(500);
    mounted.push(mount(RacePhaseControl, { target: document.body }));
    flushSync();
    expect($('start-race-btn')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(120_000);
    clearInterval(poll);
    flushSync();
    expect($('reset-race-btn')).not.toBeNull();
    expect(activeCompetition.reader?.id).toBe('c2');
  });
});
