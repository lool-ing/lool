// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import type { StationClockEntry } from '#lib/api/client.ts';
import { autoSet, clockRows, formatOffset, type AutoDeps, type AutoNote } from './station-clock.ts';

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

  it("lists the courses' controls before they are read", () => {
    const rows = clockRows([check(31, 20, 1)], 60, [31, 45]);
    expect(rows.map((r) => [r.code, r.state])).toEqual([
      [31, 'agrees'],
      [45, 'todo'],
    ]);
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

/** A reader with one control at a time on it (or none), driven by `script`:
 * after each pause the script may take the control away or lay another. */
function reader(script: (pauses: number, r: { on: { code: number; off: number } | null }) => void) {
  const r = { on: null as { code: number; off: number } | null };
  const calls: string[] = [];
  const done: number[] = [];
  const notes: AutoNote[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let pauses = 0;
  let stop = false;
  /** How a set leaves the clock: 'set' agrees, 'unknown', or 'off'. */
  let setResult: 'set' | 'unknown' | 'off' = 'set';
  const call = async <T>(name: string, fn: () => T): Promise<T> => {
    calls.push(name);
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await Promise.resolve();
    inFlight--;
    return fn();
  };
  const deps: AutoDeps = {
    post: (action) =>
      call(action, () => {
        if (!r.on) return 'station_asleep';
        if (action === 'set' && setResult !== 'off') r.on.off = 10;
        if (action === 'set') {
          return set(
            r.on.code,
            0,
            setResult === 'unknown' ? null : r.on.off,
            pauses,
            setResult === 'unknown' ? 'unknown' : 'set'
          );
        }
        return check(r.on.code, r.on.off, pauses);
      }),
    probe: () =>
      call('probe', () =>
        r.on
          ? { station_code: r.on.code, offset_ms: r.on.off, uncertainty_ms: 40 }
          : 'station_asleep'
      ),
    sleep: async () => {
      pauses++;
      script(pauses, r);
    },
    running: () => !stop,
    note: (n) => notes.push(n),
    done: (e) => done.push(e.station_code),
  };
  return {
    r,
    deps,
    calls,
    done,
    notes,
    maxInFlight: () => maxInFlight,
    stop: () => (stop = true),
    setResult: (v: typeof setResult) => (setResult = v),
  };
}

describe('autoSet', () => {
  it('sets each control once, waits while it lies there, and takes the next', async () => {
    const rd = reader((n, r) => {
      if (n === 3) r.on = null; // 31 taken away
      if (n === 5) r.on = { code: 32, off: -3_000 };
      if (n === 8) rd.stop();
    });
    rd.r.on = { code: 31, off: 5_000 };
    expect(await autoSet(rd.deps)).toBe('stopped');
    expect(rd.done).toEqual([31, 32]);
    expect(rd.calls.filter((c) => c === 'set')).toHaveLength(2 + 1); // 31, the empty reader, 32
    expect(rd.notes).toContainEqual({ kind: 'swap', code: 31 });
    expect(rd.notes).toContainEqual({ kind: 'place' });
    expect(rd.maxInFlight()).toBe(1);
  });

  it('an unknown set is read again, not set again', async () => {
    const rd = reader((n) => n === 1 && rd.stop());
    rd.r.on = { code: 31, off: 5_000 };
    rd.setResult('unknown');
    await autoSet(rd.deps);
    expect(rd.calls.slice(0, 2)).toEqual(['set', 'check']);
    expect(rd.done).toEqual([31]);
  });

  it('a control that will not agree stops after three sets, without a beep', async () => {
    const rd = reader(() => {});
    rd.r.on = { code: 31, off: 5_000 };
    rd.setResult('off');
    expect(await autoSet(rd.deps)).toEqual({ gaveUp: 31 });
    expect(rd.calls.filter((c) => c === 'set')).toHaveLength(3);
    expect(rd.done).toEqual([]);
  });

  it('nothing answering for long: it stops by itself', async () => {
    const rd = reader(() => {});
    expect(await autoSet(rd.deps, { pauseMs: 0, maxSets: 3, maxIdle: 4 })).toBe('idle');
    expect(rd.notes).toContainEqual({ kind: 'adjust' });
  });

  it('no request after stop', async () => {
    const rd = reader(() => {});
    rd.r.on = { code: 31, off: 5_000 };
    rd.deps.done = () => rd.stop();
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['set']);
  });
});
