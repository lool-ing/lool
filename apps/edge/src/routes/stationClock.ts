// Authored for lool. Not ported from upstream.
//
// Set the clock of each control before a race, through the station in the
// USB port (a control woken with a card and laid on it):
//
//   POST /api/competitions/:id/station-clock/check  read its code and clock
//   POST /api/competitions/:id/station-clock/set    set it to the competition
//                                                   clock, read it back
//   POST /api/competitions/:id/station-clock/probe  which control lies on the
//                                                   reader and its offset;
//                                                   recorded nowhere
//   GET  /api/competitions/:id/station-clock        every check and set, the
//                                                   competition clock now and
//                                                   the codes on the courses
//
// Each check and set is an event (station_clock_checked / station_clock_set,
// ADR-0003), so it is evidence afterwards. Offsets are against the
// competition clock (ADR-0009), not this computer's zone.
//
// Errors: 404 competition_not_found, 503 no_reader, 409 several_readers
// (which one holds the control is not clear), 503 station_asleep (wake the
// control with a card; nothing was written), 409 dst_gap (the competition
// clock's time does not exist in this computer's zone, within an hour of a
// DST switch), 500 clock_failed (a set may have written), 500 log_failed (the
// clock was read or set but the event not stored; `entry` says what it was).
// A set that fails after a station answered (the write unconfirmed, or
// confirmed but not read back) is recorded and answered with outcome
// 'unknown', never as set. reader_mode_unknown: the reader may still forward
// to the control; card reads need a reconnect.

import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  ClockWriteUnknownError,
  CoupledStationAsleepError,
  ReaderModeUnknownError,
  getCoupledStationTime,
  setCoupledStationTime,
  type StationTime,
} from '@lool-ing/sportident';

import {
  competitions,
  controls,
  courseControls,
  courses,
  events,
  type EventPayload,
} from '../db/schema.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';

const TYPES = ['station_clock_checked', 'station_clock_set'] as const;

/** This computer's zone offset at an instant: the library reads and writes
 * the station's wall clock as local time. */
const zoneMs = (t: number): number => -new Date(t).getTimezoneOffset() * 60_000;

/** The instant whose local wall clock shows `wall` (wall-clock fields as if
 * UTC), or undefined when that time does not exist locally (a DST gap). */
function localInstant(wall: number): number | undefined {
  const first = wall - zoneMs(wall);
  return [first, wall - zoneMs(first)].find((t) => t + zoneMs(t) === wall);
}

export default async function registerStationClockRoutes(app: FastifyInstance): Promise<void> {
  const clockOffsetOf = (id: string): number | undefined => {
    const comp = app.loolDb.db
      .select({ date: competitions.date, clockOffsetMin: competitions.clockOffsetMin })
      .from(competitions)
      .where(eq(competitions.id, id))
      .get();
    return comp && competitionClockOffsetMin(comp.date, comp.clockOffsetMin);
  };

  // One check or set at a time: a set reads and then writes in two coupled
  // sessions, and another request between them would make its "before" wrong.
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };

  app.get<{ Params: { id: string } }>('/api/competitions/:id/station-clock', async (req, reply) => {
    const clockOffsetMin = clockOffsetOf(req.params.id);
    if (clockOffsetMin === undefined) {
      return reply.code(404).send({ error: 'competition_not_found' });
    }
    const rows = app.loolDb.db
      .select({ payload: events.payload, at: events.eventTimeMs })
      .from(events)
      .where(and(eq(events.competitionId, req.params.id), inArray(events.eventType, [...TYPES])))
      .orderBy(asc(events.eventTimeMs), asc(events.localSeq))
      .all();
    const codes = app.loolDb.db
      .selectDistinct({ code: controls.code })
      .from(courseControls)
      .innerJoin(courses, eq(courseControls.courseId, courses.id))
      .innerJoin(controls, eq(courseControls.controlId, controls.id))
      .where(eq(courses.competitionId, req.params.id))
      .orderBy(asc(controls.code))
      .all();
    return {
      clock_offset_min: clockOffsetMin,
      course_controls: codes.map((c) => c.code),
      entries: rows.map((r) => ({ ...r.payload, at_ms: r.at })),
    };
  });

  for (const action of ['check', 'set', 'probe'] as const) {
    app.post<{ Params: { id: string } }>(
      `/api/competitions/:id/station-clock/${action}`,
      async (req, reply) => {
        const { id } = req.params;

        // Whether the reader's direct mode was confirmed after the last
        // coupled session; the library throws ReaderModeUnknownError when not.
        let readerModeUnknown = false;
        const run = async <T>(op: () => Promise<T>): Promise<T> => {
          readerModeUnknown = false;
          try {
            return await op();
          } catch (err) {
            if (!(err instanceof ReaderModeUnknownError)) throw err;
            readerModeUnknown = true;
            if (err.operation.ok) return err.operation.value as T;
            throw err.operation.error;
          }
        };

        // Competition clock and reader as they are when this one's turn comes.
        return oneAtATime(async () => {
          const clockOffsetMin = clockOffsetOf(id);
          if (clockOffsetMin === undefined) {
            return reply.code(404).send({ error: 'competition_not_found' });
          }
          const readers = app.bridgeLifecycles.filter((lc) => lc.status().connected);
          if (readers.length > 1) return reply.code(409).send({ error: 'several_readers' });
          const station = readers[0]?.getStation() ?? null;
          if (!station) return reply.code(503).send({ error: 'no_reader' });

          const offsetMs = clockOffsetMin * 60_000;
          // The station's wall clock minus the competition clock.
          const off = (t: StationTime): number => t.offsetMs + zoneMs(t.time.getTime()) - offsetMs;

          let payload: EventPayload;
          try {
            let before: StationTime | null = null;
            try {
              before = await run(() => getCoupledStationTime(station));
            } catch (err) {
              // A station that answers with a clock that cannot be read
              // (never set, an impossible date) can still be set.
              if (action !== 'set' || err instanceof CoupledStationAsleepError) throw err;
            }
            // Waiting for a set control to be taken away: not a check.
            if (action === 'probe') {
              return {
                station_code: before!.stationCode,
                offset_ms: off(before!),
                uncertainty_ms: before!.uncertaintyMs,
                reader_mode_unknown: readerModeUnknown,
              };
            }
            if (action === 'check') {
              payload = {
                event_type: 'station_clock_checked',
                station_code: before!.stationCode,
                offset_ms: off(before!),
                uncertainty_ms: before!.uncertaintyMs,
                clock_offset_min: clockOffsetMin,
              };
            } else {
              const target = localInstant(Date.now() + offsetMs);
              if (target === undefined) {
                return reply
                  .code(409)
                  .send({ error: 'dst_gap', reader_mode_unknown: readerModeUnknown });
              }
              let after: StationTime | undefined;
              let outcome: 'set' | 'unknown' = 'set';
              try {
                after = await run(() => setCoupledStationTime(station, new Date(target)));
              } catch (err) {
                after = err instanceof ClockWriteUnknownError ? err.readBack : undefined;
                // Asleep: nothing was written. With no reading at all there is
                // no station to record it for.
                if (err instanceof CoupledStationAsleepError || !(before ?? after)) throw err;
                // Any other failure may come after the write: never "set".
                app.log.warn({ err, competitionId: id }, 'station clock set unconfirmed');
                outcome = 'unknown';
              }
              const answered = (after ?? before)!;
              // Another station answered the write: this one's "before" is unknown.
              const same = before !== null && before.stationCode === answered.stationCode;
              payload = {
                event_type: 'station_clock_set',
                station_code: answered.stationCode,
                offset_before_ms: same ? off(before!) : null,
                offset_ms: after ? off(after) : null,
                uncertainty_ms: after?.uncertaintyMs ?? null,
                outcome,
                clock_offset_min: clockOffsetMin,
              };
            }
          } catch (err) {
            const reader_mode_unknown = readerModeUnknown;
            if (err instanceof CoupledStationAsleepError) {
              return reply.code(503).send({ error: 'station_asleep', reader_mode_unknown });
            }
            app.log.error({ err, competitionId: id, action }, 'station clock failed');
            const message = err instanceof Error ? err.message : String(err);
            return reply.code(500).send({ error: 'clock_failed', message, reader_mode_unknown });
          }

          const at = Date.now();
          try {
            insertEvent(app.loolDb, app.loolNodeId, payload.event_type, at, payload, id, {
              source: 'screen',
              actor: req.loolActor,
            });
          } catch (err) {
            // The station was read or written all the same: say what it was.
            app.log.error({ err, competitionId: id, ...payload }, 'station clock not logged');
            return reply.code(500).send({
              error: 'log_failed',
              entry: { ...payload, at_ms: at },
              reader_mode_unknown: readerModeUnknown,
            });
          }
          app.log.info({ competitionId: id, ...payload }, `station clock ${action}`);
          return { ...payload, at_ms: at, reader_mode_unknown: readerModeUnknown };
        });
      }
    );
  }
}
