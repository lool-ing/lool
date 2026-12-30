// Authored for lool. Not ported from upstream.
//
// "Gissa din tid" on Tävlingsinfo (ADR-0019): the form, theme and label
// save on change, the class rules show with the form, and the common
// start is converted on the competition clock (ADR-0009), never in the
// browser's time zone.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { ClassDTO, CompetitionDTO } from '@lool-ing/shared-types';
import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';
import GuessSettingsPanel from './GuessSettingsPanel.svelte';

const MIN = 60_000;

function competition(over: Partial<CompetitionDTO> = {}): CompetitionDTO {
  return {
    id: 'c1',
    name: 'Prov',
    date: '2026-03-29',
    clock_offset_min: -300,
    race_started_at_ms: null,
    result_form: 'standard',
    theme: 'none',
    worst_label: null,
    planned_start_ms: null,
    ...over,
  } as CompetitionDTO;
}

const CLASSES = [
  { id: 'k1', name: 'Kort', guesses: true, counts_worst: true },
  { id: 'k2', name: 'Fika', guesses: false, counts_worst: true },
] as ClassDTO[];

/** What GET competition answers: the competition as the edge has it now. */
let server: CompetitionDTO | null = null;

function edge(reply: (method: string, url: string, body: unknown) => unknown = () => ({})) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const r =
      method === 'GET' && url === '/api/competitions/c1'
        ? { competition: server, classes: [], courses: [] }
        : await reply(method, url, body);
    const [status, json] = r instanceof Response ? [r.status, null] : [200, r];
    return r instanceof Response
      ? r
      : new Response(JSON.stringify(json), {
          status,
          headers: { 'content-type': 'application/json' },
        });
  }) as unknown as typeof fetch;
  return calls;
}

const writes = (calls: Array<{ method: string; url: string; body: unknown }>) =>
  calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]);

describe('GuessSettingsPanel', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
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
  let changed = 0;
  const open = async (c: CompetitionDTO, classes = CLASSES) => {
    server = c;
    changed = 0;
    component = mount(GuessSettingsPanel, {
      target: document.body,
      props: { competitionId: 'c1', competition: c, classes, onChanged: () => changed++ },
    });
    await settle();
  };
  const pick = async (id: string) => {
    const el = $<HTMLInputElement>(id)!;
    el.checked = !el.checked || el.type === 'radio';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const fill = async (id: string, value: string) => {
    const el = $<HTMLInputElement>(id)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };

  it('choosing Gissa din tid saves the form and shows the class table', async () => {
    const calls = edge((m, url, body) => (m === 'PATCH' ? competition(body as object) : {}));
    await open(competition());
    expect($('guess-classes')).toBeNull();
    await pick('guess-form-guess_time');
    expect(writes(calls)).toEqual([
      ['PATCH', '/api/competitions/c1', { result_form: 'guess_time' }],
    ]);
    expect($('guess-classes')).not.toBeNull();
    expect([...document.querySelectorAll('.links a')].map((a) => a.getAttribute('href'))).toContain(
      '/competition/c1/storskarm/oversikt'
    );
    await pick('guess-form-standard');
    expect($('guess-classes')).toBeNull();
  });

  it('theme and label save on change; a blank label is the default', async () => {
    const calls = edge(() => competition());
    await open(competition({ result_form: 'guess_time' }));
    await pick('guess-theme-jul');
    await fill('guess-worst-label', 'Längst bort');
    await fill('guess-worst-label', '  ');
    expect(writes(calls)).toEqual([
      ['PATCH', '/api/competitions/c1', { theme: 'jul' }],
      ['PATCH', '/api/competitions/c1', { worst_label: 'Längst bort' }],
      ['PATCH', '/api/competitions/c1', { worst_label: null }],
    ]);
    expect($<HTMLInputElement>('guess-worst-label')!.placeholder).toBe('Längst ifrån');
  });

  it('the results stay hidden until an official confirms the reveal, after the start too, and can be hidden again', async () => {
    const calls = edge(() => competition());
    await open(
      competition({
        result_form: 'guess_time',
        race_started_at_ms: 1,
        planned_start_ms: 1,
        results_revealed: false,
      })
    );
    const click = async (id: string) => {
      $<HTMLButtonElement>(id)!.click();
      await settle();
    };
    expect($('guess-reveal-state')!.textContent).toContain('dolda');
    expect($('guess-prize-link')!.getAttribute('href')).toBe('/competition/c1/prisutdelning');

    // The first click only asks; Avbryt writes nothing.
    await click('guess-reveal-toggle');
    expect($('guess-reveal-confirm')!.textContent).toContain('visa resultaten');
    await click('guess-reveal-cancel');
    expect(writes(calls)).toEqual([]);

    await click('guess-reveal-toggle');
    await click('guess-reveal-confirm');
    expect($('guess-reveal-state')!.textContent).toContain('publika');
    await click('guess-reveal-toggle');
    await click('guess-reveal-confirm');
    expect(writes(calls)).toEqual([
      ['PATCH', '/api/competitions/c1', { results_revealed: true }],
      ['PATCH', '/api/competitions/c1', { results_revealed: false }],
    ]);
    expect($('guess-reveal-state')!.textContent).toContain('dolda');
  });

  it('the prize rules save on change, after the start too, and say where to ask for another', async () => {
    const calls = edge();
    await open(competition({ result_form: 'guess_time', race_started_at_ms: 1 }));
    const radio = (id: string) => $<HTMLInputElement>(`guess-${id}`);
    expect(radio('organiser_rule-furthest')!.checked).toBe(true);
    for (const id of ['organiser_scope-race', 'winner_scope-race', 'organiser_rule-closest'])
      radio(id)!.click();
    await settle();
    await settle();
    expect(writes(calls)).toEqual([
      ['PATCH', '/api/competitions/c1', { organiser_scope: 'race' }],
      ['PATCH', '/api/competitions/c1', { winner_scope: 'race', organiser_rule: 'closest' }],
    ]);
    expect($<HTMLInputElement>('guess-worst-label')!.placeholder).toBe('Arrangerar nästa år');
    // Nobody organises: nothing to say about where.
    radio('organiser_rule-none')!.click();
    await settle();
    expect(radio('organiser_scope-race')).toBeNull();
    expect($('guess-rules-custom')!.querySelector('a')!.getAttribute('href')).toMatch(/^mailto:/);
  });

  it('the prize rules are locked once the results are public, and say why', async () => {
    edge();
    await open(competition({ result_form: 'guess_time', results_revealed: true }));
    const radios = [...$('guess-rules')!.querySelectorAll<HTMLInputElement>('input')];
    expect(radios.length).toBe(7);
    expect(radios.every((r) => r.disabled)).toBe(true);
    expect($('guess-rules-hint')!.textContent).toContain('låsta');
  });

  it('the class rules save per class; a class that does not guess is a fika class', async () => {
    const calls = edge(() => ({ ok: true }));
    await open(competition({ result_form: 'guess_time' }));
    expect($('guess-class-k2')!.textContent).toContain('Fikaklass');
    expect($<HTMLInputElement>('guess-counts-k2')!.disabled).toBe(true);
    await pick('guess-counts-k1');
    await pick('guess-guesses-k1');
    expect(writes(calls)).toEqual([
      ['PATCH', '/api/competitions/c1/classes/k1', { counts_worst: false }],
      ['PATCH', '/api/competitions/c1/classes/k1', { guesses: false }],
    ]);
    expect($('guess-class-k1')!.textContent).toContain('Fikaklass');
  });

  it('the common start is the time of day on the competition clock, not the browser zone', async () => {
    // Offset −300 min: neither UTC nor Stockholm, so a browser-zone bug shows.
    const expected = Date.UTC(2026, 2, 29, 10, 15, 0) + 300 * MIN;
    const calls = edge((m) => (m === 'POST' ? { planned_start_ms: expected, changed: 12 } : {}));
    await open(competition({ result_form: 'guess_time' }));
    expect($('guess-start-hint')!.textContent).toContain('samma starttid');
    await fill('guess-start-input', '10:15');
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    expect(writes(calls)).toEqual([
      ['POST', '/api/competitions/c1/common-start', { start_time_ms: expected }],
    ]);
    expect($('guess-start-done')!.textContent).toContain('10:15:00');
    expect($('guess-start-done')!.textContent).toContain('12');
    expect($('guess-start-planned')!.textContent).toContain('10:15:00');
  });

  it('a time that is not a time of day shows a message and is not sent', async () => {
    const calls = edge();
    await open(competition({ result_form: 'guess_time' }));
    await fill('guess-start-input', '25:00');
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    expect($('guess-start-error')!.textContent).toContain('hh:mm');
    expect(writes(calls)).toEqual([]);
  });

  it('counts down to the planned start on the competition clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const planned = Date.UTC(2026, 2, 29, 10, 15, 0) + 300 * MIN;
    vi.setSystemTime(planned - 65_000);
    edge();
    await open(competition({ result_form: 'guess_time', planned_start_ms: planned }));
    expect($('guess-start-planned')!.textContent).toContain('10:15:00');
    expect($('guess-start-planned')!.textContent).toContain('1:05');
  });

  it('after the race start the form and the class rules are locked', async () => {
    edge();
    await open(
      competition({ result_form: 'guess_time', race_started_at_ms: 1, planned_start_ms: 1 })
    );
    expect($<HTMLInputElement>('guess-form-standard')!.disabled).toBe(true);
    expect($<HTMLInputElement>('guess-guesses-k1')!.disabled).toBe(true);
    expect($<HTMLInputElement>('guess-counts-k1')!.disabled).toBe(true);
    expect($<HTMLInputElement>('guess-theme-jul')!.disabled).toBe(false);
    expect($('guess-locked')).not.toBeNull();
  });

  it('after the race start, Sätt asks before it moves the race and the runners', async () => {
    const started = Date.UTC(2026, 2, 29, 15, 15); // 10:15 on the -05:00 clock
    const moved = Date.UTC(2026, 2, 29, 15, 17);
    const calls = edge((m) => (m === 'POST' ? { planned_start_ms: moved, changed: 2 } : {}));
    const c = competition({
      result_form: 'guess_time',
      race_started_at_ms: started,
      planned_start_ms: started,
    });
    await open(c);
    server = c;
    await fill('guess-start-input', '10:17');
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    expect($('guess-move-question')!.textContent).toContain(
      'Loppet startade 10:15. Flytta starten till 10:17? Alla löpare och loppet får den nya tiden, och resultaten räknas om.'
    );
    $('guess-move-cancel')!.click();
    await settle();
    expect(writes(calls)).toEqual([]);
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    $('guess-move-confirm')!.click();
    await settle();
    expect(writes(calls)).toEqual([
      [
        'POST',
        '/api/competitions/c1/common-start',
        { start_time_ms: moved, replaces_start_ms: started },
      ],
    ]);
  });

  it('a passed start without a race start says so and offers Starta', async () => {
    const planned = Date.now() - 10 * MIN;
    const calls = edge((m) =>
      m === 'POST' ? competition({ result_form: 'guess_time', race_started_at_ms: Date.now() }) : {}
    );
    await open(competition({ result_form: 'guess_time', planned_start_ms: planned }));
    expect($('guess-not-started')!.textContent).toContain('inte startat');
    $('guess-start-race')!.click();
    await settle();
    expect($('guess-start-question')!.textContent).toContain('har passerat');
    expect(writes(calls)).toEqual([]);
    $('guess-start-confirm')!.click();
    await settle();
    expect(writes(calls)).toEqual([
      ['POST', '/api/competitions/c1/start-race', { replaces_start_ms: planned }],
    ]);
    expect($('guess-not-started')).toBeNull();
    expect(changed).toBe(1);
  });

  it('a standard competition refused by the edge says to choose the form first', async () => {
    edge((m) =>
      m === 'POST' ? new Response(JSON.stringify({ error: 'not_guess_time' }), { status: 409 }) : {}
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open(competition({ result_form: 'guess_time' }));
    await fill('guess-start-input', '10:15:00');
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    expect($('guess-start-error')!.textContent).toContain('Gissa din tid');
  });
  it('Sätt reads the competition clock again: a date or offset changed meanwhile counts', async () => {
    const expected = Date.UTC(2026, 2, 30, 10, 15, 0) - 60 * MIN;
    const calls = edge((m) => (m === 'POST' ? { planned_start_ms: expected, changed: 1 } : {}));
    await open(competition({ result_form: 'guess_time' }));
    server = competition({ result_form: 'guess_time', date: '2026-03-30', clock_offset_min: 60 });
    await fill('guess-start-input', '10:15:00');
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    expect(writes(calls)).toEqual([
      ['POST', '/api/competitions/c1/common-start', { start_time_ms: expected }],
    ]);
    // Shown on the same clock it was converted with.
    expect($('guess-start-done')!.textContent).toContain('10:15:00');
    expect(changed).toBe(1);
  });

  it('a failed rule stays shown when the other rule of the row saves', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const replies: Array<(r: unknown) => void> = [];
    edge((m) => (m === 'PATCH' ? new Promise((r) => replies.push(r)) : {}));
    await open(competition({ result_form: 'guess_time' }));
    await pick('guess-counts-k1');
    await pick('guess-guesses-k1');
    replies[0]!(new Response(JSON.stringify({ error: 'boom' }), { status: 500 }));
    await settle();
    replies[1]!({ ok: true });
    await settle();
    // The failed rule says so; the other one says it saved.
    expect($('guess-class-k1')!.textContent).toContain('Sparades inte');
    expect($('guess-class-k1')!.textContent).toContain('Sparat');
  });

  it('a failed class save is shown and rolled back on its own row', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    edge((m, url) =>
      m === 'PATCH' && url.endsWith('/k1')
        ? new Response(JSON.stringify({ error: 'boom' }), { status: 500 })
        : { ok: true }
    );
    const classes = [...CLASSES, { id: 'k3', name: 'Lång', guesses: true, counts_worst: true }];
    await open(competition({ result_form: 'guess_time' }), classes as ClassDTO[]);
    await pick('guess-counts-k1');
    await pick('guess-counts-k3');
    expect($('guess-class-k1')!.textContent).toContain('Sparades inte');
    expect($<HTMLInputElement>('guess-counts-k1')!.checked).toBe(true);
    expect($('guess-class-k3')!.textContent).toContain('Sparat');
  });

  it('a second edit of a class waits for the first save', async () => {
    let release = () => {};
    const calls = edge((m) =>
      m === 'PATCH' ? new Promise((r) => (release = () => r({ ok: true }))) : {}
    );
    await open(competition({ result_form: 'guess_time' }));
    await pick('guess-counts-k1');
    await pick('guess-guesses-k1');
    expect(writes(calls)).toHaveLength(1);
    release();
    await settle();
    release();
    await settle();
    expect(writes(calls)).toEqual([
      ['PATCH', '/api/competitions/c1/classes/k1', { counts_worst: false }],
      ['PATCH', '/api/competitions/c1/classes/k1', { guesses: false }],
    ]);
  });

  // Last: it fills the module-wide store, which the tests above leave empty.
  it('the fresh read wins over the sidebar cache, then the sidebar is followed', async () => {
    edge((_m, url) =>
      url.endsWith('/sessions/active-competition')
        ? { competition_id: 'c1' }
        : url === '/api/competitions'
          ? { competitions: [competition({ result_form: 'guess_time', race_started_at_ms: 5 })] }
          : {}
    );
    await activeCompetition.refreshReader();
    // Reset elsewhere since the sidebar loaded: this page's read says so.
    await open(competition({ result_form: 'guess_time' }));
    expect($<HTMLInputElement>('guess-form-standard')!.disabled).toBe(false);
    // Started from the sidebar.
    activeCompetition.update(competition({ result_form: 'guess_time', race_started_at_ms: 7 }));
    await settle();
    expect($<HTMLInputElement>('guess-form-standard')!.disabled).toBe(true);
    expect($<HTMLInputElement>('guess-guesses-k1')!.disabled).toBe(true);
  });

  // After the store test above: the store holds c1.
  it('Sätt gives the sidebar the planned start, so it can say when the race starts', async () => {
    const expected = Date.UTC(2026, 11, 12, 9, 15);
    edge((m) => (m === 'POST' ? { planned_start_ms: expected, changed: 3 } : {}));
    await open(competition({ result_form: 'guess_time' }));
    await fill('guess-start-input', '10:15:00');
    $<HTMLFormElement>('guess-start-form')!.requestSubmit();
    await settle();
    expect(activeCompetition.value?.planned_start_ms).toBe(expected);
  });
});
