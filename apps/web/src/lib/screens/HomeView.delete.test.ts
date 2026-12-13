// Authored for lool. Not ported from upstream.
//
// Deleting a competition from the list cannot be taken back, so a dialog
// asks first (ADR-0011 rule 2).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import HomeView from './HomeView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const comp = (id: string, name: string, deletable: boolean) => ({
  id,
  name,
  date: '2026-12-12',
  receipt_template: 'classic',
  auto_print: false,
  created_at_ms: 1,
  race_started_at_ms: null,
  timing_format: 'seconds',
  clock_offset_min: 60,
  deletable,
});

describe('HomeView: delete a competition', () => {
  let component: ReturnType<typeof mount> | null = null;
  let deletes: string[];
  let answer: () => Response;

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name
    );
  const click = async (name: string) => {
    button(name)!.click();
    await settle();
  };

  beforeEach(async () => {
    deletes = [];
    answer = () => new Response(null, { status: 204 });
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        deletes.push(String(input));
        return answer();
      }
      return new Response(
        JSON.stringify({
          competitions: [comp('a', 'Fel tävling', true), comp('b', 'Körd tävling', false)],
        })
      );
    }) as unknown as typeof fetch;
    component = mount(HomeView, { target: document.body });
    await settle();
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('offers delete only for a competition that can be deleted', () => {
    expect(button('Ta bort Fel tävling')).toBeDefined();
    expect(button('Ta bort Körd tävling')).toBeUndefined();
  });

  const dialog = () => document.querySelector('[role="dialog"]');

  it('asks first: which competition, that it cannot be undone, and sends nothing', async () => {
    await click('Ta bort Fel tävling');
    expect(dialog()!.textContent).toContain('Fel tävling');
    expect(dialog()!.textContent).toContain('2026-12-12');
    expect(dialog()!.textContent).toContain('Det går inte att ångra.');
    expect(button('Ta bort tävlingen')).toBeDefined();
    expect(document.activeElement).toBe(button('Avbryt'));
    expect(deletes).toEqual([]);
  });

  it('Avbryt and Escape close the dialog and keep the competition', async () => {
    await click('Ta bort Fel tävling');
    await click('Avbryt');
    expect(dialog()).toBeNull();
    await click('Ta bort Fel tävling');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(dialog()).toBeNull();
    expect(deletes).toEqual([]);
    expect(button('Ta bort Fel tävling')).toBeDefined();
  });

  it('confirming deletes at once and it leaves the list', async () => {
    await click('Ta bort Fel tävling');
    await click('Ta bort tävlingen');
    await settle();
    expect(deletes).toEqual(['/api/competitions/a']);
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain('Fel tävling');
  });

  it('a refusal says why in the dialog and the competition stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = () =>
      new Response(JSON.stringify({ error: 'competition_has_events' }), { status: 409 });
    await click('Ta bort Fel tävling');
    await click('Ta bort tävlingen');
    await settle();
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain(
      'har fått avläsningar eller andra händelser'
    );
    // It can never succeed: no second try, and no delete button after.
    expect(button('Ta bort tävlingen')!.disabled).toBe(true);
    await click('Avbryt');
    expect(button('Ta bort Fel tävling')).toBeUndefined();
    expect(document.body.textContent).toContain('Fel tävling');
  });

  it('the screen behind is inert while it asks, and focus goes back', async () => {
    const trigger = button('Ta bort Fel tävling')!;
    const screen = document.querySelector('section')!;
    await click('Ta bort Fel tävling');
    expect(screen.hasAttribute('inert') || screen.inert).toBe(true);
    await click('Avbryt');
    expect(screen.hasAttribute('inert') || screen.inert).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });
});
