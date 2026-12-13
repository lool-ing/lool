// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import type { StationClockEntry } from '#lib/api/client.ts';
import { clockRows, formatOffset } from './station-clock.ts';

const base = { uncertainty_ms: 40, clock_offset_min: 60 };
const check = (code: number, offset: number, at: number): StationClockEntry => ({
  ...base,
  event_type: 'station_clock_checked',
  station_code: code,
  offset_ms: offset,
  at_ms: at,
});
const set = (
  code: number,
  before: number,
  after: number | null,
  at: number,
  outcome: 'set' | 'unknown' = 'set'
): StationClockEntry => ({
  ...base,
  event_type: 'station_clock_set',
  station_code: code,
  offset_before_ms: before,
  offset_ms: after,
  outcome,
  at_ms: at,
});

describe('clockRows', () => {
  it('one row per control, by code, with its latest set and reading', () => {
    const rows = clockRows([check(45, 3_000, 1), set(45, 3_000, 20, 2), check(31, 100, 3)], 60);
    expect(rows.map((r) => [r.code, r.state])).toEqual([
      [31, 'agrees'],
      [45, 'agrees'],
    ]);
    expect(rows[0]!.set).toBeNull();
    expect(rows[1]!.set?.offset_before_ms).toBe(3_000);
  });

  it('an unconfirmed write is unknown, even when the read-back agrees, until read again', () => {
    expect(clockRows([set(31, 5_000, 10, 1, 'unknown')], 60)[0]!.state).toBe('unknown');
    const again = clockRows([set(31, 5_000, 10, 1, 'unknown'), check(31, 10, 2)], 60)[0]!;
    expect(again.state).toBe('agrees');
    // Not shown as set: the write was never confirmed.
    expect(again.set).toBeNull();
  });

  it('a competition clock moved since the reading moves the reading too', () => {
    const [row] = clockRows([set(31, 3_000, 20, 1)], 120);
    expect(row!.offset_ms).toBe(20 - 3_600_000);
    expect(row!.state).toBe('off');
  });

  it('a reading too uncertain to tell is unknown, not agrees', () => {
    const vague = { ...check(31, 100, 1), uncertainty_ms: 1_200 };
    expect(clockRows([vague], 60)[0]!.state).toBe('unknown');
  });

  it('a clock off by more than half a second is off', () => {
    expect(clockRows([check(31, -600, 1)], 60)[0]!.state).toBe('off');
  });
});

describe('formatOffset', () => {
  it('reads as seconds, minutes and hours', () => {
    expect(formatOffset(20, ',')).toBe('0,0 s');
    expect(formatOffset(2_040, ',')).toBe('+2,0 s');
    expect(formatOffset(-64_000, '.')).toBe('−1 min 4 s');
    expect(formatOffset(3_603_000, ',')).toBe('+1 h 0 min 3 s');
    expect(formatOffset(59_970, ',')).toBe('+1 min 0 s');
  });
});
