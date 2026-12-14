// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import type { StationClockEntry } from '#lib/api/client.ts';
import {
  autoSet,
  clockRows,
  codesDone,
  formatOffset,
  roleOf,
  type AutoDeps,
  type AutoNote,
} from './station-clock.ts';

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

  it('one row per unit: two with one code stay apart, an old entry without a unit too', () => {
    const unit = (e: StationClockEntry, serial: number) => ({
      ...e,
      serial_number: serial,
      mode: 0x32,
    });
    const rows = clockRows(
      [check(31, 900, 1), unit(set(31, 5_000, 10, 2), 7), unit(check(31, -2_000, 3), 8)],
      60,
      [31]
    );
    expect(rows.map((r) => [r.serial, r.state])).toEqual([
      [null, 'off'],
      [7, 'agrees'],
      [8, 'off'],
    ]);
    // The unit read last with the code decides it.
    expect(codesDone(rows, [31])).toBe(0);
    expect(codesDone(clockRows([unit(set(31, 5_000, 10, 2), 7)], 60, [31, 45]), [31, 45])).toBe(1);
  });

  it('a set that lost track of the code stays with its unit; with neither, with none', () => {
    const lost = { ...set(31, 0, null, 2, 'unknown'), station_code: null, serial_number: 7 };
    const rows = clockRows([{ ...check(31, 10, 1), serial_number: 7 }, lost], 60);
    expect(rows.map((r) => [r.code, r.serial, r.state])).toEqual([[31, 7, 'unknown']]);
    expect(clockRows([{ ...lost, serial_number: null }], 60)).toEqual([]);
  });
});

describe('roleOf', () => {
  it('reads the role from the low four bits of the mode', () => {
    expect([0x32, 0x72, 0x03, 0x34, 0x07, 0x0a, 0x05, null].map(roleOf)).toEqual([
      'control',
      'control',
      'start',
      'finish',
      'clear',
      'check',
      'readout',
      'control',
    ]);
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

/** A reader with one unit at a time on it (or none), driven by `script`:
 * after each pause the script may take the unit away or lay another.
 * `r.answers` are answered first, one per request, in place of the reader. */
function reader(script: (pauses: number, r: Reader) => void) {
  const r: Reader = { on: null, result: 'set', answers: [] };
  const calls: string[] = [];
  const done: number[] = [];
  const notes: AutoNote[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let pauses = 0;
  let stop = false;
  const call = async <T>(name: string, fn: () => T): Promise<T | string> => {
    calls.push(name);
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await Promise.resolve();
    inFlight--;
    return r.answers.shift() ?? fn();
  };
  const deps: AutoDeps = {
    set: (expect) =>
      call(expect === undefined ? 'set' : `set ${expect}`, () => {
        if (!r.on) return 'station_asleep';
        if (expect !== undefined && expect !== r.on.serial) return 'station_changed';
        if (r.result !== 'off') r.on.off = 10;
        const unknown = r.result === 'unknown';
        const e = set(r.on.code, 0, unknown ? null : r.on.off, pauses, unknown ? 'unknown' : 'set');
        return { ...e, serial_number: r.on.serial };
      }),
    probe: () => call('probe', () => r.on?.serial ?? 'station_asleep'),
    sleep: async () => {
      pauses++;
      script(pauses, r);
    },
    running: () => !stop,
    note: (n) => notes.push(n),
    done: (e) => done.push(e.station_code!),
  };
  return { r, deps, calls, done, notes, maxInFlight: () => maxInFlight, stop: () => (stop = true) };
}
interface Reader {
  on: { code: number; serial: number; off: number } | null;
  /** How a set leaves the clock: 'set' agrees, 'unknown', or 'off'. */
  result: 'set' | 'unknown' | 'off';
  answers: string[];
}
const unit31 = () => ({ code: 31, serial: 1, off: 5_000 });

describe('autoSet', () => {
  it('sets each unit once, waits while it lies there, and takes the next', async () => {
    const rd = reader((n, r) => {
      if (n === 3) r.on = null; // 31 taken away
      if (n === 5) r.on = { code: 32, serial: 2, off: -3_000 };
      if (n === 8) rd.stop();
    });
    rd.r.on = unit31();
    expect(await autoSet(rd.deps)).toBe('stopped');
    expect(rd.done).toEqual([31, 32]);
    expect(rd.calls.filter((c) => c === 'set')).toHaveLength(2 + 1); // 31, the empty reader, 32
    expect(rd.notes).toContainEqual({ kind: 'place' });
    expect(rd.maxInFlight()).toBe(1);
  });

  it('another unit found in place of the one set is set, and only it', async () => {
    const rd = reader((n, r) => {
      if (n === 1) r.on = { code: 32, serial: 2, off: 4_000 };
      if (n === 2) rd.stop();
    });
    rd.r.on = unit31();
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['set', 'probe', 'set 2']);
    expect(rd.done).toEqual([31, 32]);
  });

  it('the unit just set, laid on again: no second beep', async () => {
    const rd = reader((n, r) => {
      if (n === 1) r.on = null;
      if (n === 2) r.on = unit31();
      if (n === 3) rd.stop();
    });
    rd.r.on = unit31();
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['set', 'probe', 'set']);
    expect(rd.done).toEqual([31]);
  });

  it.each(['station_changed', 'not_written'])(
    'a set answered %s wrote nothing: it goes on',
    async (answer) => {
      const rd = reader((n) => n === 1 && rd.stop());
      rd.r.on = unit31();
      rd.r.answers = [answer];
      await autoSet(rd.deps);
      expect(rd.notes).toContainEqual({ kind: 'adjust' });
      expect(rd.calls).toEqual(['set']);
      rd.r.answers = [];
    }
  );

  it('a set not confirmed stops it: no read, no second set, no beep', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.r.result = 'unknown';
    const end = await autoSet(rd.deps);
    expect(end).toMatchObject({ set: { station_code: 31, outcome: 'unknown' } });
    expect(rd.calls).toEqual(['set']);
    expect(rd.done).toEqual([]);
  });

  it('a set that does not agree stops it, without a beep', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.r.result = 'off';
    expect(await autoSet(rd.deps)).toMatchObject({ set: { station_code: 31 } });
    expect(rd.calls).toEqual(['set']);
    expect(rd.done).toEqual([]);
  });

  it.each(['log_failed', 'failed', 'reader_mode', 'several_readers', 'no_reader'])(
    'a set answered %s stops it: the write may have happened',
    async (error) => {
      const rd = reader(() => {});
      rd.r.on = unit31();
      rd.r.answers = [error];
      expect(await autoSet(rd.deps)).toEqual({ error });
      expect(rd.calls).toEqual(['set']);
      expect(rd.done).toEqual([]);
    }
  );

  it('a probe that fails keeps the unit it set: no second set', async () => {
    const rd = reader((n) => n === 4 && rd.stop());
    rd.r.on = unit31();
    rd.deps.done = (e) => {
      rd.done.push(e.station_code!);
      rd.r.answers = ['clock_failed', 'failed'];
    };
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['set', 'probe', 'probe', 'probe']);
    expect(rd.done).toEqual([31]);
  });

  it('a probe with the reader in doubt stops it', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.deps.done = () => (rd.r.answers = ['reader_mode']);
    expect(await autoSet(rd.deps)).toEqual({ error: 'reader_mode' });
    expect(rd.calls).toEqual(['set', 'probe']);
  });

  it('nothing answering for long: it stops by itself', async () => {
    const rd = reader(() => {});
    expect(await autoSet(rd.deps, { pauseMs: 0, maxIdle: 4 })).toBe('idle');
    expect(rd.notes).toContainEqual({ kind: 'adjust' });
  });

  it('no request after stop', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.deps.done = () => rd.stop();
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['set']);
  });
});
