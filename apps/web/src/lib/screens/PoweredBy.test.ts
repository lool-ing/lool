// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PoweredBy from './PoweredBy.svelte';

describe('PoweredBy', () => {
  it('says "Drivs av ⅃ooL" and links nowhere', () => {
    const component = mount(PoweredBy, { target: document.body });
    flushSync();
    expect(document.body.textContent?.trim()).toBe('Drivs av ⅃ooL');
    expect(document.querySelector('a')).toBeNull();
    void unmount(component);
  });
});
