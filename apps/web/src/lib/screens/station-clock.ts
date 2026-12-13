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
type SetEntry = Extract<StationClockEntry, { event_type: 'station_clock_set' }>;

export interface ClockRow {
  code: number;
  /** The latest confirmed set, or null when the clock was only read. */
  set: SetEntry | null;
  /** The latest reading against the competition clock as it is now. */
  offset_ms: number | null;
  state: ClockState;
}

/** A write never confirmed stays unknown until the clock is read again, and
 * so does a reading too uncertain to tell. */
export function stateOf(e: StationClockEntry, offsetMs = e.offset_ms): ClockState {
  if (offsetMs === null || (e.event_type === 'station_clock_set' && e.outcome === 'unknown')) {
    return 'unknown';
  }
  const abs = Math.abs(offsetMs);
  const u = e.uncertainty_ms ?? 0;
  if (abs + u <= AGREE_MS) return 'agrees';
  return abs - u > AGREE_MS ? 'off' : 'unknown';
}

/** Entries oldest first → one row per control, by code. Each reading is moved
 * onto the competition clock as it is now (`clockOffsetMin`), which may have
 * changed since. */
export function clockRows(entries: StationClockEntry[], clockOffsetMin: number): ClockRow[] {
  const rows = new Map<number, ClockRow>();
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
