// Authored for lool. Not ported from upstream.
//
// DNF/MP detection over a card_read payload.
// (revision 2):
//
//   - DNF when payload.finish === null. The prior revision filtered
//     punches[] for FINISH_CODES = {2, 3, 240}; those codes in the reader layer's
//     surface are CONTROL-STATION punches, not finish events. reader-layer
//     emits start/finish as top-level HalfDayClock fields on
//     CardReadEvent (@lool-ing/sportident, src/output/ndjson.ts). The
//     reducer now reads payload.start and payload.finish
//     directly.
//
//   - The START_CODES / FINISH_CODES / CHECK_CODES filter constants from
//     revision 1 are REMOVED. punches[] from a decoded card_read
//     contains only control-station punches — the decoder layer already
//     separates start/finish/check at the storage→raceResult boundary.
//
//   - Elapsed time = finish − start, where start follows the class's start
//     method (startMs below); card clocks are placed by
//     cardClockToEpochMs (halfDayClockMath.ts) on the competition clock (one
//     fixed offset, ADR-0009) relative to the read time; a
//     drawn start is already epoch ms. No DST arithmetic, like MeOS.
//     Null when there is no finish or no start of either kind.
//
// Punch-only DNF, no time-auto-DNF in v1; manual_dnf wins. The manual override is
// applied by reduce.ts (not here) — this helper only consumes the bare
// payload and emits OK/MP/DNF on its own.

import type { HalfDayClock } from '@lool-ing/sportident';
import type { StoredPunch } from '@lool-ing/shared-types';
import type { Class } from '../db/types.ts';
import { cardClockToEpochMs } from './halfDayClockMath.ts';

/** 'auto' | 'start_time' | 'start_punch' | 'free_start' — classes.start_method. */
export type StartMethod = Class['startMethod'];

export interface DetectInput {
  start: HalfDayClock | null;
  finish: HalfDayClock | null;
  punches: readonly StoredPunch[];
  /** card_read payload card_type; 'SI5' has no AM/PM bit. */
  cardType: string;
  /** Host time of the read (event_time_ms); anchors the card clock. */
  readAtMs: number;
  /** Drawn start (competitors.start_time_ms, epoch ms); null = open start. */
  drawnStartMs: number | null;
  /** The competition clock's UTC offset in minutes (ADR-0009): the card
   * clocks' time zone. */
  clockOffsetMin: number;
  /** The class's start method. */
  startMethod: StartMethod;
  /** Finish entered by hand (epoch ms, SOFT TR 4.20.6); wins over `finish`. */
  finishMs?: number | null;
  /** Control codes punched by hand (start card or pin punch, SOFT TR 8.1.4
   * kommentar): no time, see matchCourse. */
  manualCodes?: readonly number[];
}

export interface StatusResult {
  status: 'OK' | 'MP' | 'DNF';
  missing_codes: number[];
  extra_codes: number[];
  out_of_order_codes: number[];
  elapsed_time_ms: number | null;
}

/** Replacement controls: expected code → codes that also count for it. */
export type ControlAlternatives = ReadonlyMap<number, readonly number[]>;

export interface CourseMatch {
  /** Per expected position, the index of the punch matched to it, or -1. */
  matched: number[];
  /** Expected positions taken by a punch entered by hand (matched -1). */
  manual: number[];
  missing: number[];
  out_of_order: number[];
  extra: number[];
}

/**
 * Match the course controls in order as a subsequence of the punched codes —
 * the orienteering rule MeOS applies. Walk the expected
 * codes; each is matched greedily at the first punch after the previous
 * match whose code is the expected one or one of its replacement controls
 * (single level — no chaining). Repeated controls (butterflies) simply
 * match again later in the punch list.
 *   - missing:      expected codes with no punch after the previous match
 *   - out_of_order: missing codes that were punched (or replaced), but only
 *                   before the previous match (informational; also in missing)
 *   - extra:        punches not used by the match (informational — stray
 *                   controls, double punches, out-of-order punches)
 */
//
// A punch entered by hand has no time (start card, pin punch): it takes the
// first course position of its code that no card punch fits, and does not
// move the match on — as MeOS adds a manual punch with no time to the first
// unpunched control with that number (oRunner.cpp:1500-1508).
export function matchCourse(
  punchedCodes: readonly number[],
  expectedControlCodes: readonly number[],
  alternatives?: ControlAlternatives,
  manualCodes: readonly number[] = []
): CourseMatch {
  const used = new Array<boolean>(punchedCodes.length).fill(false);
  const matched: number[] = [];
  const manual: number[] = [];
  const pool = [...manualCodes];
  const missing: number[] = [];
  const outOfOrder: number[] = [];
  let next = 0;
  for (const [position, code] of expectedControlCodes.entries()) {
    const alts = alternatives?.get(code);
    const fits = (c: number): boolean => c === code || (alts !== undefined && alts.includes(c));
    let idx = -1;
    for (let i = next; i < punchedCodes.length; i++) {
      if (fits(punchedCodes[i]!)) {
        idx = i;
        break;
      }
    }
    matched.push(idx);
    if (idx === -1) {
      const m = pool.findIndex(fits);
      if (m !== -1) {
        pool.splice(m, 1);
        manual.push(position);
        continue;
      }
      missing.push(code);
      if (punchedCodes.some(fits)) outOfOrder.push(code);
      continue;
    }
    used[idx] = true;
    next = idx + 1;
  }
  const extra = punchedCodes.filter((_, i) => !used[i]);
  return { matched, manual, missing, out_of_order: outOfOrder, extra };
}

/**
 * Classify a single card_read against the expected course controls.
 *
 * Gate 1 (DNF): `input.finish === null` → status='DNF'
 * regardless of how many punches were collected. A clean run with all
 * controls but no finish stamp is genuinely DNF (operator killed the
 * read before the finish punch, or the cable was yanked mid-read).
 *
 * Gate 2 (OK/MP): `input.finish !== null` → `expectedControlCodes` must
 * appear in order as a subsequence of `input.punches` (matchCourse; control-
 * station punches only — reader-layer decoder separates start/finish/check at the
 * storage→raceResult boundary). Extra punches never cause MP; only missing
 * codes do.
 */
export function detectStatus(
  input: DetectInput,
  expectedControlCodes: readonly number[],
  alternatives?: ControlAlternatives
): StatusResult {
  const raw = rawElapsedMs(input);
  const elapsed = raw === null ? null : officialMs(raw);

  // Gate 1: no finish stamp → DNF, regardless of punches[] contents.
  if (input.finish === null && (input.finishMs ?? null) === null) {
    return {
      status: 'DNF',
      missing_codes: [...expectedControlCodes],
      extra_codes: input.punches.map((p) => p.code),
      out_of_order_codes: [],
      elapsed_time_ms: null,
    };
  }

  // Gate 2: in-order subsequence match.
  const match = matchCourse(
    input.punches.map((p) => p.code),
    expectedControlCodes,
    alternatives,
    input.manualCodes
  );
  return {
    status: match.missing.length === 0 ? 'OK' : 'MP',
    missing_codes: match.missing,
    extra_codes: match.extra,
    out_of_order_codes: match.out_of_order,
    elapsed_time_ms: elapsed,
  };
}

/** What the start is resolved from. */
type StartInput = Pick<
  DetectInput,
  'start' | 'cardType' | 'readAtMs' | 'drawnStartMs' | 'clockOffsetMin' | 'startMethod'
>;

/** The start punch as epoch ms. */
function startPunchMs(input: StartInput): number | null {
  return input.start === null
    ? null
    : cardClockToEpochMs(input.start, input.cardType, input.readAtMs, input.clockOffsetMin);
}

/** The start a running time is measured from (epoch ms), by the class's
 * start method. Null when there is none (missing start).
 *   - start_time:  the runner's start time; the punch is ignored. A late
 *                  runner keeps the original start time (SOFT TR 4.18.9
 *                  (2026-07-01)); the secretariat sets a new one for the
 *                  organiser's mistake.
 *   - start_punch: the start punch, else the start time (MeOS,
 *                  oRunner.cpp:1331-1344; SOFT TR 4.18.16 (2026-07-01)).
 *   - auto:        start_time when the runner has a start time, else the
 *                  punch (fri starttid in open classes, SOFT TR 7.4.3
 *                  (2026-07-01)).
 *   - free_start:  as start_punch (ADR-0012). */
export function startMs(input: StartInput): number | null {
  const source = startSource(input);
  return source === 'drawn' ? input.drawnStartMs : source === 'punch' ? startPunchMs(input) : null;
}

/** Which start startMs takes (the rule above): the drawn start time, the
 * start punch, or none. Shown to the secretariat; the time is unchanged. */
export function startSource(input: StartInput): 'drawn' | 'punch' | null {
  const punch = startPunchMs(input);
  const drawn = input.drawnStartMs;
  switch (input.startMethod) {
    case 'start_time':
      return drawn !== null ? 'drawn' : null;
    case 'free_start':
    case 'start_punch':
      return punch !== null ? 'punch' : drawn !== null ? 'drawn' : null;
    case 'auto':
      return drawn !== null ? 'drawn' : punch !== null ? 'punch' : null;
  }
}

/** Late / early start punch for the jury, only where the
 * time runs from the start time (start_time, or auto with a start time):
 * a punch more than 60 s after the start time is a late start (SOFT TR
 * 4.18.9 (2026-07-01), TA "Sen start": original start time applies), a
 * punch before it a possible false start (SOFT TR 8.2.8 (2026-07-01)).
 * Warnings only; the time is not changed. Both in ms, positive. */
export const LATE_START_GRACE_MS = 60_000;
export function startPunchWarning(input: StartInput): {
  late_start_ms: number | null;
  early_start_ms: number | null;
} {
  const none = { late_start_ms: null, early_start_ms: null };
  if (
    input.start === null ||
    input.drawnStartMs === null ||
    input.startMethod === 'start_punch' ||
    input.startMethod === 'free_start'
  ) {
    return none;
  }
  const diff = startPunchMs(input)! - input.drawnStartMs;
  if (diff > LATE_START_GRACE_MS) return { late_start_ms: diff, early_start_ms: null };
  if (diff < 0) return { late_start_ms: null, early_start_ms: -diff };
  return none;
}

/** The official time: whole seconds, a fraction rounded to the nearest
 * second, half up (SOFT TR 4.20.7 (2026-07-01): "avrundning till hel
 * sekund"). Places, MAX, exports, MOP and receipts all use it. */
export function officialMs(ms: number): number {
  return Math.round(ms / 1000) * 1000;
}

/** Running time = finish − start; start per startMs above,
 * finish the one entered by hand, else the card's. Unrounded: detectStatus
 * rounds it to the official time. Null without a finish or any start. */
export function rawElapsedMs(input: DetectInput): number | null {
  const finish =
    input.finishMs ??
    (input.finish === null
      ? null
      : cardClockToEpochMs(input.finish, input.cardType, input.readAtMs, input.clockOffsetMin));
  if (finish === null) return null;
  const start = startMs(input);
  if (start === null) return null;
  const elapsed = finish - start;
  // A finish before the start (wrong day / wrong drawn time) is no time,
  // not a winning negative one.
  return elapsed >= 0 ? elapsed : null;
}
