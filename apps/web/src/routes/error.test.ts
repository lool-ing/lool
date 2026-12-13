// Authored for lool. Not ported from upstream.
//
// The 404 page jokes about the loo and links back to the start; other
// errors stay plain.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const gotoMock = vi.fn(async () => {});
const pageState: { status: number; error: { message: string } | null } = {
  status: 404,
  error: { message: 'Not Found' },
};
vi.mock('$app/state', () => ({ page: pageState }));
vi.mock('$app/navigation', () => ({ goto: gotoMock }));

const { default: ErrorPage } = await import('./+error.svelte');

describe('+error.svelte', () => {
  let c: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (c) void unmount(c);
    c = null;
    document.body.innerHTML = '';
  });
  const render = async () => {
    c = mount(ErrorPage, { target: document.body });
    await tick();
    flushSync();
  };

  it('404: loo joke and a button back to the start', async () => {
    pageState.status = 404;
    await render();
    expect(document.body.textContent).toContain('Bajamajorna står vid starten');
    document.querySelector<HTMLButtonElement>('[data-testid="error-back"]')!.click();
    expect(gotoMock).toHaveBeenCalledWith('/');
  });

  it('other errors: plain message, no joke', async () => {
    pageState.status = 500;
    pageState.error = { message: 'boom' };
    await render();
    expect(document.body.textContent).not.toContain('Bajamajorna');
    expect(document.querySelector('[data-testid="error-message"]')?.textContent).toBe('boom');
  });
});
