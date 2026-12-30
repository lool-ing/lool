// Authored for lool. Not ported from upstream.
//
// The pill chooses what is on screen: it goes there and never moves the
// readers (issue #37). "Byt hit" in the notice does that.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const { goto } = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => ({ goto }));

import ActiveCompetitionPill from './ActiveCompetitionPill.svelte';
import { activeCompetition } from '../stores/activeCompetition.svelte.ts';

describe('ActiveCompetitionPill', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };

  it('choosing a competition only goes to it', async () => {
    const posts: string[] = [];
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push(String(input));
      const body = String(input).includes('active-competition')
        ? { competition_id: 'c0' }
        : {
            competitions: [
              { id: 'c1', name: 'Exempeltävlingen', date: '2026-10-10', created_at_ms: 1 },
            ],
          };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    await activeCompetition.refreshReader();
    component = mount(ActiveCompetitionPill, { target: document.body, props: {} });
    document.querySelector<HTMLElement>('[data-testid="active-comp-pill"]')!.click();
    await settle();
    document.querySelector<HTMLElement>('[role="option"]')!.click();
    await settle();
    expect(posts).toEqual([]);
    expect(goto).toHaveBeenCalledWith('/competition/c1/readout');
    expect(document.querySelector('[data-testid="active-comp-panel"]')).toBeNull();
  });

  it('its name holds the shown competition and who has the readers (WCAG 2.5.3)', async () => {
    let reader: string | null = 'c2';
    const competitions = ['c1', 'c2'].map((id) => ({
      id,
      name: `Etapp ${id}`,
      date: '2026-10-10',
      created_at_ms: 1,
    }));
    global.fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('active-competition')
        ? new Response(JSON.stringify({ competition_id: reader }))
        : new Response(JSON.stringify({ competitions }))
    ) as unknown as typeof fetch;
    await activeCompetition.view('c1');
    await activeCompetition.refreshList();
    component = mount(ActiveCompetitionPill, { target: document.body, props: {} });
    await settle();
    const pill = document.querySelector<HTMLElement>('[data-testid="active-comp-pill"]')!;
    // No label of its own: the content is the name.
    expect(pill.getAttribute('aria-label')).toBeNull();
    expect(pill.textContent).toContain('Etapp c1');
    expect(pill.textContent).toContain('Läsarna: Etapp c2');
    // One the list does not have yet is not "no competition".
    reader = 'c3';
    await activeCompetition.refreshReader();
    await settle();
    expect(pill.textContent).not.toContain('ingen tävling');
  });

  it('says Aktiv only when the readers are known to be here', async () => {
    vi.resetModules();
    let down = true;
    global.fetch = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('active-competition')
        ? down
          ? new Response('{"error":"down"}', { status: 503 })
          : new Response('{"competition_id":"c1"}')
        : new Response(
            '{"competitions":[{"id":"c1","name":"Etapp c1","date":"2026-10-10","created_at_ms":1}]}'
          )
    ) as unknown as typeof fetch;
    // A page load of its own: nothing is known of the readers yet.
    const svelte = await import('svelte');
    const store = (await import('../stores/activeCompetition.svelte.ts')).activeCompetition;
    const { default: Pill } = await import('./ActiveCompetitionPill.svelte');
    const fresh = svelte.mount(Pill, { target: document.body, props: {} });
    const pill = document.querySelector<HTMLElement>('[data-testid="active-comp-pill"]')!;
    const texts: string[] = [];
    for (down of [true, true, false, true, true]) {
      if (texts.length === 0) await store.view('c1');
      else await store.refreshReader();
      svelte.flushSync();
      texts.push(pill.textContent!.replace(/\s+/g, ' ').trim());
    }
    void svelte.unmount(fresh);
    expect(texts).toEqual([
      'Visas Etapp c1 2026-10-10',
      'Visas Etapp c1 2026-10-10 Läsarna: okänt',
      'Aktiv Etapp c1 2026-10-10',
      'Aktiv Etapp c1 2026-10-10',
      'Visas Etapp c1 2026-10-10 Läsarna: okänt',
    ]);
  });
});
