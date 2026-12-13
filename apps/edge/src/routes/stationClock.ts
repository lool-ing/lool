// Authored for lool. Not ported from upstream.
//
// Set the clock of each control before a race, through the station in the
// USB port (a control woken with a card and laid on it):
//
//   POST /api/competitions/:id/station-clock/check  read its code and clock
//   POST /api/competitions/:id/station-clock/set    set it to the competition
//                                                   clock, read it back
//   GET  /api/competitions/:id/station-clock        every check and set
//
// Each check and set is an event (station_clock_checked / station_clock_set,
// ADR-0003), so it is evidence afterwards. Offsets are against the
// competition clock (ADR-0009), not this computer's zone.
//
// Errors: 404 competition_not_found, 503 no_reader, 503 station_asleep
// (wake the control with a card), 500 clock_failed. A set that fails after
// the first read (the write unconfirmed, or confirmed but not read back) is
// recorded and answered with outcome 'unknown', never as set.
// reader_mode_unknown: the reader may still forward to the control; card
// reads need a reconnect.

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

import { competitions, events, type EventPayload } from '../db/schema.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';

const TYPES = ['station_clock_checked', 'station_clock_set'] as const;

export default async function registerStationClockRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>('/api/competitions/:id/station-clock', async (req) => {
    const rows = app.loolDb.db
      .select({ payload: events.payload, at: events.eventTimeMs })
      .from(events)
      .where(and(eq(events.competitionId, req.params.id), inArray(events.eventType, [...TYPES])))
      .orderBy(asc(events.eventTimeMs), asc(events.localSeq))
      .all();
    return { entries: rows.map((r) => ({ ...r.payload, at_ms: r.at })) };
  });

  for (const action of ['check', 'set'] as const) {
    app.post<{ Params: { id: string } }>(
      `/api/competitions/:id/station-clock/${action}`,
      async (req, reply) => {
        const { id } = req.params;
        const comp = app.loolDb.db
          .select({ date: competitions.date, clockOffsetMin: competitions.clockOffsetMin })
          .from(competitions)
          .where(eq(competitions.id, id))
          .get();
        if (!comp) return reply.code(404).send({ error: 'competition_not_found' });

        const lifecycles = app.bridgeLifecycles;
        const station =
          (lifecycles.find((lc) => lc.status().connected) ?? lifecycles[0])?.getStation() ?? null;
        if (!station) return reply.code(503).send({ error: 'no_reader' });

        const clockOffsetMin = competitionClockOffsetMin(comp.date, comp.clockOffsetMin);
        // The library reads and writes this computer's local wall clock; this
        // moves it onto the competition clock. shortcut: the zone offset is
        // taken now, so within an hour of a DST switch a reading can be an
        // hour off; a fixed-offset option in the library would remove it.
        const shiftMs = (clockOffsetMin + new Date().getTimezoneOffset()) * 60_000;
        const off = (t: StationTime): number => t.offsetMs - shiftMs;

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

        let payload: EventPayload;
        try {
          const before = await run(() => getCoupledStationTime(station));
          if (action === 'check') {
            payload = {
              event_type: 'station_clock_checked',
              station_code: before.stationCode,
              offset_ms: off(before),
              uncertainty_ms: before.uncertaintyMs,
              clock_offset_min: clockOffsetMin,
            };
          } else {
            let after: StationTime | undefined;
            let outcome: 'set' | 'unknown' = 'set';
            try {
              after = await run(() =>
                setCoupledStationTime(station, new Date(Date.now() + shiftMs))
              );
            } catch (err) {
              // Asleep: nothing was written. Any other failure may come after
              // the write (a lost reply, a failed read-back): never "set".
              if (err instanceof CoupledStationAsleepError) throw err;
              app.log.warn({ err, competitionId: id }, 'station clock set unconfirmed');
              outcome = 'unknown';
              after = err instanceof ClockWriteUnknownError ? err.readBack : undefined;
            }
            payload = {
              event_type: 'station_clock_set',
              station_code: before.stationCode,
              offset_before_ms: off(before),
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
        insertEvent(app.loolDb, app.loolNodeId, payload.event_type, at, payload, id, {
          source: 'screen',
          actor: req.loolActor,
        });
        app.log.info({ competitionId: id, ...payload }, `station clock ${action}`);
        return { ...payload, at_ms: at, reader_mode_unknown: readerModeUnknown };
      }
    );
  }
}
