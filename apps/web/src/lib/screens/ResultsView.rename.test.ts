// Authored for lool. Not ported from upstream.
//
// A class renamed while the results are shown: the live push carries the
// new name, and the tabs follow it.

import { describe, it, expect, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import ResultsView from './ResultsView.svelte';

let push: (env: unknown) => void;
vi.mock('#lib/ws/client.ts', () => ({
  WsClient: class {
    constructor(_url: string, onMessage: (env: unknown) => void) {
      push = onMessage;
    }
    preSubscribe(): void {}
    connect(): void {}
    close(): void {}
  },
}));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/') } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));

describe('ResultsView', () => {
  it('shows a class under its new name after a live push', async () => {
    global.fetch = vi.fn(async (input: string | URL | Request) =>
      Response.json(
        String(input).endsWith('/results')
          ? { competition_id: 'c1', classes: [] }
          : {
              competition: { id: 'c1', name: 'Test', date: '2026-12-12' },
              classes: [{ id: 'k', competition_id: 'c1', name: 'Gul' }],
              courses: [],
            }
      )
    ) as unknown as typeof fetch;
    const component = mount(ResultsView, {
      target: document.body,
      props: { competitionId: 'c1' },
    });
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 12; i++) await tick();
      await new Promise((r) => setTimeout(r, 0));
      flushSync();
    };
    await settle();
    await settle();
    expect(document.body.textContent).toContain('Gul');
    push({
      type: 'results_update',
      payload: { class_id: 'k', class_name: 'Gul 2,4 km', rows: [] },
    });
    await settle();
    expect(document.body.textContent).toContain('Gul 2,4 km');
    void unmount(component);
  });
});
