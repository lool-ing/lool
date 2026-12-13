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
  /** The latest set, or null when the clock was only read. */
  set: SetEntry | null;
  /** The latest reading: a check, or what the latest set read back. */
  offset_ms: number | null;
  state: ClockState;
}

/** A write never confirmed stays unknown until the clock is read again. */
export function stateOf(e: StationClockEntry): ClockState {
  if (e.offset_ms === null || (e.event_type === 'station_clock_set' && e.outcome === 'unknown')) {
    return 'unknown';
  }
  return Math.abs(e.offset_ms) <= AGREE_MS ? 'agrees' : 'off';
}

/** Entries oldest first → one row per control, by code. */
export function clockRows(entries: StationClockEntry[]): ClockRow[] {
  const rows = new Map<number, ClockRow>();
  for (const e of entries) {
    rows.set(e.station_code, {
      code: e.station_code,
      set: e.event_type === 'station_clock_set' ? e : (rows.get(e.station_code)?.set ?? null),
      offset_ms: e.offset_ms,
      state: stateOf(e),
    });
  }
  return [...rows.values()].sort((a, b) => a.code - b.code);
}

/** '+2,0 s', '−1 min 4 s', '+1 h 0 min 3 s'; '0,0 s' when it rounds to zero.
 * Plus: the control is ahead. */
export function formatOffset(ms: number, decimal: string): string {
  const abs = Math.abs(ms);
  const sign = abs < 50 ? '' : ms < 0 ? '−' : '+';
  if (abs < 60_000) return `${sign}${(abs / 1000).toFixed(1).replace('.', decimal)} s`;
  const s = Math.round(abs / 1000);
  const h = Math.floor(s / 3600);
  return `${sign}${h > 0 ? `${h} h ` : ''}${Math.floor((s % 3600) / 60)} min ${s % 60} s`;
}
