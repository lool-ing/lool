// Authored for lool. Not ported from upstream.
//
// A second import says apart what it skipped: already imported, or a
// runner with the same name.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

import ImportRunnersView from './ImportRunnersView.svelte';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};

describe('ImportRunnersView — skipped runners', () => {
  let component: ReturnType<typeof mount> | null = null;

  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('counts runners with the same name on a line of their own', async () => {
    global.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = String(url).endsWith('/import') && init?.method === 'POST';
      return new Response(
        JSON.stringify(
          body
            ? {
                kind: 'EntryList',
                competitors_created: 0,
                classes_missing: [],
                competitors_skipped_duplicate: 3,
                skipped: [
                  { reason: 'duplicate_person' },
                  { reason: 'duplicate_name', name: 'Bo Berg' },
                  { reason: 'duplicate_name', name: 'Eva Ek' },
                ],
                auto_bound: [],
              }
            : {}
        ),
        { status: body ? 201 : 200, headers: { 'content-type': 'application/json' } }
      );
    }) as unknown as typeof fetch;
    component = mount(ImportRunnersView, {
      target: document.body,
      props: { competitionId: 'c1' },
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('[data-testid="import-upload-input"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['<x/>'], 'e.xml')] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      flushSync();
      expect(document.querySelector('[data-testid="import-result"]')).not.toBeNull();
    });
    const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent;
    expect(text('import-skipped')).toContain('1 löpare hoppade över');
    expect(text('import-skipped-name')).toContain('2 hoppades över: samma namn (Bo Berg, Eva Ek)');
  });
});
