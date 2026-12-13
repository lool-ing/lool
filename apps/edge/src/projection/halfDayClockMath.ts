// Authored for lool. Not ported from upstream.
//
// HalfDayClock → milliseconds conversion + start/finish elapsed time.
// start/finish on a CardReadEvent are top-level
// HalfDayClock fields (reader-layer ndjson.ts lines 84-98), NOT punches with
// magic control codes. The reducer reads payload.start + payload.finish and
// computes elapsed from them — no punch-code branching.
//
// ASSUMPTION (v1): club training courses are < 12h. The midnight wrap
// (start.half_day=1 PM → finish.half_day=0 AM next day) means a real
// ~12-13h crossing event would compute as the SHORT side of the 24h ring,
// which for v1 is correct because no v1 training crosses 12h.
// If a later release introduces multi-day relay legs or rogaining (>12h), this
// helper needs the `weekday` field to disambiguate — the reader layer's
// toHalfDayClock already populates weekday when known.
//
// Notes:
// - @lool-ing/sportident, src/output/ndjson.ts (HalfDayClock + NdjsonPunch
//   component types, and the toHalfDayClock helper — this file mirrors its
//   24h-ring semantics for the inverse direction)

import type { HalfDayClock } from '@lool-ing/sportident';

const HALF_DAY_MS = 12 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

/** The clock's subsecond (start/finish only, 1/256 s steps) in whole ms,
 * truncated as SPORTident's Communication library does (own observation,
 * SPORTident.Communication 2.59.0, simulated readout of fixture
 * siac-bench-001 with the finish CN swept 0..255, 2026-10-08). */
function subsecMs(clock: HalfDayClock): number {
  return Math.floor(((clock.subsec_256 ?? 0) * 1000) / 256);
}

/**
 * Convert a HalfDayClock to absolute ms within a 24h reference. half_day=0
 * (AM) maps to 00:00..11:59:59.999; half_day=1 (PM) maps to
 * 12:00..23:59:59.999, plus the subsecond if the clock has one. `weekday` is ignored — v1 < 12h assumption
 * makes per-day disambiguation unnecessary.
 */
export function halfDayClockToMs(clock: HalfDayClock): number {
  return clock.half_day * HALF_DAY_MS + clock.seconds_in_half_day * 1000 + subsecMs(clock);
}

/** How far a card time may lie AFTER the read time and still count as "before
 * the read": the station clock can run ahead of the laptop clock. Without it
 * a finish stamped seconds after the host's read time would be placed 24 h
 * (SI5: 12 h) too early. Runs longer than 12 h minus this cannot be resolved
 * on SI5 anyway. */
const CLOCK_SKEW_TOLERANCE_MS = 3600 * 1000;

/** A card clock as epoch ms: placed on the competition clock (epoch +
 * `offsetMin`, one fixed offset per competition, ADR-0009) at the latest
 * instant with the card's time of day not after the read's time plus
 * CLOCK_SKEW_TOLERANCE_MS. SI5 has no PM bit, so it is placed within 12 h;
 * other cards within 24 h.
 *
 * No DST arithmetic, like MeOS (oEvent::convertTimes: seconds from the zero
 * time on the local clock, wrapping at 24 h). SI cards store a 12-hour clock
 * with no date or time zone and SI stations don't switch DST, so the times
 * on the card are what count: running time = finish − start, also on the
 * DST nights. The read time only anchors the date. */
export function cardClockToEpochMs(
  clock: HalfDayClock,
  cardType: string,
  readAtMs: number,
  offsetMin: number
): number {
  const noPmBit = cardType === 'SI5';
  const period = noPmBit ? HALF_DAY_MS : DAY_MS;
  const cardMs = noPmBit
    ? clock.seconds_in_half_day * 1000 + subsecMs(clock)
    : halfDayClockToMs(clock);
  const offsetMs = offsetMin * 60_000;
  const anchor = readAtMs + offsetMs + CLOCK_SKEW_TOLERANCE_MS;
  return anchor - ((((anchor - cardMs) % period) + period) % period) - offsetMs;
}

/** A start or finish placed on the competition clock (epoch ms, with the
 * subsecond), and its station code; null when the record has none. */
export interface CardTime {
  ms: number;
  code: number | null;
}

/** The first (reserve record) and last (main record) start or finish punch
 * of a read (ADR-0013 step 2). Shown only; the result uses the last. */
export interface FirstAndLast {
  first: CardTime;
  last: CardTime;
}

/** Both known and not the same: a reserve code is unknown when its CN byte
 * holds a fraction, and unknown is not a difference. (A missing fraction is
 * not unknown: scoring takes it as zero.) */
const bothDiffer = (a: number | undefined, b: number | undefined): boolean =>
  a !== undefined && b !== undefined && a !== b;

/** A read's first and last start and finish where they differ, compared
 * before rounding: time, subsecond and code. Null when the reserve record is
 * not known (old reads, non-SIAC cards, block 3 not read), empty (null), or
 * the same punch. */
export function firstAndLastPunches(
  read: {
    start: HalfDayClock | null;
    finish: HalfDayClock | null;
    start_first?: HalfDayClock | null;
    finish_first?: HalfDayClock | null;
    card_type: string;
  },
  readAtMs: number,
  offsetMin: number
): { start: FirstAndLast | null; finish: FirstAndLast | null } {
  const at = (c: HalfDayClock): CardTime => ({
    ms: cardClockToEpochMs(c, read.card_type, readAtMs, offsetMin),
    code: c.code ?? null,
  });
  const pair = (first: HalfDayClock | null | undefined, last: HalfDayClock | null) =>
    first == null || last === null
      ? null
      : first.seconds_in_half_day !== last.seconds_in_half_day ||
          first.half_day !== last.half_day ||
          (first.subsec_256 ?? 0) !== (last.subsec_256 ?? 0) ||
          bothDiffer(first.code, last.code)
        ? { first: at(first), last: at(last) }
        : null;
  return {
    start: pair(read.start_first, read.start),
    finish: pair(read.finish_first, read.finish),
  };
}
