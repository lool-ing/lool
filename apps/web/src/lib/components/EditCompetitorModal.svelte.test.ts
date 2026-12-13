// Authored for lool. Not ported from upstream.
//
// EditCompetitorModal: a new competitor object for the same runner (every
// card read on /readout hands one in) keeps a half-typed edit; a failed save
// says something plain and logs the raw error; a card change that takes a
// result away is shown first and confirmed with its own button.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { CompetitorDTO } from '@lool-ing/shared-types';

import EditCompetitorModal from './EditCompetitorModal.svelte';

const runner = (over: Partial<CompetitorDTO> = {}): CompetitorDTO =>
  ({
    id: 'r1',
    competition_id: 'c1',
    name: 'Anna Test',
    club: 'OK Test',
    class_id: 'h21',
    card_number: 1234,
    paid_amount: 0,
    ...over,
  }) as CompetitorDTO;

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

const props = $state({ competitor: runner() });

describe('EditCompetitorModal', () => {
  let component: ReturnType<typeof mount> | null = null;
  let patchFails: 'network' | 'server' | 'has_result' | 'none';
  let patches: Array<Record<string, unknown>>;
  /** When set, a PATCH waits until the test releases it. */
  let hold: { release: () => void } | null;
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const LOSE = { card_number: 1234, card_seq: 0, status: 'OK', reads: 1, last_read_seq: 9 };

  beforeEach(() => {
    patchFails = 'server';
    patches = [];
    hold = null;
    onSaved.mockReset();
    onClose.mockReset();
    global.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patches.push(body);
        if (hold) await new Promise<void>((r) => (hold!.release = r));
        if (patchFails === 'has_result') {
          const json = (b: unknown, status: number) =>
            new Response(JSON.stringify(b), {
              status,
              headers: { 'content-type': 'application/json' },
            });
          return body['lose_result'] === undefined
            ? json(
                { error: 'has_result', competitor_id: 'r1', name: 'Anna Test', lose_result: LOSE },
                409
              )
            : json(
                { ok: true, competitor: runner({ card_number: body['card_number'] as number }) },
                200
              );
        }
        if (patchFails === 'network') throw new TypeError('Failed to fetch');
        if (patchFails === 'none')
          return new Response(
            JSON.stringify({ ok: true, competitor: runner({ name: body['name'] as string }) }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        return new Response(JSON.stringify({ error: 'boom' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    props.competitor = runner();
    component = mount(EditCompetitorModal, {
      target: document.body,
      props: {
        open: true,
        get competitor() {
          return props.competitor;
        },
        competitionId: 'c1',
        classes: [{ id: 'h21', name: 'H21' }] as never,
        onClose,
        onSaved,
      },
    });
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const typeName = async (value: string) => {
    const el = q<HTMLInputElement>('edit-name')!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const clickOutside = async () => {
    document.querySelector<HTMLElement>('.modal-scrim')!.click();
    await settle();
  };
  const escape = async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
  };

  it('ADR-0011 rule 3: a click outside or Escape keeps an unsaved edit and asks', async () => {
    await settle();
    await typeName('Anna Ändrad');
    await clickOutside();
    expect(onClose).not.toHaveBeenCalled();
    expect(q('modal-unsaved')!.textContent).toContain('Du har ändringar som inte är sparade');
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(q<HTMLInputElement>('edit-name')!.value).toBe('Anna Ändrad');
    q<HTMLButtonElement>('modal-unsaved-discard')!.click();
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Spara on the unsaved row saves the edit and closes', async () => {
    patchFails = 'none';
    await settle();
    await typeName('Anna Ändrad');
    await escape();
    q<HTMLButtonElement>('modal-unsaved-save')!.click();
    await settle();
    expect(patches).toEqual([{ name: 'Anna Ändrad' }]);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'Anna Ändrad' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('the unsaved row cannot save or discard while a save is under way', async () => {
    hold = { release: () => {} };
    patchFails = 'none';
    await settle();
    await typeName('Anna Ändrad');
    await escape();
    q<HTMLButtonElement>('modal-unsaved-save')!.click();
    await settle();
    expect(q<HTMLButtonElement>('modal-unsaved-save')!.disabled).toBe(true);
    expect(q<HTMLButtonElement>('modal-unsaved-discard')!.disabled).toBe(true);
    hold.release();
    await settle();
    expect(patches).toHaveLength(1);
  });

  it('without an edit, a click outside and Escape close as before', async () => {
    await settle();
    await typeName('Anna Ändrad');
    await typeName('Anna Test');
    await clickOutside();
    expect(onClose).toHaveBeenCalledTimes(1);
    await escape();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(q('modal-unsaved')).toBeNull();
  });

  it('a new object for the same runner keeps a half-typed edit and the withdraw confirm', async () => {
    await settle();
    await typeName('Anna Halvskriven');
    q<HTMLButtonElement>('edit-withdraw-btn')!.click();
    await settle();
    expect(q('edit-withdraw-confirm')).not.toBeNull();
    props.competitor = runner({ card_number: 5555 });
    await settle();
    expect(q<HTMLInputElement>('edit-name')!.value).toBe('Anna Halvskriven');
    expect(q('edit-withdraw-confirm')).not.toBeNull();
  });

  it('another runner does re-seed the form', async () => {
    await settle();
    await typeName('Anna Halvskriven');
    props.competitor = runner({ id: 'r2', name: 'Bo Test' });
    await settle();
    expect(q<HTMLInputElement>('edit-name')!.value).toBe('Bo Test');
  });

  it('the card field says what to type', async () => {
    await settle();
    expect(describedBy(q('edit-card'))).toBe('Numret som står på brickan, bara siffror.');
  });

  it('a failed save says something went wrong and logs the raw error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await settle();
    await typeName('Anna Ny');
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(q('edit-error')!.textContent).toBe('Något gick fel');
    expect(log).toHaveBeenCalled();
  });

  const typeCard = async (value: string) => {
    const el = q<HTMLInputElement>('edit-card')!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };

  it('a new card for a runner with a result: warned first, and only the warning confirms', async () => {
    patchFails = 'has_result';
    await settle();
    await typeCard('5678');
    expect(q('edit-lose-result')).toBeNull();
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(q('edit-lose-result')!.textContent).toContain(
      'Anna Test har redan ett resultat. Byter du bricknummer gäller resultatet inte längre för Anna Test.'
    );
    expect(onSaved).not.toHaveBeenCalled();

    // "Spara" again (a double click) asks again; it does not confirm.
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(patches).toEqual([{ card_number: 5678 }, { card_number: 5678 }]);
    expect(onSaved).not.toHaveBeenCalled();

    // The warning's own button sends what the warning named, once: a
    // second click while the request is on its way sends nothing.
    hold = { release: () => {} };
    q<HTMLButtonElement>('edit-lose-confirm')!.click();
    q<HTMLButtonElement>('edit-lose-confirm')!.click();
    await settle();
    expect(patches.slice(2)).toEqual([{ card_number: 5678, lose_result: LOSE }]);
    hold.release();
    await settle();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('the warning is for one runner and one card number: gone when either changes', async () => {
    patchFails = 'has_result';
    await settle();
    await typeCard('5678');
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(q('edit-lose-result')).not.toBeNull();

    await typeCard('5679');
    expect(q('edit-lose-result')).toBeNull();
    // Typed back: asked again, not confirmed from memory.
    await typeCard('5678');
    expect(q('edit-lose-result')).toBeNull();
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(q('edit-lose-result')).not.toBeNull();

    props.competitor = runner({ id: 'r2', name: 'Bo Annan', card_number: 4321 });
    await settle();
    expect(q('edit-lose-result')).toBeNull();
  });

  it('protected identity: the checkbox sends protected and shows the saved state', async () => {
    await settle();
    const box = q<HTMLInputElement>('edit-protected')!;
    expect(box.checked).toBe(false);
    box.click();
    await settle();
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(patches).toEqual([{ protected: true }]);
    props.competitor = runner({ id: 'r3', protected: true });
    await settle();
    expect(q<HTMLInputElement>('edit-protected')!.checked).toBe(true);
  });

  it('a network failure says so in plain words', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    patchFails = 'network';
    await settle();
    await typeName('Anna Ny');
    q<HTMLButtonElement>('edit-save-btn')!.click();
    await settle();
    expect(q('edit-error')!.textContent).toBe('Nätverksfel — försök igen');
  });
});

describe('EditCompetitorModal — a runner who guesses', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });
  let guessFetches = 0;
  const who = $state({ competitor: runner() });
  const show = async (
    guesses: Array<{ competitor_id: string; guess_ms: number | null; fika?: true }> | 'fail'
  ) => {
    guessFetches = 0;
    who.competitor = runner();
    global.fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/guesses')) guessFetches++;
      return String(url).endsWith('/guesses') && guesses !== 'fail'
        ? new Response(JSON.stringify({ runners: guesses }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const c = mount(EditCompetitorModal, {
      target: document.body,
      props: {
        open: true,
        get competitor() {
          return who.competitor;
        },
        competitionId: 'c1',
        classes: [{ id: 'h21', name: 'H21' }] as never,
        onClose: () => {},
        onSaved: () => {},
      },
    });
    await settle();
    return c;
  };

  it('shows the guess with a link to change it at the desk', async () => {
    const c = await show([{ competitor_id: 'r1', guess_ms: 32 * 60_000 }]);
    const row = document.querySelector('[data-testid="edit-guess"]')!;
    expect(row.textContent).toContain('32:00');
    expect(row.querySelector('a')!.getAttribute('href')).toBe('/competition/c1/gissa?runner=r1');
    void unmount(c);
  });

  it('says there is no guess yet, and shows nothing for a runner who does not guess', async () => {
    let c = await show([{ competitor_id: 'r1', guess_ms: null }]);
    expect(document.querySelector('[data-testid="edit-guess"]')!.textContent).toContain(
      'Ingen gissning'
    );
    void unmount(c);
    document.body.innerHTML = '';
    c = await show([{ competitor_id: 'r9', guess_ms: null }]);
    expect(document.querySelector('[data-testid="edit-guess"]')).toBeNull();
    void unmount(c);
  });

  it('shows no time guess for a fika guest', async () => {
    await show([{ competitor_id: 'r1', guess_ms: null, fika: true }]);
    expect(document.querySelector('[data-testid="edit-guess"]')).toBeNull();
  });

  it('a new object for the same runner fetches no guess again', async () => {
    const c = await show([{ competitor_id: 'r1', guess_ms: 32 * 60_000 }]);
    who.competitor = runner();
    await settle();
    expect(guessFetches).toBe(1);
    expect(document.querySelector('[data-testid="edit-guess"]')!.textContent).toContain('32:00');
    void unmount(c);
  });

  it('a failed lookup says so instead of hiding the guess', async () => {
    const c = await show('fail');
    expect(document.querySelector('[data-testid="edit-guess"]')!.textContent).toMatch(
      /gick inte att hämta/
    );
    void unmount(c);
  });

  it('an edit not saved yet keeps the runner here: no link until it is saved', async () => {
    const c = await show([{ competitor_id: 'r1', guess_ms: 32 * 60_000 }]);
    const input = document.querySelector<HTMLInputElement>('[data-testid="edit-name"]')!;
    input.value = 'Anna Ändrad';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    const row = document.querySelector('[data-testid="edit-guess"]')!;
    expect(row.textContent).toContain('32:00');
    expect(row.querySelector('a')).toBeNull();
    expect(row.textContent).toMatch(/Spara först/);
    void unmount(c);
  });
});
