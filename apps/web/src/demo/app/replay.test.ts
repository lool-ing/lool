// Authored for lool. Not ported from upstream.
//
// The app demo's stand-in for the server (replay.ts): GETs answered from
// the step shown, with their shared parts put back, anything not recorded
// counted as a miss, every write refused as read-only, and the step's
// WebSocket envelopes sent to the sockets that asked for their channel.

import { describe, expect, it, vi } from 'vitest';
import { installReplay, type DemoRecording } from './replay.ts';

const rec: DemoRecording = {
  competition_id: 'c1',
  nodes: [{ rows: ['shared'] }],
  bodies: [
    { n: 0, part: { $r: 0 } },
    { n: 1 },
    { type: 'card_read', payload: { card_number: 7 }, channel: 'readout:c1' },
    { type: 'results_update', payload: {}, channel: 'results:c1' },
  ],
  steps: [
    { at_ms: 0, get: { '/api/a': [200, 0] }, ws: [] },
    { at_ms: 1, get: { '/api/a': [200, 1] }, ws: [2, 3] },
  ],
};

type Win = Pick<typeof globalThis, 'fetch' | 'WebSocket'>;

function fakeWindow(): { win: Win; realFetch: ReturnType<typeof vi.fn> } {
  const realFetch = vi.fn(async () => new Response('font'));
  const win = { fetch: realFetch, WebSocket: class {} } as unknown as Win;
  return { win, realFetch };
}

describe('installReplay', () => {
  it('answers a GET from the step shown, and counts what was not recorded', async () => {
    const { win } = fakeWindow();
    const replay = installReplay(rec, win);
    expect(await (await win.fetch('/api/a')).json()).toEqual({ n: 0, part: { rows: ['shared'] } });
    replay.next();
    expect(replay.step).toBe(1);
    expect(await (await win.fetch('/api/a')).json()).toEqual({ n: 1 });
    expect((await win.fetch('/api/b?x=1')).status).toBe(404);
    expect(replay.misses).toEqual(['GET /api/b?x=1']);
  });

  it('refuses a write as read-only without counting it a miss', async () => {
    const { win } = fakeWindow();
    const replay = installReplay(rec, win);
    const res = await win.fetch('/api/a', { method: 'POST', body: '{}' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: 'Demon sparar inget och skriver inte ut.',
      demo: true,
    });
    expect(replay.misses).toEqual([]);
  });

  it('lets anything outside /api through to the real fetch', async () => {
    const { win, realFetch } = fakeWindow();
    installReplay(rec, win);
    await win.fetch('./fonts/a.woff2');
    expect(realFetch).toHaveBeenCalledWith('./fonts/a.woff2', undefined);
  });

  it('sends a step’s envelopes to the sockets that asked for their channel', async () => {
    const { win } = fakeWindow();
    const replay = installReplay(rec, win);
    const ws = new win.WebSocket('ws://x/ws');
    const got: unknown[] = [];
    ws.onmessage = (ev: MessageEvent) => got.push(JSON.parse(ev.data as string));
    await new Promise<void>((r) => (ws.onopen = () => r()));
    expect(ws.readyState).toBe(1);
    ws.send(JSON.stringify({ type: 'hello', channels: ['readout:c1'], last_seen_seq: 0 }));
    replay.next();
    expect(got).toEqual([rec.bodies[2]]);
    // The last step stays the last.
    replay.next();
    expect(replay.step).toBe(1);
  });
});
