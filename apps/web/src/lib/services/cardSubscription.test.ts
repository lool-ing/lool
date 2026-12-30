// Authored for lool. Not ported from upstream.
//
// A card lookup that answers after the screen is gone does nothing: the
// screen that has taken its place may be for another competition (issue #37).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCardSubscription } from './cardSubscription.ts';

let sockets: Array<{ onmessage: ((ev: { data: string }) => void) | null }>;

beforeEach(() => {
  sockets = [];
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = class {
    onmessage = null;
    constructor() {
      sockets.push(this);
    }
    send(): void {}
    close(): void {}
  };
});

describe('cardSubscription', () => {
  for (const [how, settleLookup] of [
    ['answers', (ok: (v: unknown) => void) => ok({ isUnmatched: true, cardHolderHint: null })],
    ['fails', (_ok: unknown, no: (e: Error) => void) => no(new Error('offline'))],
  ] as const)
    it(`a lookup that ${how} after disconnect reports no card`, async () => {
      const onCardRead = vi.fn();
      let settleIt!: () => void;
      const sub = createCardSubscription({
        competitionId: 'a',
        onCardRead,
        classifyCard: () =>
          new Promise((ok, no) => (settleIt = () => settleLookup(ok as (v: unknown) => void, no))),
      });
      sub.connect();
      sockets[0]!.onmessage!({
        data: JSON.stringify({ type: 'card_read', payload: { card_number: 1234567 } }),
      });
      sub.disconnect();
      settleIt();
      await new Promise((r) => setTimeout(r));
      expect(onCardRead).not.toHaveBeenCalled();
    });
});
