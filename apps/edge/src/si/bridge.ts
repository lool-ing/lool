// Authored for lool. Not ported from upstream.
//
// Wires the reader layer's SiMainStation events into the v1 SQLite event log + WS
// broadcast. The bridge is a thin event-driven adapter: each station event
// passes through `insertEvent` (the single insertion path) and, when an
// active competition is set, fans out via `wsBroadcast` on the
// `readout:<competitionId>` channel.
//
// card_read payload mirrors the reader layer's CardReadEvent
// shape exactly — top-level start/finish/check/clear HalfDayClock fields +
// card_holder + punch_count + punches[]. The helper
// `apps/edge/src/si/cardReadPayload.ts` builds the exact NdjsonEmitter shape;
// the EventPayload `card_read` arm imports CardReadEvent's component types
// (HalfDayClock + NdjsonPunch) from @lool-ing/sportident so any drift surfaces
// at TS-compile time (T-PAYLOAD-DRIFT mitigation).
//
// No-active-competition contract: when
// `getActiveCompetitionId()` returns null, the event still persists with
// `competition_id=null` (forensic value preserved) BUT `wsBroadcast` is NOT
// called. No phantom 'readout:__idle__' channel is fabricated.
//
// Analog: `lool-readout` in @lool-ing/sportident (src/bin/lool-readout.ts) — the
// same 5-event surface (cardInserted, cardRead, cardRemoved, frameError,
// connectionChanged) with NDJSON output swapped for SQLite + WS.

import type {
  SiMainStation,
  BaseSiCard,
  FrameError,
  ConnectionState,
  UnsupportedCard,
} from '@lool-ing/sportident';
import { readoutChannel } from '@lool-ing/shared-types';
import type { ChannelName } from '@lool-ing/shared-types';

import { and, asc, eq } from 'drizzle-orm';

import { cardTypeFromNumber } from './cardType.ts';
import { buildCardReadPayload, withoutRawPages } from './cardReadPayload.ts';
import { holderName, rememberHolderName } from './cardHolderHints.ts';
import { insertEvent } from './eventInserter.ts';
import type { DbHandle } from '../db/index.ts';
import type { ProjectionStore } from '../projection/store.ts';
import { loadVoidedControlCodes } from '../projection/loader.ts';
import type { PrinterSink, PrintEnvelope, ReceiptData, ReceiptTemplate } from '../print/sink.ts';
import { loadGuessReceipt } from '../print/guessReceipt.ts';
import {
  competitors,
  classes as classesTable,
  courses,
  courseControls,
  controls as controlsTable,
} from '../db/schema.ts';
import { skogisFromInput } from '@lool-ing/shared-types';

export interface BridgeOpts {
  /** Open SQLite handle from (`openDatabase`). */
  handle: DbHandle;
  /** Stable per-install node id (`ensureNodeId`). */
  nodeId: string;
  /** Returns the operator-selected active competition id, or null when no
   * competition is active (idle bridge). Read on every event — the bridge
   * holds no cached value of its own. */
  getActiveCompetitionId: () => string | null;
  /** WS fan-out hook. The bridge calls this only when
   * getActiveCompetitionId() !== null. */
  broadcast: (
    channel: ChannelName,
    envelope: { type: string; payload: unknown; seq?: number }
  ) => void;
  /** Projection-store hook. The bridge calls
   * `projectionStore.markDirty(id)` after every event that COULD change
   * the projection (card_inserted, card_read) — but ONLY when
   * getActiveCompetitionId() !== null. card_removed / card_unsupported / frame_error /
   * connection_changed never mark dirty (they don't influence the
   * projection). With no active competition, neither
   * broadcast nor markDirty fire. */
  projectionStore: ProjectionStore;
  /** Auto-print path. Wired in the bin (apps/edge/src/bin/
   * lool.ts) from app.printerSink. Optional so
   * tests that don't exercise auto-print can keep their existing
   * fixtures untouched (those tests gate the auto-print enqueue path
   * behind getCompetition returning a row with auto_print=true; without
   * the printerSink injected, auto-print stays silent). */
  printerSink?: PrinterSink;
  /** Competition row lookup for the auto-print gate. Returns
   * null when the competition doesn't exist (race with delete) or when
   * the bin chose not to wire the auto-print path. */
  getCompetition?: (competitionId: string) => {
    id: string;
    name: string;
    date: string;
    receipt_template: ReceiptTemplate;
    auto_print: boolean;
  } | null;
  /** Override of the auto-print delay (default 400ms).
   * Tests pass 0 alongside fake timers
   * for deterministic 400ms assertions. */
  autoPrintDelayMs?: number;
}

export interface AttachedBridge {
  /** Unsubscribe all 5 station listeners. Idempotent. */
  detach: () => void;
}

/**
 * Attach the 5-event station listener set to an opened SiMainStation. Returns
 * a handle whose `detach()` removes every listener so the caller can swap in
 * a fresh station after a reconnect.
 *
 * The implementation is intentionally side-effect free at module scope —
 * importing this file does NOT subscribe; attach must be called explicitly.
 */
export function attachBridge(station: SiMainStation, opts: BridgeOpts): AttachedBridge {
  /** Track pending setTimeout ids for the auto-print delay so
   * detach() can clear them (otherwise a fake-timer test's pending
   * timeout leaks across teardown). */
  const pendingAutoPrints = new Set<ReturnType<typeof setTimeout>>();
  const autoPrintDelayMs = opts.autoPrintDelayMs ?? 400;

  /** When no active
   * competition is set, neither broadcast nor markDirty fire. card_inserted +
   * card_read mark the projection dirty so the WS results channel re-pushes
   * within the debounce window; the other three events don't influence the
   * projection. */
  function maybeBroadcastAndMarkDirty(
    type: string,
    payload: unknown,
    seq: number,
    markDirty: boolean
  ): void {
    const activeId = opts.getActiveCompetitionId();
    if (activeId === null) return; // no active competition: no broadcast, no markDirty
    opts.broadcast(readoutChannel(activeId), { type, payload, seq });
    if (markDirty) opts.projectionStore.markDirty(activeId);
  }

  /** LOCKED — auto-print enqueue path. Contract: this
   * function calls projectionStore.recomputeNow synchronously inside the
   * 400ms setTimeout callback BEFORE reading projection state. The
   * 50ms-debounced markDirty path may not have completed by
   * 400ms on CPU-bound recomputes, so the explicit recompute here
   * guarantees the just-read card is reflected in the print envelope.
   * Unknown-card race (walk-up not yet completed): we skip the print
   * with a stderr warning rather than fabricating an empty envelope. */
  function enqueueAutoPrint(activeId: string, cardNumber: number): void {
    if (opts.printerSink === undefined) return;
    // Force-fresh projection. recomputeNow is synchronous.
    const projection = opts.projectionStore.recomputeNow(activeId);
    if (projection === null) {
      process.stderr.write(`auto-print skipped: projection unavailable for ${activeId}\n`);
      return;
    }
    // Resolve competitor by card_number.
    const competitorRow = opts.handle.db
      .select()
      .from(competitors)
      .where(and(eq(competitors.competitionId, activeId), eq(competitors.cardNumber, cardNumber)))
      .get();
    if (!competitorRow) {
      process.stderr.write(
        `auto-print skipped: unknown card ${cardNumber} in competition ${activeId}\n`
      );
      return;
    }
    const view = projection.competitors.get(competitorRow.id);
    if (!view) {
      process.stderr.write(
        `auto-print skipped: competitor ${competitorRow.id} absent from recomputed projection\n`
      );
      return;
    }
    const comp = opts.getCompetition?.(activeId);
    if (!comp) return;
    const guess = loadGuessReceipt(opts.handle, activeId, view);
    if (guess === null) {
      process.stderr.write(
        `auto-print skipped: no guess receipt for card ${cardNumber} (not a guessing runner, or read before the start)\n`
      );
      return;
    }
    const classRow = opts.handle.db
      .select()
      .from(classesTable)
      .where(eq(classesTable.id, competitorRow.classId))
      .get();
    if (!classRow) return;
    // class.course_id first, legacy courses.class_id fallback.
    const courseRow = opts.handle.db
      .select()
      .from(courses)
      .where(
        classRow.courseId !== null
          ? eq(courses.id, classRow.courseId)
          : and(eq(courses.competitionId, activeId), eq(courses.classId, classRow.id))
      )
      .get();
    const controlCodes: number[] = [];
    if (courseRow) {
      const rows = opts.handle.db
        .select({ code: controlsTable.code, idx: courseControls.orderIdx })
        .from(courseControls)
        .innerJoin(controlsTable, eq(controlsTable.id, courseControls.controlId))
        .where(eq(courseControls.courseId, courseRow.id))
        .orderBy(asc(courseControls.orderIdx))
        .all();
      for (const r of rows) controlCodes.push(r.code);
    }
    const classRows = projection.results_by_class.get(classRow.id) ?? [];
    const selfRow = classRows.find((r) => r.competitor_id === competitorRow.id);
    const leaderRow = classRows.find((r) => r.place === 1);
    const template: ReceiptTemplate = guess !== undefined ? 'guess' : comp.receipt_template;

    let skogisStats: ReceiptData['skogisStats'] | undefined;
    if (template === 'kids') {
      const sk = skogisFromInput({
        cardNumber: view.card_number ?? 0,
        name: view.name,
        club: view.club,
        classId: view.class_id,
        status: view.status,
        place: selfRow?.place ?? null,
        controlCount: view.latest_punches.length,
        bestLegs: 0,
        totalLegs: Math.max(1, view.latest_punches.length),
        startersInClass: Math.max(1, classRows.length),
      });
      skogisStats = sk.stats;
    }

    const data: ReceiptData = {
      competitor: view,
      competition: {
        id: comp.id,
        name: comp.name,
        date: comp.date,
        receipt_template: comp.receipt_template,
        auto_print: comp.auto_print,
      },
      classObj: { id: classRow.id, name: classRow.name },
      course: courseRow
        ? {
            id: courseRow.id,
            name: courseRow.name,
            length_m: courseRow.lengthM,
            climb_m: courseRow.climbM,
            control_codes: controlCodes,
            voided_codes: loadVoidedControlCodes(opts.handle, activeId),
          }
        : { id: '', name: '', length_m: null, climb_m: null, control_codes: [] },
      placeContext: {
        place: selfRow?.place ?? null,
        behind_leader_ms: selfRow?.behind_leader_ms ?? null,
        leader_name: leaderRow?.name ?? null,
        class_rows: classRows,
      },
      ...(skogisStats !== undefined ? { skogisStats } : {}),
      ...(guess !== undefined ? { guess } : {}),
    };
    const envelope: PrintEnvelope = {
      template,
      competition_id: activeId,
      card_number: view.card_number ?? 0,
      data,
    };
    opts.printerSink.print(envelope).catch((err: Error) => {
      process.stderr.write(`auto-print failed: ${err.message}\n`);
    });
  }

  const onCardInserted = (card: BaseSiCard): void => {
    const activeId = opts.getActiveCompetitionId();
    const payload = {
      event_type: 'card_inserted' as const,
      card_number: card.cardNumber,
      card_type: cardTypeFromNumber(card.cardNumber),
    };
    const r = insertEvent(
      opts.handle,
      opts.nodeId,
      'card_inserted',
      Date.now(),
      payload,
      activeId,
      { source: 'readout', actor: null }
    );
    maybeBroadcastAndMarkDirty('card_inserted', payload, r.local_seq, true);
  };

  const onCardRead = (card: BaseSiCard): void => {
    // full CardReadEvent shape via buildCardReadPayload — the same decoded
    // fields as NdjsonEmitter.card_read. payload.start / .finish / .check /
    // .clear are top-level HalfDayClock fields; punches[] is sourced from
    // card.raceResult.punches (NdjsonEmitter line 253). The card holder
    // data stays out of the event; only its name is kept in memory (ADR-0006).
    let payload = buildCardReadPayload(card);
    const activeId = opts.getActiveCompetitionId();
    const origin = { source: 'readout', actor: null } as const;
    let r;
    try {
      r = insertEvent(opts.handle, opts.nodeId, 'card_read', Date.now(), payload, activeId, origin);
    } catch (err) {
      // The station has already ACKed and beeped: a read the log refused
      // (disk or page limit) is lost, so retry once without the raw pages.
      if (!payload.raw) throw err;
      console.warn(`raw pages dropped: card_read insert failed (${(err as Error).name})`);
      payload = { ...payload, raw: null, raw_dropped: 'insert_failed' };
      r = insertEvent(opts.handle, opts.nodeId, 'card_read', Date.now(), payload, activeId, origin);
    }
    rememberHolderName(opts.nodeId, r.local_seq, holderName(card.raceResult.cardHolder));
    // The raw pages stay in the stored event; the screens never read them.
    maybeBroadcastAndMarkDirty('card_read', withoutRawPages(payload), r.local_seq, true);

    // Auto-print gate. Fires the print ~400ms after the
    // card_read row is committed (matches the readout view's live
    // behavior" timing). Gated by activeCompetitionId !== null AND
    // competition.auto_print === true. The gate lives in
    // enqueueAutoPrint, which awaits recomputeNow inline before reading
    // projection state.
    if (activeId !== null && opts.printerSink !== undefined && opts.getCompetition !== undefined) {
      const comp = opts.getCompetition(activeId);
      if (comp?.auto_print === true) {
        const cardNumber = card.cardNumber;
        const timeoutId = setTimeout(() => {
          pendingAutoPrints.delete(timeoutId);
          enqueueAutoPrint(activeId, cardNumber);
        }, autoPrintDelayMs);
        pendingAutoPrints.add(timeoutId);
      }
    }
  };

  const onCardRemoved = (cardNumber: number): void => {
    const activeId = opts.getActiveCompetitionId();
    const payload = {
      event_type: 'card_removed' as const,
      card_number: cardNumber,
    };
    const r = insertEvent(opts.handle, opts.nodeId, 'card_removed', Date.now(), payload, activeId, {
      source: 'readout',
      actor: null,
    });
    maybeBroadcastAndMarkDirty('card_removed', payload, r.local_seq, false);
  };

  const onFrameError = (err: FrameError): void => {
    const activeId = opts.getActiveCompetitionId();
    const payload = {
      event_type: 'frame_error' as const,
      // Length and cause only: raw_bytes may hold card-holder data, and the
      // event log is append-only. FrameError has no validated command byte.
      reason: err.error_code,
      length: err.raw_bytes.length,
      command: null,
    };
    const r = insertEvent(opts.handle, opts.nodeId, 'frame_error', Date.now(), payload, activeId, {
      source: 'readout',
      actor: null,
    });
    maybeBroadcastAndMarkDirty('frame_error', payload, r.local_seq, false);
  };

  const onCardUnsupported = (card: UnsupportedCard): void => {
    const activeId = opts.getActiveCompetitionId();
    const payload = {
      event_type: 'card_unsupported' as const,
      card_number: card.cardNumber,
      detect_command: card.command,
      ...(card.seriesByte !== undefined && { card_series_byte: card.seriesByte }),
    };
    const r = insertEvent(
      opts.handle,
      opts.nodeId,
      'card_unsupported',
      Date.now(),
      payload,
      activeId,
      {
        source: 'readout',
        actor: null,
      }
    );
    maybeBroadcastAndMarkDirty('card_unsupported', payload, r.local_seq, false);
  };

  const onConnectionChanged = (state: ConnectionState): void => {
    // the reader layer's SiMainStation always emits `connectionChanged` with a single
    // `state` arg (see @lool-ing/sportident, src/SiStation/SiMainStation.ts
    // `_emitState`). The schema arm allows an optional `error` field,
    // which the bridge never populates.
    const activeId = opts.getActiveCompetitionId();
    const payload = {
      event_type: 'connection_changed' as const,
      state,
    };
    const r = insertEvent(
      opts.handle,
      opts.nodeId,
      'connection_changed',
      Date.now(),
      payload,
      activeId,
      { source: 'readout', actor: null }
    );
    maybeBroadcastAndMarkDirty('connection_changed', payload, r.local_seq, false);
  };

  station.on('cardInserted', onCardInserted);
  station.on('cardRead', onCardRead);
  station.on('cardRemoved', onCardRemoved);
  station.on('cardUnsupported', onCardUnsupported);
  station.on('frameError', onFrameError);
  station.on('connectionChanged', onConnectionChanged);

  let detached = false;
  return {
    detach(): void {
      if (detached) return;
      detached = true;
      // clear any pending auto-print timeouts so they don't
      // fire after teardown (matters for fake-timer tests + Fastify
      // onClose cleanup; otherwise a tick after detach() emits an
      // unexpected print or hits a closed db handle).
      for (const t of pendingAutoPrints) clearTimeout(t);
      pendingAutoPrints.clear();
      station.off('cardInserted', onCardInserted);
      station.off('cardRead', onCardRead);
      station.off('cardRemoved', onCardRemoved);
      station.off('cardUnsupported', onCardUnsupported);
      station.off('frameError', onFrameError);
      station.off('connectionChanged', onConnectionChanged);
    },
  };
}
