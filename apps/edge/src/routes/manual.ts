// Authored for lool. Not ported from upstream.
//
// REST routes for the operator-attested DNF override flow:
//
//   - POST /api/competitions/:id/competitors/:competitorId/manual-dnf
//   - POST /api/competitions/:id/competitors/:competitorId/un-dnf
//
// Both endpoints:
//   1. Verify the competitor exists AND belongs to :id (the competition).
//      Cross-competition reject is the T-CROSS-COMP-MANUAL mitigation —
//      404 is returned even if the competitor exists in some other
//      competition. The reducer is per-competition so a
//      mis-targeted event would never reach the wrong projection, but the
//      pre-flight check keeps the API surface tight and the response
//      shape consistent.
//   2. Insert an event row via the shared `insertEvent` helper
//      so node_id + local_seq monotonicity is preserved.
//   3. Broadcast a `manual_dnf` / `un_dnf` envelope on `readout:<id>` so
//      the SPA readout view updates the row inline.
//   4. Call `projectionStore.markDirty(competitionId)` so the per-class
//      results channel reflects the new status after the debounced
//      recompute.
//
// Manual-DNF semantics live in the reducer (projection/reduce.ts):
//   - manual_dnf: forces status='DNF' and stores manual_dnf_reason. A
//     subsequent card_read does NOT overwrite the status (the override
//     wins until un_dnf clears it).
//   - un_dnf: clears the override and re-derives status from
//     latest_punches (PEND if no card_read, OK/MP otherwise).
//
// The un-dnf endpoint is intentionally idempotent at the REST layer — it
// returns 201 even when the competitor has no prior manual_dnf event,
// because the projection re-derivation is a no-op in that case. The
// alternative (404 / 409 on missing override) would require the reducer's
// state to be queryable from the route, which v1 does not need.
//
// DNF/MP detection allows a manual override path;
// reduce already handles `manual_dnf` + `un_dnf` event arms.
// Manual DNF popover is reversible via
// un_dnf — no irreversible mutations in v1.
//
// Notes:
// - reversible; reason field 1..500 chars
// - DNF/MP from event log + manual override path

import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';

import {
  ManualDnfInput,
  UnDnfInput,
  ManualStatusInput,
  ClearManualStatusInput,
  VoidLegInput,
  UnvoidLegInput,
  ManualFinishInput,
  ManualPunchInput,
  TimeAdditionInput,
  RemoveManualPunchInput,
  ClearCorrectionInput,
  readoutChannel,
} from '@lool-ing/shared-types';
import type { ZodType } from 'zod';
import {
  classes,
  competitions,
  competitors as competitorsTable,
  type EventPayload,
} from '../db/schema.ts';
import { startMs, startSource } from '../projection/dnfMp.ts';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';
import { cardClockToEpochMs, firstAndLastPunches } from '../projection/halfDayClockMath.ts';
import type { CompetitorView } from '../projection/types.ts';
import { insertEvent, withReason } from '../si/eventInserter.ts';
import { issuesToErrors } from './_zod-errors.ts';

/** The reason "Sätt ej utlästa till Ej start" writes; undo clears only
 * DNS with this reason (SOFT TA till TR 7.8.2). */
export const UNREAD_DNS_REASON = 'Ej utläst: satt till Ej start';

type CorrectionPayload = Extract<
  EventPayload,
  {
    event_type:
      | 'manual_finish_set'
      | 'manual_finish_cleared'
      | 'manual_punch_added'
      | 'manual_punch_removed'
      | 'time_addition_set'
      | 'time_addition_cleared';
  }
>;

type ManualStatusPayload = Extract<
  EventPayload,
  { event_type: 'manual_status_set' | 'clear_manual_status' }
>;

export default async function registerManualRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/manual-dnf',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      const parsed = ManualDnfInput.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const competitor = app.loolDb.db
        .select({ id: competitorsTable.id })
        .from(competitorsTable)
        .where(
          and(
            eq(competitorsTable.id, competitorId),
            eq(competitorsTable.competitionId, competitionId)
          )
        )
        .get();
      if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });

      const r = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'manual_dnf',
        Date.now(),
        { event_type: 'manual_dnf', competitor_id: competitorId, reason: parsed.data.reason },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'manual_dnf',
        payload: { competitor_id: competitorId, reason: parsed.data.reason },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ local_seq: r.local_seq });
    }
  );

  app.post<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/un-dnf',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      const competitor = app.loolDb.db
        .select({ id: competitorsTable.id })
        .from(competitorsTable)
        .where(
          and(
            eq(competitorsTable.id, competitorId),
            eq(competitorsTable.competitionId, competitionId)
          )
        )
        .get();
      if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });
      const parsed = UnDnfInput.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));

      const r = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'un_dnf',
        Date.now(),
        { event_type: 'un_dnf', competitor_id: competitorId, ...withReason(parsed.data.reason) },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'un_dnf',
        payload: { competitor_id: competitorId },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ local_seq: r.local_seq });
    }
  );

  // ---------------------------------------------------------------------------
  // generalized manual-status override.
  //
  //   POST /api/competitions/:id/competitors/:competitorId/status
  //        body: { status: 'DNF'|'DNS'|'DQ'|'CANCEL'|'MAX'|'MP', reason: string }
  //
  //   POST /api/competitions/:id/competitors/:competitorId/clear-status
  //        body: {} (presence is the action)
  //
  // Both endpoints share the same cross-competition pre-flight, event-insert,
  // WS broadcast, and projection-dirty contract as the legacy manual-dnf /
  // un-dnf pair above. The legacy routes stay because v1 fixtures and
  // older clients still post to them; both surfaces converge on the same
  // view.manual_status field in the reducer.
  // ---------------------------------------------------------------------------

  app.post<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/status',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      const parsed = ManualStatusInput.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const competitor = app.loolDb.db
        .select({ id: competitorsTable.id })
        .from(competitorsTable)
        .where(
          and(
            eq(competitorsTable.id, competitorId),
            eq(competitorsTable.competitionId, competitionId)
          )
        )
        .get();
      if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });

      // Idempotency: if the current projection already has the same manual_status
      // asserted, skip the event insertion and return 200 (not 201).
      const projection = app.projectionStore.recomputeNow(competitionId);
      const view = projection?.competitors.get(competitorId);
      if (view?.manual_status === parsed.data.status) {
        return reply.code(200).send({ idempotent: true });
      }

      const r = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'manual_status_set',
        Date.now(),
        {
          event_type: 'manual_status_set',
          competitor_id: competitorId,
          status: parsed.data.status,
          reason: parsed.data.reason,
        },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'manual_status_set',
        payload: {
          competitor_id: competitorId,
          status: parsed.data.status,
          reason: parsed.data.reason,
        },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ local_seq: r.local_seq });
    }
  );

  app.post<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/clear-status',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      // Reject unexpected body fields (LOW: was passthrough, now strict).
      const parsedBody = ClearManualStatusInput.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send(issuesToErrors(parsedBody.error.issues));
      }
      const competitor = app.loolDb.db
        .select({ id: competitorsTable.id })
        .from(competitorsTable)
        .where(
          and(
            eq(competitorsTable.id, competitorId),
            eq(competitorsTable.competitionId, competitionId)
          )
        )
        .get();
      if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });

      // Idempotency: if manual_status is already null, return 200 without event.
      const projection = app.projectionStore.recomputeNow(competitionId);
      const view = projection?.competitors.get(competitorId);
      if (view !== undefined && view.manual_status === null) {
        return reply.code(200).send({ idempotent: true });
      }

      const r = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'clear_manual_status',
        Date.now(),
        {
          event_type: 'clear_manual_status',
          competitor_id: competitorId,
          ...withReason(parsedBody.data.reason),
        },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'clear_manual_status',
        payload: { competitor_id: competitorId },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ local_seq: r.local_seq });
    }
  );

  // ---------------------------------------------------------------------------
  // voided-leg routes.
  //
  //   POST /api/competitions/:id/competitors/:cid/void-leg
  //   POST /api/competitions/:id/competitors/:cid/unvoid-leg
  //
  // A voided leg means "approve without this control" for one runner; the
  // running time is never reduced (SOFT TR 4.20.10, decided 2026-10-05), so
  // the body takes no time cap.
  //
  // Both endpoints follow the same pattern as the manual-status routes:
  //   1. Cross-competition pre-flight (404 if competitor not in competition).
  //   2. Zod-validate body.
  //   3. Insert event via insertEvent.
  //   4. Broadcast on readout channel.
  //   5. markDirty for projection recompute.
  //
  // mitigation: control_code is validated as integer by Zod;
  // competitor ownership is verified by the cross-competition pre-flight.
  // ---------------------------------------------------------------------------

  app.post<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/void-leg',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      const parsed = VoidLegInput.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const competitor = app.loolDb.db
        .select({ id: competitorsTable.id })
        .from(competitorsTable)
        .where(
          and(
            eq(competitorsTable.id, competitorId),
            eq(competitorsTable.competitionId, competitionId)
          )
        )
        .get();
      if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });

      const r = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'leg_voided',
        Date.now(),
        {
          event_type: 'leg_voided',
          competitor_id: competitorId,
          control_code: parsed.data.control_code,
          reason: parsed.data.reason,
        },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'leg_voided',
        payload: {
          competitor_id: competitorId,
          control_code: parsed.data.control_code,
        },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ local_seq: r.local_seq });
    }
  );

  app.post<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/unvoid-leg',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      const parsed = UnvoidLegInput.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const competitor = app.loolDb.db
        .select({ id: competitorsTable.id })
        .from(competitorsTable)
        .where(
          and(
            eq(competitorsTable.id, competitorId),
            eq(competitorsTable.competitionId, competitionId)
          )
        )
        .get();
      if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });

      const r = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'leg_unvoided',
        Date.now(),
        {
          event_type: 'leg_unvoided',
          competitor_id: competitorId,
          control_code: parsed.data.control_code,
          ...withReason(parsed.data.reason),
        },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'leg_unvoided',
        payload: {
          competitor_id: competitorId,
          control_code: parsed.data.control_code,
        },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ local_seq: r.local_seq });
    }
  );

  // ---------------------------------------------------------------------------
  // SOFT TA till TR 7.8.2 — "Sätt ej utlästa till Ej start".
  //
  //   POST /api/competitions/:id/unread-dns       → { count }
  //   POST /api/competitions/:id/unread-dns/undo  → { count }
  //
  // Unread is not "not started", so nothing infers DNS. The operator sets
  // every runner with no read-out and no status to DNS, as MeOS "Sätt okända
  // löpare utan registrering till <Ej Start>" (TabRunner.cpp:974-986). The
  // fixed reason marks these, so undo clears exactly them (still DNS with
  // that reason and still no read-out).
  // ---------------------------------------------------------------------------
  const bulk = (
    competitionId: string,
    actor: string | null,
    pick: (v: CompetitorView) => boolean,
    payload: (competitorId: string) => ManualStatusPayload
  ): number | null => {
    const state = app.projectionStore.recomputeNow(competitionId);
    if (state === null) return null;
    const ids = [...state.competitors.values()].filter(pick).map((v) => v.id);
    const written = app.loolDb.sqlite.transaction(() =>
      ids.map((id) => {
        const p = payload(id);
        return {
          p,
          r: insertEvent(app.loolDb, app.loolNodeId, p.event_type, Date.now(), p, competitionId, {
            source: 'screen',
            actor,
          }),
        };
      })
    )();
    for (const { p, r } of written) {
      const { event_type: type, ...rest } = p;
      app.wsBroadcast(readoutChannel(competitionId), { type, payload: rest, seq: r.local_seq });
    }
    if (ids.length > 0) app.projectionStore.markDirty(competitionId);
    return ids.length;
  };

  app.post<{ Params: { id: string } }>('/api/competitions/:id/unread-dns', async (req, reply) => {
    const count = bulk(
      req.params.id,
      req.loolActor,
      (v) => v.status === 'PEND' && v.manual_status === null && v.card_read_history.length === 0,
      (competitorId) => ({
        event_type: 'manual_status_set',
        competitor_id: competitorId,
        status: 'DNS',
        reason: UNREAD_DNS_REASON,
      })
    );
    if (count === null) return reply.code(404).send({ error: 'competition_not_found' });
    return reply.code(201).send({ count });
  });

  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/unread-dns/undo',
    async (req, reply) => {
      const count = bulk(
        req.params.id,
        req.loolActor,
        (v) =>
          v.manual_status === 'DNS' &&
          v.manual_dnf_reason === UNREAD_DNS_REASON &&
          v.card_read_history.length === 0,
        (competitorId) => ({ event_type: 'clear_manual_status', competitor_id: competitorId })
      );
      if (count === null) return reply.code(404).send({ error: 'competition_not_found' });
      return reply.code(201).send({ count });
    }
  );

  // ---------------------------------------------------------------------------
  // Secretariat corrections. Each is one event with a reason, removed by a
  // compensating event; the projection folds them over the whole log, so a
  // later read-out does not overwrite one (projection/corrections.ts).
  //
  //   POST …/competitors/:cid/manual-finish        SOFT TR 4.20.6 — MeOS
  //   POST …/competitors/:cid/clear-manual-finish  "Måltid:" (TabRunner.cpp:3446)
  //   POST …/competitors/:cid/manual-punch         SOFT TR 8.1.4 (kommentar) — MeOS
  //   POST …/competitors/:cid/remove-manual-punch  "<< Lägg till stämpling" (:3571)
  //   POST …/competitors/:cid/time-addition        SOFT TR 10.4.2, TR 4.18.14 —
  //   POST …/competitors/:cid/clear-time-addition  MeOS "Tidstillägg:" (:3455)
  // ---------------------------------------------------------------------------
  const correction = <T>(
    path: string,
    schema: ZodType<T>,
    payload: (competitorId: string, body: T) => CorrectionPayload
  ): void => {
    app.post<{ Params: { id: string; competitorId: string } }>(
      `/api/competitions/:id/competitors/:competitorId/${path}`,
      async (req, reply) => {
        const { id: competitionId, competitorId } = req.params;
        const parsed = schema.safeParse(req.body ?? {});
        if (!parsed.success) {
          return reply.code(400).send(issuesToErrors(parsed.error.issues));
        }
        const competitor = app.loolDb.db
          .select({ id: competitorsTable.id })
          .from(competitorsTable)
          .where(
            and(
              eq(competitorsTable.id, competitorId),
              eq(competitorsTable.competitionId, competitionId)
            )
          )
          .get();
        if (!competitor) return reply.code(404).send({ error: 'competitor_not_found' });

        const p = payload(competitorId, parsed.data);
        const r = insertEvent(
          app.loolDb,
          app.loolNodeId,
          p.event_type,
          Date.now(),
          p,
          competitionId,
          { source: 'screen', actor: req.loolActor }
        );
        const { event_type: type, ...rest } = p;
        app.wsBroadcast(readoutChannel(competitionId), { type, payload: rest, seq: r.local_seq });
        app.projectionStore.markDirty(competitionId);
        return reply.code(201).send({ local_seq: r.local_seq });
      }
    );
  };

  // GET …/competitors/:cid/corrections — what the correction panel shows:
  // the corrections in force and the projected result they give. start_ms
  // is the start the running time runs from (class start method, latest
  // read), which a finish typed by hand is placed after.
  app.get<{ Params: { id: string; competitorId: string } }>(
    '/api/competitions/:id/competitors/:competitorId/corrections',
    async (req, reply) => {
      const { id: competitionId, competitorId } = req.params;
      const view = app.projectionStore.recomputeNow(competitionId)?.competitors.get(competitorId);
      if (view === undefined) return reply.code(404).send({ error: 'competitor_not_found' });
      const comp = app.loolDb.db
        .select({
          date: competitions.date,
          clockOffsetMin: competitions.clockOffsetMin,
          raceStartedAtMs: competitions.raceStartedAtMs,
        })
        .from(competitions)
        .where(eq(competitions.id, competitionId))
        .get()!;
      const cls = app.loolDb.db
        .select({ startMethod: classes.startMethod })
        .from(classes)
        .where(eq(classes.id, view.class_id))
        .get();
      const read = view.card_read_history.at(-1);
      const offsetMin = competitionClockOffsetMin(comp.date, comp.clockOffsetMin);
      // Read-outs only, as the projection scores them: a read before the
      // race started is an identity scan (it stays in the history but is not
      // a read-out; see enteredRunners.readOut).
      const readOuts = view.card_read_history.filter(
        (r) => comp.raceStartedAtMs !== null && r.event_time_ms >= comp.raceStartedAtMs
      );
      const scored = readOuts.at(-1);
      return reply.send({
        status: view.status,
        elapsed_time_ms: view.elapsed_time_ms,
        start_ms: startMs({
          start: read?.start ?? null,
          cardType: read?.card_type ?? '',
          readAtMs: read?.event_time_ms ?? 0,
          drawnStartMs: view.start_time_ms,
          clockOffsetMin: offsetMin,
          startMethod: cls?.startMethod ?? 'auto',
        }),
        read_at_ms: view.card_read_history.at(-1)?.event_time_ms ?? null,
        start_method: cls?.startMethod ?? 'auto',
        // Read-only, for the edit dialog (start, punches and splits): the
        // drawn start, the late-start warning the projection already holds
        // (none for start_punch classes), and the latest read as the card
        // gave it. `check` is not kept on the view, so it is not here.
        drawn_start_ms: view.start_time_ms,
        late_start_ms: view.late_start_ms,
        read_count: readOuts.length,
        start_source: startSource({
          start: scored?.start ?? null,
          cardType: scored?.card_type ?? '',
          readAtMs: scored?.event_time_ms ?? 0,
          drawnStartMs: view.start_time_ms,
          clockOffsetMin: offsetMin,
          startMethod: cls?.startMethod ?? 'auto',
        }),
        latest_read:
          scored === undefined
            ? null
            : {
                punches: scored.punches,
                start: scored.start,
                finish: scored.finish,
                card_type: scored.card_type,
                read_at_ms: scored.event_time_ms,
                // Placed like the projection places them (SI5 has no PM bit).
                start_ms:
                  scored.start === null
                    ? null
                    : cardClockToEpochMs(
                        scored.start,
                        scored.card_type,
                        scored.event_time_ms,
                        offsetMin
                      ),
                finish_ms:
                  scored.finish === null
                    ? null
                    : cardClockToEpochMs(
                        scored.finish,
                        scored.card_type,
                        scored.event_time_ms,
                        offsetMin
                      ),
                // ADR-0013 step 2: first and last start/finish where they differ.
                first_last: firstAndLastPunches(scored, scored.event_time_ms, offsetMin),
              },
        missing_codes: view.missing_codes,
        manual_finish_ms: view.manual_finish_ms,
        manual_finish_reason: view.manual_finish_reason,
        manual_punches: view.manual_punches,
        time_addition_min: view.time_addition_min,
        time_addition_reason: view.time_addition_reason,
      });
    }
  );

  correction('manual-finish', ManualFinishInput, (competitor_id, body) => ({
    event_type: 'manual_finish_set',
    competitor_id,
    finish_ms: body.finish_ms,
    reason: body.reason,
  }));
  correction('clear-manual-finish', ClearCorrectionInput, (competitor_id, body) => ({
    event_type: 'manual_finish_cleared',
    competitor_id,
    ...withReason(body.reason),
  }));
  correction('manual-punch', ManualPunchInput, (competitor_id, body) => ({
    event_type: 'manual_punch_added',
    competitor_id,
    control_code: body.control_code,
    reason: body.reason,
  }));
  correction('remove-manual-punch', RemoveManualPunchInput, (competitor_id, body) => ({
    event_type: 'manual_punch_removed',
    competitor_id,
    control_code: body.control_code,
    ...withReason(body.reason),
  }));
  correction('time-addition', TimeAdditionInput, (competitor_id, body) => ({
    event_type: 'time_addition_set',
    competitor_id,
    minutes: body.minutes,
    reason: body.reason,
  }));
  correction('clear-time-addition', ClearCorrectionInput, (competitor_id, body) => ({
    event_type: 'time_addition_cleared',
    competitor_id,
    ...withReason(body.reason),
  }));
}
