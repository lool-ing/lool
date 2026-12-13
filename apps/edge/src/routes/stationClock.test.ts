// Authored for lool. Not ported from upstream.
//
// /api/competitions/:id/station-clock against a mock coupled station that
// keeps its own wall clock. The competition clock is set an hour ahead of
// this computer's zone, so a test only passes when the route converts
// between the two (ADR-0009), whatever zone the tests run in.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { competitions, events } from '../db/schema.ts';
import type { FastifyInstance } from 'fastify';
import { proto, arr2date, date2arr } from '@lool-ing/sportident';
import type { SiMainStation, SiMessageWithoutMode } from '@lool-ing/sportident';

const HOUR = 3_600_000;
const CODE = 31;
/** Round trips are a few ms in the mock; real ones are far larger. */
const NEAR = 250;

/** A coupled control whose wall clock is this computer's local time plus
 * `skew`. `fail` makes it drop a command every time. */
class MockControl {
  skew = 0;
  fail = new Set<number>();
  /** Fail only SET_MS direct (the reader is left forwarding). */
  failDirect = false;
  /** Answer SET_TIME, then drop every read: a write confirmed, never read back. */
  silentAfterSet = false;
  sendMessage(message: SiMessageWithoutMode): Promise<number[][]> {
    const { command, parameters } = message;
    if (this.fail.has(command)) return Promise.reject(new Error('timed out (mock)'));
    if (command === proto.cmd.SET_MS) {
      if (this.failDirect && parameters[0] === proto.P_MS_DIRECT) {
        return Promise.reject(new Error('timed out (mock)'));
      }
      return Promise.resolve([[command, 3, 0, 10, parameters[0]!]]);
    }
    if (command === proto.cmd.SET_TIME) {
      this.skew = arr2date(parameters)!.getTime() - Date.now();
      if (this.silentAfterSet) this.fail.add(proto.cmd.GET_TIME);
    }
    if (command === proto.cmd.GET_TIME || command === proto.cmd.SET_TIME) {
      return Promise.resolve([
        [command, 9, 0, CODE, ...date2arr(new Date(Date.now() + this.skew))],
      ]);
    }
    return Promise.resolve([[]]);
  }
}

const lifecycle = (station: MockControl) => ({
  status: () => ({ path: '/dev/mock', position: null, connected: true, lastPunchAt: null }),
  getStation: () => station as unknown as SiMainStation,
});

describe('station clock', () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let control: MockControl;
  const id = crypto.randomUUID();
  // The competition clock: this computer's zone offset plus one hour.
  const localMin = -new Date().getTimezoneOffset();

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
      projectionDebounceMs: 0,
    });
    handle.db
      .insert(competitions)
      .values({
        id,
        name: 'Test Cup',
        date: '2026-06-01',
        clockOffsetMin: localMin + 60,
        receiptTemplate: 'classic',
        autoPrint: false,
        createdAtMs: Date.now(),
      })
      .run();
    control = new MockControl();
    app.bridgeLifecycles = [lifecycle(control)] as unknown as typeof app.bridgeLifecycles;
  });

  afterEach(async () => {
    await app.close();
    handle.db.$client.close();
  });

  const post = (action: 'check' | 'set') =>
    app.inject({ method: 'POST', url: `/api/competitions/${id}/station-clock/${action}` });
  const logged = () => handle.db.select().from(events).all();
  const near = (actual: number | null, expected: number) =>
    assert.ok(Math.abs(actual! - expected) < NEAR, `${actual} is not near ${expected}`);

  test('check: code and offset from the competition clock, recorded', async () => {
    control.skew = HOUR + 2_000; // two seconds ahead of the competition clock
    const res = await post('check');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.event_type, 'station_clock_checked');
    assert.equal(body.station_code, CODE);
    near(body.offset_ms, 2_000);
    assert.equal(body.clock_offset_min, localMin + 60);
    assert.equal(body.reader_mode_unknown, false);
    const [ev] = logged();
    assert.equal(ev!.eventType, 'station_clock_checked');
    assert.equal(ev!.source, 'screen');
    assert.equal(ev!.actor, 'local');
  });

  test('set: writes the competition clock, before and after recorded', async () => {
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'set');
    near(body.offset_before_ms, -HOUR);
    near(body.offset_ms, 0);
    // The station now shows the competition clock, an hour ahead of local.
    near(control.skew, HOUR);
    assert.equal(logged()[0]!.eventType, 'station_clock_set');
  });

  test('a write never confirmed is unknown, with the clock read back', async () => {
    control.fail.add(proto.cmd.SET_TIME);
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'unknown');
    near(body.offset_ms, -HOUR);
    const payload = logged()[0]!.payload as { outcome: string };
    assert.equal(payload.outcome, 'unknown');
  });

  test('a write confirmed but not read back is unknown, with the offset before', async () => {
    control.silentAfterSet = true;
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'unknown');
    assert.equal(body.offset_ms, null);
    near(body.offset_before_ms, -HOUR);
    assert.equal(logged().length, 1);
  });

  test('asleep: 503, nothing recorded', async () => {
    control.fail.add(proto.cmd.GET_TIME);
    const res = await post('check');
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().error, 'station_asleep');
    assert.equal(logged().length, 0);
  });

  test('reader left forwarding: the set still counts, with a warning', async () => {
    control.failDirect = true;
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().outcome, 'set');
    assert.equal(res.json().reader_mode_unknown, true);
    assert.equal(logged().length, 1);
  });

  test('no reader: 503', async () => {
    app.bridgeLifecycles = [];
    const res = await post('check');
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().error, 'no_reader');
  });

  test('GET lists every check and set in order', async () => {
    await post('check');
    await post('set');
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/station-clock` });
    const { entries } = res.json();
    assert.deepEqual(
      entries.map((e: { event_type: string }) => e.event_type),
      ['station_clock_checked', 'station_clock_set']
    );
    assert.equal(typeof entries[1].at_ms, 'number');
  });

  test('the projection and results read a log with these events', async () => {
    await post('check');
    await post('set');
    assert.doesNotThrow(() => app.projectionStore.recomputeNow(id));
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/results` });
    assert.equal(res.statusCode, 200);
  });
});
