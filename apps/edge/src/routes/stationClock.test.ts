// Authored for lool. Not ported from upstream.
//
// /api/competitions/:id/station-clock against a mock coupled station that
// keeps the competition clock's wall time (UTC + its offset, ADR-0009) and
// answers the library's memory reads with its serial number and mode. The
// competition clock is an hour ahead of this computer's zone, so a test
// only passes when nothing reads the time as local.

import { describe, test, beforeEach, afterEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { buildServer } from '../server.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { competitions, controls, courseControls, courses, events } from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { proto } from '@lool-ing/sportident';
import type { SiMainStation, SiMessageWithoutMode } from '@lool-ing/sportident';

const HOUR = 3_600_000;
const CODE = 31;
/** Round trips are a few ms in the mock; real ones are far larger. */
const NEAR = 250;

/** The 7 time bytes a station keeps for instant `ms` at UTC + `offsetMin`. */
function toBytes(ms: number, offsetMin: number): number[] {
  const d = new Date(ms + offsetMin * 60_000);
  const h = d.getUTCHours();
  const secs = (h % 12) * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  return [
    d.getUTCFullYear() % 100,
    d.getUTCMonth() + 1,
    d.getUTCDate(),
    (d.getUTCDay() << 1) + Math.floor(h / 12),
    secs >> 8,
    secs & 0xff,
    Math.floor((d.getUTCMilliseconds() * 256) / 1000),
  ];
}
const fromBytes = ([yy, mo, dd, day, hi, lo, sub]: number[], offsetMin: number): number =>
  Date.UTC(2000 + yy!, mo! - 1, dd!, (day! & 1) * 12, 0, (hi! << 8) | lo!, (sub! * 1000) / 256) -
  offsetMin * 60_000;

interface Unit {
  serial: number;
  code: number;
  mode: number;
}

/** The control on the reader, `unit`, whose clock is the competition clock
 * (`offsetMin`) plus `skew`. `fail` makes it drop a command every time. */
class MockControl {
  unit: Unit = { serial: 1001, code: CODE, mode: 0x32 };
  offsetMin = 0;
  skew = -HOUR;
  sets = 0;
  fail = new Set<number>();
  /** Fail only SET_MS direct (the reader is left forwarding). */
  failDirect = false;
  /** Answer SET_TIME, then drop every clock read: confirmed, never read back. */
  silentAfterSet = false;
  /** The clock was never set: month 0 until a SET_TIME. */
  unset = false;
  /** A memory read answered with 4 bytes: a reply the library cannot use. */
  shortInfo = false;
  /** After the next reply to `cmd`, `to` lies on the reader in its place. */
  swap: { cmd: number; to: Unit } | null = null;
  /** Called as SET_TIME arrives, before it is answered or dropped. */
  onSet = (): void => {};
  /** Drop this many SET_MS direct (the library tries again). */
  dropDirect = 0;
  /** Awaited as each SET_MS direct arrives: the reader going back. */
  onDirect = async (): Promise<void> => {};
  /** Added to the clock at each SET_TIME: the read-back then shows it. */
  driftAfterSet = 0;
  /** SIGNALs answered: beeps. */
  signals = 0;
  async sendMessage(message: SiMessageWithoutMode): Promise<number[][]> {
    const { command, parameters } = message;
    if (command === proto.cmd.SET_TIME) this.onSet();
    if (this.fail.has(command)) return Promise.reject(new Error('timed out (mock)'));
    const { serial, code, mode } = this.unit;
    let reply: number[] = [];
    if (command === proto.cmd.SET_MS) {
      if (parameters[0] === proto.P_MS_DIRECT) {
        await this.onDirect();
        if (this.failDirect || this.dropDirect-- > 0) throw new Error('timed out (mock)');
      }
      reply = [command, 3, 0, 10, parameters[0]!];
    } else if (command === proto.cmd.GET_SYS_VAL) {
      const memory = new Array<number>(0x80).fill(0);
      memory.splice(
        0,
        4,
        serial >>> 24,
        (serial >> 16) & 0xff,
        (serial >> 8) & 0xff,
        serial & 0xff
      );
      memory[0x71] = mode;
      const n = this.shortInfo ? 4 : parameters[1]!;
      reply = [command, n + 3, code >> 8, code & 0xff, parameters[0]!, ...memory.slice(0, n)];
    } else if (command === proto.cmd.SET_TIME || command === proto.cmd.GET_TIME) {
      if (command === proto.cmd.SET_TIME) {
        this.sets++;
        this.skew = fromBytes(parameters, this.offsetMin) - Date.now() + this.driftAfterSet;
        this.unset = false;
        if (this.silentAfterSet) this.fail.add(proto.cmd.GET_TIME);
      }
      const time = toBytes(Date.now() + this.skew, this.offsetMin);
      if (this.unset) time[1] = 0;
      reply = [command, 9, code >> 8, code & 0xff, ...time];
    } else if (command === proto.cmd.SIGNAL) {
      this.signals++;
      reply = [command, 3, code >> 8, code & 0xff, parameters[0]!];
    }
    if (this.swap?.cmd === command) [this.unit, this.swap] = [this.swap.to, null];
    return Promise.resolve([reply]);
  }
}

/** Run a test in another time zone. */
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
    control.offsetMin = localMin + 60;
    app.bridgeLifecycles = [lifecycle(control)] as unknown as typeof app.bridgeLifecycles;
  });

  afterEach(async () => {
    await app.close();
    handle.db.$client.close();
  });

  const post = (action: 'check' | 'set' | 'probe', payload: object = {}) =>
    app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/station-clock/${action}`,
      payload,
    });
  const logged = () => handle.db.select().from(events).all();
  const near = (actual: number | null, expected: number) =>
    assert.ok(
      typeof actual === 'number' && Math.abs(actual - expected) < NEAR,
      `${actual} is not near ${expected}`
    );
  const setCompetition = (date: string, clockOffsetMin: number) => {
    control.offsetMin = clockOffsetMin;
    handle.db
      .update(competitions)
      .set({ date, clockOffsetMin })
      .where(eq(competitions.id, id))
      .run();
  };

  test('check: code, unit and offset from the competition clock, recorded', async () => {
    control.skew = 2_000; // two seconds ahead of the competition clock
    const res = await post('check');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.event_type, 'station_clock_checked');
    assert.equal(body.station_code, CODE);
    assert.equal(body.serial_number, 1001);
    assert.equal(body.mode, 0x32);
    near(body.offset_ms, 2_000);
    assert.equal(body.clock_offset_min, localMin + 60);
    assert.equal(body.reader_mode_unknown, false);
    const [ev] = logged();
    assert.equal(ev!.eventType, 'station_clock_checked');
    assert.equal(ev!.source, 'screen');
    assert.equal(ev!.actor, 'local');
  });

  test('set: one write of the competition clock, before and after recorded', async () => {
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'set');
    assert.equal(body.serial_number, 1001);
    near(body.offset_before_ms, -HOUR);
    near(body.offset_ms, 0);
    near(control.skew, 0);
    assert.equal(control.sets, 1);
    assert.equal(logged()[0]!.eventType, 'station_clock_set');
  });

  test('a write never confirmed is unknown, with the clock read back', async () => {
    control.fail.add(proto.cmd.SET_TIME);
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'unknown');
    assert.equal(body.station_code, CODE);
    near(body.offset_ms, -HOUR);
    const payload = logged()[0]!.payload as { outcome: string };
    assert.equal(payload.outcome, 'unknown');
  });

  test('a write confirmed but not read back is unverified, with the offset before', async () => {
    control.silentAfterSet = true;
    const res = await post('set');
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'unverified');
    assert.equal(body.station_code, CODE);
    assert.equal(body.offset_ms, null);
    near(body.offset_before_ms, -HOUR);
    assert.equal(logged().length, 1);
  });

  test('a write neither confirmed nor read back is unknown, still of its unit', async () => {
    control.fail.add(proto.cmd.SET_TIME);
    control.onSet = () => control.fail.add(proto.cmd.GET_TIME);
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'unknown');
    assert.deepEqual([body.station_code, body.serial_number, body.mode], [CODE, 1001, 0x32]);
  });

  test('a never-set clock confirmed but not read back is unverified, of its unit', async () => {
    control.unset = true;
    control.silentAfterSet = true;
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'unverified');
    assert.deepEqual([body.station_code, body.serial_number], [CODE, 1001]);
    assert.equal(body.offset_before_ms, null);
  });

  test('the competition clock moved during the set: the answer says so', async () => {
    control.onSet = () => setCompetition('2026-06-01', localMin + 120);
    const body = (await post('set')).json();
    assert.equal(body.clock_offset_min, localMin + 60);
    assert.equal(body.clock_offset_min_now, localMin + 120);
  });

  test('a never-set clock: the probe names the unit, a set by its serial reaches it', async () => {
    control.unset = true;
    const probe = (await post('probe')).json();
    assert.deepEqual(
      [probe.serial_number, probe.station_code, probe.offset_ms],
      [1001, CODE, null]
    );
    const check = await post('check');
    assert.equal(check.statusCode, 200);
    assert.deepEqual([check.json().serial_number, check.json().offset_ms], [1001, null]);
    assert.equal(logged().length, 1); // the unit is known to be on hand, its clock not
    const body = (await post('set', { expect_serial: probe.serial_number })).json();
    assert.equal(body.outcome, 'set');
    near(body.offset_ms, 0);
    assert.equal(logged().length, 2);
  });

  test('a set for a competition clock that moved since: 409, nothing written', async () => {
    const res = await post('set', { expect_clock_offset_min: localMin });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.json(), { error: 'offset_changed', clock_offset_min: localMin + 60 });
    assert.equal(control.sets, 0);
    assert.equal((await post('set', { expect_clock_offset_min: localMin + 60 })).statusCode, 200);
    assert.equal((await post('set', { expect_clock_offset_min: 'x' })).statusCode, 400);
  });

  test('a clock that was never set can be set; its before is unknown', async () => {
    control.unset = true;
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'set');
    assert.equal(body.offset_before_ms, null);
    near(body.offset_ms, 0);
  });

  for (const code of [CODE, 32]) {
    const other = { serial: 2002, code, mode: 0x32 };
    test(`another unit (code ${code}) laid on before the write: 409, nothing written`, async () => {
      control.swap = { cmd: proto.cmd.GET_TIME, to: other };
      const res = await post('set');
      assert.equal(res.statusCode, 409);
      assert.equal(res.json().error, 'station_changed');
      assert.equal(control.sets, 0);
      assert.equal(logged().length, 0);
    });

    test(`another unit (code ${code}) laid on after the write: unknown, never set`, async () => {
      control.swap = { cmd: proto.cmd.SET_TIME, to: other };
      const res = await post('set');
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.outcome, 'unknown');
      // Either may have taken the time: both units are named.
      assert.equal(body.serial_number, 1001);
      assert.equal(body.station_code, CODE);
      assert.equal(body.found_serial_number, 2002);
      assert.equal(body.found_station_code, code);
      assert.equal(logged().length, 1);
    });
  }

  test('expect_serial: another unit on the reader gets no write', async () => {
    const res = await post('set', { expect_serial: 2002 });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error, 'station_changed');
    assert.equal(control.sets, 0);
    assert.equal((await post('set', { expect_serial: 1001 })).json().outcome, 'set');
  });

  test('expect_serial that is no serial number: 400', async () => {
    const res = await post('set', { expect_serial: 'x' });
    assert.equal(res.statusCode, 400);
    assert.equal(control.sets, 0);
  });

  test('two sets at once: the second reads what the first wrote', async () => {
    const [a, b] = await Promise.all([post('set'), post('set')]);
    near(a.json().offset_before_ms, -HOUR);
    near(b.json().offset_before_ms, 0);
  });

  test('the reader warning is per request', async () => {
    control.failDirect = true;
    assert.equal((await post('check')).json().reader_mode_unknown, true);
    control.failDirect = false;
    assert.equal((await post('set')).json().reader_mode_unknown, false);
  });

  test("a time this computer's zone skips is no obstacle: the station keeps UTC + offset", async (t) => {
    inZone(t, 'Europe/Stockholm');
    // 00:30Z on the spring DST day: 01:30 here, 02:30 on a +120 competition
    // clock, a time Stockholm skips.
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 2, 29, 0, 30) });
    setCompetition('2026-03-29', 120);
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'set');
    near(body.offset_ms, 0);
    near(control.skew, 0);
  });

  test('a reading in the repeated autumn hour lands on the competition clock', async (t) => {
    inZone(t, 'Europe/Stockholm');
    // 00:59Z: 02:59 here (the second time tonight), 01:59 on a +60
    // competition clock. The control is two minutes ahead.
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 9, 25, 0, 59) });
    setCompetition('2026-10-25', 60);
    control.skew = 2 * 60_000;
    near((await post('check')).json().offset_ms, 2 * 60_000);
  });

  test('asleep: 503, nothing written or recorded', async () => {
    control.fail.add(proto.cmd.GET_SYS_VAL);
    for (const action of ['check', 'set'] as const) {
      const res = await post(action);
      assert.equal(res.statusCode, 503);
      assert.equal(res.json().error, 'station_asleep');
    }
    assert.equal(control.sets, 0);
    assert.equal(logged().length, 0);
  });

  test('a set that fails before the write: not_written, nothing recorded', async () => {
    control.shortInfo = true;
    const res = await post('set');
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error, 'not_written');
    assert.equal((await post('check')).json().error, 'clock_failed');
    assert.equal(control.sets, 0);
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
    control.skew = 5_000;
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

  test('probe: which unit lies on the reader, recorded nowhere', async () => {
    const res = await post('probe');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().station_code, CODE);
    assert.equal(res.json().serial_number, 1001);
    assert.equal(res.json().clock_offset_min, localMin + 60);
    near(res.json().offset_ms, -HOUR);
    assert.equal(logged().length, 0);
  });

  test('probe: a unit set this run that reads off or not at all is recorded by that probe', async () => {
    // Off by an hour, but not named as set this run: nothing recorded.
    assert.equal((await post('probe', { done_serials: [1002] })).json().event_type, undefined);
    const off = (await post('probe', { done_serials: [1001] })).json();
    assert.equal(off.event_type, 'station_clock_checked');
    near(off.offset_ms, -HOUR);
    assert.equal(logged().length, 1);

    await post('set');
    const agrees = (await post('probe', { done_serials: [1001] })).json();
    assert.equal(agrees.event_type, undefined);
    assert.equal(logged().length, 2);

    control.unset = true;
    const unread = (await post('probe', { done_serials: [1001] })).json();
    assert.deepEqual([unread.event_type, unread.offset_ms], ['station_clock_checked', null]);
    assert.equal(logged().length, 3);

    for (const done_serials of [1001, ['x'], [-1]]) {
      const res = await post('probe', { done_serials });
      assert.deepEqual([res.statusCode, res.json().error], [400, 'invalid_done_serials']);
    }
  });

  test("GET lists in the order recorded, though this computer's clock was set back", async (t) => {
    const now = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now });
    await post('set');
    t.mock.timers.setTime(now - 60_000);
    await post('check');
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/station-clock` });
    assert.deepEqual(
      res.json().entries.map((e: { event_type: string }) => e.event_type),
      ['station_clock_set', 'station_clock_checked']
    );
  });

  test("a step in this computer's clock while the reader goes back: the write stands, not its reading", async (t) => {
    const real = Date.now;
    t.after(() => (Date.now = real));
    for (const [action, jump, drops] of [
      ['set', 1_000, 0],
      ['set', -1_000, 0],
      ['set', 1_000, 1],
      ['set', -1_000, 1],
      ['check', 1_000, 1],
    ] as const) {
      let step = 0;
      Date.now = () => real() + step;
      let directs = 0;
      control.dropDirect = drops;
      control.onDirect = async () => {
        if (++directs === drops + 1) step = jump; // at the last SET_MS direct
      };
      const body = (await post(action)).json();
      const label = `${action} ${jump} ${drops}`;
      assert.deepEqual([body.offset_ms, body.uncertainty_ms], [null, null], label);
      if (action === 'set') assert.equal(body.outcome, 'unverified', label);
    }
    assert.equal(control.sets, 4); // each written once
  });

  test('a long, steady return to direct mode leaves the reading as it was', async () => {
    control.dropDirect = 1;
    control.onDirect = () => new Promise((resolve) => setTimeout(resolve, 300));
    const body = (await post('set')).json();
    assert.equal(body.outcome, 'set');
    near(body.offset_ms, 0);
  });

  test('a set by serial number makes the unit beep only when its time is good', async () => {
    const set = async () => (await post('set', { expect_serial: 1001 })).json();
    const good = await set();
    assert.deepEqual([good.outcome, good.beep, control.signals], ['set', 'confirmed', 1]);
    assert.equal((logged().at(-1)!.payload as { beep?: string }).beep, 'confirmed');

    control.driftAfterSet = 2_000; // the time read back is off: no beep
    const off = await set();
    assert.deepEqual([off.outcome, off.beep, control.signals], ['set', 'withheld', 1]);
    control.driftAfterSet = 0;

    control.fail.add(proto.cmd.SIGNAL); // sent, never answered
    assert.equal((await set()).beep, 'unconfirmed');
    control.fail.delete(proto.cmd.SIGNAL);

    const manual = (await post('set')).json(); // no serial number: no beep asked for
    assert.deepEqual([manual.outcome, manual.beep, control.signals], ['set', undefined, 1]);
  });

  test("a step in this computer's clock after the beep: it beeped, but the set is unverified", async (t) => {
    const real = Date.now;
    t.after(() => (Date.now = real));
    let step = 0;
    Date.now = () => real() + step;
    control.onDirect = async () => {
      step = 1_000; // after SIGNAL, while the reader goes back to direct mode
    };
    const body = (await post('set', { expect_serial: 1001 })).json();
    assert.deepEqual([body.outcome, body.beep, control.signals], ['unverified', 'confirmed', 1]);
  });

  test('GET lists in the order recorded across node ids', async () => {
    await post('set');
    await post('set');
    const check = {
      event_type: 'station_clock_checked' as const,
      station_code: CODE,
      offset_ms: 9,
      uncertainty_ms: 40,
      clock_offset_min: localMin + 60,
    };
    insertEvent(handle, 'another-node', 'station_clock_checked', Date.now(), check, id, {
      source: 'screen',
      actor: 'local',
    });
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/station-clock` });
    assert.equal(res.json().entries.at(-1).offset_ms, 9);
  });

  test('a new round is recorded and listed in order; nothing is deleted', async () => {
    await post('set');
    const res = await app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/station-clock/round`,
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().event_type, 'station_clock_round_started');
    await post('check');
    const list = await app.inject({ method: 'GET', url: `/api/competitions/${id}/station-clock` });
    assert.deepEqual(
      list.json().entries.map((e: { event_type: string }) => e.event_type),
      ['station_clock_set', 'station_clock_round_started', 'station_clock_checked']
    );
    near(list.json().now_ms, Date.now()); // the screen ages readings by this clock
    const none = await app.inject({
      method: 'POST',
      url: '/api/competitions/nope/station-clock/round',
    });
    assert.equal(none.statusCode, 404);
  });

  test('GET for a competition that does not exist: 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/competitions/nope/station-clock' });
    assert.equal(res.statusCode, 404);
  });

  test('the projection and results read a log with these events', async () => {
    await post('check');
    await post('set');
    await app.inject({ method: 'POST', url: `/api/competitions/${id}/station-clock/round` });
    assert.doesNotThrow(() => app.projectionStore.recomputeNow(id));
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${id}/results` });
    assert.equal(res.statusCode, 200);
  });
});
