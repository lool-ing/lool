// Authored for lool. Not ported from upstream.
//
// The results screen of a "Gissa din tid" competition (ADR-0019) does not
// rank by running time: it says how the competition is ranked and links
// to the standings by deviation.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

vi.mock('#lib/ws/client.ts', () => ({
  WsClient: class {
    preSubscribe() {}
    connect() {}
    close() {}
  },
}));

import ResultsView from './ResultsView.svelte';

function edge(resultForm: string) {
  global.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const body = url.endsWith('/results')
      ? {
          competition_id: 'c1',
          classes: [
            {
              class_id: 'k',
              class_name: 'Kort',
              rows: [
                {
                  competitor_id: 'a',
                  name: 'Anna Prov',
                  club: null,
                  status: 'OK',
                  elapsed_time_ms: 1_800_000,
                  place: 1,
                  behind_leader_ms: 0,
                  soft_status: 'OK',
                },
              ],
            },
          ],
        }
      : url.endsWith('/competitions/c1')
        ? {
            competition: { id: 'c1', name: 'Prov', date: '2026-12-12', result_form: resultForm },
            classes: [{ id: 'k', name: 'Kort' }],
            courses: [],
          }
        : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

describe('ResultsView in the guess-your-time form', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });
  const open = async () => {
    component = mount(ResultsView, { target: document.body, props: { competitionId: 'c1' } });
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it('links to the standings by deviation instead of ranking by time', async () => {
    edge('guess_time');
    await open();
    const note = $('results-guess-note')!;
    expect(note.textContent).toContain('gissad tid');
    expect([...note.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/competition/c1/storskarm',
      '/competition/c1/storskarm/oversikt',
    ]);
    expect(document.querySelectorAll('[data-testid="results-row"]')).toHaveLength(0);
    // No class tabs or finish count that would rank by time or count fika guests.
    expect($('class-tabs')).toBeNull();
    expect(document.body.textContent).not.toContain('i mål');
  });

  it('a standard competition is ranked by time as before', async () => {
    edge('standard');
    await open();
    expect($('results-guess-note')).toBeNull();
    expect(document.querySelectorAll('[data-testid="results-row"]')).toHaveLength(1);
  });
});
