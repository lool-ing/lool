// Authored for lool. Not ported from upstream.
//
// REST CRUD for competitions — the mutable-config-tables
// surface that the SvelteKit wizard consumes. The three-click
// wizard locks the four mutable fields (name, date, receipt_template,
// auto_print); auto_print persists as a boolean on the
// competitions row.
//
// Routes registered here:
//   - GET    /api/competitions                — list ordered by created_at_ms DESC
//   - POST   /api/competitions                — create + 201 echo of stored row
//   - GET    /api/competitions/:id            — 200 with embedded classes + courses, 404 if missing
//   - PATCH  /api/competitions/:id            — partial update; 200 with the post-update row, 404 if missing
//   - DELETE /api/competitions/:id            — 204 for one with no events, else 409
//
// Body validation pattern (used everywhere):
//   const parsed = Schema.safeParse(req.body);
//   if (!parsed.success) return reply.code(400).send({ errors: parsed.error.issues.map(...) });
//
// Empty-body PATCH is intentionally a no-op 200 — Zod's `.optional()` chain
// accepts {} as valid input. The Drizzle update is short-circuited when
// `Object.keys(parsed.data).length === 0` so we don't issue an UPDATE with
// no SET clause.
//
// Out of scope: deleting a competition that has events (ADR-0003).
//
// Notes:
// - event-level boolean, persisted on competitions row

import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { and, count, desc, eq, asc, gte, inArray, isNotNull } from 'drizzle-orm';

import {
  CompetitionCreateInput,
  CompetitionPatchInput,
  type CompetitionDTO,
  type ClassDTO,
} from '@lool-ing/shared-types';
import { competitions, classes, competitors, events, type EventPayload } from '../db/schema.ts';
import { writeStartTimes } from '../db/startTimes.ts';
import { loadCourseDTOs } from './_courses.ts';
import type { Competition } from '../db/types.ts';
import { issuesToErrors } from './_zod-errors.ts';
import { insertEvent, withReason } from '../si/eventInserter.ts';
import { OptionalReason, readoutChannel, resultsChannel } from '@lool-ing/shared-types';
import { z } from 'zod';
import { closingTime } from './_closingTime.ts';
import { maxTimeLocked } from './_maxTime.ts';
import { resetsToUndo } from './_resetUndo.ts';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';
import { liveresultatPwdKey } from '../config/secrets.ts';
import { loadActiveCompetitionId, setActiveCompetitionIdRow } from './sessions.ts';
import { cardClockToEpochMs } from '../projection/halfDayClockMath.ts';
import {
  moveCommonStart,
  setCommonStart,
  startCommonNow,
  startRace,
  writeCommonStart,
} from '../race/commonStart.ts';

const MaxTimeInput = z.object({ max_time_sec: z.number().int().positive().nullable() }).strict();
const CommonStartInput = z
  .object({
    start_time_ms: z.number().int().positive(),
    /** The race start the operator confirmed moving, once it has started. */
    replaces_start_ms: z.number().int().positive().optional(),
  })
  .strict();

// The reset an undo was confirmed for (GET …/reset-race/undo gives it).
const UndoResetInput = z
  .object({
    node_id: z.string().min(1),
    local_seq: z.number().int().positive(),
    reason: OptionalReason,
  })
  .strict();

// ---------------------------------------------------------------------------
// Row → DTO mappers. apps/edge owns the boundary translation; shared-types
// stays Drizzle-free.
// ---------------------------------------------------------------------------

const VALID_RECEIPT_TEMPLATES = new Set([
  'classic',
  'standing',
  'detailed',
  'top4',
  'minimal',
  'kids',
] as const);
type ReceiptTemplate = CompetitionDTO['receipt_template'];

function normaliseReceiptTemplate(value: string): ReceiptTemplate {
  // Schema column is plain TEXT (left enum narrowing to the Zod
  // boundary). The route boundary only writes the six locked values, but a
  // hand-edited row could be anything — fall back to 'classic' so the wire
  // DTO always satisfies the Zod enum.
  return VALID_RECEIPT_TEMPLATES.has(value as ReceiptTemplate)
    ? (value as ReceiptTemplate)
    : 'classic';
}

function competitionRowToDTO(row: Competition): CompetitionDTO {
  return {
    id: row.id,
    name: row.name,
    date: row.date,
    receipt_template: normaliseReceiptTemplate(row.receiptTemplate),
    auto_print: row.autoPrint,
    created_at_ms: row.createdAtMs,
    race_started_at_ms: row.raceStartedAtMs,
    timing_format: (row.timingFormat === 'tenths' ? 'tenths' : 'seconds') as 'seconds' | 'tenths',
    // expose Eventor linkage; null when not linked.
    eventor_event_id: row.eventorEventId ?? null,
    max_time_sec: row.maxTimeSec ?? null,
    clock_offset_min: competitionClockOffsetMin(row.date, row.clockOffsetMin),
    level: row.level,
    distance: row.distance,
    retention_hold_since_ms: row.retentionHoldSinceMs,
    result_form: row.resultForm,
    theme: row.theme,
    worst_label: row.worstLabel,
    organiser_rule: row.organiserRule,
    organiser_scope: row.organiserScope,
    winner_scope: row.winnerScope,
    results_revealed: row.resultsRevealed,
    planned_start_ms: row.plannedStartMs,
  };
}

export default async function registerCompetitions(app: FastifyInstance): Promise<void> {
  const hasEvents = (id: string): boolean =>
    app.loolDb.db
      .select({ seq: events.localSeq })
      .from(events)
      .where(eq(events.competitionId, id))
      .limit(1)
      .get() !== undefined;

  /** Cards read from a check unit are kept on the row, with no event, and the
   * in-forest list needs them (SOFT TR 4.22.1). */
  const hasReads = (row: Competition): boolean =>
    hasEvents(row.id) || (row.checkunitCards !== null && row.checkunitCards !== '[]');

  // GET /api/competitions — list ordered by created_at_ms DESC.
  app.get('/api/competitions', async (req) => {
    const rows = app.loolDb.db
      .select()
      .from(competitions)
      .orderBy(desc(competitions.createdAtMs))
      .all();
    // Only the operator machine deletes (server.ts), so only it is offered to.
    const operator = app.loolIsOperatorMachine(req.socket.remoteAddress);
    return {
      competitions: rows.map((r) => ({
        ...competitionRowToDTO(r),
        deletable: operator && r.retentionHoldSinceMs === null && !hasReads(r),
      })),
    };
  });

  // POST /api/competitions — create + 201 echo.
  app.post('/api/competitions', async (req, reply) => {
    const parsed = CompetitionCreateInput.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(issuesToErrors(parsed.error.issues));
    }
    const now = Date.now();
    const id = crypto.randomUUID();
    // Template defaults to classic server-side; auto-print defaults to false (OFF). The Drizzle `competitions` row stores
    // receipt_template as TEXT (no enum at the column layer, by design — plan
    // 02 left enum narrowing to the Zod boundary so later templates
    // don't require a schema migration).
    const row: Competition = {
      id,
      name: parsed.data.name,
      date: parsed.data.date,
      receiptTemplate: parsed.data.receipt_template ?? 'classic',
      autoPrint: parsed.data.auto_print ?? false,
      createdAtMs: now,
      // new competitions start in pre-race phase. Operator
      // flips this via POST /api/competitions/:id/start-race when the
      // race actually begins.
      raceStartedAtMs: null,
      // v1 columns — null on creation; set later via PATCH or wizard.
      liveresultatId: null,
      // caller may supply eventor_event_id to link on creation
      // (wizard Eventor quickstart path).
      eventorEventId: parsed.data.eventor_event_id ?? null,
      timingFormat: 'seconds',
      maxTimeSec: null,
      clockOffsetMin: null,
      level: null,
      distance: null,
      rocCompetitionId: null,
      rocEnabled: false,
      rocStartId: null,
      rocLastId: null,
      rocControls: null,
      rocStartCodes: null,
      rocCheckCodes: null,
      rocFinishCodes: null,
      cardFee: null,
      checkunitCards: null,
      checkunitOverflow: null,
      checkunitReadAtMs: null,
      retentionHoldSinceMs: null,
      resultForm: 'standard',
      theme: 'none',
      worstLabel: null,
      organiserCount: 2,
      organiserRule: 'furthest',
      organiserScope: 'class',
      winnerScope: 'class',
      resultsRevealed: false,
      plannedStartMs: null,
    };
    app.loolDb.db.insert(competitions).values(row).run();
    return reply.code(201).send(competitionRowToDTO(row));
  });

  // GET /api/competitions/:id — 200 with embedded classes + courses, 404 if missing.
  app.get<{ Params: { id: string } }>('/api/competitions/:id', async (req, reply) => {
    const { id } = req.params;
    const compRow = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
    if (!compRow) return reply.code(404).send({ error: 'competition not found' });

    const classRows = app.loolDb.db
      .select()
      .from(classes)
      .where(eq(classes.competitionId, id))
      .orderBy(asc(classes.name))
      .all();
    const classDTOs: ClassDTO[] = classRows.map((c) => ({
      id: c.id,
      competition_id: c.competitionId,
      name: c.name,
      short_name: c.shortName,
      no_timing: c.noTiming,
      start_method: c.startMethod,
      course_id: c.courseId,
      guesses: c.guesses,
      counts_worst: c.countsWorst,
    }));

    const courseDTOs = loadCourseDTOs(app.loolDb, id);

    return {
      competition: competitionRowToDTO(compRow),
      classes: classDTOs,
      courses: courseDTOs,
      // SOFT TR 4.16.3, TR 4.22.1: when the finish closes (for the PM).
      closing: closingTime(app.loolDb, id),
      // SOFT TR 4.21.2: the screen asks instead of copying the rule.
      max_time_locked: maxTimeLocked(app.loolDb, id, Date.now()),
    };
  });

  // PATCH /api/competitions/:id — partial update; 200 with the post-update row.
  app.patch<{ Params: { id: string } }>('/api/competitions/:id', async (req, reply) => {
    const { id } = req.params;
    const parsed = CompetitionPatchInput.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(issuesToErrors(parsed.error.issues));
    }
    const existing = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'competition not found' });

    // Map snake_case wire fields → camelCase Drizzle column accessors. Use
    // the Competition row type so the receiptTemplate enum stays narrow.
    const patch: Partial<Competition> = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.date !== undefined) patch.date = parsed.data.date;
    if (parsed.data.receipt_template !== undefined)
      patch.receiptTemplate = parsed.data.receipt_template;
    if (parsed.data.auto_print !== undefined) patch.autoPrint = parsed.data.auto_print;
    if (parsed.data.timing_format !== undefined) patch.timingFormat = parsed.data.timing_format;
    // null explicitly unlinks; positive integer links a new event.
    if ('eventor_event_id' in parsed.data)
      patch.eventorEventId = parsed.data.eventor_event_id ?? null;
    // ADR-0009 — null clears the override (back to the date's default).
    if (parsed.data.clock_offset_min !== undefined)
      patch.clockOffsetMin = parsed.data.clock_offset_min;
    // SOFT TR 3.3.1 — competition level; null clears it.
    if (parsed.data.level !== undefined) patch.level = parsed.data.level;
    // SOFT TA till TR 7.4.4 — distance; null clears it.
    if (parsed.data.distance !== undefined) patch.distance = parsed.data.distance;
    // ADR-0019: the form decides the result, so it is locked once the race
    // has started; the theme and the label are only looks, and the
    // prize-giving reveals the results (and may hide them again).
    if (parsed.data.result_form !== undefined && parsed.data.result_form !== existing.resultForm) {
      if (existing.raceStartedAtMs !== null) return reply.code(409).send({ error: 'race_started' });
      patch.resultForm = parsed.data.result_form;
    }
    if (parsed.data.theme !== undefined) patch.theme = parsed.data.theme;
    if (parsed.data.worst_label !== undefined)
      patch.worstLabel = parsed.data.worst_label === '' ? null : parsed.data.worst_label;
    // Who organises next year may be a secret until the prize-giving, so the
    // rules stay open after the start and close once the results are out.
    const rules = {
      organiserRule: parsed.data.organiser_rule ?? existing.organiserRule,
      organiserScope: parsed.data.organiser_scope ?? existing.organiserScope,
      winnerScope: parsed.data.winner_scope ?? existing.winnerScope,
    };
    if (
      rules.organiserRule !== existing.organiserRule ||
      rules.organiserScope !== existing.organiserScope ||
      rules.winnerScope !== existing.winnerScope
    ) {
      if (existing.resultsRevealed) return reply.code(409).send({ error: 'results_revealed' });
      Object.assign(patch, rules);
    }
    if (parsed.data.results_revealed !== undefined)
      patch.resultsRevealed = parsed.data.results_revealed;

    // Empty-body PATCH is a no-op 200 (idempotent). Skip the UPDATE so we
    // don't issue a SET-less SQL statement.
    if (Object.keys(patch).length > 0) {
      const { db } = app.loolDb;
      // ADR-0009: start times are defined on the competition clock. When
      // the offset in force changes (override, or a date with another
      // default), shift every stored start by the difference so it keeps
      // its clock time: correcting the offset must not change a result.
      const before = competitionClockOffsetMin(existing.date, existing.clockOffsetMin);
      const after = competitionClockOffsetMin(
        patch.date ?? existing.date,
        patch.clockOffsetMin !== undefined ? patch.clockOffsetMin : existing.clockOffsetMin
      );
      const shiftMs = (after - before) * 60_000;
      // The common start (ADR-0019) is on the same clock as the runners' starts.
      if (shiftMs !== 0 && existing.plannedStartMs !== null)
        patch.plannedStartMs = existing.plannedStartMs - shiftMs;
      // Finishes entered by hand (SOFT TR 4.20.6) are on the same clock.
      const manualFinishes =
        shiftMs === 0
          ? []
          : [...(app.projectionStore.recomputeNow(id)?.competitors.values() ?? [])].filter(
              (v) => v.manual_finish_ms !== null
            );
      app.loolDb.sqlite.transaction(() => {
        db.update(competitions).set(patch).where(eq(competitions.id, id)).run();
        if (shiftMs !== 0) {
          // Start times are events (ADR-0003 update 2026-10): the shift is
          // one start_times_set event for the runners and every class grid,
          // so the projection moves with the cache.
          const starts = db
            .select({ id: competitors.id, startTimeMs: competitors.startTimeMs })
            .from(competitors)
            .where(and(eq(competitors.competitionId, id), isNotNull(competitors.startTimeMs)))
            .all();
          const grids = db
            .select({
              id: classes.id,
              firstStartMs: classes.firstStartMs,
              intervalSec: classes.startIntervalSec,
            })
            .from(classes)
            .where(and(eq(classes.competitionId, id), isNotNull(classes.firstStartMs)))
            .all();
          writeStartTimes(app.loolDb, app.loolNodeId, id, {
            origin: { source: 'screen', actor: req.loolActor },
            cause: 'clock_shift',
            classId: null,
            changes: starts.map((r) => ({
              competitorId: r.id,
              startTimeMs: r.startTimeMs! - shiftMs,
            })),
            classGrids: grids.map((g) => ({
              classId: g.id,
              firstStartMs: g.firstStartMs! - shiftMs,
              intervalSec: g.intervalSec,
            })),
          });
          for (const v of manualFinishes) {
            insertEvent(
              app.loolDb,
              app.loolNodeId,
              'manual_finish_set',
              Date.now(),
              {
                event_type: 'manual_finish_set',
                competitor_id: v.id,
                finish_ms: v.manual_finish_ms! - shiftMs,
                reason: v.manual_finish_reason ?? '',
              },
              id,
              { source: 'screen', actor: req.loolActor }
            );
          }
        }
      })();
      // The date and the override set the competition clock card times are
      // placed on: re-score now, not debounced. Routes read the offset fresh
      // next to the cached projection, so a stale cache (old starts) must
      // not outlive this response.
      if (patch.date !== undefined || patch.clockOffsetMin !== undefined) {
        app.projectionStore.recomputeNow(id);
      }
      // ADR-0019: only a 'guess_time' competition starts on its own.
      if (patch.resultForm !== undefined || patch.plannedStartMs !== undefined)
        app.loolArmAutoStart(id);
      // The guess screens fetch their results again on any message here.
      if (patch.resultsRevealed !== undefined)
        app.wsBroadcast(resultsChannel(id), { type: 'results_revealed', payload: {} });
    }

    const updated = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
    // updated cannot be null — we just confirmed existence above and nothing
    // awaits in between — but TS doesn't know that.
    if (!updated) return reply.code(404).send({ error: 'competition not found' });
    return reply.code(200).send(competitionRowToDTO(updated));
  });

  // DELETE /api/competitions/:id — a competition made by mistake. The rows set
  // up in it go with it (FK cascade). One with events is refused: the log is
  // never deleted (ADR-0003). One on evidence hold is refused (ADR-0006).
  // Operator machine only (server.ts). No await between the checks and the
  // delete, so no event can land in between.
  app.delete<{ Params: { id: string } }>('/api/competitions/:id', async (req, reply) => {
    const { id } = req.params;
    const { db, sqlite } = app.loolDb;
    const existing = db.select().from(competitions).where(eq(competitions.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'competition not found' });
    // The hold first: setting one writes an event too.
    if (existing.retentionHoldSinceMs !== null)
      return reply.code(409).send({ error: 'retention_hold' });
    if (hasReads(existing)) return reply.code(409).send({ error: 'competition_has_events' });
    // Before the rows: if the file cannot be written, it can be tried again.
    app.loolDb.secrets.set(liveresultatPwdKey(id), null);
    sqlite.transaction(() => {
      db.delete(competitions).where(eq(competitions.id, id)).run();
      // A card read must not be stored on a competition that is gone.
      if (loadActiveCompetitionId(app) === id) setActiveCompetitionIdRow(app, null);
    })();
    app.projectionStore.drop(id);
    return reply.code(204).send();
  });

  // PATCH /api/competitions/:id/max-time — the competition's max time.
  //
  // SOFT TR 4.21.1: "Maxtiden är densamma för alla klasser", 2 × the longest
  // expected winning time (long / ultralong) or 4 × (middle / sprint). Body
  // { max_time_sec: positive int | null }. The reducer uses it for every class
  // without its own override. TR 4.21.2: locked after the first start → 409
  // max_time_locked. A suffixed write route, so the event-code gate applies.
  app.patch<{ Params: { id: string } }>('/api/competitions/:id/max-time', async (req, reply) => {
    const { id } = req.params;
    const parsed = MaxTimeInput.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(issuesToErrors(parsed.error.issues));
    }
    const existing = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'competition not found' });
    if (existing.maxTimeSec === parsed.data.max_time_sec) {
      return reply.code(200).send(competitionRowToDTO(existing));
    }
    if (maxTimeLocked(app.loolDb, id, Date.now())) {
      return reply.code(409).send({ error: 'max_time_locked' });
    }
    app.loolDb.db
      .update(competitions)
      .set({ maxTimeSec: parsed.data.max_time_sec })
      .where(eq(competitions.id, id))
      .run();
    app.projectionStore.markDirty(id);
    return reply
      .code(200)
      .send(competitionRowToDTO({ ...existing, maxTimeSec: parsed.data.max_time_sec }));
  });

  /** What a reset of a race started at `startMs` takes away, as the reducer
   * scores it now: the cards read since the start, plus the runners scored
   * from a finish entered by hand alone (SOFT TR 4.20.6, card missing; no
   * read in the race). A status set by hand survives a reset and is not
   * counted. */
  const takenByReset = (competitionId: string, startMs: number): number =>
    app.loolDb.db
      .select({ n: count() })
      .from(events)
      .where(
        and(
          eq(events.competitionId, competitionId),
          eq(events.eventType, 'card_read'),
          gte(events.eventTimeMs, startMs)
        )
      )
      .get()!.n +
    // recomputeNow: the projection as it is now, not the debounced cache.
    [...(app.projectionStore.recomputeNow(competitionId)?.competitors.values() ?? [])].filter(
      (v) =>
        v.manual_status === null &&
        v.manual_finish_ms !== null &&
        v.manual_finish_ms >= startMs &&
        !v.card_read_history.some((r) => r.event_time_ms >= startMs)
    ).length;

  /** The earliest finish of the race that started at `startMs`: a guessing
   * runner's finish set by hand, else from a card read since then. A finish
   * from before that start is a card's earlier race. */
  const firstFinishMs = (competitionId: string, startMs: number): number | null => {
    const comp = app.loolDb.db
      .select({ date: competitions.date, offset: competitions.clockOffsetMin })
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get()!;
    const offset = competitionClockOffsetMin(comp.date, comp.offset);
    const guessing = new Set(
      app.loolDb.db
        .select({ id: competitors.id })
        .from(competitors)
        .innerJoin(classes, eq(classes.id, competitors.classId))
        .where(and(eq(competitors.competitionId, competitionId), eq(classes.guesses, true)))
        .all()
        .map((r) => r.id)
    );
    const views = app.projectionStore.recomputeNow(competitionId)?.competitors;
    const finishes = [...(views ?? [])]
      .filter(([id]) => guessing.has(id))
      .flatMap(([, v]) =>
        v.manual_finish_ms !== null
          ? [v.manual_finish_ms]
          : v.card_read_history.flatMap((r) =>
              r.event_time_ms < startMs || r.finish === null
                ? []
                : [cardClockToEpochMs(r.finish, r.card_type, r.event_time_ms, offset)]
            )
      )
      .filter((at) => at >= startMs);
    return finishes.length === 0 ? null : Math.min(...finishes);
  };

  const refKey = (r: { node_id: string; local_seq: number }) => `${r.node_id}:${r.local_seq}`;

  /** The resets already undone, and what an undo would do now (null: nothing
   * to undo). Which resets it takes back is the rule in _resetUndo.ts; the
   * first of them is the target the operator confirms. What a reset took is
   * read from the reset event (`took`, counted when it was made), never
   * worked out afterwards: the history changes, the event does not. */
  const resetUndoState = (competitionId: string) => {
    const rows = app.loolDb.db
      .select()
      .from(events)
      .where(
        and(
          eq(events.competitionId, competitionId),
          inArray(events.eventType, ['race_reset', 'race_reset_undone'])
        )
      )
      .orderBy(asc(events.eventTimeMs), asc(events.localSeq))
      .all();
    const undone = new Set<string>();
    const resets: Array<{ node_id: string; local_seq: number; startMs: number; took: number }> = [];
    for (const e of rows) {
      const p = e.payload as EventPayload;
      if (p.event_type === 'race_reset_undone') {
        for (const u of p.undoes) undone.add(refKey(u));
      } else if (p.event_type === 'race_reset') {
        resets.push({
          node_id: e.nodeId,
          local_seq: e.localSeq,
          startMs: p.previous_started_at_ms,
          took: p.took ?? 0,
        });
      }
    }
    const undoes = resetsToUndo(resets.filter((r) => !undone.has(refKey(r))));
    const target = undoes[0];
    return {
      undone,
      undo:
        target === undefined
          ? null
          : {
              node_id: target.node_id,
              local_seq: target.local_seq,
              undoes: undoes.map(({ node_id, local_seq }) => ({ node_id, local_seq })),
              started_at_ms: target.startMs,
              reads: target.took,
            },
    };
  };

  // POST /api/competitions/:id/start-race — flip the race-phase gate.
  //
  // Pre-race, every card_read is an identity scan
  // (the reducer skips detectStatus). Calling this endpoint atomically:
  //   1. inserts a `race_started` event into the log (audit trail)
  //   2. UPDATEs competitions.race_started_at_ms to the same timestamp
  //   3. broadcasts a `race_started` envelope on readout:<id> so live UIs
  //      flip their phase pill without an extra fetch
  //   4. marks the projection dirty so the reducer re-runs and the WS
  //      results channel reflects the new gate
  //
  // Idempotent: calling twice returns 200 with the EXISTING timestamp
  // (no second event written) so an operator double-tap can't reset the
  // race start. 404 if the competition doesn't exist.
  app.post<{ Params: { id: string } }>('/api/competitions/:id/start-race', async (req, reply) => {
    const { id: competitionId } = req.params;
    const existing = app.loolDb.db
      .select()
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();
    if (!existing) return reply.code(404).send({ error: 'competition not found' });

    if (existing.raceStartedAtMs !== null) {
      // Idempotent: already started, return current state. No new event,
      // no broadcast — the column is the source of truth.
      return reply.code(200).send(competitionRowToDTO(existing));
    }

    // The event and the column in one transaction, then the broadcast. In a
    // guess competition with a planned start, before or after that time, the
    // runners' start moves along (ADR-0019). The request names the start it
    // replaces, so nobody moves it without having been asked, or starts
    // without moving it after being told it would. Stamped with now: a later
    // time would let a reset re-arm it, an earlier one would take in a desk
    // scan.
    const now = Date.now();
    const origin = { source: 'screen' as const, actor: req.loolActor };
    const planned = existing.resultForm === 'guess_time' ? existing.plannedStartMs : null;
    const replaces = (req.body as { replaces_start_ms?: unknown } | undefined)?.replaces_start_ms;
    if (replaces !== (planned ?? undefined))
      return reply.code(409).send({ error: 'start_planned', planned_start_ms: planned });
    if (planned !== null) startCommonNow(app, competitionId, now, origin);
    else startRace(app, competitionId, now, origin);

    const updated = app.loolDb.db
      .select()
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();
    if (!updated) return reply.code(404).send({ error: 'competition not found' });
    return reply.code(201).send(competitionRowToDTO(updated));
  });

  // POST /api/competitions/:id/common-start { start_time_ms } — a common
  // start (ADR-0019): the planned start, start method start_time for every
  // class and that start time for every runner, in one transaction. Again
  // with a new time moves it, until the race has started. A 'guess_time' competition then starts on its
  // own at that time, stamped with it (race/commonStart.ts).
  app.post<{ Params: { id: string } }>('/api/competitions/:id/common-start', async (req, reply) => {
    const parsed = CommonStartInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const { id } = req.params;
    const existing = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'competition not found' });
    // A common start for every class is part of the form; a sanctioned class
    // may need its own start choice (ADR-0012).
    if (existing.resultForm !== 'guess_time')
      return reply.code(409).send({ error: 'not_guess_time' });
    const { start_time_ms: to, replaces_start_ms: replaces } = parsed.data;
    const origin = { source: 'screen' as const, actor: req.loolActor };
    const startedAtMs = existing.raceStartedAtMs;
    // A started race moves with its runners, and only when the request names
    // the start the operator was asked about.
    if (replaces !== (startedAtMs ?? undefined))
      return reply.code(409).send({ error: 'race_started', started_at_ms: startedAtMs });
    if (startedAtMs === null) {
      const written = setCommonStart(app, id, to, origin);
      return reply.code(200).send({ planned_start_ms: to, changed: written?.changed ?? 0 });
    }
    if (to > Date.now()) return reply.code(409).send({ error: 'start_in_future' });
    const first = firstFinishMs(id, startedAtMs);
    if (first !== null && to >= first) return reply.code(409).send({ error: 'start_after_finish' });
    const changed = moveCommonStart(app, id, startedAtMs, to, origin);
    return reply.code(200).send({ planned_start_ms: to, changed });
  });

  // POST /api/competitions/:id/reset-race — rollback the race-phase gate.
  //
  // Counterpart to start-race for the case where
  // an operator hits "Starta tävling" by mistake (testing, demo) and needs
  // the projection back to pre-race phase. Atomically:
  //   1. inserts a `race_reset` event into the log (audit trail) carrying
  //      the previous start timestamp so the rollback is reversible-by-
  //      replay if needed
  //   2. NULLs competitions.race_started_at_ms
  //   3. broadcasts a `race_reset` envelope on readout:<id>
  //   4. marks the projection dirty so the next read returns to identity-
  //      scan semantics for every card_read
  //
  // Idempotent: when already in pre-race phase (race_started_at_ms IS NULL),
  // returns 200 with the current state and writes no new event.
  //
  // Guard (2026-10-12): the reset is for a start made by mistake. When cards
  // have been read since the start, or a runner is scored from a finish
  // entered by hand, the race is real and those would stop counting:
  // 409 { error: 'reads_since_start', reads, started_at_ms } (both in the one
  // count) unless the body says { force: true, started_at_ms }, naming the
  // start the warning was for. A body that names another start than the
  // current one is 409 start_changed, forced or not: a confirmation is for
  // the start the operator saw. Undo: POST …/reset-race/undo.
  app.post<{ Params: { id: string } }>('/api/competitions/:id/reset-race', async (req, reply) => {
    const { id: competitionId } = req.params;
    const existing = app.loolDb.db
      .select()
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();
    if (!existing) return reply.code(404).send({ error: 'competition not found' });

    if (existing.raceStartedAtMs === null) {
      return reply.code(200).send(competitionRowToDTO(existing));
    }
    const body = (req.body ?? {}) as {
      force?: unknown;
      started_at_ms?: unknown;
      reason?: unknown;
    };
    const reason = OptionalReason.safeParse(body.reason);
    if (!reason.success) return reply.code(400).send(issuesToErrors(reason.error.issues));
    if (body.started_at_ms !== undefined && body.started_at_ms !== existing.raceStartedAtMs) {
      return reply.code(409).send({ error: 'start_changed' });
    }
    const reads = takenByReset(competitionId, existing.raceStartedAtMs);
    if (reads > 0 && !(body.force === true && body.started_at_ms !== undefined)) {
      return reply
        .code(409)
        .send({ error: 'reads_since_start', reads, started_at_ms: existing.raceStartedAtMs });
    }

    const previousStartedAtMs = existing.raceStartedAtMs;
    const now = Date.now();
    const r = app.loolDb.sqlite.transaction(() => {
      const inserted = insertEvent(
        app.loolDb,
        app.loolNodeId,
        'race_reset',
        now,
        // No await between the count and this insert: `took` is what the
        // log held when the reset was made.
        {
          event_type: 'race_reset',
          previous_started_at_ms: previousStartedAtMs,
          took: reads,
          ...withReason(reason.data),
        },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
      app.loolDb.db
        .update(competitions)
        .set({ raceStartedAtMs: null })
        .where(eq(competitions.id, competitionId))
        .run();
      return inserted;
    })();
    app.wsBroadcast(readoutChannel(competitionId), {
      type: 'race_reset',
      payload: { previous_started_at_ms: previousStartedAtMs },
      seq: r.local_seq,
    });
    app.projectionStore.markDirty(competitionId);
    // ADR-0019: a common start still ahead fires as planned.
    app.loolArmAutoStart(competitionId);

    const updated = app.loolDb.db
      .select()
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();
    if (!updated) return reply.code(404).send({ error: 'competition not found' });
    return reply.code(201).send(competitionRowToDTO(updated));
  });

  // GET /api/competitions/:id/reset-race/undo — what an undo would do:
  // { undo: { node_id, local_seq, started_at_ms, reads } | null }, `reads`
  // being what that reset took away. The UI shows it before the operator
  // confirms (ADR-0011 rule 1), also after a reload, and sends node_id +
  // local_seq back as the reset it confirmed.
  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/reset-race/undo',
    async (req, reply) => {
      const existing = app.loolDb.db
        .select()
        .from(competitions)
        .where(eq(competitions.id, req.params.id))
        .get();
      if (!existing) return reply.code(404).send({ error: 'competition not found' });
      const { undo } = resetUndoState(existing.id);
      return reply.send({
        undo: undo && {
          node_id: undo.node_id,
          local_seq: undo.local_seq,
          started_at_ms: undo.started_at_ms,
          reads: undo.reads,
        },
      });
    }
  );

  // POST /api/competitions/:id/reset-race/undo { node_id, local_seq } — take
  // back a reset that hit a real race. Events cannot be deleted, so this
  // appends a `race_reset_undone` event naming the resets; the reducer skips
  // them and the result is as if they never happened. The race start goes
  // back to the start the reset removed. A start made after the reset stays
  // in the log and loses to the earlier one (the reducer's earliest-wins), so
  // the column gets the earlier of the two.
  //
  // The body names the reset the operator saw in the preview. A repeat for a
  // reset that is already undone is a 200 that writes nothing (lost answer,
  // double click); anything else than the undo offered now is
  // 409 undo_changed, so a request never goes further back than was confirmed.
  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/reset-race/undo',
    async (req, reply) => {
      const { id: competitionId } = req.params;
      const parsed = UndoResetInput.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const existing = app.loolDb.db
        .select()
        .from(competitions)
        .where(eq(competitions.id, competitionId))
        .get();
      if (!existing) return reply.code(404).send({ error: 'competition not found' });
      const { undone, undo } = resetUndoState(competitionId);
      if (undone.has(refKey(parsed.data))) {
        return reply.code(200).send(competitionRowToDTO(existing));
      }
      if (undo === null || refKey(undo) !== refKey(parsed.data)) {
        return reply.code(409).send({ error: 'undo_changed' });
      }

      const startedAtMs = Math.min(undo.started_at_ms, existing.raceStartedAtMs ?? Infinity);
      // A guess race has one start: the runners' goes back with it (ADR-0019).
      const moveBack = existing.resultForm === 'guess_time' && existing.plannedStartMs !== null;
      const r = app.loolDb.sqlite.transaction(() => {
        if (moveBack)
          writeCommonStart(app, competitionId, startedAtMs, {
            source: 'screen',
            actor: req.loolActor,
          });
        const inserted = insertEvent(
          app.loolDb,
          app.loolNodeId,
          'race_reset_undone',
          Date.now(),
          {
            event_type: 'race_reset_undone',
            undoes: undo.undoes,
            restored_started_at_ms: startedAtMs,
            ...withReason(parsed.data.reason),
          },
          competitionId,
          { source: 'screen', actor: req.loolActor }
        );
        app.loolDb.db
          .update(competitions)
          .set({ raceStartedAtMs: startedAtMs })
          .where(eq(competitions.id, competitionId))
          .run();
        return inserted;
      })();
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'race_started',
        payload: { started_at_ms: startedAtMs },
        seq: r.local_seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send(
        competitionRowToDTO({
          ...existing,
          raceStartedAtMs: startedAtMs,
          ...(moveBack ? { plannedStartMs: startedAtMs } : {}),
        })
      );
    }
  );
}
