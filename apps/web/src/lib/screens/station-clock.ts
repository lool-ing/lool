// Authored for lool. Not ported from upstream.
//
// The control clock list: one row per unit (serial number) from its checks
// and sets, and how an offset reads. Offsets come from the edge already on
// the competition clock (ADR-0009).

import type { StationClockEntry } from '#lib/api/client.ts';

/** Within this a clock agrees: a coupled read is good to a few hundred ms,
 * and punches still land on the right second. */
export const AGREE_MS = 500;

export type ClockState = 'agrees' | 'off' | 'unknown';

/** A reading within AGREE_MS, all of its uncertainty included. */
const agrees = (offsetMs: number, uncertaintyMs: number | null): boolean =>
  Math.abs(offsetMs) + (uncertaintyMs ?? 0) <= AGREE_MS;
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
  /** 'todo': on a course, not read yet. */
  state: ClockState | 'todo';
  /** When the latest entry was recorded. */
  at_ms: number;
}

export type Role = 'control' | 'start' | 'finish' | 'clear' | 'check' | 'readout';

/** A unit's role from its mode byte: the low four bits follow the function
 * on the units seen (the library's README); other bits are radio settings. */
export function roleOf(mode: number | null | undefined): Role {
  const roles: Record<number, Role> = {
    3: 'start',
    4: 'finish',
    5: 'readout',
    7: 'clear',
    10: 'check',
  };
  return (mode == null ? undefined : roles[mode & 0x0f]) ?? 'control';
}

/** A write not confirmed or not read back stays unknown until the clock is
 * read again, and so does a reading too uncertain to tell. */
export function stateOf(e: StationClockEntry, offsetMs = e.offset_ms): ClockState {
  if (offsetMs === null || (e.event_type === 'station_clock_set' && e.outcome !== 'set')) {
    return 'unknown';
  }
  if (agrees(offsetMs, e.uncertainty_ms)) return 'agrees';
  return Math.abs(offsetMs) - (e.uncertainty_ms ?? 0) > AGREE_MS ? 'off' : 'unknown';
}

/** Entries oldest first → one row per unit, by code, the courses' codes not
 * read yet listed too. An entry with neither code nor serial number belongs
 * to no row. Each reading is moved onto the competition clock as it is now
 * (`clockOffsetMin`), which may have changed since. */
export function clockRows(
  entries: StationClockEntry[],
  clockOffsetMin: number,
  courseCodes: readonly number[] = []
): ClockRow[] {
  const rows = new Map<string, ClockRow>();
  for (const e of entries) {
    const serial = e.serial_number ?? null;
    if (serial === null && e.station_code === null) continue;
    const key = serial === null ? `code ${e.station_code}` : `unit ${serial}`;
    const was = rows.get(key);
    const offset =
      e.offset_ms === null ? null : e.offset_ms + (e.clock_offset_min - clockOffsetMin) * 60_000;
    const confirmed = e.event_type === 'station_clock_set' && e.outcome === 'set';
    rows.set(key, {
      key,
      code: e.station_code ?? was?.code ?? null,
      serial,
      mode: e.mode ?? was?.mode ?? null,
      set: confirmed ? e : (was?.set ?? null),
      offset_ms: offset,
      state: stateOf(e, offset),
      at_ms: e.at_ms,
    });
  }
  const seen = new Set([...rows.values()].map((r) => r.code));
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
      at_ms: 0,
    });
  }
  return [...rows.values()].sort(
    (a, b) => (a.code ?? Infinity) - (b.code ?? Infinity) || (a.serial ?? 0) - (b.serial ?? 0)
  );
}

/** How many of `codes` agree: the unit read last with each code agrees. */
export function codesDone(rows: ClockRow[], codes: readonly number[]): number {
  return codes.filter((code) => {
    const last = rows.filter((r) => r.code === code).sort((a, b) => b.at_ms - a.at_ms)[0];
    return last?.state === 'agrees';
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
export type AutoEnd = 'stopped' | 'idle' | { error: string } | { set: StationClockEntry };

export interface AutoDeps {
  /** A set (of unit `expectSerial` only, when given): its entry, or an error
   * code: the edge's, 'failed' when there was no answer, 'reader_mode' when
   * the reader's direct mode is unconfirmed (whatever else the answer said). */
  set(expectSerial?: number): Promise<StationClockEntry | string>;
  /** The serial number of the unit on the reader, or an error code as for
   * `set`. Records nothing. */
  probe(): Promise<number | string>;
  sleep(ms: number): Promise<void>;
  running(): boolean;
  note(n: AutoNote): void;
  /** A unit was set and agrees: beep. */
  done(e: StationClockEntry): void;
}

export const AUTO = { pauseMs: 1000, maxIdle: 30 };

/** Answers after which nothing was written: the run goes on. */
export const NOTHING_WRITTEN = new Set(['station_asleep', 'station_changed', 'not_written']);

/** Probe answers after which the run cannot go on. */
const STOP = new Set(['reader_mode', 'no_reader', 'several_readers', 'competition_not_found']);

/** Set each unit laid on the reader until stopped, once: once it is set and
 * agrees, beep and wait until it is taken away (or another unit answers,
 * which is then set, by its serial number). Goes on only while that is
 * certain: a set that may have written without being confirmed, or a reader
 * in doubt, ends it, with no new write and no beep. Answers that nothing was
 * written (asleep, another unit, a failed read before the write) are tried
 * again. One request at a time with a pause between, so the reader is not
 * held in remote mode. Ends after `maxIdle` rounds with no unit answering. */
export async function autoSet(d: AutoDeps, o = AUTO): Promise<AutoEnd> {
  let held: number | null = null; // the unit just set, still on the reader
  let last: number | null = null; // the unit set last: laid on again, no beep
  let next: number | undefined; // the unit a probe found in place of `held`
  let idle = 0;
  while (d.running()) {
    if (held !== null) {
      const p = await d.probe();
      if (!d.running()) break;
      if (typeof p === 'string' && STOP.has(p)) return { error: p };
      if (typeof p === 'number' && p !== held) {
        held = null; // another unit lies there: set it now, and only it
        next = p;
      } else {
        // Only "nothing there" releases it: a failed probe is no sign it was taken away.
        if (p === 'station_asleep') {
          held = null;
          d.note({ kind: 'place' });
        } else if (p !== held && ++idle >= o.maxIdle) {
          return 'idle';
        }
        await d.sleep(o.pauseMs);
        continue;
      }
    }
    const r = await d.set(next);
    next = undefined;
    if (!d.running()) break;
    if (typeof r === 'string' && NOTHING_WRITTEN.has(r)) {
      if (++idle >= o.maxIdle) return 'idle';
      d.note({ kind: 'adjust' });
    } else if (typeof r === 'string') {
      return { error: r };
    } else if (
      r.event_type !== 'station_clock_set' ||
      r.outcome !== 'set' ||
      stateOf(r) !== 'agrees'
    ) {
      return { set: r };
    } else {
      idle = 0;
      held = r.serial_number ?? null;
      if (held === null || held !== last) d.done(r);
      last = held;
      d.note({ kind: 'swap', entry: r });
    }
    await d.sleep(o.pauseMs);
  }
  return 'stopped';
}
