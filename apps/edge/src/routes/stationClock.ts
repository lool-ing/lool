// Authored for lool. Not ported from upstream.
//
// Set the clock of each control before a race, through the station in the
// USB port (a control woken with a card and laid on it):
//
//   POST /api/competitions/:id/station-clock/check  read its code, unit and
//                                                   clock
//   POST /api/competitions/:id/station-clock/set    set it to the competition
//                                                   clock, read it back; body
//                                                   { expect_serial }: only
//                                                   that unit, which beeps
//                                                   when its time is good
//   POST /api/competitions/:id/station-clock/probe  which unit lies on the
//                                                   reader, recorded only
//                                                   when body { done_serials }
//                                                   (set this run) names it
//                                                   and its clock no longer
//                                                   agrees
//   POST /api/competitions/:id/station-clock/round  start a new round: what
//                                                   came before is shown as
//                                                   earlier, nothing deleted
//   GET  /api/competitions/:id/station-clock        every check, set and
//                                                   round, the competition
//                                                   clock now and the codes on
//                                                   the courses
//
// Each check and set is an event (station_clock_checked / station_clock_set,
// ADR-0003), so it is evidence afterwards. The station keeps the competition
// clock, UTC + its offset (ADR-0009), whatever this computer's zone.
//
// A set is one coupled session (setCoupledStationTime). Once SET_TIME may
// have gone out it is recorded: outcome 'set' (confirmed and read back),
// 'unverified' (confirmed, not read back, or this computer's clock stepped
// before the reader was back in direct mode) or 'unknown' (not confirmed,
// or another unit took the place). Errors, nothing written: 404
// competition_not_found, 503 no_reader, 409 several_readers (which one holds
// the control is not clear), 503 station_asleep (wake the control with a
// card), 409 station_changed (another unit than the one read or expected),
// 500 not_written, 409 offset_changed (the competition clock is no longer
// the set's expect_clock_offset_min); for a check, 500 clock_failed. A check
// or probe of a unit whose clock cannot be read (never set, or this
// computer's clock stepped) answers with the unit and offset_ms null. 500 log_failed: the clock
// was read or set but the event not stored; `entry` says what it was. An
// answer's clock_offset_min_now is the competition clock after the operation.
// reader_mode_unknown: the reader may still forward to the control; card
// reads need a reconnect.

import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  ClockReadBackError,
  ClockUnreadableError,
  ClockWriteUnknownError,
  CoupledStationAsleepError,
  ReaderModeUnknownError,
  StationChangedError,
  getCoupledStationTime,
  setCoupledStationTime,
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
import { CLOCK_AGREE_MS, clockReading } from '@lool-ing/shared-types';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';

const TYPES = [
  'station_clock_checked',
  'station_clock_set',
  'station_clock_round_started',
] as const;

/** A serial number: four bytes. */
/** More than this between this computer's clock and a monotonic one over a
 * call: the clock stepped (the library's own bound over a read). */
const STEPPED_MS = 10;

const isSerial = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff;

export default async function registerStationClockRoutes(app: FastifyInstance): Promise<void> {
  const clockOffsetOf = (id: string): number | undefined => {
    const comp = app.loolDb.db
      .select({ date: competitions.date, clockOffsetMin: competitions.clockOffsetMin })
      .from(competitions)
      .where(eq(competitions.id, id))
      .get();
    return comp && competitionClockOffsetMin(comp.date, comp.clockOffsetMin);
  };

  // One check, set or probe at a time, each with the reader and competition
  // clock as they are when its turn comes.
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
      // The order inserted, not the wall clock (it may have been set back) nor
      // local_seq (it counts per node id).
      .orderBy(sql`rowid`)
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
      // This computer's clock: the screen ages readings by it, not its own.
      now_ms: Date.now(),
    };
  });

  for (const action of ['check', 'set', 'probe'] as const) {
    app.post<{
      Params: { id: string };
      Body:
        | { expect_serial?: unknown; expect_clock_offset_min?: unknown; done_serials?: unknown }
        | undefined;
    }>(`/api/competitions/:id/station-clock/${action}`, async (req, reply) => {
      const { id } = req.params;
      const expectSerial = action === 'set' ? req.body?.expect_serial : undefined;
      if (expectSerial !== undefined && !isSerial(expectSerial)) {
        return reply.code(400).send({ error: 'invalid_expect_serial' });
      }
      const expectOffset = action === 'set' ? req.body?.expect_clock_offset_min : undefined;
      if (expectOffset !== undefined && !Number.isInteger(expectOffset)) {
        return reply.code(400).send({ error: 'invalid_expect_clock_offset_min' });
      }
      const doneSerials = action === 'probe' ? (req.body?.done_serials ?? []) : [];
      if (!Array.isArray(doneSerials) || !doneSerials.every(isSerial)) {
        return reply.code(400).send({ error: 'invalid_done_serials' });
      }

      // Whether the reader's direct mode was confirmed after the coupled
      // session; the library throws ReaderModeUnknownError when not.
      let readerModeUnknown = false;
      const run = async <T>(op: () => Promise<T>): Promise<T> => {
        try {
          return await op();
        } catch (err) {
          if (!(err instanceof ReaderModeUnknownError)) throw err;
          readerModeUnknown = true;
          if (err.operation.ok) return err.operation.value as T;
          throw err.operation.error;
        }
      };

      return oneAtATime(async () => {
        const clockOffsetMin = clockOffsetOf(id);
        if (clockOffsetMin === undefined) {
          return reply.code(404).send({ error: 'competition_not_found' });
        }
        const readers = app.bridgeLifecycles.filter((lc) => lc.status().connected);
        if (readers.length > 1) return reply.code(409).send({ error: 'several_readers' });
        const station = readers[0]?.getStation() ?? null;
        if (!station) return reply.code(503).send({ error: 'no_reader' });
        if (expectOffset !== undefined && expectOffset !== clockOffsetMin) {
          // The run set its units to another competition clock: write nothing.
          return reply
            .code(409)
            .send({ error: 'offset_changed', clock_offset_min: clockOffsetMin });
        }
        const options = { offsetMin: clockOffsetMin };
        // The library approves its reading before the reader is back in
        // direct mode, which may take retries: a step in this computer's
        // clock meanwhile leaves the offset it gave wrong. A write stands.
        const wall0 = Date.now();
        const mono0 = performance.now();
        const stepped = (): boolean =>
          Math.abs(Date.now() - wall0 - (performance.now() - mono0)) > STEPPED_MS;

        let payload: EventPayload;
        try {
          if (action !== 'set') {
            let unit;
            try {
              const t = await run(() => getCoupledStationTime(station, options));
              unit = {
                station_code: t.stationCode,
                serial_number: t.serialNumber,
                mode: t.mode,
                offset_ms: t.offsetMs as number | null,
                uncertainty_ms: t.uncertaintyMs as number | null,
              };
            } catch (err) {
              if (!(err instanceof ClockUnreadableError)) throw err;
              // The unit answered, but its clock gives no offset (never set,
              // or this computer's clock stepped): a set can still reach it.
              unit = {
                station_code: err.stationCode,
                serial_number: err.serialNumber,
                mode: err.mode,
                offset_ms: null,
                uncertainty_ms: null,
              };
            }
            if (stepped()) unit = { ...unit, offset_ms: null, uncertainty_ms: null };
            // Waiting for a set control to be taken away: not a check, unless
            // a unit set this run no longer agrees (off, unsure or no
            // reading). Recorded here, in the same request: another unit may
            // lie there by the next.
            const changed =
              unit.serial_number != null &&
              doneSerials.includes(unit.serial_number) &&
              clockReading(unit.offset_ms, unit.uncertainty_ms) !== 'agrees';
            if (action === 'probe' && !changed) {
              return {
                ...unit,
                clock_offset_min: clockOffsetMin,
                reader_mode_unknown: readerModeUnknown,
              };
            }
            payload = {
              event_type: 'station_clock_checked',
              ...unit,
              clock_offset_min: clockOffsetMin,
            };
          } else {
            const common = {
              event_type: 'station_clock_set' as const,
              clock_offset_min: clockOffsetMin,
            };
            try {
              // The unit beeps (SIGNAL, in the same session) only when the
              // library approves the set and its time agrees: the green row's
              // limit. stepped() watches the whole call, the library only the
              // write to its read-back: a step outside that (say after the
              // beep) gives a beeping unit an 'unverified' set.
              const signal = { signal: true, signalWithinMs: CLOCK_AGREE_MS };
              const t = await run(() =>
                setCoupledStationTime(
                  station,
                  new Date(),
                  expectSerial === undefined ? options : { ...options, expectSerial, ...signal }
                )
              );
              payload = {
                ...common,
                station_code: t.stationCode,
                serial_number: t.serialNumber,
                mode: t.mode,
                offset_before_ms: t.before?.offsetMs ?? null,
                offset_ms: t.offsetMs,
                uncertainty_ms: t.uncertaintyMs,
                outcome: 'set',
                ...(t.beep === undefined ? {} : { beep: t.beep }),
              };
              if (stepped()) {
                payload = {
                  ...payload,
                  offset_ms: null,
                  uncertainty_ms: null,
                  outcome: 'unverified',
                };
              }
            } catch (err) {
              // Only these come after SET_TIME may have gone out. The unit
              // is the one the session read first (expectSerial's, if given).
              type Unit = {
                stationCode?: number | undefined;
                serialNumber?: number | undefined;
                mode?: number | undefined;
              };
              const unit = (e: Unit) => ({
                station_code: e.stationCode ?? null,
                serial_number: e.serialNumber ?? expectSerial ?? null,
                mode: e.mode ?? null,
              });
              if (err instanceof ClockReadBackError) {
                payload = {
                  ...common,
                  ...unit(err),
                  offset_before_ms: err.before?.offsetMs ?? null,
                  offset_ms: null,
                  uncertainty_ms: null,
                  outcome: 'unverified',
                };
              } else if (err instanceof ClockWriteUnknownError) {
                payload = {
                  ...common,
                  ...unit(err),
                  offset_before_ms: null,
                  offset_ms: err.readBack?.offsetMs ?? null,
                  uncertainty_ms: err.readBack?.uncertaintyMs ?? null,
                  outcome: 'unknown',
                };
              } else if (err instanceof StationChangedError && err.wrote) {
                // Either unit may have taken the time: both are unknown now.
                payload = {
                  ...common,
                  ...unit({ stationCode: err.stationCode, serialNumber: err.serialNumber }),
                  found_serial_number: err.found,
                  found_station_code: err.foundStationCode ?? null,
                  offset_before_ms: null,
                  offset_ms: null,
                  uncertainty_ms: null,
                  outcome: 'unknown',
                };
              } else {
                throw err;
              }
              app.log.warn({ err, competitionId: id }, 'station clock set not confirmed');
            }
          }
        } catch (err) {
          const reader_mode_unknown = readerModeUnknown;
          if (err instanceof CoupledStationAsleepError) {
            return reply.code(503).send({ error: 'station_asleep', reader_mode_unknown });
          }
          if (err instanceof StationChangedError) {
            return reply.code(409).send({ error: 'station_changed', reader_mode_unknown });
          }
          app.log.error({ err, competitionId: id, action }, 'station clock failed');
          const message = err instanceof Error ? err.message : String(err);
          // From a set, any other error comes before the write (the library's word).
          const error = action === 'set' ? 'not_written' : 'clock_failed';
          return reply.code(500).send({ error, message, reader_mode_unknown });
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
        return {
          ...payload,
          at_ms: at,
          reader_mode_unknown: readerModeUnknown,
          // The competition clock may have moved while the station was set.
          clock_offset_min_now: clockOffsetOf(id) ?? clockOffsetMin,
        };
      });
    });
  }

  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/station-clock/round',
    async (req, reply) => {
      const { id } = req.params;
      if (clockOffsetOf(id) === undefined) {
        return reply.code(404).send({ error: 'competition_not_found' });
      }
      const payload = { event_type: 'station_clock_round_started' as const };
      const at = Date.now();
      insertEvent(app.loolDb, app.loolNodeId, payload.event_type, at, payload, id, {
        source: 'screen',
        actor: req.loolActor,
      });
      return { ...payload, at_ms: at };
    }
  );
}
