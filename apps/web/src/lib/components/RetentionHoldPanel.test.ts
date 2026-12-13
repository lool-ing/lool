// Authored for lool. Not ported from upstream.
//
// RetentionHoldPanel: the secretariat holds a competition's personal data
// as evidence with a reason, and releases it by hand.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import RetentionHoldPanel from './RetentionHoldPanel.svelte';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};
const q = <T extends Element>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const type = (el: HTMLInputElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('RetentionHoldPanel', () => {
  let component: ReturnType<typeof mount> | null = null;
  let puts: Array<Record<string, unknown>>;

  const open = (since: number | null) => {
    component = mount(RetentionHoldPanel, {
      target: document.body,
      props: { competitionId: 'c1', since },
    });
  };

  beforeEach(() => {
    puts = [];
    global.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      puts.push(body);
      return new Response(
        JSON.stringify({
          retention_hold_since_ms: body['hold'] === true ? 1_700_000_000_000 : null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('a hold needs a reason; then it is sent and shown', async () => {
    open(null);
    await settle();
    q<HTMLButtonElement>('hold-set')!.click();
    await settle();
    expect(puts).toEqual([]);
    expect(q('hold-reason-error')).not.toBeNull();
    type(q<HTMLInputElement>('hold-reason')!, 'Protest H21');
    q<HTMLButtonElement>('hold-set')!.click();
    await settle();
    expect(puts).toEqual([{ hold: true, reason: 'Protest H21' }]);
    expect(q('hold-since')).not.toBeNull();
  });

  it('a held competition is released by hand', async () => {
    open(1_700_000_000_000);
    await settle();
    type(q<HTMLInputElement>('hold-reason')!, 'Avgjord');
    q<HTMLButtonElement>('hold-release')!.click();
    await settle();
    expect(puts).toEqual([{ hold: false, reason: 'Avgjord' }]);
    expect(q('hold-since')).toBeNull();
  });
});
