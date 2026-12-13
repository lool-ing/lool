// Authored for lool. Not ported from upstream.
//
// The control clock list: one row per station code from its checks and
// sets, and how an offset reads. Offsets come from the edge already on the
// competition clock (ADR-0009).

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
  code: number;
  /** The latest confirmed set, or null when the clock was only read. */
  set: SetEntry | null;
  /** The latest reading against the competition clock as it is now. */
  offset_ms: number | null;
  /** 'todo': on a course, not read yet. */
  state: ClockState | 'todo';
}

/** A write never confirmed stays unknown until the clock is read again, and
 * so does a reading too uncertain to tell. */
export function stateOf(e: StationClockEntry, offsetMs = e.offset_ms): ClockState {
  if (offsetMs === null || (e.event_type === 'station_clock_set' && e.outcome === 'unknown')) {
    return 'unknown';
  }
  if (agrees(offsetMs, e.uncertainty_ms)) return 'agrees';
  return Math.abs(offsetMs) - (e.uncertainty_ms ?? 0) > AGREE_MS ? 'off' : 'unknown';
}

/** Entries oldest first → one row per control, by code, the courses' codes
 * listed before they are read. Each reading is moved onto the competition
 * clock as it is now (`clockOffsetMin`), which may have changed since. */
export function clockRows(
  entries: StationClockEntry[],
  clockOffsetMin: number,
  courseCodes: readonly number[] = []
): ClockRow[] {
  const rows = new Map<number, ClockRow>(
    courseCodes.map((code) => [code, { code, set: null, offset_ms: null, state: 'todo' }])
  );
  for (const e of entries) {
    const offset =
      e.offset_ms === null ? null : e.offset_ms + (e.clock_offset_min - clockOffsetMin) * 60_000;
    const confirmed = e.event_type === 'station_clock_set' && e.outcome === 'set';
    rows.set(e.station_code, {
      code: e.station_code,
      set: confirmed ? e : (rows.get(e.station_code)?.set ?? null),
      offset_ms: offset,
      state: stateOf(e, offset),
    });
  }
  return [...rows.values()].sort((a, b) => a.code - b.code);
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
  | { kind: 'swap'; code: number } // set: take it away
  | { kind: 'error'; error: string }; // the edge's error code

export type AutoEnd = 'stopped' | 'idle' | { gaveUp: number };

export interface AutoDeps {
  /** A check or set: its entry, or the edge's error code. */
  post(action: 'check' | 'set'): Promise<StationClockEntry | string>;
  /** Which control lies on the reader, or the edge's error code. Records nothing. */
  probe(): Promise<{ station_code: number; offset_ms: number; uncertainty_ms: number } | string>;
  sleep(ms: number): Promise<void>;
  running(): boolean;
  note(n: AutoNote): void;
  /** A control was set and agrees: beep. */
  done(e: StationClockEntry): void;
}

export const AUTO = { pauseMs: 1000, maxSets: 3, maxIdle: 30 };

/** Set each control laid on the reader until stopped: set it, read it again
 * when the result is uncertain, and once it agrees wait until it is taken
 * away (or another unit lies there). One request at a time with a pause
 * between, so the reader is not held in remote mode. Ends after `maxIdle`
 * rounds with no control answering, or when a control will not agree after
 * `maxSets` sets. */
export async function autoSet(d: AutoDeps, o = AUTO): Promise<AutoEnd> {
  let held: number | null = null; // the control just set, still on the reader
  let idle = 0;
  while (d.running()) {
    if (held !== null) {
      const p = await d.probe();
      if (
        typeof p !== 'string' &&
        p.station_code === held &&
        agrees(p.offset_ms, p.uncertainty_ms)
      ) {
        d.note({ kind: 'swap', code: held });
        await d.sleep(o.pauseMs);
        continue;
      }
      held = null;
      if (typeof p === 'string') {
        d.note({ kind: 'place' });
        await d.sleep(o.pauseMs);
        continue;
      }
    }
    const r = await setOne(d, o.maxSets);
    if (!d.running()) break;
    if (typeof r === 'string') {
      if (++idle >= o.maxIdle) return 'idle';
      d.note(r === 'station_asleep' ? { kind: 'adjust' } : { kind: 'error', error: r });
    } else if (stateOf(r) !== 'agrees') {
      return { gaveUp: r.station_code };
    } else {
      idle = 0;
      d.done(r);
      held = r.station_code;
      d.note({ kind: 'swap', code: held });
    }
    await d.sleep(o.pauseMs);
  }
  return 'stopped';
}

/** Set the control on the reader; read it again when the result is uncertain. */
async function setOne(d: AutoDeps, maxSets: number): Promise<StationClockEntry | string> {
  let last: StationClockEntry | string = 'station_asleep';
  for (let i = 0; i < maxSets && d.running(); i++) {
    last = await d.post('set');
    if (typeof last !== 'string' && stateOf(last) === 'unknown' && d.running()) {
      last = await d.post('check');
    }
    if (typeof last === 'string' || stateOf(last) === 'agrees') return last;
  }
  return last;
}
