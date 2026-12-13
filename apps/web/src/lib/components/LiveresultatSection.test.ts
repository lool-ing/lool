// Authored for lool. Not ported from upstream.
//
// Liveresultat on Inställningar (SOFT TR 7.7.1): lool creates the
// competition there, says whether the push works, and links to it.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import LiveresultatSection from './LiveresultatSection.svelte';

const BASE = '/api/competitions/c1/liveresultat/';
const LINKED = { liveresultat_id: '40123', has_password: true };
const NONE = { liveresultat_id: null, has_password: false };
type Answers = Record<string, unknown>;

/** `METHOD what` → the answer; a number is a failing status. */
function edge(answers: Answers) {
  const calls: Array<[string, unknown]> = [];
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input).replace(BASE, '')}`;
    if (!key.startsWith('GET')) calls.push([key, init?.body && JSON.parse(String(init.body))]);
    const a = answers[key];
    return new Response(JSON.stringify(typeof a === 'number' ? { error: 'x' } : (a ?? {})), {
      status: typeof a === 'number' ? a : 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return calls;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="liveresultat-${id}"]`);
const settle = async () => {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};
const click = async (id: string) => {
  $(id)!.click();
  await settle();
};
const alertText = () => document.querySelector('[role="alert"]')?.textContent;

describe('LiveresultatSection', () => {
  let component: ReturnType<typeof mount> | null = null;
  const open = async (answers: Answers) => {
    const calls = edge(answers);
    component = mount(LiveresultatSection, {
      target: document.body,
      props: { competitionId: 'c1', offsetMin: 60 },
    });
    await settle();
    return calls;
  };
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('SOFT TR 7.7.1: creates the competition from an email, and then shows it as linked', async () => {
    const answers: Answers = {
      'GET credentials': NONE,
      'POST create': LINKED,
      'GET event': { name: 'Skinkloppet', is_public: true },
      'GET status': { lastSuccessAt: null, lastError: null },
    };
    const calls = await open(answers);
    const email = $<HTMLInputElement>('email')!;
    const write = (v: string) => {
      email.value = v;
      email.dispatchEvent(new Event('input', { bubbles: true }));
    };
    write('ingen adress');
    await click('create');
    expect(alertText()).toContain('e-postadress');
    expect(calls).toEqual([]);

    write(' arr@example.test ');
    $<HTMLInputElement>('public')!.click();
    await click('create');
    expect(calls).toEqual([['POST create', { email: 'arr@example.test', is_public: false }]]);
    expect($('competition')!.textContent).toBe('40123 · Skinkloppet');
    expect($('push')!.textContent!.trim()).toBe('Inget skickat än');
    expect($('public-link')!.getAttribute('href')).toBe(
      'https://liveresultat.orientering.se/beta/follow/40123'
    );
    expect($('create')).toBeNull();
  });

  it('a competition that could not be created says what to do and can be tried again', async () => {
    await open({ 'GET credentials': NONE, 'POST create': 502 });
    const email = $<HTMLInputElement>('email')!;
    email.value = 'arr@example.test';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    await click('create');
    expect(alertText()).toContain('Kontrollera internet');
    expect($<HTMLButtonElement>('create')!.disabled).toBe(false);
  });

  it('says when it last sent, on the competition clock, or why it cannot', async () => {
    const answers: Answers = {
      'GET credentials': LINKED,
      'GET event': 502,
      'GET status': { lastSuccessAt: Date.UTC(2026, 11, 12, 14, 29, 14), lastError: null },
    };
    await open(answers);
    // Liveresultat out of reach: no name, but the rest is there.
    expect($('competition')!.textContent).toBe('40123');
    expect($('push')!.textContent!.trim()).toBe('15:29:14');
    if (component) void unmount(component);

    for (const [raw, text] of [
      ['liveresultat answered 401', 'Fel lösenord'],
      ['liveresultat answered 404', 'finns inte'],
      ['fetch failed', 'försöker igen'],
    ]) {
      document.body.innerHTML = '';
      await open({ ...answers, 'GET status': { lastSuccessAt: 1, lastError: raw } });
      expect($('push')!.textContent).toContain(text);
      if (component) void unmount(component);
    }
    component = null;
  });

  it('hides it in the list, and opens the organizer page in the tab of the click', async () => {
    const calls = await open({
      'GET credentials': LINKED,
      'GET event': { name: 'Prov', is_public: true },
      'PATCH event': { name: 'Prov', is_public: false },
      'POST admin-link': { url: 'https://example.test/admin' },
    });
    expect($('listed')!.textContent!.trim()).toBe('Syns i listan');
    await click('toggle-listed');
    expect($('listed')!.textContent!.trim()).toBe('Dold i listan');

    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    await click('admin');
    expect([tab.location.href, tab.opener]).toEqual(['https://example.test/admin', null]);
    expect(calls).toEqual([
      ['PATCH event', { is_public: false }],
      ['POST admin-link', {}],
    ]);
  });
});
