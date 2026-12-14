// Authored for lool. Not ported from upstream.
//
// The control clock list: one row per unit (serial number) from its checks
// and sets, and how an offset reads. Offsets come from the edge already on
// the competition clock (ADR-0009).

import { clockReading } from '@lool-ing/shared-types';
import type { StationClockEntry, StationClockRound } from '#lib/api/client.ts';

export type ClockState = 'agrees' | 'off' | 'unknown';
type SetEntry = Extract<StationClockEntry, { event_type: 'station_clock_set' }>;

export interface ClockRow {
  /** The unit's serial number; for entries recorded before LooL read it,
   * their code. */
  key: string;
  code: number | null;
  serial: number | null;
  mode: number | null;
  /** The latest confirmed set, or null when the clock was only read. */
  set: SetEntry | null;
  /** The latest reading against the competition clock as it is now. */
  offset_ms: number | null;
  /** 'todo': on a course, not read yet; 'earlier': read or set only before
   * the latest round; 'due': read agreeing, but more than DUE_MS ago. */
  state: ClockState | 'todo' | 'earlier' | 'due';
  /** The latest entry's place in the log (-1: none). */
  order: number;
  /** When the latest entry was recorded (0: none). */
  at_ms: number;
}

/** A clock last read agreeing (set or checked) longer ago than this is due
 * to be set again: clocks drift. */
export const DUE_MS = 24 * 3_600_000;

export type Role = 'control' | 'start' | 'finish' | 'clear' | 'check' | 'readout' | 'unit';

/** A unit's role from its mode byte: the low four bits follow the function
 * on the units seen (the library's README); other bits are radio settings.
 * 'unit': a value not seen. No mode (read before LooL kept it): a control. */
export function roleOf(mode: number | null | undefined): Role {
  const roles: Record<number, Role> = {
    2: 'control',
    3: 'start',
    4: 'finish',
    5: 'readout',
    7: 'clear',
    10: 'check',
  };
  return mode == null ? 'control' : (roles[mode & 0x0f] ?? 'unit');
}

/** A write not confirmed or not read back stays unknown until the clock is
 * read again, and so does a reading too uncertain to tell. */
export function stateOf(e: StationClockEntry, offsetMs = e.offset_ms): ClockState {
  if (offsetMs === null || (e.event_type === 'station_clock_set' && e.outcome !== 'set')) {
    return 'unknown';
  }
  return clockReading(offsetMs, e.uncertainty_ms);
}

/** Entries oldest first → one row per unit, by code, the courses' codes no
 * control was read with listed too. A row whose latest entry comes before
 * the latest round is 'earlier'; one whose agreeing reading is more than
 * DUE_MS before `nowMs` (when given) is 'due'. An entry with neither code nor serial
 * number is a row of its own; one that names another unit laid on meanwhile
 * leaves that unit unknown too. Each reading is moved onto the competition
 * clock as it is now (`clockOffsetMin`), which may have changed since. */
export function clockRows(
  entries: (StationClockEntry | StationClockRound)[],
  clockOffsetMin: number,
  courseCodes: readonly number[] = [],
  nowMs?: number
): ClockRow[] {
  const rows = new Map<string, ClockRow>();
  let round = -1;
  for (const [order, e] of entries.entries()) {
    if (e.event_type === 'station_clock_round_started') {
      round = order;
      continue;
    }
    const serial = e.serial_number ?? null;
    const key =
      serial !== null
        ? `unit ${serial}`
        : e.station_code !== null
          ? `code ${e.station_code}`
          : `entry ${order}`;
    const was = rows.get(key);
    const offset =
      e.offset_ms === null ? null : e.offset_ms + (e.clock_offset_min - clockOffsetMin) * 60_000;
    const confirmed = e.event_type === 'station_clock_set' && e.outcome === 'set';
    rows.set(key, {
      key,
      code: e.station_code ?? was?.code ?? null,
      serial,
      // null: the role is unknown now (a unit swapped during a set); absent: not kept then.
      mode: e.mode === undefined ? (was?.mode ?? null) : e.mode,
      set: confirmed ? e : (was?.set ?? null),
      offset_ms: offset,
      state: stateOf(e, offset),
      order,
      at_ms: e.at_ms,
    });
    const found = e.event_type === 'station_clock_set' ? e.found_serial_number : undefined;
    if (found !== undefined) {
      const other = rows.get(`unit ${found}`);
      rows.set(`unit ${found}`, {
        key: `unit ${found}`,
        code:
          (e.event_type === 'station_clock_set' ? e.found_station_code : null) ??
          other?.code ??
          null,
        serial: found,
        mode: null, // its role now is unknown: it counts as a control, blocking its code
        set: other?.set ?? null,
        offset_ms: null,
        state: 'unknown',
        order,
        at_ms: e.at_ms,
      });
    }
  }
  for (const r of rows.values()) {
    if (r.order < round) r.state = 'earlier';
    // 'agrees' comes from the latest entry, so at_ms is that reading's time.
    else if (r.state === 'agrees' && nowMs !== undefined && nowMs - r.at_ms > DUE_MS) {
      r.state = 'due';
    }
  }
  const controls = [...rows.values()].filter((r) => roleOf(r.mode) === 'control');
  const seen = new Set(controls.map((r) => r.code));
  for (const code of courseCodes.filter((c) => !seen.has(c))) {
    const key = `code ${code}`;
    rows.set(key, {
      key,
      code,
      serial: null,
      mode: null,
      set: null,
      offset_ms: null,
      state: 'todo',
      order: -1,
      at_ms: 0,
    });
  }
  return [...rows.values()].sort(
    (a, b) => (a.code ?? Infinity) - (b.code ?? Infinity) || (a.serial ?? 0) - (b.serial ?? 0)
  );
}

/** How many of `codes` agree: every control with the code agrees (a spare
 * too). Units with another role do not count, nor a row with no serial
 * number (read before LooL kept them) older than every unit with one. */
export function codesDone(rows: ClockRow[], codes: readonly number[]): number {
  return codes.filter((code) => {
    const units = rows.filter((r) => r.code === code && roleOf(r.mode) === 'control');
    const known = units.filter((r) => r.serial !== null);
    const oldest = Math.min(...known.map((r) => r.order));
    const judged =
      known.length > 0 ? units.filter((r) => r.serial !== null || r.order > oldest) : units;
    return judged.length > 0 && judged.every((r) => r.state === 'agrees');
  }).length;
}

/** '+2,0 s', '−1 min 4 s', '+1 h 0 min 3 s'; '0,0 s' when it rounds to zero.
 * Plus: the control is ahead. */
export function formatOffset(ms: number, decimal: string): string {
  const tenths = Math.round(Math.abs(ms) / 100);
  const sign = tenths === 0 ? '' : ms < 0 ? '−' : '+';
  if (tenths < 600) return `${sign}${(tenths / 10).toFixed(1).replace('.', decimal)} s`;
  const s = Math.round(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  return `${sign}${h > 0 ? `${h} h ` : ''}${Math.floor((s % 3600) / 60)} min ${s % 60} s`;
}

/** What the automatic mode tells the organiser. */
export type AutoNote =
  | { kind: 'place' } // nothing on the reader: lay the next control on it
  | { kind: 'adjust' } // no control answers: wake it, turn or move it
  | { kind: 'swap'; entry: StationClockEntry }; // set: take it away

/** Why it ended: stopped, nothing answered for long, an error code, or a set
 * that was not confirmed or does not agree. */
export type AutoEnd =
  'stopped' | 'idle' | { error: string; entry?: StationClockEntry } | { set: StationClockEntry };

export interface AutoDeps {
  /** A set of unit `expectSerial` only: its entry, or an error code: the
   * edge's, 'failed' when there was no answer, 'reader_mode' when the
   * reader's direct mode is unconfirmed (whatever else the answer said). */
  set(expectSerial: number): Promise<StationClockEntry | string>;
  /** The unit on the reader and its clock's offset (null: no reading), or an
   * error code as for `set` ('no_serial': an answer without a serial
   * number). Records the read only of a unit in `done` (set this run) whose
   * clock no longer agrees. */
  probe(done: number[]): Promise<Probe | string>;
  sleep(ms: number): Promise<void>;
  running(): boolean;
  note(n: AutoNote): void;
  /** A unit was set and agrees: beep. */
  done(e: StationClockEntry): void;
}

export interface Probe {
  serial: number;
  offset_ms: number | null;
  uncertainty_ms: number | null;
}

export const AUTO = { pauseMs: 1000, maxIdle: 30 };

/** Answers after which nothing was written: the run goes on. */
export const NOTHING_WRITTEN = new Set(['station_asleep', 'station_changed', 'not_written']);

/** Probe answers after which the run cannot go on. */
const STOP = new Set([
  'offset_changed',
  'reader_mode',
  'no_reader',
  'several_readers',
  'competition_not_found',
  'no_serial',
  'log_failed',
]);

/** Set each unit laid on the reader, once a run: read which unit lies
 * there, set that one only (by its serial number) unless it is done, beep
 * when it agrees, and wait until another unit lies there. Goes on only while
 * that is certain: a set that may have written without being confirmed, or
 * a reader in doubt, ends it, with no new write and no beep. Answers that
 * nothing was written are tried again. One request at a time with a pause
 * between, so the reader is not held in remote mode. Ends after `maxIdle`
 * rounds in a row with no unit set or done on the reader. */
export async function autoSet(d: AutoDeps, o = AUTO): Promise<AutoEnd> {
  const done = new Map<number, StationClockEntry>(); // set and agreeing, this run
  let held = false; // a done unit lay on the reader at the last probe
  let idle = 0;
  while (d.running()) {
    const p = await d.probe([...done.keys()]);
    if (!d.running()) break;
    if (typeof p === 'string' && STOP.has(p)) return { error: p };
    const set = typeof p === 'string' ? undefined : done.get(p.serial);
    if (set) {
      // A done unit still lies there; its clock must still agree. If not
      // (off, unsure or no reading), the probe recorded that read and the
      // run ends, with no second write.
      const { offset_ms: off, uncertainty_ms: within } = p as Probe;
      if (clockReading(off, within) !== 'agrees') return { error: 'done_changed', entry: set };
      idle = 0;
      held = true;
      d.note({ kind: 'swap', entry: set });
    } else if (typeof p === 'string') {
      // Nothing answers, or the read failed: no sign of what lies there.
      if (++idle >= o.maxIdle) return 'idle';
      if (p === 'station_asleep') d.note({ kind: held ? 'place' : 'adjust' });
      held = false;
    } else {
      held = false;
      const r = await d.set(p.serial);
      if (!d.running()) break;
      if (typeof r === 'string' && NOTHING_WRITTEN.has(r)) {
        if (++idle >= o.maxIdle) return 'idle';
        d.note({ kind: 'adjust' });
      } else if (typeof r === 'string') {
        return { error: r };
      } else if (r.serial_number !== p.serial) {
        return { error: 'no_serial' }; // an answer that does not name the unit set
      } else if (
        r.event_type !== 'station_clock_set' ||
        r.outcome !== 'set' ||
        stateOf(r) !== 'agrees'
      ) {
        return { set: r };
      } else {
        idle = 0;
        done.set(p.serial, r);
        held = true;
        d.done(r);
        d.note({ kind: 'swap', entry: r });
      }
    }
    await d.sleep(o.pauseMs);
  }
  return 'stopped';
}
