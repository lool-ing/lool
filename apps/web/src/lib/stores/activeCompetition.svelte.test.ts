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
let listFails: boolean;
/** While true, an answer about the readers waits here; it says what was true
 * when it was asked for. */
let holdReads: boolean;
let heldReads: Array<() => void>;
let heldSwitch: (() => void) | null;
let holdSwitch: boolean;

const settle = () => new Promise((r) => setTimeout(r));
/** A page without a competition in its address. */
const NO_COMPETITION = null;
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
  listFails = false;
  holdReads = false;
  heldReads = [];
  heldSwitch = null;
  holdSwitch = false;
  sessionStorage.clear();
  vi.restoreAllMocks();
  global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/competitions') {
      listCalls++;
      return listFails
        ? json({ error: 'boom' }, 500)
        : json({ competitions: listed.map((id) => ({ id, name: id })) });
    }
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as {
        competition_id: string;
        only_if_unset?: boolean;
      };
      const id = body.competition_id;
      if (body.only_if_unset !== true) {
        reader = id;
        const answer = json({ competition_id: id });
        if (!holdSwitch) return answer;
        return new Promise<Response>((resolve) => (heldSwitch = () => resolve(answer)));
      }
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
    const answer = readFails ? json({ error: 'boom' }, 500) : json({ competition_id: reader });
    if (!holdReads) return answer;
    return new Promise<Response>((resolve, reject) => {
      heldReads.push(() => resolve(answer));
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
    });
  }) as unknown as typeof fetch;
});

describe('the competition on screen', () => {
  it('a page with no competition in its address keeps the one it first showed', async () => {
    const store = await load();
    await store.view(NO_COMPETITION);
    reader = 'b';
    await store.refreshReader();
    expect(store.id).toBe('a');
    expect(store.readerId).toBe('b');
  });

  it('a reload keeps the competition this tab was looking at', async () => {
    const first = await load();
    await first.view(NO_COMPETITION);
    await first.view('b');
    const reloaded = await load();
    await reloaded.view(NO_COMPETITION);
    expect(reloaded.id).toBe('b');
  });

  it('works without storage, and with a stored id that is unknown', async () => {
    sessionStorage.setItem('lool.viewedCompetition', 'gone');
    const stale = await load();
    await stale.view(NO_COMPETITION);
    expect(stale.id).toBe('a');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const without = await load();
    await without.view(NO_COMPETITION);
    await without.view('b');
    expect(without.id).toBe('b');
  });

  it('drops a stored id when there are no competitions at all', async () => {
    sessionStorage.setItem('lool.viewedCompetition', 'gone');
    listed = [];
    reader = null;
    const store = await load();
    await store.view(NO_COMPETITION);
    expect(store.id).toBeNull();
    expect(sessionStorage.getItem('lool.viewedCompetition')).toBeNull();
  });

  it('an unknown id in the address does not stick', async () => {
    const store = await load();
    await store.view(NO_COMPETITION);
    await store.view('b');
    await store.view('nope');
    await store.view(NO_COMPETITION);
    expect(store.id).toBe('b');
  });

  it('one created a moment ago is kept, unconfirmed, until a list has it', async () => {
    const store = await load();
    await store.view('a');
    await store.refreshList();
    listed = ['a', 'b', 'c', 'new'];
    listFails = true;
    await store.view('new');
    await store.view(NO_COMPETITION);
    await store.refreshReader();
    // Not A: a setting saved now would go to the wrong competition.
    expect(store.id).toBe('new');
    expect(store.value).toBeNull();
    listFails = false;
    await store.refreshReader();
    expect(store.value?.id).toBe('new');
    expect(sessionStorage.getItem('lool.viewedCompetition')).toBe('new');
  });

  it('a list asked for before it was opened does not say it is gone', async () => {
    const store = await load();
    await store.view('a');
    await store.refreshList();
    const answering = global.fetch;
    let answer!: () => void;
    const old = json({ competitions: listed.map((id) => ({ id, name: id })) });
    global.fetch = vi.fn(
      () => new Promise<Response>((r) => (answer = () => r(old)))
    ) as unknown as typeof fetch;
    const asked = store.refreshList();
    global.fetch = answering;
    listFails = true;
    listed = ['a', 'b', 'c', 'new'];
    await store.view('new');
    await store.view(NO_COMPETITION);
    answer();
    await asked;
    expect(store.id).toBe('new');
  });

  it('after a list that failed at load it is asked for again, with the same readers', async () => {
    sessionStorage.setItem('lool.viewedCompetition', 'b');
    listFails = true;
    const store = await load();
    await store.view(NO_COMPETITION);
    await store.refreshReader();
    expect(store.value).toBeNull();
    listFails = false;
    await store.refreshReader();
    expect(store.value?.id).toBe('b');
  });

  it('a list slower than five seconds still loads, and is asked for once meanwhile', async () => {
    const limits: Array<{ ms: number; end: AbortController }> = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const end = new AbortController();
      limits.push({ ms, end });
      return end.signal;
    });
    const answering = global.fetch;
    const lists: Array<() => void> = [];
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== '/api/competitions') return answering(url, init);
      const answer = await answering(url, init);
      return new Promise<Response>((resolve, reject) => {
        lists.push(() => resolve(answer));
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
      });
    }) as unknown as typeof fetch;
    const store = await load();
    void store.view('b');
    await settle();
    reader = 'c';
    void store.refreshReader();
    await settle();
    // The readers are followed while the list is on its way.
    expect(store.readerId).toBe('c');
    for (const { ms, end } of limits) if (ms <= 10_000) end.abort();
    await settle();
    for (const answer of lists) answer();
    await settle();
    expect(store.value?.id).toBe('b');
    expect(lists).toHaveLength(1);
    // It does have a limit.
    expect(limits.map((l) => l.ms)).toContain(20_000);
  });

  /** Each list request waits here; it says what was true when it was asked for. */
  function holdLists(): Array<() => void> {
    const answering = global.fetch;
    const lists: Array<() => void> = [];
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const answer = await answering(url, init);
      if (url !== '/api/competitions') return answer;
      return new Promise<Response>((resolve) => lists.push(() => resolve(answer)));
    }) as unknown as typeof fetch;
    return lists;
  }

  it('one opened while the poll waits for a list is not taken for gone', async () => {
    const lists = holdLists();
    const store = await load();
    void store.view(NO_COMPETITION);
    await settle();
    listed = ['a', 'b', 'c', 'new'];
    void store.view('new');
    await settle();
    void store.view(NO_COMPETITION);
    lists[0]!();
    await settle();
    expect(store.id).toBe('new');
    // Asked for at once: it does not wait for the older one, which may hang.
    expect(lists).toHaveLength(2);
    void store.refreshReader();
    await settle();
    // The older one coming in has not made room for a third.
    expect(lists).toHaveLength(2);
    lists[1]!();
    await settle();
    expect(store.value?.id).toBe('new');
  });

  it('an older list that comes in last does not replace the newer one', async () => {
    const lists = holdLists();
    const store = await load();
    void store.view(NO_COMPETITION);
    await settle();
    listed = ['a', 'b', 'c', 'new'];
    void store.view('new');
    await settle();
    lists[1]?.();
    await settle();
    expect(store.value?.id).toBe('new');
    lists[0]!();
    await settle();
    expect(store.value?.id).toBe('new');
  });

  it('the same address again waits for the list already asked for', async () => {
    const lists = holdLists();
    const store = await load();
    listed = ['a', 'new'];
    void store.view('new');
    await settle();
    // Brickregister navigates for every character typed in its search.
    void store.view('new');
    void store.view('new');
    await settle();
    expect(lists).toHaveLength(1);
    lists[0]!();
    await settle();
    expect(store.value?.id).toBe('new');
  });

  it('a refresh after a change asks again, and the polls wait for that one', async () => {
    const lists = holdLists();
    const store = await load();
    void store.view(NO_COMPETITION);
    await settle();
    listed = ['a', 'b', 'c', 'new'];
    void store.refreshList();
    void store.pollList();
    await settle();
    expect(lists).toHaveLength(2);
    lists[0]!();
    await settle();
    void store.pollList();
    await settle();
    expect(lists).toHaveLength(2);
    lists[1]!();
    await settle();
    expect(store.list.map((c) => c.id)).toContain('new');
  });

  it('one already deleted that the old list still has leaves none chosen, not another one', async () => {
    const store = await load();
    await store.view('a');
    listed = ['a', 'c'];
    await store.view('b');
    await store.view(NO_COMPETITION);
    await store.refreshList();
    await store.refreshReader();
    expect(store.id).toBeNull();
  });

  it('one deleted in another tab leaves none chosen, not another one', async () => {
    const store = await load();
    await store.view('a');
    await store.view('b');
    await store.view(NO_COMPETITION);
    await store.refreshList();
    listed = ['a', 'c'];
    await store.refreshList();
    await store.refreshReader();
    expect(store.id).toBeNull();
    expect(store.value).toBeNull();
  });
});

describe('the readers', () => {
  it('a claim that failed for another reason than permission is tried again', async () => {
    reader = null;
    claimStatus = 500;
    const store = await load();
    await store.view(NO_COMPETITION);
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
    await store.view(NO_COMPETITION);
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
    await store.view(NO_COMPETITION);
    await store.view('b');
    await store.refreshReader();
    expect(store.canSwitch).toBe(false);
    expect(claims).toEqual(['b']);
  });

  it('a failed claim is dropped once another page is on screen', async () => {
    reader = null;
    claimStatus = 500;
    const store = await load();
    await store.view(NO_COMPETITION);
    await store.view('b');
    await store.view(NO_COMPETITION);
    claims = [];
    await store.refreshReader();
    expect(claims).toEqual([]);
  });

  it('an old slow claim neither hides the current page nor overwrites its answer', async () => {
    reader = 'c';
    holdClaimFor = 'a';
    const store = await load();
    await store.view(NO_COMPETITION);
    void store.view('a');
    await settle();
    const onB = store.view('b');
    expect(store.id).toBe('b');
    expect(store.readerId).toBe('c');
    held!.answer('a');
    await onB;
    expect(store.readerId).toBe('c');
  });

  it('a refusal stays through a later server error', async () => {
    claimStatus = 403;
    const store = await load();
    await store.view('b');
    claimStatus = 500;
    await store.view('c');
    await store.refreshReader();
    expect(store.canSwitch).toBe(false);
  });

  it('two slow reads: the later question decides', async () => {
    claimStatus = 403;
    reader = 'b';
    const store = await load();
    holdReads = true;
    void store.view('a');
    await settle();
    reader = 'a';
    void store.view('b');
    await settle();
    holdReads = false;
    // The newest answers first, where there is more than one on its way.
    for (const answer of heldReads.reverse()) {
      answer();
      await settle();
    }
    await settle();
    expect(store.readerId).toBe('a');
  });

  it('a slow "Byt hit" does not hide a switch made elsewhere since', async () => {
    const store = await load();
    await store.view('b');
    holdSwitch = true;
    void store.set('b');
    await settle();
    reader = 'c';
    void store.refreshReader();
    await settle();
    heldSwitch!();
    await settle();
    expect(store.readerId).toBe('c');
  });

  it('a request that hangs is given up, and the next one asks again', async () => {
    const store = await load();
    await store.refreshList();
    const givenUp = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(givenUp.signal);
    holdReads = true;
    void store.refreshReader();
    await settle();
    holdReads = false;
    givenUp.abort();
    // With the queue free, a switch goes through.
    await Promise.race([
      store.set('b'),
      new Promise((_, no) => setTimeout(() => no(new Error('still waiting')), 500)),
    ]);
    await settle();
    expect(store.readerId).toBe('b');
    expect(AbortSignal.timeout).toHaveBeenCalled();
  });

  it('are unknown, not "none", until one read has answered', async () => {
    readFails = true;
    const store = await load();
    await store.view(NO_COMPETITION);
    expect(store.readerId).toBeUndefined();
    readFails = false;
    await store.refreshReader();
    expect(store.readerId).toBe('a');
  });

  it('the list is fetched again until it has their competition, and then no more', async () => {
    const store = await load();
    await store.view('a');
    listed = ['a', 'b', 'c', 'new'];
    reader = 'new';
    await store.refreshReader();
    listFails = true;
    await store.refreshReader();
    expect(store.reader).toBeNull();
    listFails = false;
    await store.refreshReader();
    expect(store.reader?.id).toBe('new');
    listCalls = 0;
    await store.refreshReader();
    expect(listCalls).toBe(0);
  });

  it('none: the opened competition takes them, also when it was there before', async () => {
    const store = await load();
    await store.view('b');
    // The readers' competition is deleted in another tab.
    reader = null;
    await store.refreshReader();
    expect(store.readerId).toBe('b');
  });

  it('none: an address that the list says does not exist asks for nothing', async () => {
    reader = null;
    const store = await load();
    await store.view('nope');
    claims = [];
    await store.refreshReader();
    expect(claims).toEqual([]);
    expect(store.value).toBeNull();
  });
});
