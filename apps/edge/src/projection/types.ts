// Authored for lool. Not ported from upstream.
//
// CompetitionState + view types for the pure-reducer projection layer.
// The reducer in `./reduce.ts` turns (events table + course + competitors)
// into this in-memory shape, which the REST GETs and the
// WS results channel consume.
//
// card_read carries top-level start/finish/check/
// clear HalfDayClock fields (reader-layer NDJSON surface). The reducer reads
// `payload.start` / `payload.finish` directly — `latest_start` + `latest_finish`
// are kept on the CompetitorView so's IOF XML export can render
// <StartTime> + <FinishTime> without re-walking the event log.
//
// Notes:
// - docs/decisions/0003-event-log-is-the-source-of-truth.md

import type { HalfDayClock } from '@lool-ing/sportident';
import type { StoredPunch } from '@lool-ing/shared-types';
import type { SoftStatus } from '@lool-ing/shared-types';

// extension (2026-05-18): four operator-flagged states added on
// top of the auto-detected PEND/OK/MP/DNF set. Each maps to an IOF v3
// ResultStatus value (see apps/edge/src/xml/iofExport.ts). MAX is operator-
// manual-only for now; a later release may add auto-compute from a future
// class.max_time field.
//   - DNS    → IOF "DidNotStart"  (no-show on race day)
//   - DQ     → IOF "Disqualified"  (operator rule decision)
//   - CANCEL → IOF "Cancelled"     (pre-race entry withdrawn — "Återbud")
//   - MAX    → IOF "OverTime"      (exceeded class time cap — "Maxtid")
export type PunchStatus = 'PEND' | 'OK' | 'MP' | 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX';

/** Subset of PunchStatus an operator can assert via manual_status_set.
 * PEND/OK are never operator-asserted — they fall out of dnfMp.detectStatus.
 * DNF stays asserter-allowed for back-compat with the legacy manual_dnf
 * event. MP can be set by hand as in MeOS ("Felstämplad", e.g. a runner who
 * went home without reading out). */
export type ManualStatus = 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP';

/** One competitor's projected view — what readout + receipts render. */
export interface CompetitorView {
  id: string;
  name: string;
  club: string | null;
  /** Protected identity: public outputs use publicIdentity()
   * (privacy/protectedIdentity.ts). */
  protected: boolean;
  class_id: string;
  card_number: number | null;
  status: PunchStatus;
  /** Append-only history of card_read events for this competitor, oldest
   * first. IOF export iterates the latest entry receipt
   * mirror can show prior reads. */
  card_read_history: Array<{
    event_time_ms: number;
    card_number: number;
    /** card_read payload card_type — SI5 has no AM/PM bit. */
    card_type: string;
    punches: StoredPunch[];
    start: HalfDayClock | null;
    finish: HalfDayClock | null;
    /** SIAC reserve records (the first start/finish after a clear), as read.
     * Absent when not read (or the card has none), null when read and empty;
     * shown only, never scored (ADR-0013). */
    start_first?: HalfDayClock | null;
    finish_first?: HalfDayClock | null;
  }>;
  latest_punches: StoredPunch[];
  /** kept on the view so (IOF XML export) can render
   * <StartTime> without re-walking the event log. */
  latest_start: HalfDayClock | null;
  /** kept on the view so (IOF XML export) can render
   * <FinishTime> without re-walking the event log. */
  latest_finish: HalfDayClock | null;
  missing_codes: number[];
  extra_codes: number[];
  out_of_order_codes: number[];
  elapsed_time_ms: number | null;
  /** Back-compat alias retained for IOF export / tests that still read it.
   * When `manual_status` is one of DNS/DQ/CANCEL/MAX or DNF, this carries the
   * operator's free-text reason (1..500 chars). Null when no override is in
   * force. */
  manual_dnf_reason: string | null;
  /** Operator-asserted override status. NULL when no override is in force
   * and the projected status comes from dnfMp.detectStatus over the latest
   * card_read. When set, the reducer skips auto-detection (the override
   * wins until cleared via clear_manual_status). */
  manual_status: ManualStatus | null;
  /** control codes voided by leg_voided events. Sorted
   * ascending for deterministic snapshots. Voiding a leg removes it from
   * the course-match check and subtracts the leg duration from elapsed. */
  voided_legs: number[];
  /** assigned start time for the competitor (epoch ms),
   * NULL when no start time has been drawn. Folded from start_times_set events (projection/startTimes.ts); else competitors.start_time_ms. */
  start_time_ms: number | null;
  /** SOFT TR 7.5.4: the runner's bib (competitors.bib); NULL = none. Printed
   * on the receipt. */
  bib: string | null;
  /** The competitor's class has no timing (MeOS NoTiming).
   * elapsed_time_ms is still computed, but public surfaces (results, MOP,
   * export, receipts) must not show it. */
  no_timing: boolean;
  /** The latest read has a finish but no start under the
   * class's start method, so there is no running time or place (MeOS would
   * silently time from ZeroTime). Status is still detected (OK/MP). */
  missing_start: boolean;
  /** Suggested start (epoch ms) for a missing start = the
   * card's check punch + suggested_start_offset_ms. Null without a check
   * punch or when the start is not missing. */
  suggested_start_ms: number | null;
  /** The check → start punch gap used: the median over the competition's
   * runners with both, or 1:54 when fewer than 10. Null with no suggestion. */
  suggested_start_offset_ms: number | null;
  /** Where the time runs from the start time, a start
   * punch more than 60 s after it (ms after the start time; "Sen start",
   * SOFT TR 4.18.9 (2026-07-01)). A warning only — the time is unchanged. */
  late_start_ms: number | null;
  /** Same, a start punch before the start time (ms before it; "Tjuvstart?"). */
  early_start_ms: number | null;
  /** SOFT TR 4.20.6: finish time entered by the secretariat (epoch ms) and
   * why; it wins over the card's finish (latest_finish keeps the card's, so
   * the two can be compared). Null when none (projection/corrections.ts). */
  manual_finish_ms: number | null;
  manual_finish_reason: string | null;
  /** SOFT TR 8.1.4 (kommentar): controls punched by hand, in the order
   * entered (no time). Each takes one missing course position, so it is
   * not in missing_codes (projection/corrections.ts). */
  manual_punches: Array<{ control_code: number; reason: string }>;
  /** SOFT TR 10.4.2 / TR 4.18.14: time addition in whole minutes (0 for
   * none) and why. Already in elapsed_time_ms, so places, MAX and every
   * export include it (projection/corrections.ts). */
  time_addition_min: number;
  time_addition_reason: string | null;
}

/** One row in the per-class results table. ResultView is the projection
 * shape the WS results channel broadcasts and reads. */
export interface ResultView {
  competitor_id: string;
  name: string;
  club: string | null;
  status: PunchStatus;
  elapsed_time_ms: number | null;
  /** 1-based place among OK competitors; null for MP/DNF/PEND and for every
   * row of a class without timing (which also nulls
   * elapsed_time_ms and behind_leader_ms here). */
  place: number | null;
  /** ms behind the leader for OK rows; null otherwise. */
  behind_leader_ms: number | null;
  /** The status as SOFT names it in a published result list (TA till TR
   * 7.8.2, TR 4.21.3), live: a runner not read out is EJ_UTLAST here and
   * "Ej start" only in the final ResultList export. */
  soft_status: SoftStatus;
}

/** Top-level reducer output. Maps are used (not arrays) so callers can
 * O(1)-look up competitors by id. */
export interface CompetitionState {
  competition_id: string;
  competitors: Map<string, CompetitorView>;
  results_by_class: Map<string, ResultView[]>;
  /** Card numbers seen via card_read for which no competitor row matched.
   * Drives the walk-up modal. Sorted ascending
   * for deterministic snapshots. */
  pending_unknown_cards: number[];
  /** The check → start punch gaps of the runners read so
   * far with both (latest in-race read each): n, median and mean (null
   * when n = 0), and the offset the missing-start suggestions use (the
   * median, or 1:54 when n < 10). */
  check_to_start: {
    n: number;
    median_ms: number | null;
    mean_ms: number | null;
    offset_ms: number;
  };
  /** Highest local_seq of any event consumed by this projection
   * uses this to skip already-applied events on incremental rebuilds. */
  last_event_seq: number;
}
