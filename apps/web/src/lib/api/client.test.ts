// Authored for lool. Not ported from upstream.
//
// A LAN helper without an event code who opens a screen whose read needs
// one (readout, hired cards, Eventor lookup) is sent to /access instead of
// an empty screen.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const assign = vi.fn();
vi.stubGlobal('window', { location: { assign } });

const { ApiError, getFikaPaces, getReadout, startRace } = await import('./client.ts');

const answer = (status: number, body: unknown) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
  ) as unknown as typeof fetch;

describe('apiFetch: a read that needs an event code', () => {
  beforeEach(() => assign.mockClear());

  it('403 event_code_required on a read → /access, and the caller still gets the error', async () => {
    global.fetch = answer(403, { error: 'event_code_required' });
    await expect(getReadout('c1')).rejects.toBeInstanceOf(ApiError);
    expect(assign).toHaveBeenCalledWith('/access');
  });

  it("the fika desk's staff read stays: its board is public", async () => {
    global.fetch = answer(403, { error: 'event_code_required' });
    await expect(getFikaPaces('c1')).rejects.toBeInstanceOf(ApiError);
    await new Promise((r) => setTimeout(r, 20));
    expect(assign).not.toHaveBeenCalled();
  });

  it('other refusals and writes stay where they are', async () => {
    global.fetch = answer(403, { error: 'secretariat_required' });
    await expect(getReadout('c1')).rejects.toBeInstanceOf(ApiError);
    global.fetch = answer(403, { error: 'event_code_required' });
    await expect(startRace('c1')).rejects.toBeInstanceOf(ApiError);
    await new Promise((r) => setTimeout(r, 20));
    expect(assign).not.toHaveBeenCalled();
  });
});
