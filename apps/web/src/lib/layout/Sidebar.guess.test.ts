// Authored for lool. Not ported from upstream.
//
// ADR-0019: a guess competition has a menu group with the race's own name
// and every screen of the form, and only a guess competition has it.

import { describe, it, expect, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { CompetitionDTO } from '@lool-ing/shared-types';

import Sidebar from './Sidebar.svelte';
import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';

const comp = (result_form: string) =>
  ({
    id: 'c1',
    name: 'Byns OK:s Skinkloppet 2026',
    date: '2026-12-12',
    result_form,
  }) as unknown as CompetitionDTO;

describe('Sidebar in a guess competition', () => {
  it('shows the race by name with its screens only when the competition guesses', async () => {
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.endsWith('/sessions/active-competition')
        ? { competition_id: 'c1' }
        : url.endsWith('/api/competitions')
          ? { competitions: [comp('standard')] }
          : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    await activeCompetition.refreshReader();
    const went: string[] = [];
    const component = mount(Sidebar, {
      target: document.body,
      props: { activeCompId: 'c1', onNavigate: (r: string) => went.push(r) },
    });
    await tick();
    flushSync();
    const group = () => document.querySelector('[data-testid="nav-group-guess"]');
    expect(group()).toBeNull();
    activeCompetition.update(comp('guess_time'));
    flushSync();
    expect(group()!.querySelector('.nav-heading')!.textContent).toBe('Skinkloppet');
    const items = [...group()!.querySelectorAll('button')];
    expect(items.map((b) => b.querySelector('.nav-label')!.textContent!.trim())).toEqual([
      'Gissa tid',
      'Storbild',
      'Översikt',
      'Fika',
      'Prisutdelning',
    ]);
    for (const b of items) b.click();
    expect(went).toEqual(['gissa', 'storskarm', 'oversikt', 'fika', 'prisutdelning']);
    void unmount(component);
    document.body.innerHTML = '';
  });
});
