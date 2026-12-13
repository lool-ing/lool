// Authored for lool. Not ported from upstream.
//
// A common start (ADR-0019): every runner starts at the same time, and in a
// 'guess_time' competition the race starts in the app on its own at that
// time. The race start is stamped with the planned time, not with the time
// the server got round to it, so a finish read after the start scores even
// when the server was down or busy at the start. On boot this runs before
// the SI reader opens.

import type { FastifyInstance } from 'fastify';
import { and, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import { readoutChannel } from '@lool-ing/shared-types';

import { classes, competitions, competitors, events, type EventOrigin } from '../db/schema.ts';
import { writeStartTimes, type StartTimesWritten } from '../db/startTimes.ts';
import { insertEvent } from '../si/eventInserter.ts';

/** Start the race at `startedAtMs`: the race_started event and the column in
 * one transaction, then the broadcast. The caller checks it is not started. */
export function startRace(
  app: FastifyInstance,
  competitionId: string,
  startedAtMs: number,
  origin: EventOrigin,
  /** Written in the same transaction, before the start. */
  before?: () => void,
  /** A started race moved from this start: logged now, so it replays after
   * what it replaces. */
  replacesMs?: number
): void {
  const r = app.loolDb.sqlite.transaction(() => {
    before?.();
    const inserted = insertEvent(
      app.loolDb,
      app.loolNodeId,
      'race_started',
      replacesMs === undefined ? startedAtMs : Date.now(),
      {
        event_type: 'race_started',
        started_at_ms: startedAtMs,
        ...(replacesMs === undefined ? {} : { replaces_started_at_ms: replacesMs }),
      },
      competitionId,
      origin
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
}

/** The runners of the guessing classes and their start; fika guests do not
 * run and get none. */
function guessingRunners(app: FastifyInstance, competitionId: string) {
  return app.loolDb.db
    .select({ id: competitors.id, startTimeMs: competitors.startTimeMs })
    .from(competitors)
    .innerJoin(classes, eq(classes.id, competitors.classId))
    .where(and(eq(competitors.competitionId, competitionId), eq(classes.guesses, true)))
    .all();
}

/** Every class gets the start method start_time and every runner the start
 * time, in one transaction; then the auto start is set for the new time. */
export function setCommonStart(
  app: FastifyInstance,
  competitionId: string,
  startMs: number,
  origin: EventOrigin
): StartTimesWritten | null {
  const written = writeCommonStart(app, competitionId, startMs, origin);
  app.projectionStore.markDirty(competitionId);
  app.loolArmAutoStart(competitionId);
  return written;
}

/** A start by hand in a competition with a planned start: the common start moves to
 * `startMs` and the race starts then, in one transaction, so there is never
 * a second time. */
export function startCommonNow(
  app: FastifyInstance,
  competitionId: string,
  startMs: number,
  origin: EventOrigin
): void {
  startRace(app, competitionId, startMs, origin, () =>
    writeCommonStart(app, competitionId, startMs, origin)
  );
  // Started, so this only clears the timer.
  app.loolArmAutoStart(competitionId);
}

/** The planned start, the start method and every runner's start; the race
 * phase and the timer are the caller's. */
export function writeCommonStart(
  app: FastifyInstance,
  competitionId: string,
  startMs: number,
  origin: EventOrigin
): StartTimesWritten | null {
  const { db } = app.loolDb;
  return app.loolDb.sqlite.transaction(() => {
    db.update(competitions)
      .set({ plannedStartMs: startMs })
      .where(eq(competitions.id, competitionId))
      .run();
    db.update(classes)
      .set({ startMethod: 'start_time' })
      .where(eq(classes.competitionId, competitionId))
      .run();
    return writeStartTimes(app.loolDb, app.loolNodeId, competitionId, {
      origin,
      cause: 'manual',
      reason: 'Gemensam start',
      classId: null,
      changes: guessingRunners(app, competitionId).map((r) => ({
        competitorId: r.id,
        startTimeMs: startMs,
      })),
    });
  })();
}

/** A late (or early) gun put right: a started race and every runner move
 * from `fromMs` to `toMs` in one transaction. Returns the runners moved. */
export function moveCommonStart(
  app: FastifyInstance,
  competitionId: string,
  fromMs: number,
  toMs: number,
  origin: EventOrigin
): number {
  let changed = 0;
  const write = () => {
    changed = writeCommonStart(app, competitionId, toMs, origin)?.changed ?? 0;
  };
  startRace(app, competitionId, toMs, origin, write, fromMs);
  return changed;
}

// Checked at least this often: a timer does not count time the laptop
// sleeps, the wall clock does.
const CHECK_MS = 10_000;

/** The automatic race start. `arm(id)` cancels the competition's timer and,
 * when its start is due, starts the race now or sets a timer for it. Due:
 * a 'guess_time' competition with a planned start, not started. A start in
 * the past is not made after a reset at or after it: stamped earlier than
 * the reset, it would replay before it and score nothing; the operator
 * starts by hand or moves the start ahead. Armed for every competition on
 * boot. */
export function scheduleAutoStart(app: FastifyInstance): void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const arm = (competitionId: string): void => {
    clearTimeout(timers.get(competitionId));
    timers.delete(competitionId);
    const comp = app.loolDb.db
      .select({
        resultForm: competitions.resultForm,
        plannedStartMs: competitions.plannedStartMs,
        raceStartedAtMs: competitions.raceStartedAtMs,
      })
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();
    if (
      comp === undefined ||
      comp.resultForm !== 'guess_time' ||
      comp.plannedStartMs === null ||
      comp.raceStartedAtMs !== null
    )
      return;
    const planned = comp.plannedStartMs;
    const delay = planned - Date.now();
    if (delay > 0) {
      timers.set(
        competitionId,
        setTimeout(() => arm(competitionId), Math.min(delay, CHECK_MS))
      );
      return;
    }
    const resetSince = app.loolDb.db
      .select({ n: events.localSeq })
      .from(events)
      .where(
        and(
          eq(events.competitionId, competitionId),
          eq(events.eventType, 'race_reset'),
          gte(events.eventTimeMs, planned)
        )
      )
      .get();
    if (resetSince !== undefined) return;
    // A runner entered since the common start (an import) starts then too.
    const without = guessingRunners(app, competitionId).filter((r) => r.startTimeMs === null);
    if (without.length > 0)
      writeStartTimes(app.loolDb, app.loolNodeId, competitionId, {
        origin: { source: 'system', actor: null },
        cause: 'manual',
        reason: 'Gemensam start',
        classId: null,
        changes: without.map((r) => ({ competitorId: r.id, startTimeMs: planned })),
      });
    startRace(app, competitionId, planned, { source: 'system', actor: null });
  };

  app.decorate('loolArmAutoStart', arm);
  app.addHook('onClose', async () => {
    for (const t of timers.values()) clearTimeout(t);
  });
  for (const c of app.loolDb.db
    .select({ id: competitions.id })
    .from(competitions)
    .where(and(isNotNull(competitions.plannedStartMs), isNull(competitions.raceStartedAtMs)))
    .all())
    arm(c.id);
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Re-arm the automatic race start (commonStart.ts). */
    loolArmAutoStart: (competitionId: string) => void;
  }
}
