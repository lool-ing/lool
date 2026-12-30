// Authored for lool. Not ported from upstream.
//
// What the notice says on a screen waiting for cards (issue #37).

import { describe, it, expect, vi, afterEach } from 'vitest';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let remove: (() => void) | null = null;

afterEach(() => {
  remove?.();
  remove = null;
  document.body.innerHTML = '';
  sessionStorage.clear();
});

async function show(active: () => Response, claim: () => Response): Promise<string> {
  vi.resetModules();
  global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/competitions')
      return json({
        competitions: [
          { id: 'a', name: 'Etapp ett' },
          { id: 'b', name: 'Etapp två' },
        ],
      });
    return init?.method === 'POST' ? claim() : active();
  }) as unknown as typeof fetch;
  // After the reset, so the component and the mount share one runtime.
  const { flushSync, mount, tick, unmount } = await import('svelte');
  const { activeCompetition } = await import('../stores/activeCompetition.svelte.ts');
  const { default: Notice } = await import('./ReaderElsewhereNotice.svelte');
  await activeCompetition.init();
  await activeCompetition.view('b');
  const component = mount(Notice, { target: document.body, props: { competitionId: 'b' } });
  remove = () => void unmount(component);
  await tick();
  flushSync();
  return document.body.textContent ?? '';
}

describe('ReaderElsewhereNotice', () => {
  it('speaks of card reads only: ROC punches are stored whichever has the readers', async () => {
    const text = await show(
      () => json({ competition_id: 'a' }),
      () => json({ competition_id: 'a' })
    );
    expect(text).toContain('Etapp ett');
    expect(text).not.toMatch(/radio/i);
  });

  it('says nothing before who has the readers is known', async () => {
    const text = await show(
      () => json({ error: 'boom' }, 500),
      () => json({ error: 'boom' }, 500)
    );
    expect(text.trim()).toBe('');
  });

  it('after a failed claim offers the switch, not the operator computer', async () => {
    const text = await show(
      () => json({ competition_id: null }),
      () => json({ error: 'boom' }, 500)
    );
    expect(text).not.toContain('operatörsdatorn');
    expect(document.querySelector('[data-testid="readers-switch"]')).not.toBeNull();
  });

  it('a refused switch with server text says Något gick fel, never the text', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let posts = 0;
    await show(
      () => json({ competition_id: 'a' }),
      // The page's claim answers; the switch after it fails.
      () =>
        posts++ === 0
          ? json({ competition_id: 'a' })
          : json({ error: 'SQLITE_BUSY: database is locked' }, 500)
    );
    document.querySelector<HTMLElement>('[data-testid="readers-switch"]')!.click();
    await new Promise((r) => setTimeout(r));
    expect(document.body.textContent).toContain('Något gick fel');
    expect(document.body.textContent).not.toContain('SQLITE_BUSY');
    expect(log).toHaveBeenCalled();
  });
});
