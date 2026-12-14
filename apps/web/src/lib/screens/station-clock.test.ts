// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import type { StationClockEntry } from '#lib/api/client.ts';
import {
  autoSet,
  DUE_MS,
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
  outcome: 'set' | 'unverified' | 'unknown' = 'set'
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

  it('a set that lost track of the code stays with its unit; with neither, a row of its own', () => {
    const lost = { ...set(31, 0, null, 2, 'unknown'), station_code: null, serial_number: 7 };
    const rows = clockRows([{ ...check(31, 10, 1), serial_number: 7 }, lost], 60);
    expect(rows.map((r) => [r.code, r.serial, r.state])).toEqual([[31, 7, 'unknown']]);
    const alone = clockRows([{ ...lost, serial_number: null }], 60);
    expect(alone.map((r) => [r.code, r.serial, r.state])).toEqual([[null, null, 'unknown']]);
  });

  it('another unit laid on during a set is unknown too, however it read before', () => {
    const swapped = { ...set(31, 0, null, 3, 'unknown'), serial_number: 7, found_serial_number: 8 };
    const rows = clockRows([{ ...check(32, 10, 1), serial_number: 8 }, swapped], 60);
    expect(rows.map((r) => [r.code, r.serial, r.state])).toEqual([
      [31, 7, 'unknown'],
      [32, 8, 'unknown'],
    ]);
    // A spare never read before, with the code the library saw: it blocks that code.
    const spare = { ...swapped, found_serial_number: 9, found_station_code: 32 };
    const green = { ...set(32, 3_000, 10, 2), serial_number: 8 };
    const after = clockRows([green, spare], 60, [32]);
    expect(after.find((r) => r.serial === 9)?.code).toBe(32);
    expect(codesDone(after, [32])).toBe(0);
  });

  it('an uncertain set with only a code blocks it until every unit is read after it', () => {
    const green = { ...set(31, 5_000, 10, 2), serial_number: 7 };
    const vague = { ...set(31, 0, null, 3, 'unverified'), serial_number: null };
    const spare = { ...check(31, 20, 4), serial_number: 8 };
    expect(codesDone(clockRows([green, vague], 60, [31]), [31])).toBe(0);
    // The spare read later says nothing of unit 7, which the write may have reached.
    expect(codesDone(clockRows([green, vague, spare], 60, [31]), [31])).toBe(0);
    const again = { ...check(31, 10, 5), serial_number: 7 };
    expect(codesDone(clockRows([green, vague, spare, again], 60, [31]), [31])).toBe(1);
    expect(codesDone(clockRows([check(31, 4_000, 1), green], 60, [31]), [31])).toBe(1);
  });

  it('a unit laid on during a set loses its old role: it blocks the code it answered with', () => {
    const finish = { ...check(11, 10, 1), serial_number: 9, mode: 0x04 };
    const green = { ...set(31, 3_000, 10, 2), serial_number: 7, mode: 0x32 };
    const swapped = {
      ...set(31, 0, null, 3, 'unknown'),
      serial_number: 7,
      found_serial_number: 9,
      found_station_code: 31,
    };
    expect(codesDone(clockRows([finish, green, swapped], 60, [31]), [31])).toBe(0);
  });

  it('the unit read first in a swapped set loses its old role too', () => {
    const was = { ...check(31, 10, 1), serial_number: 7, mode: 0x04 }; // a finish once
    const spare = { ...set(31, 3_000, 10, 2), serial_number: 8, mode: 0x32 };
    const swapped = {
      ...set(31, 0, null, 3, 'unknown'),
      serial_number: 7,
      mode: null,
      found_serial_number: 32,
      found_station_code: 32,
    };
    expect(codesDone(clockRows([was, spare, swapped], 60, [31]), [31])).toBe(0);
  });

  it('the log order decides, not the time: a clock set back changes nothing', () => {
    const green = { ...set(31, 3_000, 10, 50), serial_number: 7 };
    const later = { ...check(31, 0, 40), serial_number: 7, offset_ms: null };
    expect(clockRows([green, later], 60, [31])[0]!.state).toBe('unknown');
  });

  it('a finish unit with a course code neither counts for the control nor hides it', () => {
    const finish = { ...check(31, 10, 2), serial_number: 9, mode: 0x04 };
    const rows = clockRows(
      [{ ...check(31, 4_500, 1), serial_number: 7, mode: 0x32 }, finish],
      60,
      [31, 45]
    );
    expect(codesDone(rows, [31, 45])).toBe(0);
    const onlyFinish = clockRows([finish], 60, [31]);
    expect(onlyFinish.map((r) => [r.serial, r.state])).toEqual([
      [null, 'todo'],
      [9, 'agrees'],
    ]);
  });
});

describe('rounds and age', () => {
  const round = (at: number) => ({ event_type: 'station_clock_round_started' as const, at_ms: at });
  const unit = (e: StationClockEntry, serial: number) => ({ ...e, serial_number: serial });

  it('a new round leaves earlier rows not done until set again in it', () => {
    const before = [unit(set(31, 4_000, 10, 1), 7), unit(set(32, 4_000, 10, 2), 8)];
    const rows = clockRows([...before, round(3)], 60, [31, 32]);
    expect(rows.map((r) => [r.code, r.state, r.at_ms])).toEqual([
      [31, 'earlier', 1],
      [32, 'earlier', 2],
    ]);
    expect(codesDone(rows, [31, 32])).toBe(0);
    const again = clockRows([...before, round(3), unit(set(31, 20, 10, 4), 7)], 60, [31, 32]);
    expect(again.map((r) => r.state)).toEqual(['agrees', 'earlier']);
    expect(codesDone(again, [31, 32])).toBe(1);
  });

  it('a set more than a day old is due, not agreeing; a wrong clock still reads off', () => {
    const now = 100 * DUE_MS;
    const rows = (at: number, off = 10) =>
      clockRows([unit(set(31, 4_000, off, at), 7)], 60, [31], now);
    expect(rows(now - DUE_MS - 1)[0]!.state).toBe('due');
    expect(rows(now - DUE_MS + 1)[0]!.state).toBe('agrees');
    expect(rows(now - 2 * DUE_MS, 3_000)[0]!.state).toBe('off');
    expect(codesDone(rows(now - DUE_MS - 1), [31])).toBe(0);
  });

  it('the latest agreeing reading decides, a check as well as a set', () => {
    const now = 100 * DUE_MS;
    const old = unit(set(31, 4_000, 10, now - 3 * DUE_MS), 7);
    const today = (off: number) =>
      clockRows([old, unit(check(31, off, now - 1_000), 7)], 60, [31], now);
    expect(today(10)[0]!.state).toBe('agrees');
    expect(codesDone(today(10), [31])).toBe(1);
    expect(today(3_000)[0]!.state).toBe('off');
    const oldCheck = [old, unit(check(31, 10, now - DUE_MS - 1), 7)];
    expect(clockRows(oldCheck, 60, [31], now)[0]!.state).toBe('due');
  });
});

describe('roleOf', () => {
  it('reads the role from the low four bits of the mode', () => {
    expect([0x32, 0x72, 0x03, 0x34, 0x07, 0x0a, 0x05, 0x0c, null].map(roleOf)).toEqual([
      'control',
      'control',
      'start',
      'finish',
      'clear',
      'check',
      'readout',
      'unit',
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
  const probed: number[][] = []; // the done serials each probe named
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
      call(`set ${expect}`, () => {
        if (!r.on) return 'station_asleep';
        if (expect !== r.on.serial) return 'station_changed';
        if (r.result !== 'off') r.on.off = 10;
        const unknown = r.result === 'unknown';
        const e = set(r.on.code, 0, unknown ? null : r.on.off, pauses, unknown ? 'unknown' : 'set');
        return { ...e, serial_number: r.on.serial };
      }),
    probe: (doneSerials) => {
      probed.push(doneSerials);
      return call('probe', () =>
        r.on
          ? { serial: r.on.serial, offset_ms: r.unread ? null : r.on.off, uncertainty_ms: 40 }
          : 'station_asleep'
      );
    },
    sleep: async () => {
      pauses++;
      script(pauses, r);
    },
    running: () => !stop,
    note: (n) => notes.push(n),
    done: (e) => done.push(e.station_code!),
  };
  return {
    r,
    deps,
    calls,
    done,
    notes,
    probed,
    maxInFlight: () => maxInFlight,
    stop: () => (stop = true),
  };
}
interface Reader {
  on: { code: number; serial: number; off: number } | null;
  /** How a set leaves the clock: 'set' agrees, 'unknown', or 'off'. */
  result: 'set' | 'unknown' | 'off';
  answers: string[];
  /** The probe reads the unit but not its clock. */
  unread?: boolean;
}
const unit31 = () => ({ code: 31, serial: 1, off: 5_000 });
const unit32 = () => ({ code: 32, serial: 2, off: -3_000 });
const writes = (calls: string[]) => calls.filter((c) => c.startsWith('set'));

describe('autoSet', () => {
  it('sets each unit once, by its serial number, waits while it lies there, takes the next', async () => {
    const rd = reader((n, r) => {
      if (n === 3) r.on = null; // 31 taken away
      if (n === 5) r.on = unit32();
      if (n === 7) rd.stop();
    });
    rd.r.on = unit31();
    expect(await autoSet(rd.deps)).toBe('stopped');
    expect(rd.done).toEqual([31, 32]);
    expect(writes(rd.calls)).toEqual(['set 1', 'set 2']);
    expect(rd.notes).toContainEqual({ kind: 'place' });
    expect(rd.maxInFlight()).toBe(1);
  });

  it('a unit set this run is never written again, whatever lay between', async () => {
    const a = unit31(); // one unit: its clock stays as set
    const rd = reader((n, r) => {
      if (n === 1) r.on = null; // a probe that finds nothing
      if (n === 2) r.on = a; // the same unit, answering again
      if (n === 3) r.on = unit32();
      if (n === 4) r.on = a;
      if (n === 6) rd.stop();
    });
    rd.r.on = a;
    await autoSet(rd.deps);
    expect(writes(rd.calls)).toEqual(['set 1', 'set 2']);
    expect(rd.done).toEqual([31, 32]);
  });

  it('a unit whose clock cannot be read is set', async () => {
    const rd = reader((n) => n === 1 && rd.stop());
    rd.r.on = unit31();
    rd.r.unread = true; // never set
    rd.deps.done = (e) => {
      rd.done.push(e.station_code!);
      rd.r.unread = false;
    };
    await autoSet(rd.deps);
    expect(writes(rd.calls)).toEqual(['set 1']);
    expect(rd.done).toEqual([31]);
  });

  it.each([
    ['is off', (r: Reader) => (r.on!.off = 3_600_000)],
    ['reads unsure', (r: Reader) => (r.on!.off = 480)], // 480 ± 40: either side of 500
    ['gives no reading', (r: Reader) => (r.unread = true)],
  ])('a done unit whose clock then %s ends it: a read decides, not a write', async (_, spoil) => {
    const rd = reader((n, r) => n === 1 && spoil(r));
    rd.r.on = unit31();
    const end = await autoSet(rd.deps);
    expect(end).toMatchObject({ error: 'done_changed', entry: { station_code: 31 } });
    expect(writes(rd.calls)).toEqual(['set 1']);
    // The probes name the units set this run, so the edge records that read.
    expect(rd.probed).toEqual([[], [1]]);
  });

  it('a set answered without the serial number it was for stops it, without a beep', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.deps.set = async () => set(31, 0, 10, 1); // an edge that does not name the unit
    expect(await autoSet(rd.deps)).toEqual({ error: 'no_serial' });
    expect(rd.done).toEqual([]);
  });

  it.each(['station_changed', 'not_written'])(
    'a set answered %s wrote nothing: it goes on',
    async (answer) => {
      const rd = reader((n) => n === 1 && rd.stop());
      rd.r.on = unit31();
      rd.r.answers = [answer];
      rd.deps.probe = async () => {
        rd.calls.push('probe');
        return { serial: 1, offset_ms: 5_000, uncertainty_ms: 40 };
      };
      await autoSet(rd.deps);
      expect(rd.notes).toContainEqual({ kind: 'adjust' });
      expect(writes(rd.calls)).toEqual(['set 1']);
    }
  );

  it('a set not confirmed stops it: no read, no second set, no beep', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.r.result = 'unknown';
    const end = await autoSet(rd.deps);
    expect(end).toMatchObject({ set: { station_code: 31, outcome: 'unknown' } });
    expect(rd.calls).toEqual(['probe', 'set 1']);
    expect(rd.done).toEqual([]);
  });

  it('a set that does not agree stops it, without a beep', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.r.result = 'off';
    expect(await autoSet(rd.deps)).toMatchObject({ set: { station_code: 31 } });
    expect(rd.calls).toEqual(['probe', 'set 1']);
    expect(rd.done).toEqual([]);
  });

  it.each(['log_failed', 'failed', 'reader_mode', 'several_readers', 'no_reader'])(
    'a set answered %s stops it: the write may have happened',
    async (error) => {
      const rd = reader(() => {});
      rd.r.on = unit31();
      rd.deps.set = async (serial) => {
        rd.calls.push(`set ${serial}`);
        return error;
      };
      expect(await autoSet(rd.deps)).toEqual({ error });
      expect(rd.calls).toEqual(['probe', 'set 1']);
      expect(rd.done).toEqual([]);
    }
  );

  it('a probe that fails is no sign the unit went: no second set', async () => {
    const rd = reader((n) => n === 4 && rd.stop());
    rd.r.on = unit31();
    rd.deps.done = (e) => {
      rd.done.push(e.station_code!);
      rd.r.answers = ['clock_failed', 'failed'];
    };
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['probe', 'set 1', 'probe', 'probe', 'probe']);
    expect(rd.done).toEqual([31]);
  });

  it.each(['offset_changed', 'no_serial'])('a probe answered %s stops it', async (answer) => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.deps.done = () => (rd.r.answers = [answer]);
    expect(await autoSet(rd.deps)).toEqual({ error: answer });
    expect(rd.calls).toEqual(['probe', 'set 1', 'probe']);
  });

  it('a probe with the reader in doubt stops it', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.deps.done = () => (rd.r.answers = ['reader_mode']);
    expect(await autoSet(rd.deps)).toEqual({ error: 'reader_mode' });
    expect(rd.calls).toEqual(['probe', 'set 1', 'probe']);
  });

  it('a done unit lying there for long does not end it; nothing answering does', async () => {
    const rd = reader((n) => n === 40 && rd.stop());
    rd.r.on = unit31();
    expect(await autoSet(rd.deps, { pauseMs: 0, maxIdle: 4 })).toBe('stopped');
    const empty = reader(() => {});
    expect(await autoSet(empty.deps, { pauseMs: 0, maxIdle: 4 })).toBe('idle');
    expect(empty.notes).toContainEqual({ kind: 'adjust' });
  });

  it('no request after stop', async () => {
    const rd = reader(() => {});
    rd.r.on = unit31();
    rd.deps.done = () => rd.stop();
    await autoSet(rd.deps);
    expect(rd.calls).toEqual(['probe', 'set 1']);
  });
});
