// Authored for lool. Not ported from upstream.
//
// The reader poll (issue #37) runs every 2 s on every screen: it fetches the
// competition list only when the readers have moved.

import { describe, it, expect, vi } from 'vitest';
import { activeCompetition } from './activeCompetition.svelte.ts';

describe('refreshReader', () => {
  it('fetches the list once per move, also when the list lacks the competition', async () => {
    let reader = 'a';
    const fetch = vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(
            url.includes('active-competition') ? { competition_id: reader } : { competitions: [] }
          ),
          { status: 200 }
        )
    );
    global.fetch = fetch as unknown as typeof global.fetch;
    const lists = () => fetch.mock.calls.filter(([url]) => url === '/api/competitions').length;

    await activeCompetition.refreshReader();
    await activeCompetition.refreshReader();
    expect(lists()).toBe(1);
    reader = 'b';
    await activeCompetition.refreshReader();
    expect(lists()).toBe(2);
  });
});
