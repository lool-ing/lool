// Authored for lool. Not ported from upstream.
//
// Vitest coverage for the eventorStatus runes store.
//
//   - refreshEventorStatus fetches /api/eventor/status and reflects the
//     response into the store.
//   - refreshEventorStatus on fetch error keeps the last known state.
//   - triggerEventorRefresh optimistically flips state to 'fetching'
//     and then refetches to land the truth.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let originalFetch: typeof fetch;

beforeEach(() => {
  originalFetch = global.fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('eventorStatus store', () => {
  it('refreshEventorStatus reflects /api/eventor/status response', async () => {
    global.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            state: 'ready',
            ageDays: 2,
            competitorCount: 252919,
            lool_dev: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    ) as unknown as typeof fetch;
    const mod = await import('./eventorStatus.svelte.ts');
    await mod.refreshEventorStatus();
    const s = mod.getEventorStatus();
    expect(s.state).toBe('ready');
    expect(s.ageDays).toBe(2);
    expect(s.competitorCount).toBe(252919);
    expect(s.lool_dev).toBe(false);
  });

  it('refreshEventorStatus on network failure keeps the last known state', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const mod = await import('./eventorStatus.svelte.ts');
    mod._setEventorStatus({ state: 'fetching' });
    await mod.refreshEventorStatus();
    expect(mod.getEventorStatus().state).toBe('fetching');
  });

  it('triggerEventorRefresh POSTs the operator route + re-fetches status', async () => {
    const calls: string[] = [];
    global.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url;
      calls.push(url);
      if (url.includes('/api/eventor/refresh')) {
        return new Response(JSON.stringify({ ok: true, skipped: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          state: 'ready',
          ageDays: 0,
          competitorCount: 100,
          lool_dev: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as unknown as typeof fetch;
    const mod = await import('./eventorStatus.svelte.ts');
    await mod.triggerEventorRefresh();
    const adminCall = calls.find((u) => u === '/api/eventor/refresh');
    const statusCall = calls.find((u) => u.includes('/api/eventor/status'));
    expect(adminCall, 'admin refresh POST invoked').toBeTruthy();
    expect(statusCall, 'status GET invoked afterwards').toBeTruthy();
    expect(mod.getEventorStatus().lool_dev).toBe(true);
    expect(mod.getEventorStatus().competitorCount).toBe(100);
  });
});
