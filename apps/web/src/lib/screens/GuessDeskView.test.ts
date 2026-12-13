// Authored for lool. Not ported from upstream.
//
// The "Gissa tid" desk (ADR-0019): a live card read shows the runner, a
// typed guess is saved and can be undone, a pre-guess is only a
// suggestion until the runner confirms it, and replayed reads are no news.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

type Opts = {
  ignoreReplayCardReads?: boolean;
  onCardRead: (card: number, hint: string | null, c: string, replay: boolean) => void;
};
const captured: { opts: Opts | null } = { opts: null };

vi.mock('#lib/services/cardSubscription.ts', () => ({
  createCardSubscription: (opts: Opts) => {
    captured.opts = opts;
    return { connect: () => {}, disconnect: () => {} };
  },
}));

import GuessDeskView from './GuessDeskView.svelte';

type Desk = {
  competitor: {
    id: string;
    name: string;
    club: string | null;
    class_name: string;
    guesses: boolean;
    fika?: true;
  } | null;
  guess_ms: number | null;
  draft_ms: number | null;
  fika_count?: number | null;
  draft_count?: number | null;
};

const ANNA = {
  id: 'r1',
  name: 'Anna Prov',
  club: 'Testklubben',
  class_name: 'Kort',
  guesses: true,
};

/** A fake edge: guesses per runner as a list, newest last, like the log. */
let claimFails = false;
/** The competition the reader sends to, as GET active-competition says. */
let activeId = 'other';
/** Web drafts per runner, as GET guesses gives them until a desk guess. */
let drafts: Record<string, { guess_ms: number; at_ms: number | null }> = {};
/** The fika guest's web draft (0: none); undefined: no guest listed. */
let fikaDraft: number | undefined;
let fikaGuess: number | null = null;
/** The competition's auto_print, and whether the slip printer fails. */
let autoPrint = false;
let slipFails = false;
/** A lookup that answers only when the test says so. */
let hold: { card: number; release: () => void } | null = null;

function edge(desk: Record<number, Desk>) {
  const guesses = new Map<string, number[]>();
  /** Whose save each local_seq was. */
  const refs = new Map<number, string>();
  let seq = 0;
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const card = /guess-desk\?card=(\d+)/.exec(url);
    if (card && hold?.card === Number(card[1]))
      await new Promise<void>((resolve) => (hold!.release = resolve));
    if (card) {
      const d = desk[Number(card[1])] ?? { competitor: null, guess_ms: null, draft_ms: null };
      const list = d.competitor ? (guesses.get(d.competitor.id) ?? []) : [];
      return json(list.length > 0 ? { ...d, guess_ms: list.at(-1), draft_ms: null } : d);
    }
    if (url.endsWith('/guesses') && method === 'POST' && 'fika_count' in (body as object)) {
      fikaGuess = (body as { fika_count: number }).fika_count;
      return json({ node_id: 'n1', local_seq: ++seq }, 201);
    }
    if (url.endsWith('/guesses/undo') && fikaGuess !== null) {
      fikaGuess = null;
      return json({ node_id: 'n1', local_seq: ++seq, fika_count: null }, 201);
    }
    if (url.endsWith('/guesses') && method === 'POST') {
      const b = body as { competitor_id: string; guess_ms: number };
      guesses.set(b.competitor_id, [...(guesses.get(b.competitor_id) ?? []), b.guess_ms]);
      refs.set(++seq, b.competitor_id);
      return json({ node_id: 'n1', local_seq: seq }, 201);
    }
    if (url.endsWith('/guesses/undo')) {
      const list = guesses.get(refs.get((body as { local_seq: number }).local_seq)!) ?? [];
      list.pop();
      return json({ node_id: 'n1', local_seq: ++seq, guess_ms: list.at(-1) ?? null }, 201);
    }
    if (url.endsWith('/guesses')) {
      const runner = (id: string, name: string, card: number | null) => ({
        competitor_id: id,
        name,
        club: 'Testklubben',
        class_id: 'k',
        class_name: 'Kort',
        card_number: card,
        guess_ms: guesses.get(id)?.at(-1) ?? null,
        draft: guesses.get(id)?.length ? null : (drafts[id] ?? null),
      });
      const guest = fikaDraft !== undefined && {
        ...runner('g1', 'Gäst Prov', null),
        class_id: 'f',
        class_name: 'Fika',
        guess_ms: null,
        fika: true,
        fika_count: fikaGuess,
        draft: fikaGuess === null && fikaDraft ? { fika_count: fikaDraft, at_ms: null } : null,
      };
      return json({
        runners: [
          runner('r1', 'Anna Prov', 5),
          runner('r2', 'Bo Prov', null),
          ...(guest ? [guest] : []),
        ],
      });
    }
    if (url.endsWith('/guess-entrants'))
      return json([
        {
          competitor_id: 'r1',
          name: 'Skyddad löpare',
          club: null,
          class_id: 'k',
          class_name: 'Kort',
        },
        { competitor_id: 'r2', name: 'Bo Prov', club: null, class_id: 'k', class_name: 'Kort' },
        { competitor_id: 'g1', name: 'Gäst Prov', club: null, class_id: 'f', class_name: 'Fika' },
      ]);
    if (url.includes('active-competition') && method === 'GET')
      return json({ competition_id: activeId });
    if (url.includes('active-competition'))
      return claimFails
        ? json({ error: 'secretariat_required' }, 403)
        : json({ competition_id: 'c1' });
    if (url.includes('/eventor/')) return json({ hit: false });
    if (url.endsWith('/guess-slip'))
      return slipFails
        ? json({ error: 'printer_offline', detail: 'printer_offline' }, 503)
        : json({ printed: true }, 201);
    return json({
      competition: {
        id: 'c1',
        name: 'Prov',
        result_form: 'guess_time',
        clock_offset_min: 60,
        auto_print: autoPrint,
        race_started_at_ms: null,
      },
      classes: [],
    });
  }) as unknown as typeof fetch;
  return { calls, guesses };
}

const posts = (calls: Array<{ method: string; url: string; body: unknown }>, end: string) =>
  calls.filter((c) => c.method === 'POST' && c.url.endsWith(end));

describe('GuessDeskView', () => {
  let component: ReturnType<typeof mount> | null = null;
  beforeEach(() => {
    captured.opts = null;
    claimFails = false;
    activeId = 'other';
    hold = null;
    drafts = {};
    fikaDraft = undefined;
    fikaGuess = null;
    autoPrint = false;
    slipFails = false;
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };
  const $ = <T extends Element = HTMLElement>(id: string) =>
    document.querySelector<T>(`[data-testid="${id}"]`);
  const open = async (runnerId: string | null = null) => {
    component = mount(GuessDeskView, {
      target: document.body,
      props: { competitionId: 'c1', runnerId },
    });
    await settle();
  };
  const rows = () =>
    [...document.querySelectorAll('[data-testid="guess-row"]')].map((r) =>
      (r.textContent ?? '').replace(/\s+/g, ' ').trim()
    );
  const read = async (card: number, replay = false) => {
    captured.opts!.onCardRead(card, null, 'unclassified', replay);
    await settle();
  };
  const type = async (text: string) => {
    const input = $<HTMLInputElement>('guess-input')!;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    $<HTMLFormElement>('guess-form')!.requestSubmit();
    await settle();
  };

  it('claims the competition and ignores replayed reads', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    expect(captured.opts!.ignoreReplayCardReads).toBe(true);
    expect(posts(calls, '/sessions/active-competition')).toHaveLength(1);
    await read(5, true);
    expect(calls.some((c) => c.url.includes('guess-desk'))).toBe(false);
    expect($('guess-runner')).toBeNull();
    expect($('guess-idle')!.textContent).toContain('Sätt i pinnen');
  });

  it('a card shows the runner; Enter saves; Sparat with Ångra, then Sätt i pinnen', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    const runner = $('guess-runner')!.textContent!;
    expect(runner).toContain('Anna Prov');
    expect(runner).toContain('Testklubben');
    expect(runner).toContain('Kort');
    await type('32');
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'r1', guess_ms: 32 * 60_000 },
    ]);
    expect($('guess-saved')!.textContent).toContain('Sparat');
    expect($('guess-saved')!.textContent).toContain('32:00');
    expect($('guess-undo')).not.toBeNull();
    expect($('guess-runner')).toBeNull();
    expect($('guess-idle')).not.toBeNull();
  });

  it('the same card twice shows the saved guess', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    await type('31:30');
    await read(5);
    expect($('guess-current')!.textContent).toContain('31:30');
  });

  it('Ångra restores the earlier guess', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    await type('31:00');
    await read(5);
    await type('33:00');
    $('guess-undo')!.click();
    await settle();
    expect(posts(calls, '/guesses/undo').map((c) => c.body)).toEqual([
      { node_id: 'n1', local_seq: 2 },
    ]);
    expect($('guess-saved')!.textContent).toContain('31:00');
    expect($('guess-saved')!.querySelector('[data-testid="guess-undo"]')).toBeNull();
    await read(5);
    expect($('guess-current')!.textContent).toContain('31:00');
  });

  it('Ångra refreshes the open card of that runner', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    await type('31:00');
    await read(5);
    await type('33:00');
    await read(5);
    expect($('guess-current')!.textContent).toContain('33:00');
    $('guess-undo')!.click();
    await settle();
    expect($('guess-current')!.textContent).toContain('31:00');
  });

  it('the last saves each keep their Ångra, newest first', async () => {
    const { calls } = edge({
      5: { competitor: ANNA, guess_ms: null, draft_ms: null },
      6: { competitor: { ...ANNA, id: 'r2', name: 'Bo Prov' }, guess_ms: null, draft_ms: null },
    });
    await open();
    await read(5);
    await type('31:00');
    await read(6);
    await type('40:00');
    const saved = [...document.querySelectorAll<HTMLElement>('[data-testid="guess-saved"]')];
    expect(saved.map((e) => e.textContent)).toEqual([
      expect.stringContaining('Bo Prov'),
      // r1 is shown by the public name (ADR-0006): the next runner sees it.
      expect.stringContaining('Skyddad löpare'),
    ]);
    saved[1]!.querySelector<HTMLElement>('[data-testid="guess-undo"]')!.click();
    await settle();
    expect(posts(calls, '/guesses/undo').map((c) => c.body)).toEqual([
      { node_id: 'n1', local_seq: 1 },
    ]);
  });

  it('bad input shows the message and does not post', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    for (const bad of ['abc', '32:5', '0:30', '']) {
      await type(bad);
      expect($('guess-error')!.textContent).toContain('mm:ss');
    }
    expect(posts(calls, '/guesses')).toHaveLength(0);
    expect($('guess-input')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('web guesses waiting: counted, marked with the time and when it came, and a row opens the confirmation', async () => {
    // 13:32 UTC is 14:32 on the competition clock (+60).
    drafts = { r2: { guess_ms: 32 * 60_000, at_ms: Date.UTC(2026, 11, 12, 13, 32, 9) } };
    const { calls } = edge({});
    await open();
    expect($('guess-drafts-waiting')!.textContent).toContain(
      '1 webbgissning väntar på bekräftelse'
    );
    expect(rows()).toEqual([
      expect.stringMatching(/Bo Prov.*Webbgissning 32:00 – inte bekräftad, kom in 14:32/),
      expect.not.stringMatching(/Webbgissning/),
    ]);
    // Only those waiting, among the ones who have not guessed.
    $<HTMLInputElement>('guess-only-missing')!.click();
    await settle();
    expect(rows()).toHaveLength(2);
    // The runner stands at the desk without a card: the same question.
    document.querySelectorAll<HTMLElement>('[data-testid="guess-row"]')[0]!.click();
    await settle();
    expect($('guess-name')!.textContent).toBe('Bo Prov');
    expect($('guess-draft')!.textContent).toContain('Förhandsgissning 32:00, stämmer det?');
    expect(posts(calls, '/guesses')).toHaveLength(0);
    $('guess-draft-yes')!.click();
    await settle();
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'r2', guess_ms: 32 * 60_000 },
    ]);
    // Confirmed: no longer waiting.
    expect($('guess-drafts-waiting')).toBeNull();
    expect(rows().some((r) => r.includes('Webbgissning'))).toBe(false);
  });

  it('a pre-guess is a suggestion: nothing is saved until the runner confirms', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: 32 * 60_000 } });
    await open();
    await read(5);
    expect($('guess-draft')!.textContent).toContain('Förhandsgissning 32:00, stämmer det?');
    expect(posts(calls, '/guesses')).toHaveLength(0);
    $('guess-draft-yes')!.click();
    await settle();
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'r1', guess_ms: 32 * 60_000 },
    ]);
  });

  it('the runner can change a pre-guess instead', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: 32 * 60_000 } });
    await open();
    await read(5);
    await type('35:00');
    expect(posts(calls, '/guesses').map((c) => (c.body as { guess_ms: number }).guess_ms)).toEqual([
      35 * 60_000,
    ]);
  });

  it('a fika guest shows Fikagäst, ingen gissning and no guess field', async () => {
    edge({
      7: {
        competitor: { ...ANNA, id: 'f1', class_name: 'Fika', guesses: false },
        guess_ms: null,
        draft_ms: null,
      },
    });
    await open();
    await read(7);
    expect($('guess-runner')!.textContent).toContain('Fikagäst, ingen gissning');
    expect($('guess-input')).toBeNull();
  });

  it('an unknown card opens entry on the day and card binding', async () => {
    edge({});
    await open();
    await read(9);
    // The walk-up: "who is entered?" (card binding), else entry on the day.
    expect($('walkup-modal')).not.toBeNull();
    expect($('guess-runner')).toBeNull();
  });

  it('lists every runner who may guess, with class, card and guess, and updates after a save', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    // Runners see this list: a protected runner is not named (ADR-0006).
    // Sorted by the name shown.
    expect(rows()).toEqual(['Bo Prov – Kort', 'Skyddad löpare – Kort · 5']);
    expect($('guess-list')!.textContent).not.toContain('Anna Prov');
    await read(5);
    await type('32:00');
    expect(rows()[1]).toBe('Skyddad löpare 32:00 Kort · 5');
  });

  it('searches the list by words in any order, and shows only who has not guessed', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    await type('32:00');
    const search = $<HTMLInputElement>('guess-search')!;
    search.value = 'prov bo';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(rows()).toEqual([expect.stringMatching(/Bo Prov/)]);
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLInputElement>('guess-only-missing')!.click();
    await settle();
    expect(rows()).toEqual([expect.stringMatching(/Bo Prov/)]);
  });

  it('a row opens the runner without a card: add, change and undo the guess, no pre-guess', async () => {
    const { calls } = edge({});
    await open();
    document.querySelectorAll<HTMLElement>('[data-testid="guess-row"]')[0]!.click();
    await settle();
    expect($('guess-name')!.textContent).toBe('Bo Prov');
    expect($('guess-draft')).toBeNull();
    expect(calls.some((c) => c.url.includes('guess-desk'))).toBe(false);
    await type('30:00');
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'r2', guess_ms: 30 * 60_000 },
    ]);
    document.querySelectorAll<HTMLElement>('[data-testid="guess-row"]')[0]!.click();
    await settle();
    expect($('guess-current')!.textContent).toContain('30:00');
    await type('31:00');
    $('guess-undo')!.click();
    await settle();
    expect(rows()[0]).toMatch(/Bo Prov.*30:00/);
  });

  it('a protected runner opened from the list keeps the public name and no club', async () => {
    edge({});
    await open();
    document.querySelectorAll<HTMLElement>('[data-testid="guess-row"]')[1]!.click();
    await settle();
    expect($('guess-name')!.textContent).toBe('Skyddad löpare');
    expect($('guess-runner')!.textContent).not.toContain('Testklubben');
  });

  it('a card read while the list is loading wins over the runner the link names', async () => {
    const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    let releaseList: () => void = () => {};
    const real = global.fetch;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/guesses') && (init?.method ?? 'GET') === 'GET')
        await new Promise<void>((r) => (releaseList = r));
      return real(input, init);
    }) as unknown as typeof fetch;
    await open('r2');
    await read(5);
    expect($('guess-name')!.textContent).toBe('Anna Prov');
    releaseList();
    await settle();
    expect($('guess-name')!.textContent).toBe('Anna Prov');
    expect(calls.length).toBeGreaterThan(0);
  });

  it('a guess saved at another desk shows on the open runner at the next refresh', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { guesses } = edge({});
    await open('r2');
    expect($('guess-current')).toBeNull();
    guesses.set('r2', [35 * 60_000]);
    vi.advanceTimersByTime(15_000);
    await settle();
    expect($('guess-current')!.textContent).toContain('35:00');
    vi.useRealTimers();
  });

  it('a web guess changed while the runner is open is the one confirmed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    drafts = { r2: { guess_ms: 32 * 60_000, at_ms: null } };
    const { calls } = edge({});
    await open('r2');
    expect($('guess-draft')!.textContent).toContain('32:00');
    drafts = { r2: { guess_ms: 35 * 60_000, at_ms: null } };
    vi.advanceTimersByTime(15_000);
    await settle();
    expect($('guess-draft')!.textContent).toContain('35:00');
    $('guess-draft-yes')!.click();
    await settle();
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'r2', guess_ms: 35 * 60_000 },
    ]);
    vi.useRealTimers();
  });

  it('a card number typed by hand shows no web guess, also after a refresh', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    drafts = { r1: { guess_ms: 32 * 60_000, at_ms: null } };
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: 32 * 60_000 } });
    await open();
    const manual = $<HTMLInputElement>('guess-manual-input')!;
    manual.value = '5';
    manual.dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLFormElement>('guess-manual-form')!.requestSubmit();
    await settle();
    expect($('guess-name')).not.toBeNull();
    expect($('guess-draft')).toBeNull();
    vi.advanceTimersByTime(15_000);
    await settle();
    expect($('guess-draft')).toBeNull();
    vi.useRealTimers();
  });

  it('opens the runner the link from Anmälda names', async () => {
    edge({});
    await open('r2');
    expect($('guess-name')!.textContent).toBe('Bo Prov');
  });

  it('a new card takes the previous runner off the screen before its lookup answers', async () => {
    const { calls } = edge({
      5: { competitor: ANNA, guess_ms: null, draft_ms: null },
      6: { competitor: { ...ANNA, id: 'r2', name: 'Bo Prov' }, guess_ms: null, draft_ms: null },
    });
    await open();
    await read(5);
    hold = { card: 6, release: () => {} };
    await read(6);
    expect($('guess-runner')).toBeNull();
    expect($('guess-form')).toBeNull();
    hold.release();
    await settle();
    expect($('guess-runner')!.textContent).toContain('Bo Prov');
    expect(posts(calls, '/guesses')).toHaveLength(0);
  });

  it('a card number typed by hand shows no pre-guess: only the card confirms it', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: 32 * 60_000 } });
    await open();
    const input = $<HTMLInputElement>('guess-manual-input')!;
    input.value = '5';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    $<HTMLFormElement>('guess-manual-form')!.requestSubmit();
    await settle();
    expect($('guess-runner')!.textContent).toContain('Anna Prov');
    expect($('guess-draft')).toBeNull();
    expect(document.body.textContent).not.toContain('32:00,');
  });

  it('a desk that cannot claim the reader says so', async () => {
    edge({});
    claimFails = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect($('guess-claim-error')!.textContent).toContain('aktiv');
  });

  it('a refused claim is no warning when the reader already sends here', async () => {
    edge({});
    claimFails = true;
    activeId = 'c1';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect($('guess-claim-error')).toBeNull();
  });

  it('a protected runner is named by the public name in what stays on screen', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    await open();
    await read(5);
    await type('32:00');
    expect($('guess-saved')!.textContent).toContain('Skyddad löpare');
    expect($('guess-saved')!.textContent).not.toContain('Anna Prov');
  });

  it('a card typed by hand keeps its pre-guess hidden after an undo', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: 32 * 60_000 } });
    await open();
    const byHand = async () => {
      const input = $<HTMLInputElement>('guess-manual-input')!;
      input.value = '5';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      $<HTMLFormElement>('guess-manual-form')!.requestSubmit();
      await settle();
    };
    await byHand();
    await type('31:00');
    await byHand();
    expect($('guess-current')).not.toBeNull();
    $('guess-undo')!.click();
    await settle();
    expect($('guess-runner')).not.toBeNull();
    expect($('guess-current')).toBeNull();
    expect($('guess-draft')).toBeNull();
  });

  it('another card while a guess is typed says the guess was not saved', async () => {
    edge({
      5: { competitor: ANNA, guess_ms: null, draft_ms: null },
      6: { competitor: { ...ANNA, id: 'r2', name: 'Bo Prov' }, guess_ms: null, draft_ms: null },
    });
    await open();
    await read(5);
    const input = $<HTMLInputElement>('guess-input')!;
    input.value = '40';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await read(6);
    expect($('guess-runner')!.textContent).toContain('Bo Prov');
    expect($('guess-dropped')!.textContent).toContain('Skyddad löpare');
  });

  it('a locked guess says the race has started', async () => {
    edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: null } });
    const inner = global.fetch;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
      String(input).endsWith('/guesses') && init?.method === 'POST'
        ? new Response(JSON.stringify({ error: 'guess_locked' }), { status: 409 })
        : inner(input, init)
    ) as unknown as typeof fetch;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    await read(5);
    await type('32:00');
    expect($('guess-error')!.textContent).toContain('Loppet har startat');
  });

  const openGuest = async () => {
    await open();
    [...document.querySelectorAll<HTMLElement>('[data-testid="guess-row"]')]
      .find((r) => r.textContent!.includes('Gäst Prov'))!
      .click();
    await settle();
  };

  it("a fika guest's web guess is a count that waits, confirmed with Ja, spara", async () => {
    fikaDraft = 8;
    const { calls } = edge({});
    await openGuest();
    expect(rows().join()).toContain('Webbgissning 8 fika – inte bekräftad');
    expect($('guess-draft')!.textContent).toContain('Ja, spara 8 fika');
    expect(posts(calls, '/guesses')).toHaveLength(0);
    $('guess-draft-yes')!.click();
    await settle();
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'g1', fika_count: 8 },
    ]);
    expect($('guess-saved')!.textContent).toContain('Gäst Prov 8 fika');
    expect(rows().join()).not.toContain('Webbgissning');
  });

  it('a count typed for a fika guest: 1–999 only, and Ångra takes it back', async () => {
    fikaDraft = 0;
    const { calls } = edge({});
    await openGuest();
    expect($('guess-runner')!.textContent).toContain('Hur många fika');
    await type('32:00');
    expect($('guess-error')!.textContent).toContain('1 till 999');
    expect(posts(calls, '/guesses')).toHaveLength(0);
    await type('250');
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'g1', fika_count: 250 },
    ]);
    expect(rows().join()).toContain('250 fika');
    $('guess-undo')!.click();
    await settle();
    expect($('guess-saved')!.textContent).toContain('ingen gissning');
  });

  it('a card of a fika guest asks for a count and offers the web draft', async () => {
    const { calls } = edge({
      7: {
        competitor: { ...ANNA, id: 'g1', class_name: 'Fika', fika: true },
        guess_ms: null,
        draft_ms: null,
        fika_count: null,
        draft_count: 5,
      },
    });
    await open();
    await read(7);
    expect($('guess-draft')!.textContent).toContain('Ja, spara 5 fika');
    $('guess-draft-yes')!.click();
    await settle();
    expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
      { competitor_id: 'g1', fika_count: 5 },
    ]);
  });

  describe('the guess slip', () => {
    const slips = (calls: Array<{ method: string; url: string; body: unknown }>) =>
      posts(calls, '/guess-slip').map((c) => c.body);

    it('with printing on, a card with a guess prints one slip; Skriv ut lappen igen prints another', async () => {
      autoPrint = true;
      const { calls } = edge({ 5: { competitor: ANNA, guess_ms: 32 * 60_000, draft_ms: null } });
      await open();
      await read(5);
      expect(slips(calls)).toEqual([{ competitor_id: 'r1' }]);
      $<HTMLButtonElement>('guess-slip-again')!.click();
      await settle();
      expect(slips(calls)).toEqual([{ competitor_id: 'r1' }, { competitor_id: 'r1', again: true }]);
    });

    it('a web guess prints a slip; no guess, a typed card or printing off prints none', async () => {
      autoPrint = true;
      const { calls } = edge({
        5: { competitor: ANNA, guess_ms: null, draft_ms: 31 * 60_000 },
        6: { competitor: { ...ANNA, id: 'r2', name: 'Bo Prov' }, guess_ms: null, draft_ms: null },
      });
      await open();
      await read(5);
      expect(slips(calls)).toEqual([{ competitor_id: 'r1' }]);
      await read(6);
      expect($('guess-slip-again')).toBeNull();
      $<HTMLButtonElement>('guess-cancel')!.click();
      await settle();
      const manual = $<HTMLInputElement>('guess-manual-input')!;
      manual.value = '5';
      manual.dispatchEvent(new Event('input', { bubbles: true }));
      $<HTMLFormElement>('guess-manual-form')!.requestSubmit();
      await settle();
      expect($('guess-runner')).not.toBeNull();
      expect(slips(calls)).toHaveLength(1);
    });

    it('printing off prints no slip and offers none', async () => {
      const { calls } = edge({ 5: { competitor: ANNA, guess_ms: 32 * 60_000, draft_ms: null } });
      await open();
      await read(5);
      expect(slips(calls)).toEqual([]);
      expect($('guess-slip-again')).toBeNull();
    });

    it('a printer error says so in a line and the desk goes on', async () => {
      autoPrint = true;
      slipFails = true;
      const { calls } = edge({ 5: { competitor: ANNA, guess_ms: null, draft_ms: 31 * 60_000 } });
      await open();
      await read(5);
      expect($('guess-slip-failed')!.textContent).toContain('Lappen gick inte att skriva ut');
      await type('33');
      expect(posts(calls, '/guesses').map((c) => c.body)).toEqual([
        { competitor_id: 'r1', guess_ms: 33 * 60_000 },
      ]);
      expect($('guess-saved')!.textContent).toContain('33:00');
    });
  });
});
