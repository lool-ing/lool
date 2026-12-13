// Authored for lool. Not ported from upstream.
//
// ADR-0011 rule 3: a card whose direct entry was cancelled stays on the
// desk with "Anmäl bricka N", which opens it again, until it is bound or
// another card is read.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

type Opts = { onCardRead: (card: number, hint: string | null, c: 'known' | 'unknown') => void };
const captured: { opts: Opts | null } = { opts: null };

vi.mock('#lib/services/cardSubscription.ts', () => ({
  createCardSubscription: (opts: Opts) => {
    captured.opts = opts;
    return { connect: () => {}, disconnect: () => {} };
  },
}));

import RegistrationView from './RegistrationView.svelte';

describe('RegistrationView — a cancelled card stays', () => {
  let component: ReturnType<typeof mount> | null = null;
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
  const q = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

  it('offers the cancelled card again until another card is read', async () => {
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('/entries')
        ? { card_number: 1, clock_offset_min: 60, runners: [] }
        : { classes: [], suggestions: [], hit: false, competitors: [] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(RegistrationView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    captured.opts!.onCardRead(8100002, null, 'unknown');
    await settle();
    q('walkup-cancel')!.click();
    await settle();
    expect(q('walkup-modal')).toBeNull();
    expect(q('reg-reopen')!.textContent).toContain('Anmäl bricka 8100002');

    q('reg-reopen')!.click();
    await settle();
    expect((q('walkup-card') as HTMLInputElement).value).toBe('8100002');
    q('walkup-cancel')!.click();
    await settle();
    expect(q('reg-reopen')).not.toBeNull();

    // Another card: the new one is in hand, the old one is not offered.
    captured.opts!.onCardRead(8100003, null, 'unknown');
    await settle();
    q('walkup-cancel')!.click();
    await settle();
    expect(q('reg-reopen')!.textContent).toContain('8100003');
    expect(q('reg-reopen')!.textContent).not.toContain('8100002');
  });

  it('a cancelled card bound meanwhile at another desk opens as the runner it is', async () => {
    let bound = false;
    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('card_number=')
        ? {
            competitors: bound
              ? [{ id: 'k1', name: 'Bo Berg', club: null, class_id: 'x', card_number: 8100002 }]
              : [],
          }
        : url.includes('/entries')
          ? { card_number: 1, clock_offset_min: 60, runners: [] }
          : { classes: [], suggestions: [], hit: false, competitors: [] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    component = mount(RegistrationView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    captured.opts!.onCardRead(8100002, null, 'unknown');
    await settle();
    q('walkup-cancel')!.click();
    await settle();
    bound = true;
    q('reg-reopen')!.click();
    await settle();
    expect(q('walkup-modal')).toBeNull();
    expect(q('reg-known-banner')!.textContent).toContain('Bo Berg');
  });
});
