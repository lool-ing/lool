// Authored for lool. Not ported from upstream.
//
// Auto-fika (ADR-0019): how often a guest is served, what, and when.

import { describe, it, expect } from 'vitest';
import { autoRunning, intervalMs, pickItem } from './autoFika.ts';

describe('autoFika', () => {
  it('a faster runner is served more often, within 60–180 s', () => {
    expect(intervalMs(420)).toBe(84_000); // 7:00 min/km
    expect(intervalMs(600)).toBe(120_000);
    expect(intervalMs(200)).toBe(60_000);
    expect(intervalMs(1500)).toBe(180_000);
  });

  it('no prognosis gives the middle rate', () => {
    expect(intervalMs(null)).toBe(120_000);
  });

  it('pepparkaka is the most common, every item can come', () => {
    const picks = Array.from({ length: 7 }, (_, i) => pickItem((i + 0.5) / 7));
    expect(picks).toEqual([
      'pepparkaka',
      'pepparkaka',
      'pepparkaka',
      'grot',
      'glogg',
      'mandlar_russin',
      'lussebulle',
    ]);
  });

  it('runs from the start and six hours on, never before', () => {
    expect(autoRunning(null, 1_000)).toBe(false);
    expect(autoRunning(2_000, 1_000)).toBe(false);
    expect(autoRunning(1_000, 1_000)).toBe(true);
    expect(autoRunning(0, 6 * 3_600_000)).toBe(false);
  });
});
