// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';

import { raceName } from './raceName.ts';

describe('raceName', () => {
  it.each([
    ['Byns OK:s Skinkloppet 2026', 'Skinkloppet'],
    ['Marsipangrisloppet 2025', 'Marsipangrisloppet'],
    ['Tomtens Jul-OL', 'Tomtens Jul-OL'],
    ['Gissa din tid', 'Gissa din tid'],
    ['2026', '2026'],
    ['  Skinkrace ', 'Skinkrace'],
  ])('%s is %s in the menu', (name, short) => {
    expect(raceName(name)).toBe(short);
  });
});
