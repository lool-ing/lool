// Authored for lool. Not ported from upstream.
//
// Drizzle schema-as-TS for the v1 single-laptop training tool. Defines
// the events table (immutable, append-only) plus seven mutable config
// tables (competitions, classes, controls, courses, course_controls,
// competitors, clubs) and one internal singleton config table (config)
// for storing the node_id across restarts.
//
// Notes:
// - docs/decisions/0003-event-log-is-the-source-of-truth.md (events table
//   is immutable — enforced by triggers in drizzle/0000_baseline.sql)
// - Drizzle ORM on better-sqlite3, schema-as-TS, built-in migrations
// - card-to-competitor matching = hybrid; partial unique index on competitors.(competition_id, card_number) where card_number IS NOT NULL
// - DNF/MP is a pure projection over the event log — no precomputed status column on competitors
// - wizard fields: name + date + receipt_template + auto_print
// - append-only triggers live in the hand-written drizzle/0000_baseline.sql — drizzle-kit's schema-as-TS has no trigger primitive
// - shared-types is a pure DTO package. Drizzle row inference lives in apps/edge/src/db/types.ts — NOT in packages/shared-types. This file has zero downward dependencies on shared-types and the EventPayload union is defined locally so the schema stays self-contained
// - event log schema
//   (columns: node_id, local_seq, competition_id, event_type,
//   event_time_ms, recorded_at_ms, payload, source, actor; PRIMARY KEY (node_id,
//   local_seq); indexes on event_time_ms, competition_id, and
//   (competition_id, event_type))
//
// (event log shape + immutability)
// (competitor/class/course config)
// consent_at_ms on competitor row
// scrubbable PII columns (name + club nulled by the daily scrub)

import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { HalfDayClock } from '@lool-ing/sportident';
import type { FikaItem, StoredPunch } from '@lool-ing/shared-types';

// ---------------------------------------------------------------------------
// EventPayload — discriminated union stored as JSON in events.payload.
//
// The `card_read` arm mirrors the reader layer's CardReadEvent shape exactly; locking the
// type at the schema layer means a wrong-shape insert is a compile error).
//
// v1 adds five additional event types that flow only through
// apps/edge — they never travel over the NDJSON wire from @lool-ing/sportident.
// All keys snake_case at the JSON boundary.
// ---------------------------------------------------------------------------

/** Raw pages of a card read, format v1 (docs/raw-card-pages.md). */
export interface RawCardPages {
  v: 1;
  /** The type the detection command chose (SI5, SI8, SI9, SI10, SI11, SIAC). */
  card_type: string;
  layout: string;
  /** @lool-ing/sportident version that read the card. */
  decoder: string;
  /** Names the zeroed ranges (docs/raw-card-pages.md). */
  sanitizer: string;
  /** Only the blocks the reader fetched, ascending; each is 128 bytes. */
  blocks: { block: number; b64: string }[];
}

export type EventPayload =
  | {
      event_type: 'card_inserted';
      card_number: number;
      card_type: string;
    }
  | {
      // voided leg. Emitted by
      // POST /api/competitions/:id/competitors/:cid/void-leg.
      // The control is not required for this runner (approve despite a
      // missing punch); the running time is never changed (SOFT TR 4.20.10,
      // 2026-10-05). Reversible via leg_unvoided.
      event_type: 'leg_voided';
      competitor_id: string;
      /** SPORTident control code of the leg being voided. */
      control_code: number;
      /** Legacy time cap from event logs before 2026-10-05. Ignored by the
       * reducer: results may not be built from split times (TR 4.20.10). */
      max_seconds?: number | null;
      /** Operator reason: required on new waivers, absent on some older
       * events. */
      reason?: string;
    }
  | {
      // unvoid leg. Reverses a prior leg_voided event.
      event_type: 'leg_unvoided';
      competitor_id: string;
      control_code: number;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // control voided for the whole competition (MeOS
      // "Bad"/trasig control): dropped from every course's expected list,
      // punching it is still fine, no time is removed. Emitted by
      // POST /api/competitions/:id/voided-controls/:code.
      event_type: 'control_voided';
      control_code: number;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // Reverses control_voided. DELETE /api/competitions/:id/voided-controls/:code.
      event_type: 'control_unvoided';
      control_code: number;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      event_type: 'card_read';
      card_number: number;
      card_type: string;
      start: HalfDayClock | null;
      finish: HalfDayClock | null;
      check: HalfDayClock | null;
      clear: HalfDayClock | null;
      /** SIAC reserve records: the first start/finish punch after a clear.
       * Absent: not read (block 3 not read, a card without them, an older
       * event); null: read and empty. Observation only, not used by the
       * projection. */
      start_first?: HalfDayClock | null;
      finish_first?: HalfDayClock | null;
      /** SIAC block 3: battery date "YYYY-MM-DD", no time zone. Observation only. */
      battery_date?: string;
      punch_count: number;
      punches: StoredPunch[];
      /** Old events only: new reads never store card holder data (ADR-0006). */
      card_holder?: Record<string, unknown> | null;
      card_series_byte?: number;
      /** The card pages as read, personal ranges zeroed (docs/raw-card-pages.md).
       * Null: not stored, see raw_dropped. Absent on older events. Never used
       * for results. */
      raw?: RawCardPages | null;
      raw_dropped?: 'layout_not_verified' | 'guard_mismatch' | 'sanitizer_error' | 'insert_failed';
    }
  | {
      event_type: 'card_removed';
      card_number: number;
    }
  | {
      event_type: 'card_bound';
      competitor_id: string;
      card_number: number;
      walkup: boolean;
      consent_at_ms: number;
      /** The card the competitor held before this bind (null: none). Set by
       * a card replacement and its undo; absent on older events. */
      previous_card_number?: number | null;
      /** Set on the event that undoes an earlier card replacement. */
      undoes?: { node_id: string; local_seq: number };
    }
  | {
      // The competitor's card is cleared: by hand ("Ändra", an empty card
      // field), or by the undo of a card replacement for a competitor who
      // had no card before (undoes names it). card_number is the card removed.
      event_type: 'card_unbound';
      competitor_id: string;
      card_number: number;
      undoes?: { node_id: string; local_seq: number };
    }
  | {
      event_type: 'manual_dnf';
      competitor_id: string;
      reason: string;
    }
  | {
      event_type: 'un_dnf';
      competitor_id: string;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // generalization of manual_dnf — operator asserts one of the
      // five manual statuses (DNF/DNS/DQ/CANCEL/MAX) with optional reason.
      // The reducer prefers manual_status_set over the legacy manual_dnf;
      // both write to the same view.manual_status field so old event logs
      // keep replaying correctly.
      event_type: 'manual_status_set';
      competitor_id: string;
      // 'MP' since (set by hand, as MeOS).
      status: 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP';
      reason: string;
    }
  | {
      // SOFT TR 4.20.6: finish time entered by the secretariat (finish unit
      // failed, card missing). Wins over the card's finish until cleared;
      // a later read-out does not overwrite it (projection/corrections.ts).
      event_type: 'manual_finish_set';
      competitor_id: string;
      /** Epoch ms on the competition clock (ADR-0009). */
      finish_ms: number;
      reason: string;
    }
  | {
      // Undo of manual_finish_set: the card's finish applies again.
      event_type: 'manual_finish_cleared';
      competitor_id: string;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // SOFT TR 8.1.4 (kommentar): a control punched by hand (start card,
      // pin punch). No time; it takes one missing course position of its
      // code. Stays through later read-outs until removed.
      event_type: 'manual_punch_added';
      competitor_id: string;
      control_code: number;
      reason: string;
    }
  | {
      // Undo of manual_punch_added: removes one punch of the code.
      event_type: 'manual_punch_removed';
      competitor_id: string;
      control_code: number;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // SOFT TR 10.4.2 / TR 4.18.14: a time addition of 1–5 whole minutes
      // (one minute for a false start). Replaces any earlier one; part of
      // the running time, the place and the export.
      event_type: 'time_addition_set';
      competitor_id: string;
      minutes: number;
      reason: string;
    }
  | {
      // Undo of time_addition_set.
      event_type: 'time_addition_cleared';
      competitor_id: string;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // generalization of un_dnf — clears whatever manual override
      // is in force and re-derives status from the latest card_read (or PEND
      // when no card_read has landed).
      event_type: 'clear_manual_status';
      competitor_id: string;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // race-phase flip. Emitted by POST
      // /api/competitions/:id/start-race. The event is the audit-trail
      // source of truth; the competitions.race_started_at_ms column is a
      // denormalised cache the reducer reads on every reduce() pass.
      //
      // Operator UI guarantees one race_started event per competition by
      // disabling the button after the flip. The reducer is idempotent on
      // duplicates: applying it twice just rewrites the same timestamp.
      event_type: 'race_started';
      started_at_ms: number;
      /** A started race moved to another time (ADR-0019): the start it was. */
      replaces_started_at_ms?: number;
    }
  | {
      // race-phase rollback. Lets the operator
      // undo an accidental start (e.g. tested the button before the real
      // race began). The reducer nulls competitions.race_started_at_ms on
      // apply; subsequent card_reads return to identity-scan semantics.
      event_type: 'race_reset';
      previous_started_at_ms: number;
      /** How many results the reset took away (cards read since the start,
       * runners timed by hand), counted when it was made. More than 0: the
       * reset hit a real race and can be undone. The reducer does not read
       * it. Absent on events from before the undo existed: those cannot be
       * undone. */
      took?: number;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // Undo of a race_reset (events cannot be deleted). The reducer skips
      // the resets it names, so the result is as if they never happened:
      // reads made since the start they removed score again, also after a
      // new race_started (earliest wins). `restored_started_at_ms` is what
      // the route wrote to competitions.race_started_at_ms, kept for the
      // audit trail; the reducer does not read it. Emitted by POST
      // /api/competitions/:id/reset-race/undo.
      event_type: 'race_reset_undone';
      undoes: Array<{ node_id: string; local_seq: number }>;
      restored_started_at_ms: number;
      /** Optional operator reason (⅃ooL policy); absent on older events. */
      reason?: string;
    }
  | {
      // ROC radio punch (roc.olresultat.se), received by integrations/roc.
      // NOT a card read: the reducer ignores it, results come from card
      // reads only. event_time_ms is the time of day placed on the
      // competition clock (the ROC date is never used for that).
      event_type: 'radio_punch';
      source: 'roc';
      /** `${roc unit}:${roc_id}`: a ROC row is stored once, however often it is
       * fetched. The same punch via two sender types is two rows, collapsed on
       * (card, code, time of day) when read. */
      idempotency_key: string;
      roc_id: number;
      card_number: number;
      control_code: number;
      /** 'HH:MM:SS' as sent by ROC (local wall clock, no zone). */
      time_of_day: string;
      /** When we received the row (epoch ms). "Last heard" and the delivery
       * delay use this, not the punch's time of day: a backlog arrives late
       * with old times. */
      received_at_ms: number;
      /** 'YYYY-MM-DD' ROC stamped the row with; kept to flag a sender whose
       * clock is off (date_mismatch), never to place or drop the punch. */
      roc_date: string;
      /** roc_date differs from the competition date. */
      date_mismatch: boolean;
    }
  | {
      // A punch from an SI station in autosend mode, heard on a serial port
      // (a jSh.Radio gateway, an SRR receiver, an online station) by
      // integrations/radioserial. Like the ROC punch above: not a card read,
      // ignored by the reducer, read by the same radio status, speaker and
      // kvar i skogen through the fields the two share.
      event_type: 'radio_punch';
      source: 'serial';
      /** `serial:${code}:${card}:${time of day}:${1/256 s}`: a punch heard
       * twice (two routers, a resend) is stored once. */
      idempotency_key: string;
      card_number: number;
      control_code: number;
      /** 'HH:MM:SS' on the station's clock (local wall clock, no zone). */
      time_of_day: string;
      received_at_ms: number;
      /** The record carries no date to compare. */
      date_mismatch: false;
      /** 1/256 s of the punch. Part of the key and of the placed time
       * (roc/place.ts placeRadioPunch); the speaker rounds the running time
       * it gives to whole seconds (SOFT TR 4.20.7). */
      subsec_256: number;
      /** Day of week on the station's clock, 0 = Sunday. */
      weekday: number | null;
      /** Address of the record in the station's backup memory (its record
       * number). Stored for a later check for gaps per station; unused. */
      station_mem_address: number;
      /** The serial port it arrived on. */
      port: string;
    }
  | {
      // A detected card whose number no supported card type covers (pCard,
      // tCard, fCard): not read. Shown to the operator; no projection effect.
      event_type: 'card_unsupported';
      card_number: number;
      /** The detect command (SI5_DET / SI6_DET / SI8_DET). */
      detect_command: number;
      card_series_byte?: number;
    }
  | {
      event_type: 'frame_error';
      reason: string;
      /** Bytes dropped; the bytes themselves are never stored (a damaged
       * card-holder page would land in the log for good). */
      length: number;
      /** The frame's command byte; null until the reader reports a
       * validated one. */
      command: number | null;
    }
  | {
      event_type: 'connection_changed';
      state: 'opening' | 'open' | 'error' | 'closed';
      error?: string;
    }
  | {
      // A control's clock read through the reader (routes/stationClock.ts).
      // offset_ms: the station minus the competition clock (ADR-0009) at
      // clock_offset_min, good to ± uncertainty_ms. No projection effect.
      event_type: 'station_clock_checked';
      station_code: number;
      // The unit (absent in events recorded before LooL read it): its serial
      // number and its mode byte, raw (StationMode, low four bits the role).
      serial_number?: number;
      mode?: number;
      // Null: the unit answered, but its clock gave no reading.
      offset_ms: number | null;
      uncertainty_ms: number | null;
      clock_offset_min: number;
    }
  | {
      // A control's clock set to the competition clock in one coupled
      // session: read, write, read back. outcome 'unverified': the write was
      // confirmed but not read back; 'unknown': not confirmed (offset_ms is
      // then a read-back, or null), or another unit was laid on meanwhile.
      // station_code and serial_number are null when the station gave no
      // more; serial_number and mode are absent (and offset_before_ms may
      // come from another session) in events recorded before LooL read the
      // unit.
      event_type: 'station_clock_set';
      station_code: number | null;
      serial_number?: number | null;
      mode?: number | null;
      // Another unit laid on during the set: it too may have taken the time.
      found_serial_number?: number;
      found_station_code?: number | null;
      offset_before_ms: number | null;
      offset_ms: number | null;
      uncertainty_ms: number | null;
      outcome: 'set' | 'unverified' | 'unknown';
      // The unit's own beep, asked for with expect_serial: 'confirmed' it
      // answered SIGNAL, 'unconfirmed' it may have beeped, 'withheld' none
      // was sent (a correction not confirmed, a clock step or failed reading
      // from the write to its read-back, or its time not good).
      beep?: 'confirmed' | 'unconfirmed' | 'withheld';
      clock_offset_min: number;
    }
  | {
      // A new round of setting control clocks (routes/stationClock.ts): the
      // screen shows each check and set before it as earlier. No projection
      // effect.
      event_type: 'station_clock_round_started';
    }
  | {
      // Evidence hold on the competition's personal data (ADR-0006),
      // PUT /api/competitions/:id/retention-hold. Released by hand.
      event_type: 'retention_hold_set';
      reason: string;
    }
  | {
      event_type: 'retention_hold_released';
      reason?: string;
    }
  | {
      // An event code made or revoked (routes/event-codes.ts, ADR-0007):
      // the code's id and expiry, never the code itself.
      event_type: 'event_code_created' | 'event_code_revoked';
      code_id: string;
      role: 'registration' | 'secretariat';
      expires_at_ms: number;
    }
  | {
      // ADR-0019: a runner's guess at their own running time. The latest
      // one not undone counts (projection/guesses.ts). After the race start
      // only the operator machine may set one, with a reason.
      event_type: 'guess_set';
      competitor_id: string;
      /** Whole seconds, 1:00 to 4:00:00, in ms. */
      guess_ms: number;
      reason?: string;
    }
  | {
      // Undo of the runner's latest guess_set: the guess before it counts.
      event_type: 'guess_undone';
      competitor_id: string;
      undoes: { node_id: string; local_seq: number };
      reason?: string;
    }
  | {
      // ADR-0019: how many portions a fika guest thinks they have time
      // for. The latest one not undone counts, locked like a time guess.
      event_type: 'fika_guess_set';
      competitor_id: string;
      /** 1 to 999. */
      fika_count: number;
      reason?: string;
    }
  | {
      event_type: 'fika_guess_undone';
      competitor_id: string;
      undoes: { node_id: string; local_seq: number };
      reason?: string;
    }
  | {
      // ADR-0019: one more portion for a guest on the fika board, by hand.
      // Never read by the results.
      event_type: 'fika_item_added';
      competitor_id: string;
      item: FikaItem;
    }
  | {
      // Undo of one fika_item_added.
      event_type: 'fika_item_undone';
      competitor_id: string;
      undoes: { node_id: string; local_seq: number };
    }
  | {
      event_type: 'consent_confirmed';
      competitor_id: string;
      prior_consent_status: 'pending_first_read';
    }
  | {
      // M1 (ADR-0003 update 2026-10): start times are events. One event per
      // change of one or many runners' start times; the projection folds them
      // (projection/startTimes.ts) and competitors.start_time_ms is a cache
      // written in the same transaction (db/startTimes.ts), like
      // competitions.race_started_at_ms. Undo is a compensating event.
      event_type: 'start_times_set';
      cause: StartTimeCause;
      class_id: string | null;
      changes: Array<{
        competitor_id: string;
        start_time_ms: number | null;
        previous_ms: number | null;
      }>;
      /** A draw also sets the class's start grid (first start, interval);
       * undo puts the previous one back. */
      class_grid?: {
        first_start_ms: number | null;
        interval_sec: number | null;
        previous_first_start_ms: number | null;
        previous_interval_sec: number | null;
      };
      /** Grids of several classes set in the same event (start-list
       * import, clock shift, undo of either), so undo restores the starts
       * and every grid together. */
      class_grids?: Array<{
        class_id: string;
        first_start_ms: number | null;
        interval_sec: number | null;
        previous_first_start_ms: number | null;
        previous_interval_sec: number | null;
      }>;
      /** cause 'undo': the start_times_set event this one reverses. */
      undoes?: { node_id: string; local_seq: number };
      /** The card numbers a start-list import (or its undo) changed with the
       * starts, in the order they were written, each with the local_seq of
       * its card_bound / card_unbound event. Recorded when the change is
       * made; the undo reads only this (routes/startTimes.ts). */
      card_changes?: Array<{
        competitor_id: string;
        card_number: number | null;
        previous_card_number: number | null;
        local_seq: number;
      }>;
      /** The bibs changed with the starts, likewise. */
      bib_changes?: Array<{
        competitor_id: string;
        bib: string | null;
        previous_bib: string | null;
      }>;
      /** A pursuit draw: start of the restart block (omstart, SOFT TR
       * 7.4.1); a runner starting at or after it is in the block. */
      restart_ms?: number;
      /** A draw the operator made despite a start clash (SOFT TA till TR
       * 6.5.1: another class on the same course starts the same minute),
       * with the operator's reason. */
      start_clash_reason?: string;
      /** A start set by hand, or an undo: the operator's optional reason. */
      reason?: string;
    };

/** What wrote a start_times_set event. */
export type StartTimeCause =
  | 'draw'
  | 'late_entrants'
  | 'manual'
  | 'missing_starts'
  | 'start_list_import'
  | 'clock_shift'
  | 'undo';

// ---------------------------------------------------------------------------
// competitions — mutable (config tables are CRUD; punches are events).
// The wizard locks the four mutable fields. auto_print
// defaults to 0 (OFF) and receipt_template
// to 'classic' on create.
// ---------------------------------------------------------------------------

export const competitions = sqliteTable('competitions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** ISO date 'YYYY-MM-DD'. */
  date: text('date').notNull(),
  receiptTemplate: text('receipt_template').notNull().default('classic'),
  autoPrint: integer('auto_print', { mode: 'boolean' }).notNull().default(false),
  createdAtMs: integer('created_at_ms').notNull(),
  /** race-phase gate.
   *
   * NULL = pre-race phase. card_read events are kept in the event log
   * (full audit trail) but the reducer does NOT run dnfMp.detectStatus
   * against them — they're identity scans, not scoring events. This is
   * the universal "race zero-time" pattern (MeOS calls it `firstStart`
   * / "tävlingens nolltid").
   *
   * Non-null = race has started. card_read events at or after this
   * timestamp run through detectStatus normally and produce OK/MP/DNF.
   *
   * Flipped by POST /api/competitions/:id/start-race which atomically
   * inserts a `race_started` event AND updates this column. The event
   * is the audit-trail source of truth; the column is a denormalised
   * cache so the reducer + frontend don't have to scan the log to know
   * the current phase. */
  raceStartedAtMs: integer('race_started_at_ms'),
  /** liveresultat.orientering.se competition ID for result push. */
  liveresultatId: text('liveresultat_id'),
  // The liveresultat upload password is in the secrets file
  // (config/secrets.ts liveresultatPwdKey), not here.
  /** linked Eventor event ID for result/start-list push. */
  eventorEventId: integer('eventor_event_id'),
  /** display format for elapsed times: 'seconds' or 'tenths'.
   * Sprint events typically use 'tenths'; road/forest use 'seconds'. */
  timingFormat: text('timing_format').default('seconds'),
  /** SOFT TR 4.21.1 — one max time for every class, in seconds. NULL = none.
   * classes.max_time_sec overrides it per class (non-sanctioned use). */
  maxTimeSec: integer('max_time_sec'),
  /** ADR-0009 — the competition clock's UTC offset in minutes, set by the
   * operator. NULL = the zone's offset at local noon of `date`
   * (competitionClockOffsetMin). */
  clockOffsetMin: integer('clock_offset_min'),
  /** SOFT TR 3.3.1 competition level, or 'traning'. NULL = not set; rules
   * that depend on it refuse (409). */
  level: text('level', { enum: ['niva1', 'niva2', 'niva3', 'niva4', 'traning'] }),
  /** Distance (SOFT TA till TR 7.4.4): gives the normal start interval the
   * draw suggests. NULL = not set. */
  distance: text('distance', { enum: ['sprint', 'medel', 'lang', 'ultralang', 'natt'] }),
  /** ROC (roc.olresultat.se) unitId; NULL = not set. */
  rocCompetitionId: text('roc_competition_id'),
  /** ROC polling on/off. */
  rocEnabled: integer('roc_enabled', { mode: 'boolean' }).notNull().default(false),
  /** First ROC row id of this competition; lower ids are history. */
  rocStartId: integer('roc_start_id'),
  /** Last ROC row id received (a restart resumes after it). */
  rocLastId: integer('roc_last_id'),
  /** Expected radio control codes, comma separated ('52,78,100'); NULL = none listed. */
  rocControls: text('roc_controls'),
  /** Radio codes of start / check / finish units, comma separated; NULL = none. */
  rocStartCodes: text('roc_start_codes'),
  rocCheckCodes: text('roc_check_codes'),
  rocFinishCodes: text('roc_finish_codes'),
  /** SOFT TR 4.12.4 — card rental fee in kronor; NULL = none. */
  cardFee: integer('card_fee'),
  /** Latest check-unit (BSF8) read: JSON array of card numbers; NULL = never
   * read. */
  checkunitCards: text('checkunit_cards'),
  checkunitOverflow: integer('checkunit_overflow', { mode: 'boolean' }),
  checkunitReadAtMs: integer('checkunit_read_at_ms'),
  /** Evidence hold (protest, appeal): set by the secretariat with a reason
   * (retention_hold_set event); the scrub skips the competition and the
   * daily backup pins a snapshot. NULL = no hold. Released by hand. */
  retentionHoldSinceMs: integer('retention_hold_since_ms'),
  /** ADR-0019: 'guess_time' ranks each class by how close the runners came
   * to the running time they guessed ("Gissa din tid"). Locked once the
   * race has started. */
  resultForm: text('result_form', { enum: ['standard', 'guess_time'] })
    .notNull()
    .default('standard'),
  /** Look of the public guess screens: 'jul' or none. */
  theme: text('theme', { enum: ['none', 'jul'] })
    .notNull()
    .default('none'),
  /** ADR-0019: label for the largest deviation; NULL = "Längst ifrån". */
  worstLabel: text('worst_label'),
  /** Unused: ADR-0019 now names one organiser per class. Kept so no
   * migration has to drop a column. */
  organiserCount: integer('organiser_count').notNull().default(2),
  /** ADR-0019: who organises next year's race, and whether the organiser
   * and the winner are named per class or over the whole race. */
  organiserRule: text('organiser_rule', { enum: ['furthest', 'closest', 'none'] })
    .notNull()
    .default('furthest'),
  organiserScope: text('organiser_scope', { enum: ['class', 'race'] })
    .notNull()
    .default('class'),
  winnerScope: text('winner_scope', { enum: ['class', 'race'] })
    .notNull()
    .default('class'),
  /** ADR-0019: the prize-giving has revealed the results; until then the
   * public guess results hide every guess, time and place. */
  resultsRevealed: integer('results_revealed', { mode: 'boolean' }).notNull().default(false),
  /** ADR-0019: the common start (epoch ms), set only by the common-start
   * route; NULL = none. */
  plannedStartMs: integer('planned_start_ms'),
});

// ---------------------------------------------------------------------------
// classes — mutable. Cascade-deletes when the parent competition is deleted
// (which only happens in dev / test fixture setup; production never deletes
// a real competition).
// ---------------------------------------------------------------------------

export const classes = sqliteTable(
  'classes',
  {
    id: text('id').primaryKey(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    shortName: text('short_name'),
    /** epoch ms of the first start slot for this class.
     * NULL = no start list drawn yet. */
    firstStartMs: integer('first_start_ms'),
    /** seconds between start slots (e.g. 60 for 1-minute
     * intervals). NULL = no start list drawn yet. */
    startIntervalSec: integer('start_interval_sec'),
    /** class time cap in seconds. NULL = no cap.
     * Reducer promotes OK/MP to MAX when elapsed_time_ms/1000 > maxTimeSec. */
    maxTimeSec: integer('max_time_sec'),
    /** The course this class runs. Many classes may share
     * one course. NULL = not assigned; readers then fall back to the legacy
     * courses.class_id pointer. */
    courseId: text('course_id').references((): AnySQLiteColumn => courses.id, {
      onDelete: 'set null',
    }),
    /** Class without timing (MeOS NoTiming, IOF
     * resultListMode="UnorderedNoTimes"). Status is still computed; results,
     * exports and receipts show no running time or place. */
    noTiming: integer('no_timing', { mode: 'boolean' }).notNull().default(false),
    /** Which start the running time is measured from
     * (dnfMp.startMs): 'auto' (start time if any, else start punch),
     * 'start_time' (start punch ignored), 'start_punch' (MeOS default),
     * 'free_start' (free start time, timed like start_punch; ADR-0012). */
    startMethod: text('start_method', { enum: ['auto', 'start_time', 'start_punch', 'free_start'] })
      .notNull()
      .default('auto'),
    /** SOFT class category (ClassKind, TR 3.4.6/3.4.9). Suggested from
     * Eventor or the name, confirmed by the operator; NULL = not chosen
     * (an unknown name). */
    classKind: text('class_kind', {
      enum: ['elit', 'ungdom', 'junior', 'senior', 'veteran', 'oppen', 'inskolning'],
    }),
    /** The D/H age of an age class (youngest of a merged class, TR 3.4.7);
     * NULL for open classes or unknown. */
    ageClass: integer('age_class'),
    /** Where class_kind came from: 'eventor' (ClassTypeId), 'name' (SOFT
     * name pattern) or 'operator'. NULL = no kind yet. */
    classKindSource: text('class_kind_source', { enum: ['eventor', 'name', 'operator'] }),
    /** SOFT TR 7.5.4 — bib numbering: prefix ('A') and first number (101),
     * ("Nummerlappsprefix" and "Nummerlappsnummer bas"). NULL = none. */
    bibPrefix: text('bib_prefix'),
    bibBase: integer('bib_base'),
    /** SOFT TR 7.5.4 — the class's start place ("Start 1"); NULL = unknown. */
    startName: text('start_name'),
    /** SOFT TR 4.12.6 — the class fee in kronor; NULL = not set. */
    entryFee: integer('entry_fee'),
    /** The youth fee of an open class; NULL = same as entry_fee. */
    youthEntryFee: integer('youth_entry_fee'),
    /** The late / walk-up surcharge in percent, capped per class type when
     * charged (shared-types fees.ts); NULL = none. */
    lateFeePct: integer('late_fee_pct'),
    /** Eventor's EntryFeeId of the class fee, youth fee and late fee,
     * written back as Fee/Id; NULL = not from Eventor. */
    eventorEntryFeeId: integer('eventor_entry_fee_id'),
    eventorYouthFeeId: integer('eventor_youth_fee_id'),
    eventorLateFeeId: integer('eventor_late_fee_id'),
    /** ADR-0019, in a 'guess_time' competition: the runners guess their
     * time. False makes it a fika class, where nobody runs. */
    guesses: integer('guesses', { mode: 'boolean' }).notNull().default(true),
    /** ADR-0019: the class has a "längst ifrån" (largest deviation). */
    countsWorst: integer('counts_worst', { mode: 'boolean' }).notNull().default(true),
  },
  (t) => [uniqueIndex('classes_name_per_comp').on(t.competitionId, t.name)]
);

// ---------------------------------------------------------------------------
// controls — mutable. Code is the SportIdent control code (typically 31-150).
// ---------------------------------------------------------------------------

export const controls = sqliteTable(
  'controls',
  {
    id: text('id').primaryKey(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    code: integer('code').notNull(),
  },
  (t) => [uniqueIndex('controls_code_per_comp').on(t.competitionId, t.code)]
);

// ---------------------------------------------------------------------------
// courses — mutable. A course typically maps 1:1 to a class but XML import
// may assign later, so class_id is NULL-able.
// ---------------------------------------------------------------------------

export const courses = sqliteTable('courses', {
  id: text('id').primaryKey(),
  competitionId: text('competition_id')
    .notNull()
    .references(() => competitions.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  classId: text('class_id').references(() => classes.id),
  lengthM: integer('length_m'),
  climbM: integer('climb_m'),
});

// ---------------------------------------------------------------------------
// course_controls — mutable. Ordered list of controls per course. order_idx
// is 0-based.
// ---------------------------------------------------------------------------

export const courseControls = sqliteTable(
  'course_controls',
  {
    id: text('id').primaryKey(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    controlId: text('control_id')
      .notNull()
      .references(() => controls.id, { onDelete: 'cascade' }),
    orderIdx: integer('order_idx').notNull(),
  },
  (t) => [uniqueIndex('course_controls_order').on(t.courseId, t.orderIdx)]
);

// ---------------------------------------------------------------------------
// competitors — mutable. consent_at_ms; name + club are scrubbable. consent_status is
// locked. Partial unique index on (competition_id, card_number) where card_number IS NOT NULL.
// ---------------------------------------------------------------------------

export const competitors = sqliteTable(
  'competitors',
  {
    id: text('id').primaryKey(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    /** Scrubbable PII (nulls / anonymises). */
    name: text('name').notNull(),
    /** Scrubbable PII (nulls / anonymises). */
    club: text('club'),
    classId: text('class_id')
      .notNull()
      .references(() => classes.id),
    /** NULL = no card pre-assigned; bound at walk-up or first read. */
    cardNumber: integer('card_number'),
    /** Timestamp of recorded consent; NULL allowed when
     * consent_status='pending_first_read' (the operator has not yet
     * confirmed for this competitor). */
    consentAtMs: integer('consent_at_ms'),
    /** 'explicit' (walk-up checkbox), 'pending_first_read'
     * (EntryList import), 'confirmed_on_read' (one-time toast confirmed). */
    consentStatus: text('consent_status', {
      enum: ['explicit', 'pending_first_read', 'confirmed_on_read'],
    })
      .notNull()
      .default('explicit'),
    /** Set when PII columns nulled by daily scrub;
     * non-null indicates an anonymized row. */
    scrubbedAtMs: integer('scrubbed_at_ms'),
    /** origin of this competitor row:
     * 'walkup'    — created by the operator at the registration desk
     * 'entrylist' — imported from an IOF XML 3.0 EntryList
     * 'meos' — auto-merged from MeOS via MOP receiver
     * Defaults to 'walkup' so pre-2.0 rows backfill cleanly. */
    source: text('source', { enum: ['walkup', 'entrylist', 'meos'] })
      .notNull()
      .default('walkup'),
    /** assigned start time as epoch ms. NULL = not drawn
     * (walk-up or late entry without a start slot). */
    startTimeMs: integer('start_time_ms'),
    /** SOFT TA till TR 7.8.3 — person id in Eventor, from the EntryList
     * import (Person/Id). The ResultList export writes it back so Eventor
     * links the result to the person. NULL = unknown. */
    eventorPersonId: integer('eventor_person_id'),
    /** SOFT TR 7.4.5 — seeding group in an elite class, 1 = strongest; NULL =
     * not seeded. Set by PUT …/lottning/:classId/seeding. */
    seedGroup: integer('seed_group'),
    /** SOFT TR 7.4.1 — earlier stage's running time (whole seconds, as ms)
     * from an imported ResultList, for pursuit (MeOS inputTime). */
    inputTimeMs: integer('input_time_ms'),
    /** The earlier stage's IOF ResultStatus ('OK', 'MissingPunch', …); NULL =
     * no matching result (MeOS inputStatus). */
    inputStatus: text('input_status'),
    /** SOFT TR 7.5.4 — bib (startnummer), text since it may carry a prefix;
     * unique per competition. NULL = none. */
    bib: text('bib'),
    /** SOFT TR 4.12.6 — class fee and capped surcharge (kronor) a runner
     * registered in LooL was told to pay; NULL for pre-entries (Eventor
     * decided their fee). */
    entryFee: integer('entry_fee'),
    lateFee: integer('late_fee'),
    /** Birth year (Eventor entry or cache, or the desk); in an open class it
     * decides youth (TR 4.12.6). NULL = unknown. PII. */
    birthYear: integer('birth_year'),
    /** The Eventor fee ids behind entry_fee / late_fee, fixed at
     * registration; NULL = not from Eventor. */
    eventorEntryFeeId: integer('eventor_entry_fee_id'),
    eventorLateFeeId: integer('eventor_late_fee_id'),
    /** SOFT TR 4.12.4 — rental fee charged to this runner, fixed when their
     * rental opens; NULL = no hired card. */
    cardFee: integer('card_fee'),
    /** What the runner paid at the desk (fee, surcharge and card rental
     * together, whole kronor); 0 = nothing. */
    paidAmount: integer('paid_amount').notNull().default(0),
    /** 'cash' | 'swish' | NULL. */
    paidMethod: text('paid_method'),
    /** Protected identity (skyddad identitet), set by the secretariat:
     * public outputs show privacy/protectedIdentity.ts's placeholder. */
    protected: integer('protected', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    // partial unique index: same physical card cannot be bound to two
    // competitors within a single competition. NULL card_number is allowed
    // multiply (un-attached competitors).
    uniqueIndex('competitors_card_per_comp')
      .on(t.competitionId, t.cardNumber)
      .where(sql`${t.cardNumber} IS NOT NULL`),
    uniqueIndex('competitors_bib_per_comp')
      .on(t.competitionId, t.bib)
      .where(sql`${t.bib} IS NOT NULL`),
  ]
);

// ---------------------------------------------------------------------------
// clubs — mutable autocomplete cache. The walk-up modal's
// club autocomplete reads with this table. name is the natural key (primary key
// directly); last_seen_at_ms is updated on every bind/walk-up so stale
// clubs naturally rank lower in the autocomplete sort.
// ---------------------------------------------------------------------------

export const clubs = sqliteTable('clubs', {
  name: text('name').primaryKey(),
  lastSeenAtMs: integer('last_seen_at_ms').notNull(),
});

// ---------------------------------------------------------------------------
// config — internal singleton key/value store. Uses key='node_id'
// for the per-install node identifier (stable across restarts).
// No FKs; intentionally simple.
// ---------------------------------------------------------------------------

export const config = sqliteTable('config', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

// ---------------------------------------------------------------------------
// events — immutable, append-only. PRIMARY KEY (node_id, local_seq), see
// ADR-0003. competition_id is nullable (pre-competition
// events from the idle bridge). Append-only invariant enforced by
// triggers in the hand-written drizzle/0000_baseline.sql.
// ---------------------------------------------------------------------------

/** How an event entered the system. `screen`: an operator or helper action
 * through the REST API; `readout`: the SI reader bridge; `radio`: ROC or
 * serial radio punches; `import`: Eventor, IOF XML or MeOS files; `system`:
 * the server on its own (auto-bind). `assistant` is reserved for MCP
 * writes (ADR-0014); nothing writes it yet. */
export const EVENT_SOURCES = [
  'screen',
  'readout',
  'radio',
  'import',
  'system',
  'assistant',
] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

/** Where an event came from and who made it: `local` for the operator
 * machine, an event code's id for a helper, null when no person acted. */
export interface EventOrigin {
  source: EventSource;
  actor: string | null;
}

export const events = sqliteTable(
  'events',
  {
    nodeId: text('node_id').notNull(),
    localSeq: integer('local_seq').notNull(),
    /** NULL = pre-competition event (e.g. idle bridge connection_changed). */
    competitionId: text('competition_id').references(() => competitions.id),
    eventType: text('event_type').notNull(),
    /** Host clock at the event itself (ms epoch). */
    eventTimeMs: integer('event_time_ms').notNull(),
    /** Host clock at insert time (ms epoch). May differ for replayed events. */
    recordedAtMs: integer('recorded_at_ms').notNull(),
    payload: text('payload', { mode: 'json' }).notNull().$type<EventPayload>(),
    source: text('source').notNull().$type<EventSource>(),
    actor: text('actor'),
  },
  (t) => [
    primaryKey({ columns: [t.nodeId, t.localSeq] }),
    index('idx_events_time').on(t.eventTimeMs),
    index('idx_events_comp').on(t.competitionId),
    index('idx_events_comp_type').on(t.competitionId, t.eventType),
  ]
);

// ===========================================================================
// Extensions for walk-up registration, hired cards and the Eventor cache.
// ===========================================================================
//
// Six tables: the Eventor cache, the MeOS shadow tables and hired cards.
// Locked by:
//
// - Eventor: on-boot fetch past 7 days; a refresh or a new key always fetches
// - MeOS: shadow meos_* tables; auto-merge into competitors with source='meos'
// - hired_cards: junction table with compound PK + contact info
// - docs/decisions/0006-personal-data.md (PII trade-off for the
//   national runner DB cache)

// ---------------------------------------------------------------------------
// The two Eventor tables live in lool.db-eventor, attached as schema eventor
// (db/eventorRegister.ts holds their DDL).
// ---------------------------------------------------------------------------
// eventor_clubs — mutable autocomplete cache of Swedish orienteering clubs.
// PK = Eventor numeric club id. Populated from /api/export/clubs?version=3.0.
// FK target for eventor_competitors.club_id.
// ---------------------------------------------------------------------------

export const eventorClubs = sqliteTable('eventor_clubs', {
  clubId: integer('club_id').primaryKey(),
  name: text('name').notNull(),
  shortName: text('short_name'),
  /** Display name Eventor recommends for media/results (may be NULL). */
  mediaName: text('media_name'),
  /** Parent district / region id (NULL for top-level clubs). */
  parentId: integer('parent_id'),
  /** Eventor `modifyTime` parsed to epoch ms; lets cache refresh diff. */
  modifyDateMs: integer('modify_date_ms').notNull(),
});

// ---------------------------------------------------------------------------
// eventor_competitors — national runner cache (~252 919 rows after a full
// refresh; ~96 918 with SI cards). PK = Eventor numeric person id.
//
// PII BUT NOT scrub-eligible — re-fetchable from Eventor
// any time; ADR-0006 records the trade-off (local-only cache, no
// phone/email, weekly refresh respects Eventor ToS).
// ---------------------------------------------------------------------------

export const eventorCompetitors = sqliteTable(
  'eventor_competitors',
  {
    personId: integer('person_id').primaryKey(),
    /** PII — re-fetchable; NOT scrubbed (ADR-0006). */
    familyName: text('family_name').notNull(),
    /** PII — re-fetchable; NOT scrubbed (ADR-0006). */
    givenName: text('given_name').notNull(),
    /** Year only (Eventor returns YYYY-01-01); may be NULL when undisclosed. */
    birthYear: integer('birth_year'),
    /** 'M' / 'F' / NULL — enum enforced at TS layer; SQL stays text. */
    sex: text('sex'),
    /** FK to eventor_clubs.club_id. NULL = orphan (no club affiliation). */
    clubId: integer('club_id').references(() => eventorClubs.clubId),
    /** SportIdent card number. NULL for runners without an SI card. */
    siCard: integer('si_card'),
    /** Emit card number (parallel Norwegian/legacy system). NULL is common. */
    emitCard: integer('emit_card'),
    /** Eventor `modifyTime` parsed to epoch ms. */
    modifyDateMs: integer('modify_date_ms').notNull(),
  },
  (t) => [
    // Partial (non-unique) index on si_card — the walk-up lookup path. Sub-ms
    // by card. NULL si_card is allowed multiply. Card NUMBER duplicates are
    // also tolerated because real Eventor data has them (family-shared
    // cards, replacement cards, rental pool).
    index('idx_eventor_si_card_lookup')
      .on(t.siCard)
      .where(sql`${t.siCard} IS NOT NULL`),
    // Plain index for the name-prefix autocomplete path (operator types
    // family name, picker resolves Eventor row → pre-fill).
    index('idx_eventor_name').on(t.familyName, t.givenName),
  ]
);

// ---------------------------------------------------------------------------
// meos_competitors — shadow table mirroring MeOS's <cmp> records.
// Populated by the MOP receiver. NO competition_id FK because MeOS state is
// scoped to a single bridge session, not per-competition (MeOS doesn't know
// our UUIDs anyway).
// ---------------------------------------------------------------------------

export const meosCompetitors = sqliteTable('meos_competitors', {
  /** MeOS internal id (32-bit integer). */
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  /** MeOS class id; resolves against meos_classes.id. NULL = unclassed. */
  classId: integer('class_id'),
  /** MeOS organisation id; resolves against meos_clubs.id. NULL = unclubbed. */
  orgId: integer('org_id'),
  /** MeOS status code (0=Unknown, 1=OK, ...). */
  statusCode: integer('status_code').notNull().default(0),
  /** Start time in tenths of a second; NULL if not yet started. */
  startTimeTenths: integer('start_time_tenths'),
  /** Running time in tenths of a second; NULL if not yet finished. */
  runningTimeTenths: integer('running_time_tenths'),
  /** Bib number (text — MeOS allows alphanumeric). */
  bib: text('bib'),
  cardNumber: integer('card_number'),
  /** Epoch ms of the most recent MOP payload that touched this row. */
  lastMopUpdateMs: integer('last_mop_update_ms').notNull(),
});

// ---------------------------------------------------------------------------
// meos_classes — shadow of MeOS class definitions. Name is the JOIN key for
// the auto-merge (we match MeOS classes against our `classes.name`).
// ---------------------------------------------------------------------------

export const meosClasses = sqliteTable('meos_classes', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  /** Sort-order hint MeOS provides; NULL when unset. */
  ord: integer('ord'),
  lastMopUpdateMs: integer('last_mop_update_ms').notNull(),
});

// ---------------------------------------------------------------------------
// meos_clubs — shadow of MeOS organisation definitions.
// ---------------------------------------------------------------------------

export const meosClubs = sqliteTable('meos_clubs', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  /** ISO 3166-1 alpha-3 country code; NULL = unknown. */
  nat: text('nat'),
  lastMopUpdateMs: integer('last_mop_update_ms').notNull(),
});

// ---------------------------------------------------------------------------
// hired_cards junction table for rental SI cards per competition.
// Compound PK on (competition_id, card_number) so the same physical card can
// be loaned at multiple competitions (different events, same hardware) but
// only ONE open rental per competition.
//
// PII — contact_name/phone/email/note are scrubbed by
// privacy/retention.ts. marked_at_ms / returned_at_ms / card_number are
// kept (the card number stays personal data while it links to a person).
// ---------------------------------------------------------------------------

export const hiredCards = sqliteTable(
  'hired_cards',
  {
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    cardNumber: integer('card_number').notNull(),
    /** Epoch ms when the operator marked the card as rented. */
    markedAtMs: integer('marked_at_ms').notNull(),
    /** Epoch ms when the operator marked the card as returned. NULL = open. */
    returnedAtMs: integer('returned_at_ms'),
    /** PII (scrub list). */
    contactName: text('contact_name'),
    /** PII (scrub list). */
    contactPhone: text('contact_phone'),
    /** PII (scrub list). */
    contactEmail: text('contact_email'),
    /** Free-form operator note; may contain PII (scrub list). */
    note: text('note'),
    /** SOFT TR 4.12.4 — rental fee (kronor) fixed when the rental opens;
     * NULL = none. */
    fee: integer('fee'),
  },
  (t) => [primaryKey({ columns: [t.competitionId, t.cardNumber] })]
);

// ===========================================================================
// course_replacements.
//
// Alternative control codes accepted in lieu of the expected control code on
// a given course. The reducer looks up replacement codes before comparing
// expected vs actual punches — if the punched code is in the replacement set
// for the expected code, it counts as a match. One-level lookup only (no
// chaining).
//
// Unique index prevents duplicate mappings for the same (course, expected)
// pair.
// ===========================================================================

export const courseReplacements = sqliteTable(
  'course_replacements',
  {
    id: text('id').primaryKey(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    /** The expected control code in the course sequence. */
    controlCode: integer('control_code').notNull(),
    /** An alternative punched code that counts as a hit on controlCode. */
    alternativeCode: integer('alternative_code').notNull(),
  },
  (t) => [
    uniqueIndex('course_replacements_unique').on(t.courseId, t.controlCode, t.alternativeCode),
  ]
);

// ===========================================================================
// event_codes.
//
// Admin codes for mobile sekretariat-helpers. A code of the form
// `<word>-<NNN>` (e.g. `sänkan-127`) scoped to a single competition lets
// helpers register walk-ups from their phones without exposing the bridge to
// the open LAN.
//
// Trust model: codes are single-competition scoped (competition_id FK),
// time-limited (expires_at_ms = competition.date + 24h), and revocable.
// The plaintext code is returned ONCE on generation and is never re-readable
// via GET. The GET surface returns only masked previews (e.g. `sän****27`).
//
// Signed cookie (lool_event_code) is issued by POST /access after
// validateCode succeeds; the signing secret is in the secrets file next to
// the database (config/secrets.ts), never in the database.
//
// Notes:
//   - docs/decisions/0007-access-on-the-lan.md
// ===========================================================================

export const eventCodes = sqliteTable(
  'event_codes',
  {
    id: text('id').primaryKey(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    /** Plaintext event code (e.g. `sänkan-127`). Stored so validateCode can
     * SELECT by code value; the GET surface masks this to `sän****27`. */
    code: text('code').notNull(),
    /** What the code may do (auth/capabilities.ts); chosen when it is made,
     * no default. */
    role: text('role', { enum: ['registration', 'secretariat'] }).notNull(),
    /** Epoch ms when this code expires (competition.date + 24h by default). */
    expiresAtMs: integer('expires_at_ms').notNull(),
    /** Epoch ms when the operator revoked this code; NULL = still active. */
    revokedAtMs: integer('revoked_at_ms'),
    /** Epoch ms when this code was generated. */
    createdAtMs: integer('created_at_ms').notNull(),
  },
  (t) => [
    // Fast lookup by competition + code (the validateCode hot path). Unique:
    // login picks one row by code, so a duplicate could grant the wrong role.
    uniqueIndex('idx_event_codes_comp_code').on(t.competitionId, t.code),
    // Fast listing of active codes per competition (the GET/list path).
    index('idx_event_codes_comp_active').on(t.competitionId, t.expiresAtMs),
  ]
);
