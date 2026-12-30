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
});
