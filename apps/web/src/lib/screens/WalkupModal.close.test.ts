// Authored for lool. Not ported from upstream.
//
// ADR-0011 rule 3, nothing goes without a trace: a tap outside the
// direct-entry modal does not close it while it holds a card, on the
// "anmäld?" search step as on the form. Only Avbryt does.

import { describe, it, expect, vi, afterEach, type Mock } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import WalkupModal from './WalkupModal.svelte';
import type { ClassDTO } from '@lool-ing/shared-types';

const COMP = '00000000-0000-4000-8000-00000000c001';
const H21 = '00000000-0000-4000-8000-0000000000a1';
const CLASSES: ClassDTO[] = [
  {
    id: H21,
    competition_id: COMP,
    name: 'H21',
    short_name: null,
    no_timing: false,
    start_method: 'auto',
  },
];

function edge(enteredRunners: unknown[]): void {
  global.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const body = url.includes('/entries')
      ? { card_number: 8100002, clock_offset_min: 60, runners: enteredRunners }
      : { suggestions: [], hit: false, competitors: [] };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};
const q = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

describe('WalkupModal — closing', () => {
  let component: ReturnType<typeof mount> | null = null;
  let onClose: Mock<(saved: boolean) => void>;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });
  const open = async () => {
    onClose = vi.fn<(saved: boolean) => void>();
    component = mount(WalkupModal, {
      target: document.body,
      props: { cardNumber: 8100002, competitionId: COMP, classes: CLASSES, onClose },
    });
    await settle();
  };

  it('a tap outside keeps the search step and its card', async () => {
    edge([
      {
        competitor_id: 'r1',
        name: 'Eva Ek',
        club: null,
        class_id: H21,
        class_name: 'H21',
        card_number: 8100001,
        start_time_ms: null,
        missing: null,
        extra: null,
        start_diff_ms: null,
        suggested: true,
      },
    ]);
    await open();
    q('walkup-overlay')!.click();
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(q('walkup-modal')).not.toBeNull();
  });

  it('a tap outside keeps the form and its card, with nothing to confirm', async () => {
    edge([]);
    await open();
    q('walkup-overlay')!.click();
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect((q('walkup-card') as HTMLInputElement).value).toBe('8100002');
    expect(q('walkup-discard-confirm')).toBeNull();
  });

  it('Avbryt is there while the entries load', async () => {
    edge([]);
    const real = global.fetch;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes('/entries') ? new Promise<Response>(() => {}) : real(input, init)
    ) as unknown as typeof fetch;
    await open();
    q('walkup-cancel')!.click();
    await settle();
    expect(onClose.mock.calls).toEqual([[false]]);
  });

  it('Avbryt closes', async () => {
    edge([]);
    await open();
    q('walkup-cancel')!.click();
    await settle();
    expect(onClose.mock.calls).toEqual([[false]]);
  });
});
