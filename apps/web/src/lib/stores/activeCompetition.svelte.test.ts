// Authored for lool. Not ported from upstream.
//
// The competition on screen and the one the readers send to (issue #37).
// Each test takes a fresh store: a page load.

import { describe, it, expect, vi, beforeEach } from 'vitest';

type Store = typeof import('./activeCompetition.svelte.ts').activeCompetition;

/** The fake edge: who has the readers, what is listed, and how claims go. */
let reader: string | null;
let listed: string[];
let claimStatus: number;
let readFails: boolean;
let claims: string[];
let listCalls: number;
/** A claim for this competition waits until released. */
let held: { id: string; answer: (reader: string) => void } | null;
let holdClaimFor: string | null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function load(): Promise<Store> {
  vi.resetModules();
  return (await import('./activeCompetition.svelte.ts')).activeCompetition;
}

beforeEach(() => {
  reader = 'a';
  listed = ['a', 'b', 'c'];
  claimStatus = 200;
  readFails = false;
  claims = [];
  listCalls = 0;
  held = null;
  holdClaimFor = null;
  sessionStorage.clear();
  vi.restoreAllMocks();
  global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/competitions') {
      listCalls++;
      return json({ competitions: listed.map((id) => ({ id, name: id })) });
    }
    if (init?.method === 'POST') {
      const id = (JSON.parse(String(init.body)) as { competition_id: string }).competition_id;
      claims.push(id);
      if (holdClaimFor !== null && id === holdClaimFor)
        return new Promise<Response>((resolve) => {
          held = { id, answer: (r) => resolve(json({ competition_id: r })) };
        });
      if (!listed.includes(id)) return json({ error: 'not_found' }, 404);
      return claimStatus === 200
        ? json({ competition_id: (reader ??= id) })
        : json({ error: 'x' }, claimStatus);
    }
    return readFails ? json({ error: 'boom' }, 500) : json({ competition_id: reader });
  }) as unknown as typeof fetch;
});

describe('the competition on screen', () => {
  it('a page with no competition in its address keeps the one it first showed', async () => {
    const store = await load();
    await store.init();
    reader = 'b';
    await store.refreshReader();
    expect(store.id).toBe('a');
    expect(store.readerId).toBe('b');
  });

  it('a reload keeps the competition this tab was looking at', async () => {
    const first = await load();
    await first.init();
    await first.view('b');
    const reloaded = await load();
    await reloaded.init();
    expect(reloaded.id).toBe('b');
  });

  it('works without storage, and with a stored id that is unknown', async () => {
    sessionStorage.setItem('lool.viewedCompetition', 'gone');
    const stale = await load();
    await stale.init();
    expect(stale.id).toBe('a');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const without = await load();
    await without.init();
    await without.view('b');
    expect(without.id).toBe('b');
  });

  it('drops a stored id when there are no competitions at all', async () => {
    sessionStorage.setItem('lool.viewedCompetition', 'gone');
    listed = [];
    reader = null;
    const store = await load();
    await store.init();
    expect(store.id).toBeNull();
    expect(sessionStorage.getItem('lool.viewedCompetition')).toBeNull();
  });

  it('an unknown id in the address does not stick', async () => {
    const store = await load();
    await store.init();
    await store.view('b');
    await store.view('nope');
    await store.view(null as unknown as string);
    expect(store.id).toBe('b');
  });
});

describe('the readers', () => {
  it('a claim that failed for another reason than permission is tried again', async () => {
    reader = null;
    claimStatus = 500;
    const store = await load();
    await store.init();
    await store.view('b');
    expect(store.canSwitch).toBe(true);
    claimStatus = 200;
    await store.refreshReader();
    expect(claims).toEqual(['b', 'b']);
    expect(store.readerId).toBe('b');
  });

  it('a claim that never reached the edge is tried again', async () => {
    reader = null;
    const store = await load();
    await store.init();
    const answering = global.fetch;
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('Failed to fetch');
      return answering(url, init);
    }) as unknown as typeof fetch;
    await store.view('b');
    expect(store.canSwitch).toBe(true);
    global.fetch = answering;
    await store.refreshReader();
    expect(store.readerId).toBe('b');
  });

  it('a refused claim hides the switch and is not tried again', async () => {
    claimStatus = 403;
    const store = await load();
    await store.init();
    await store.view('b');
    await store.refreshReader();
    expect(store.canSwitch).toBe(false);
    expect(claims).toEqual(['b']);
  });

  it('a failed claim is dropped once another page is on screen', async () => {
    reader = null;
    claimStatus = 500;
    const store = await load();
    await store.init();
    await store.view('b');
    await store.view(null as unknown as string);
    claims = [];
    await store.refreshReader();
    expect(claims).toEqual([]);
  });

  it('an old slow claim neither hides the current page nor overwrites its answer', async () => {
    reader = 'c';
    holdClaimFor = 'a';
    const store = await load();
    await store.init();
    void store.view('a');
    await store.view('b');
    expect(store.claiming).toBe(false);
    held!.answer('a');
    await new Promise((r) => setTimeout(r));
    expect(store.readerId).toBe('c');
  });

  it('are unknown, not "none", until one read has answered', async () => {
    readFails = true;
    const store = await load();
    await store.init();
    expect(store.readerId).toBeUndefined();
    readFails = false;
    await store.refreshReader();
    expect(store.readerId).toBe('a');
  });

  it('the list is fetched once per move, also when it lacks the competition', async () => {
    listed = [];
    const store = await load();
    await store.refreshReader();
    await store.refreshReader();
    expect(listCalls).toBe(1);
    reader = 'b';
    await store.refreshReader();
    expect(listCalls).toBe(2);
  });
});
