// Authored for lool. Not ported from upstream.
//
// The route keys the readout on the competition: a view left before its load
// answered connects nothing.

import { describe, it, expect, vi } from 'vitest';
import { mount, unmount } from 'svelte';

vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/competition/c1/readout') },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('#lib/services/cardSubscription.ts', () => ({
  createCardSubscription: () => ({ connect, disconnect: () => {} }),
}));

const { default: ReadoutView } = await import('./ReadoutView.svelte');

describe('ReadoutView', () => {
  it('a load that answers after the view is gone connects nothing', async () => {
    const release: Array<() => void> = [];
    global.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) =>
          release.push(() => resolve(new Response('{"error":"gone"}', { status: 404 })))
        )
    ) as unknown as typeof fetch;
    const view = mount(ReadoutView, { target: document.body, props: { competitionId: 'c1' } });
    await new Promise((r) => setTimeout(r));
    await unmount(view);
    release.forEach((r) => r());
    await new Promise((r) => setTimeout(r));
    expect(connect).not.toHaveBeenCalled();
  });
});
