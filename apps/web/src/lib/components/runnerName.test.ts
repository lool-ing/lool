// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import { eventorFullName, matchesWords } from './runnerName.ts';

describe('runner names', () => {
  it('names a runner from Eventor "Given Family"', () => {
    expect(eventorFullName({ given_name: 'Bo', family_name: 'Berg' })).toBe('Bo Berg');
  });

  it('finds the words of a search in any order, also parts of them and across texts', () => {
    for (const q of ['Bo Berg', 'berg bo', 'ber b', 'Berg, Bo', ' bo  ', 'bo skogsby', '8100'])
      expect(matchesWords(q, 'Bo Berg', 'Skogsby OK', '8100001'), q).toBe(true);
    for (const q of ['Bo Ek', 'Berg Anna', 'Dalby'])
      expect(matchesWords(q, 'Bo Berg', 'Skogsby OK', null), q).toBe(false);
  });
});
