// Authored for lool. Not ported from upstream.
//
// Direct entry at the desk: a runner picked from Eventor is named "Given
// Family", as the entry list import names them, and a runner who is
// already entered is said so before the save, with the new card offered
// for that entry instead of a second competitor (ADR-0011 rule 1).

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import WalkupModal from './WalkupModal.svelte';
import type { ClassDTO, CompetitorDTO } from '@lool-ing/shared-types';

const COMP = '00000000-0000-4000-8000-00000000c001';
const H21 = '00000000-0000-4000-8000-0000000000a1';
const KORT = '00000000-0000-4000-8000-0000000000a2';

const cls = (id: string, name: string): ClassDTO => ({
  id,
  competition_id: COMP,
  name,
  short_name: null,
  no_timing: false,
  start_method: 'auto',
});

const entered = (over: Partial<CompetitorDTO>): CompetitorDTO =>
  ({
    id: 'e1',
    competition_id: COMP,
    name: 'Eva Ek',
    club: 'Skogsby OK',
    class_id: KORT,
    card_number: 8100001,
    consent_at_ms: null,
    consent_status: 'explicit',
    scrubbed_at_ms: null,
    start_time_ms: null,
    eventor_person_id: null,
    ...over,
  }) as CompetitorDTO;

const EVA = {
  person_id: 11,
  family_name: 'Ek',
  given_name: 'Eva',
  club_id: 5,
  club_name: 'Skogsby OK',
  birth_year: null,
};
const ANNA = { ...EVA, person_id: 12, given_name: 'Anna' };

let competitors: CompetitorDTO[];
/** What the card lookup answers. */
let cardHit: unknown;
/** What the Eventor name search answers. */
let suggestions: unknown[];
let posts: Array<Record<string, unknown>>;
/** A competitor list that answers only when the test says so. */
let holdList: { release: () => void } | null;

function installFetch(): void {
  posts = [];
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (url.includes('/entries'))
      return json({ card_number: 1, clock_offset_min: 60, runners: [] });
    if (url.endsWith('/competitors') && (init?.method ?? 'GET') === 'GET') {
      if (holdList) await new Promise<void>((r) => (holdList!.release = r));
      return json({ competitors });
    }
    if (url === '/api/competitors' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      return json(
        {
          ...entered({}),
          card_number: body.card_number,
          card_event: { node_id: 'n', local_seq: 3, previous_card_number: 8100001 },
        },
        201
      );
    }
    if (url.endsWith('/fees')) return json({ date: '2026-12-12', card_fee: 0, classes: [] });
    return json(url.includes('si') && cardHit ? cardHit : { suggestions, hit: false });
  }) as unknown as typeof fetch;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};
const q = <T extends HTMLElement = HTMLElement>(testid: string): T | null =>
  document.querySelector<T>(`[data-testid="${testid}"]`);

describe('WalkupModal — names and runners already entered', () => {
  let component: ReturnType<typeof mount> | null = null;
  let onClose: Mock<(saved: boolean) => void>;
  let onRebound: Mock<(r: unknown) => void>;

  const hint = $state<{ value: unknown }>({ value: null });
  const open = async (eventorHint: unknown): Promise<void> => {
    onClose = vi.fn<(saved: boolean) => void>();
    onRebound = vi.fn<(r: unknown) => void>();
    hint.value = eventorHint;
    component = mount(WalkupModal, {
      target: document.body,
      props: {
        cardNumber: 8100002,
        competitionId: COMP,
        classes: [cls(H21, 'H21'), cls(KORT, 'Kort 3,3 km')],
        onClose,
        onRebound,
        get eventorHint() {
          return hint.value as never;
        },
      },
    });
    await settle();
  };
  const hit = (p: typeof EVA) => ({ hit: true, ...p, alternatives: 0, allCandidates: [] });

  beforeEach(() => {
    competitors = [];
    suggestions = [];
    cardHit = null;
    holdList = null;
    installFetch();
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('names a runner from Eventor "Given Family", as the entry list does', async () => {
    await open({ hit: true, ...EVA, alternatives: 1, allCandidates: [EVA, ANNA] });
    expect(q<HTMLInputElement>('walkup-name')!.value).toBe('Eva Ek');
    q('walkup-alternatives-chip')!.click();
    await settle();
    q('walkup-alternative-12')!.click();
    await settle();
    expect(q<HTMLInputElement>('walkup-name')!.value).toBe('Anna Ek');
  });

  it('says a runner is entered already, by Eventor person, and gives the entry the card', async () => {
    competitors = [entered({ name: 'Eva Ek', eventor_person_id: 11, club: 'Annat namn IK' })];
    await open({ hit: true, ...EVA, alternatives: 0, allCandidates: [] });
    expect(q('walkup-duplicate')!.textContent).toContain(
      'Eva Ek är redan anmäld i Kort 3,3 km (bricka 8100001)'
    );
    q('walkup-duplicate-bind')!.click();
    await settle();
    expect(posts).toEqual([
      expect.objectContaining({
        competition_id: COMP,
        card_number: 8100002,
        replace_card_for_competitor_id: 'e1',
      }),
    ]);
    expect(onRebound).toHaveBeenCalledWith(
      expect.objectContaining({ competitor_id: 'e1', card_number: 8100002 })
    );
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('without a person id, the same name and club count, also in the old "Family, Given" form', async () => {
    competitors = [entered({ name: 'Ek, Eva', club: 'Skogsby OK', card_number: null })];
    await open({ hit: true, ...EVA, alternatives: 0, allCandidates: [] });
    expect(q('walkup-duplicate')!.textContent).toContain(
      'Ek, Eva är redan anmäld i Kort 3,3 km, utan bricka'
    );
  });

  it('a namesake in another club is no duplicate', async () => {
    competitors = [entered({ name: 'Eva Ek', club: 'Dalby SK' })];
    await open({ hit: true, ...EVA, alternatives: 0, allCandidates: [] });
    expect(q('walkup-duplicate')).toBeNull();
  });

  it('the entry with the same Eventor person wins over a namesake without one', async () => {
    competitors = [
      entered({ id: 'm1', name: 'Eva Ek', eventor_person_id: null }),
      entered({ id: 'e1', name: 'Eva Ek', eventor_person_id: 11 }),
    ];
    await open(hit(EVA));
    q('walkup-duplicate-bind')!.click();
    await settle();
    expect(posts).toEqual([expect.objectContaining({ replace_card_for_competitor_id: 'e1' })]);
  });

  it('a late card hint for someone else than the typed runner offers no entry', async () => {
    competitors = [entered({ eventor_person_id: 11 })];
    await open(null);
    const nameInput = q<HTMLInputElement>('walkup-name')!;
    nameInput.value = 'Anna Ek';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    hint.value = hit(EVA);
    await settle();
    expect(q<HTMLInputElement>('walkup-name')!.value).toBe('Anna Ek');
    expect(q('walkup-duplicate')).toBeNull();
  });

  it('Spara waits for the check of who is entered', async () => {
    holdList = { release: () => {} };
    competitors = [entered({ eventor_person_id: 11 })];
    await open(hit(EVA));
    const select = q<HTMLSelectElement>('walkup-class')!;
    select.value = H21;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    q<HTMLInputElement>('walkup-consent')!.click();
    await settle();
    q('walkup-save')!.click();
    await settle();
    expect(posts).toEqual([]);
    holdList.release();
    await settle();
    expect(q('walkup-duplicate')).not.toBeNull();
  });

  it('a runner who has this card already is said so, with nothing to bind', async () => {
    competitors = [entered({ eventor_person_id: 11, card_number: 8100002 })];
    await open(hit(EVA));
    expect(q('walkup-duplicate')!.textContent).toContain('bricka 8100002');
    expect(q('walkup-duplicate-bind')).toBeNull();
  });

  it('a hired card needs a phone or e-mail before the card is given to the entry', async () => {
    competitors = [entered({ eventor_person_id: 11 })];
    await open(hit(EVA));
    q<HTMLInputElement>('walkup-hired')!.click();
    await settle();
    q('walkup-duplicate-bind')!.click();
    await settle();
    expect(q('walkup-error')?.textContent).toMatch(/telefon|e-post/i);
    expect(posts).toEqual([]);
  });

  const type = (testid: string, value: string): void => {
    const input = q<HTMLInputElement>(testid)!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const searchAndPick = async (p: typeof EVA): Promise<void> => {
    suggestions = [{ ...p, si_card: null }];
    type('walkup-name', 'Ek');
    await vi.waitFor(() => expect(q('smart-search-opt')).not.toBeNull());
    q('walkup-name')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
  };
  const save = async (): Promise<Record<string, unknown>> => {
    const select = q<HTMLSelectElement>('walkup-class')!;
    select.value = H21;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    q<HTMLInputElement>('walkup-consent')!.click();
    await settle();
    q('walkup-save')!.click();
    await settle();
    return posts[0]!;
  };

  it('a card hit saves the Eventor person', async () => {
    await open(hit(EVA));
    expect((await save()).eventor_person_id).toBe(11);
  });

  it('a runner picked in the search saves that person, also past a late card hint', async () => {
    await open(null);
    await searchAndPick({ ...EVA, person_id: 13 });
    hint.value = hit(EVA);
    await settle();
    expect((await save()).eventor_person_id).toBe(13);
  });

  it('a name written over with another person drops the Eventor person', async () => {
    await open(hit(EVA));
    type('walkup-name', 'Anna Ek');
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });

  it('saved past the warning, a second runner does not get the entered person', async () => {
    competitors = [entered({ eventor_person_id: 11 })];
    await open(hit(EVA));
    expect(q('walkup-duplicate')).not.toBeNull();
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });

  it('a name typed again after another one is not the register runner', async () => {
    await open(hit(EVA));
    type('walkup-name', 'Anna');
    type('walkup-name', 'Eva Ek');
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });

  it('a corrected card number gives the person of that card', async () => {
    await open(hit(EVA));
    cardHit = hit({ ...EVA, person_id: 14 });
    type('walkup-card', '8100003');
    await new Promise((r) => setTimeout(r, 300));
    await settle();
    expect((await save()).eventor_person_id).toBe(14);
  });

  it('an edit that clears the warning also drops the person', async () => {
    competitors = [entered({ eventor_person_id: 11 })];
    await open(hit(EVA));
    type('walkup-name', 'Eva Ek ');
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });

  it('saved right after the card number changed, the old card owner is not sent', async () => {
    await open(hit(EVA));
    type('walkup-card', '8100003');
    expect(await save()).not.toHaveProperty('eventor_person_id');
  });
});
