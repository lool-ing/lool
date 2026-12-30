// Authored for lool. Not ported from upstream.
//
// The registration desk goes from competition A to B while card lookups for A
// are on their way (issue #37): A's cards never reach B's desk. The real
// subscription, over a fake socket.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import RegistrationView from './RegistrationView.svelte';

let sockets: Array<{ onmessage: ((ev: { data: string }) => void) | null }>;
/** Card lookups in A, answered by the test. */
let held: Array<(competitors: unknown[]) => void>;
let component: ReturnType<typeof mount> | null = null;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};
const q = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const read = (socket: number, card: number) =>
  sockets[socket]!.onmessage!({
    data: JSON.stringify({ type: 'card_read', payload: { card_number: card } }),
  });
const open = async (competitionId: string) => {
  component = mount(RegistrationView, { target: document.body, props: { competitionId } });
  await settle();
};

beforeEach(() => {
  sockets = [];
  held = [];
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = class {
    onmessage = null;
    constructor() {
      sockets.push(this);
    }
    send(): void {}
    close(): void {}
  };
  global.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body));
    if (url.includes('/a/') && url.includes('card_number='))
      return new Promise<Response>((resolve) =>
        held.push((competitors) => resolve(json({ competitors })))
      );
    if (url.includes('/entries'))
      return json({ card_number: 1, clock_offset_min: 60, runners: [] });
    return json({ classes: [], suggestions: [], hit: false, competitors: [] });
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  if (component) await unmount(component);
  component = null;
  document.body.innerHTML = '';
});

/** B's desk has its own card in hand and nothing waiting. */
async function expectOnlyBsCard(): Promise<void> {
  read(1, 8100009);
  await settle();
  expect((q('walkup-card') as HTMLInputElement).value).toBe('8100009');
  expect(document.querySelector('.reg-queue-count')).toBeNull();
}

describe('RegistrationView — from A to B', () => {
  it('two lookups for A that answer in B open and queue nothing there', async () => {
    await open('a');
    read(0, 8100001);
    read(0, 8100002);
    await settle();
    expect(held).toHaveLength(2);
    await unmount(component!);
    await open('b');
    for (const answer of held) answer([]);
    await settle();
    await expectOnlyBsCard();
  });

  it('the second lookup, for a card known in A, queues nothing in B', async () => {
    await open('a');
    for (const card of [8100001, 8100002]) {
      read(0, card);
      await settle();
      held.at(-1)!([{ id: 'k1', name: 'Eva Ek', club: null, class_id: 'x', card_number: card }]);
      await settle();
    }
    // Both known; the desk now asks who they are.
    expect(held).toHaveLength(4);
    await unmount(component!);
    await open('b');
    // Unbound meanwhile: the desk in A would take them as new.
    held[1]!([]);
    held[3]!([]);
    await settle();
    await expectOnlyBsCard();
  });

  it('cards waiting in A are not waiting in B', async () => {
    await open('a');
    for (const card of [8100001, 8100002, 8100003]) {
      read(0, card);
      await settle();
      held.at(-1)!([]);
      await settle();
    }
    expect(document.querySelector('.reg-queue-count')!.textContent).toBe('2');
    const a = component!;
    // The new desk is up before the old one is gone.
    await open('b');
    await unmount(a);
    await settle();
    expect(q('walkup-modal')).toBeNull();
    await expectOnlyBsCard();
  });
});
