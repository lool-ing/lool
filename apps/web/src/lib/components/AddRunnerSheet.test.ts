// Authored for lool. Not ported from upstream.
//
// AddRunnerSheet: an unmapped failure says something plain and logs the raw
// error; a network failure (no response) says so.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import AddRunnerSheet from './AddRunnerSheet.svelte';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};
const q = <T extends Element>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);

/** Text of the elements an input's aria-describedby points at. */
const describedBy = (el: Element | null): string =>
  (el?.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
    .join(' ')
    .trim();

describe('AddRunnerSheet', () => {
  let component: ReturnType<typeof mount> | null = null;
  let network: boolean;
  const onClose = vi.fn();
  let body: Record<string, unknown>;

  beforeEach(async () => {
    network = false;
    onClose.mockReset();
    global.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (network) throw new TypeError('Failed to fetch');
        return new Response(JSON.stringify({ error: 'boom' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      void url;
      const eva = {
        person_id: 11,
        family_name: 'Ek',
        given_name: 'Eva',
        club_name: null,
        si_card: null,
        birth_year: null,
      };
      return new Response(JSON.stringify({ hit: false, suggestions: [eva] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(AddRunnerSheet, {
      target: document.body,
      props: {
        open: true,
        competitionId: 'c1',
        classes: [{ id: 'h21', name: 'H21' }] as never,
        onClose,
        onSaved: () => {},
      },
    });
    await settle();
    const name = q<HTMLInputElement>('add-runner-name')!;
    name.value = 'Anna Test';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const cls = q<HTMLSelectElement>('add-runner-class')!;
    cls.value = 'h21';
    cls.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const pickEva = async (): Promise<void> => {
    const search = q<HTMLInputElement>('add-runner-search')!;
    search.value = 'Ek';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(q('smart-search-opt')).not.toBeNull());
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
  };
  const save = async (): Promise<Record<string, unknown>> => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    body = {};
    q<HTMLButtonElement>('add-runner-save')!.click();
    await settle();
    expect(body).toHaveProperty('name');
    return body;
  };

  it('a runner picked in the search saves the Eventor person', async () => {
    await pickEva();
    expect((await save()).eventor_person_id).toBe(11);
  });

  it('a name written over with another person drops the Eventor person', async () => {
    await pickEva();
    const name = q<HTMLInputElement>('add-runner-name')!;
    name.value = 'Anna Ek';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });

  it('a name typed again after another one is not the register runner', async () => {
    await pickEva();
    const name = q<HTMLInputElement>('add-runner-name')!;
    for (const v of ['', 'Eva Ek']) {
      name.value = v;
      name.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    }
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });

  it('a failed save says something went wrong and logs the raw error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    q<HTMLButtonElement>('add-runner-save')!.click();
    await settle();
    expect(q('add-runner-error')!.textContent).toBe('Något gick fel');
    expect(log).toHaveBeenCalled();
  });

  it('a network failure says so in plain words', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    network = true;
    // createCompetitor retries a dropped request once after 1.5 s.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    q<HTMLButtonElement>('add-runner-save')!.click();
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    vi.useRealTimers();
    expect(q('add-runner-error')!.textContent).toBe('Nätverksfel — försök igen');
  });

  it('ADR-0011 rule 3: a click outside or Escape keeps the typed runner and asks', async () => {
    document.querySelector<HTMLElement>('.modal-scrim')!.click();
    await settle();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(q('modal-unsaved')!.textContent).toContain('Du har ändringar som inte är sparade');
    expect(q<HTMLInputElement>('add-runner-name')!.value).toBe('Anna Test');
  });

  it('Spara on the unsaved row sends one registration, however often it is pressed', async () => {
    let release = (): void => {};
    let posts = 0;
    global.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts++;
        await new Promise<void>((r) => (release = r));
      }
      return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    q<HTMLButtonElement>('modal-unsaved-save')!.click();
    await settle();
    q<HTMLButtonElement>('modal-unsaved-save')!.click();
    await settle();
    release();
    await settle();
    expect(posts).toBe(1);
  });

  it('a runner picked from Eventor is named "Given Family", as the entry list does', async () => {
    global.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            hit: false,
            suggestions: [
              {
                person_id: 3,
                family_name: 'Ek',
                given_name: 'Eva',
                club_name: 'Skogsby OK',
                si_card: null,
                birth_year: null,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    ) as unknown as typeof fetch;
    const search = q<HTMLInputElement>('add-runner-search')!;
    search.value = 'Ek';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    await settle();
    q<HTMLElement>('smart-search-opt')!.click();
    await settle();
    expect(q<HTMLInputElement>('add-runner-name')!.value).toBe('Eva Ek');
  });

  it('the card field says what to type', () => {
    expect(describedBy(q('add-runner-card'))).toBe('Numret som står på brickan, bara siffror.');
  });
});
