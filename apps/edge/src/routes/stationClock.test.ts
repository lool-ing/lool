// Authored for lool. Not ported from upstream.
//
// /api/competitions/:id/station-clock against a mock coupled station that
// keeps its own wall clock. The competition clock is set an hour ahead of
// this computer's zone, so a test only passes when the route converts
// between the two (ADR-0009), whatever zone the tests run in.

import { describe, test, beforeEach, afterEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { competitions, controls, courseControls, courses, events } from '../db/schema.ts';
import { eq } from 'drizzle-orm';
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
  code = CODE;
  sets = 0;
  fail = new Set<number>();
  /** Fail only SET_MS direct (the reader is left forwarding). */
  failDirect = false;
  /** Fail SET_MS direct until a SET_TIME arrives: only the first session's. */
  failDirectUntilSet = false;
  /** Answer SET_TIME, then drop every read: a write confirmed, never read back. */
  silentAfterSet = false;
  /** The clock was never set: month 0 until a SET_TIME. */
  unset = false;
  /** After the first clock read another control answers (it was swapped). */
  swapTo: number | null = null;
  sendMessage(message: SiMessageWithoutMode): Promise<number[][]> {
    const { command, parameters } = message;
    if (this.fail.has(command)) return Promise.reject(new Error('timed out (mock)'));
    if (command === proto.cmd.SET_MS) {
      if ((this.failDirect || this.failDirectUntilSet) && parameters[0] === proto.P_MS_DIRECT) {
        return Promise.reject(new Error('timed out (mock)'));
      }
      return Promise.resolve([[command, 3, 0, 10, parameters[0]!]]);
    }
    if (command === proto.cmd.SET_TIME) {
      this.sets++;
      this.skew = arr2date(parameters)!.getTime() - Date.now();
      this.unset = this.failDirectUntilSet = false;
      if (this.silentAfterSet) this.fail.add(proto.cmd.GET_TIME);
    }
    if (command === proto.cmd.GET_TIME || command === proto.cmd.SET_TIME) {
      const time = date2arr(new Date(Date.now() + this.skew));
      if (this.unset) time[1] = 0;
      const reply = [command, 9, 0, this.code, ...time];
      if (command === proto.cmd.GET_TIME && this.swapTo !== null) {
        [this.code, this.swapTo] = [this.swapTo, null];
      }
      return Promise.resolve([reply]);
    }
    return Promise.resolve([[]]);
  }
}

/** Run a test in another time zone; the library reads local time. */
function inZone(t: TestContext, tz: string): void {
  const was = process.env['TZ'];
  process.env['TZ'] = tz;
  t.after(() => {
    if (was === undefined) delete process.env['TZ'];
    else process.env['TZ'] = was;
  });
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

  const post = (action: 'check' | 'set' | 'probe') =>
    app.inject({ method: 'POST', url: `/api/competitions/${id}/station-clock/${action}` });
  const logged = () => handle.db.select().from(events).all();
  const near = (actual: number | null, expected: number) =>
    assert.ok(
      typeof actual === 'number' && Math.abs(actual - expected) < NEAR,
      `${actual} is not near ${expected}`
    );
  const setCompetition = (date: string, clockOffsetMin: number) =>
    handle.db
      .update(competitions)
      .set({ date, clockOffsetMin })
      .where(eq(competitions.id, id))
      .run();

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

  test('a clock that was never set can be set; its before is unknown', async () => {
    control.unset = true;
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'set');
    assert.equal(body.offset_before_ms, null);
    near(body.offset_ms, 0);
  });

  test('another control answering the write gets the event, with no before', async () => {
    control.swapTo = 32;
    const body = (await post('set')).json();
    assert.equal(body.station_code, 32);
    assert.equal(body.offset_before_ms, null);
  });

  test('two sets at once: the second reads what the first wrote', async () => {
    const [a, b] = await Promise.all([post('set'), post('set')]);
    near(a.json().offset_before_ms, -HOUR);
    near(b.json().offset_before_ms, 0);
  });

  test('the reader warning follows the last session, not an earlier one', async () => {
    control.failDirectUntilSet = true;
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'set');
    assert.equal(body.reader_mode_unknown, false);
  });

  test('a competition clock time that does not exist locally: 409, nothing written', async (t) => {
    inZone(t, 'Europe/Stockholm');
    // 00:30Z on the spring DST day: 01:30 here, 02:30 on a +120 competition
    // clock, a time Stockholm skips.
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 2, 29, 0, 30) });
    setCompetition('2026-03-29', 120);
    const res = await post('set');
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error, 'dst_gap');
    assert.equal(control.sets, 0);
    assert.equal(logged().length, 0);
  });

  test('a reading in the repeated autumn hour lands on the competition clock', async (t) => {
    inZone(t, 'Europe/Stockholm');
    // 00:59Z: 02:59 here, 01:59 on a +60 competition clock. The control
    // shows 02:01 (the second 02:01 of the night): two minutes ahead.
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 9, 25, 0, 59) });
    setCompetition('2026-10-25', 60);
    control.skew = 2 * 60_000;
    near((await post('check')).json().offset_ms, 2 * 60_000);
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
    assert.equal(res.json().clock_offset_min, localMin + 60);
  });

  test('several readers connected: refused, nothing written', async () => {
    const other = new MockControl();
    app.bridgeLifecycles = [lifecycle(control), lifecycle(other)] as typeof app.bridgeLifecycles;
    const res = await post('set');
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error, 'several_readers');
    assert.equal(control.sets + other.sets, 0);
    assert.equal(logged().length, 0);
  });

  test('the one reader connected is used, not a disconnected one listed first', async () => {
    const gone = { ...lifecycle(new MockControl()), status: () => ({ connected: false }) };
    app.bridgeLifecycles = [gone, lifecycle(control)] as unknown as typeof app.bridgeLifecycles;
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    assert.equal(control.sets, 1);
  });

  test('a set the log cannot store: log_failed, with what the clock was set to', async () => {
    control.skew = HOUR + 5_000;
    handle.db.$client.exec(
      `CREATE TRIGGER no_log BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'disk full'); END`
    );
    const res = await post('set');
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error, 'log_failed');
    assert.equal(res.json().entry.outcome, 'set');
    near(res.json().entry.offset_ms, 0);
    assert.equal(control.sets, 1);
  });

  test('GET lists the codes on the courses, each once, in order', async () => {
    const db = handle.db;
    const ctrl = (code: number) => {
      const cid = crypto.randomUUID();
      db.insert(controls).values({ id: cid, competitionId: id, code }).run();
      return cid;
    };
    const [c45, c31, c33] = [ctrl(45), ctrl(31), ctrl(33)];
    for (const [name, list] of [
      ['A', [c45, c31]],
      ['B', [c31, c33]],
    ] as const) {
      const courseId = crypto.randomUUID();
      db.insert(courses).values({ id: courseId, competitionId: id, name }).run();
      list.forEach((controlId, orderIdx) =>
        db
          .insert(courseControls)
          .values({ id: crypto.randomUUID(), courseId, controlId, orderIdx })
          .run()
      );
    }
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/station-clock` });
    assert.deepEqual(res.json().course_controls, [31, 33, 45]);
  });

  test('probe: which control lies on the reader, recorded nowhere', async () => {
    const res = await post('probe');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().station_code, CODE);
    near(res.json().offset_ms, -HOUR);
    assert.equal(logged().length, 0);
  });

  test('GET for a competition that does not exist: 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/competitions/nope/station-clock' });
    assert.equal(res.statusCode, 404);
  });

  test('the projection and results read a log with these events', async () => {
    await post('check');
    await post('set');
    assert.doesNotThrow(() => app.projectionStore.recomputeNow(id));
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/results` });
    assert.equal(res.statusCode, 200);
  });
});
