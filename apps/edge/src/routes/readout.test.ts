// Authored for lool. Not ported from upstream.
//
// node:test coverage for GET /api/competitions/:id/readout.
//
// Tests:
//   1. Seeded competition with 0 events → 200; history=[]; current_read=null;
//      pending_unknown_cards=[].
//   2. Seeded competition with 1 matched card_read (course OK) → 200;
//      history[0].status='OK', current_read.competitor_id matches.
//   3. 15 card_read events → history.length === 12 (cap).
//   4. card_read for an unknown card → history[0].unmatched=true;
//      pending_unknown_cards includes that card.
//   5. GET on a competition where ANOTHER competition is active → active=false.
//      GET on the active competition → active=true.
//   6. GET on non-existent competition → 200 with empty arrays (v1
//      deliberate wizard ensures competitions exist before
//      navigating to readout).

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildServer } from '../server.ts';
import { openDatabase } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import {
  classes,
  controls,
  courses,
  courseControls,
  competitors,
  events,
  hiredCards,
} from '../db/schema.ts';
import type { DbHandle } from '../db/index.ts';
import { rememberHolderName } from '../si/cardHolderHints.ts';
import { clockToEpochMs, formatClockTime, localToEpochMs } from '../time/competitionClock.ts';
import type { FastifyInstance } from 'fastify';
import type { HalfDayClock } from '@lool-ing/sportident';
import { eq } from 'drizzle-orm';

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  nodeId: string;
}

async function boot(): Promise<Ctx> {
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId,
    projectionDebounceMs: 0,
  });
  return { app, handle, nodeId };
}

function seedCompetition(handle: DbHandle, id: string): { classId: string; competitorId: string } {
  handle.sqlite
    .prepare(
      `INSERT INTO competitions (id, name, date, receipt_template, auto_print, created_at_ms, race_started_at_ms)
       VALUES (?, ?, ?, 'classic', 0, ?, 0)`
    )
    .run(id, `Comp ${id}`, '2026-05-14', 1_000);
  const classId = `cls-${id}`;
  handle.db.insert(classes).values({ id: classId, competitionId: id, name: 'H21' }).run();
  const controlId = `ctl-${id}-31`;
  handle.db.insert(controls).values({ id: controlId, competitionId: id, code: 31 }).run();
  const courseId = `crs-${id}`;
  handle.db
    .insert(courses)
    .values({ id: courseId, competitionId: id, name: 'A', classId, lengthM: 1000 })
    .run();
  handle.db
    .insert(courseControls)
    .values({ id: `cc-${id}-1`, courseId, controlId, orderIdx: 0 })
    .run();
  const competitorId = `cmp-${id}`;
  handle.db
    .insert(competitors)
    .values({
      id: competitorId,
      competitionId: id,
      name: 'Anna',
      club: 'Test',
      classId,
      cardNumber: 7524126,
      consentAtMs: 1_000,
      consentStatus: 'explicit',
      scrubbedAtMs: null,
    })
    .run();
  return { classId, competitorId };
}

function insertCardRead(
  handle: DbHandle,
  nodeId: string,
  competitionId: string,
  cardNumber: number,
  eventTimeMs: number,
  localSeq: number,
  punches: number[] = [31],
  start: HalfDayClock | null = {
    half_day: 0,
    seconds_in_half_day: 9 * 3600,
    weekday: null,
  },
  check: HalfDayClock | null = null,
  finish: HalfDayClock = { half_day: 0, seconds_in_half_day: 9 * 3600 + 30 * 60, weekday: null }
): void {
  handle.db
    .insert(events)
    .values({
      nodeId,
      localSeq,
      competitionId,
      eventType: 'card_read',
      eventTimeMs,
      recordedAtMs: eventTimeMs,
      source: 'readout',
      payload: {
        event_type: 'card_read',
        card_number: cardNumber,
        card_type: 'SI10',
        start,
        finish,
        check,
        clear: null,
        punch_count: punches.length,
        punches: punches.map((code) => ({
          code,
          seconds_in_half_day: 9 * 3600 + 15 * 60,
          half_day: 0,
          weekday: null,
        })),
        card_holder: null,
      },
    })
    .run();
}

interface ReadoutBody {
  history_total: number;
  competition_id: string;
  active: boolean;
  current_read: {
    event_time_ms: number;
    local_seq: number;
    card_number: number;
    card_type: string;
    competitor_id: string | null;
    competitor_name: string | null;
    status: string;
    unmatched: boolean;
  } | null;
  history: Array<{
    event_time_ms: number;
    card_number: number;
    competitor_id: string | null;
    status: string;
    unmatched: boolean;
    expected_codes: number[];
  }>;
  pending_unknown_cards: number[];
  voided_codes: number[];
}

interface StandingRow {
  card_number: number;
  class_place: number | null;
  class_behind_leader_ms: number | null;
  class_finished_count: number;
  class_starters_count: number;
}

describe('GET /api/competitions/:id/readout', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  test('test 1: seeded competition with 0 events → 200; history empty; current_read null', async () => {
    seedCompetition(ctx.handle, 'comp-1');
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-1/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ReadoutBody;
    assert.equal(body.competition_id, 'comp-1');
    assert.deepEqual(body.history, []);
    assert.equal(body.current_read, null);
    assert.deepEqual(body.pending_unknown_cards, []);
  });

  test('test 2: matched card_read produces status=OK and current_read.competitor_id', async () => {
    const { competitorId } = seedCompetition(ctx.handle, 'comp-2');
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-2', 7524126, 100, 1);
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-2/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ReadoutBody;
    assert.equal(body.history.length, 1);
    assert.equal(body.history[0]?.status, 'OK');
    assert.equal(body.history[0]?.competitor_id, competitorId);
    assert.equal(body.history[0]?.unmatched, false);
    assert.ok(body.current_read);
    assert.equal(body.current_read.competitor_id, competitorId);
    assert.equal(body.current_read.status, 'OK');
  });

  test('test 2h: a class sharing a course by class.courseId gets its expected codes', async () => {
    // "H20/H35": the course points back to one class only (legacy
    // course.classId); the other class reaches it through class.courseId.
    seedCompetition(ctx.handle, 'comp-2h');
    ctx.handle.db
      .insert(classes)
      .values({ id: 'cls-h35', competitionId: 'comp-2h', name: 'H35', courseId: 'crs-comp-2h' })
      .run();
    ctx.handle.db
      .insert(competitors)
      .values({
        id: 'cmp-h35',
        competitionId: 'comp-2h',
        name: 'Bo',
        club: 'Test',
        classId: 'cls-h35',
        cardNumber: 1083339,
        consentAtMs: 1_000,
        consentStatus: 'explicit',
        scrubbedAtMs: null,
      })
      .run();
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-2h', 1083339, 100, 1);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-2h/readout' });
    const body = res.json() as ReadoutBody;
    assert.equal(body.history[0]?.status, 'OK');
    assert.deepEqual(body.history[0]?.expected_codes, [31]);
  });

  test('test 1b: voided_codes follows control_voided / control_unvoided', async () => {
    seedCompetition(ctx.handle, 'comp-v');
    const get = async (): Promise<number[]> =>
      (
        (
          await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-v/readout' })
        ).json() as ReadoutBody
      ).voided_codes;
    assert.deepEqual(await get(), []);
    await ctx.app.inject({ method: 'POST', url: '/api/competitions/comp-v/voided-controls/32' });
    assert.deepEqual(await get(), [32]);
    await ctx.app.inject({ method: 'DELETE', url: '/api/competitions/comp-v/voided-controls/32' });
    assert.deepEqual(await get(), []);
  });

  // Display of the projection's class standing on each read row.
  describe('class standing on the row', () => {
    const at = (min: number): HalfDayClock => ({
      half_day: 0,
      seconds_in_half_day: 9 * 3600 - min * 60,
      weekday: null,
    });
    function addRunner(classId: string, card: number): void {
      ctx.handle.db
        .insert(competitors)
        .values({
          id: `cmp-${card}`,
          competitionId: 'comp-s',
          name: `Runner ${card}`,
          club: 'Test',
          classId,
          cardNumber: card,
          consentAtMs: 1_000,
          consentStatus: 'explicit',
          scrubbedAtMs: null,
        })
        .run();
    }
    async function rows(): Promise<StandingRow[]> {
      const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-s/readout' });
      return (res.json() as { history: StandingRow[] }).history;
    }
    const byCard = (r: StandingRow[], card: number): StandingRow =>
      r.find((x) => x.card_number === card) as StandingRow;

    test('OK runners get place and time behind; MP gets none; ties share a place', async () => {
      const { classId } = seedCompetition(ctx.handle, 'comp-s');
      addRunner(classId, 2);
      addRunner(classId, 3);
      addRunner(classId, 4);
      // Finish 9:30. Start punches 9:00 (30:00), 8:58 (32:00), 8:58 (tie), MP.
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-s', 7524126, 100, 1, [31], at(0));
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-s', 2, 101, 2, [31], at(2));
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-s', 3, 102, 3, [31], at(2));
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-s', 4, 103, 4, [99], at(0));
      const r = await rows();
      assert.deepEqual(
        [7524126, 2, 3, 4].map((c) => [
          byCard(r, c).class_place,
          byCard(r, c).class_behind_leader_ms,
        ]),
        [
          [1, 0],
          [2, 120_000],
          [2, 120_000],
          [null, null],
        ]
      );
      for (const c of [7524126, 2, 3, 4]) {
        assert.equal(byCard(r, c).class_finished_count, 3);
        assert.equal(byCard(r, c).class_starters_count, 4);
      }
    });

    test('a class without timing gets no place; unmatched cards none either', async () => {
      const { classId } = seedCompetition(ctx.handle, 'comp-s');
      ctx.handle.sqlite.prepare('UPDATE classes SET no_timing = 1 WHERE id = ?').run(classId);
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-s', 7524126, 100, 1, [31], at(0));
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-s', 999, 101, 2, [31], at(0));
      const r = await rows();
      assert.equal(byCard(r, 7524126).class_place, null);
      assert.equal(byCard(r, 7524126).class_behind_leader_ms, null);
      assert.equal(byCard(r, 7524126).class_finished_count, 0);
      assert.equal(byCard(r, 7524126).class_starters_count, 1);
      assert.equal(byCard(r, 999).class_place, null);
      assert.equal(byCard(r, 999).class_starters_count, 0);
    });
  });

  // the row carries the missing-start flag and suggestion.
  test('test 2b: no start of either kind → missing_start + check + 1:54', async () => {
    seedCompetition(ctx.handle, 'comp-2b');
    const check: HalfDayClock = {
      half_day: 0,
      seconds_in_half_day: 8 * 3600 + 58 * 60,
      weekday: null,
    };
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-2b', 7524126, 100, 1, [31], null, check);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-2b/readout' });
    const row = (
      res.json() as {
        history: Array<{
          missing_start: boolean;
          suggested_start_ms: number | null;
          suggested_start_offset_ms: number | null;
          finish_ms: number | null;
        }>;
      }
    ).history[0]!;
    assert.equal(row.missing_start, true);
    assert.equal(row.suggested_start_offset_ms, 114_000);
    // Card clocks on the competition clock (+02:00 for 2026-05-14). Read at
    // epoch 100 ms, 02:00 on that clock, so the 08:58 check and 09:30 finish
    // are the day before; the UI resolves an edited start against finish_ms.
    assert.equal(row.suggested_start_ms, Date.parse('1969-12-31T08:59:54+02:00'));
    assert.equal(row.finish_ms, Date.parse('1969-12-31T09:30:00+02:00'));
  });

  // The row carries scoring's own timing:
  // the web used to rebuild it modulo 12 h and showed 11:30:00 for a start
  // after the finish, where scoring has no time. And the clock offset comes
  // with the data, so a corrected offset reaches an open read-out view.
  test("test 2d: the row has scoring's start and running time, the payload the offset", async () => {
    const { competitorId } = seedCompetition(ctx.handle, 'comp-2d');
    const DAY = '2026-05-14'; // default +120
    const setStart = (sec: number): void => {
      ctx.handle.db
        .update(competitors)
        .set({ startTimeMs: clockToEpochMs(DAY, sec, 120) })
        .where(eq(competitors.id, competitorId))
        .run();
      ctx.app.projectionStore.markDirty('comp-2d');
    };
    // No start punch; finish 09:30, read 09:35, start time 10:00.
    insertCardRead(
      ctx.handle,
      ctx.nodeId,
      'comp-2d',
      7524126,
      clockToEpochMs(DAY, 9 * 3600 + 35 * 60, 120),
      1,
      [31],
      null
    );
    type Body = {
      clock_offset_min: number | null;
      history: Array<{ start_time_ms: number | null; elapsed_time_ms: number | null }>;
    };
    // The route reads the cached projection; recompute it as the debounced
    // markDirty would before the WS results_update that triggers a refetch.
    const get = async (): Promise<Body> => {
      ctx.app.projectionStore.recomputeNow('comp-2d');
      const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-2d/readout' });
      return res.json() as Body;
    };

    setStart(10 * 3600);
    assert.equal(
      (await get()).history[0]!.elapsed_time_ms,
      null,
      'start after the finish: no time'
    );

    setStart(9 * 3600);
    let body = await get();
    assert.equal(body.clock_offset_min, 120);
    assert.equal(formatClockTime(body.history[0]!.start_time_ms!, 120), '09:00:00');
    assert.equal(body.history[0]!.elapsed_time_ms, 30 * 60 * 1000);

    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/competitions/comp-2d',
      payload: { clock_offset_min: 60 },
    });
    assert.equal(patch.statusCode, 200, patch.body);
    body = await get();
    assert.equal(body.clock_offset_min, 60);
    assert.equal(formatClockTime(body.history[0]!.start_time_ms!, 60), '09:00:00');
    assert.equal(body.history[0]!.elapsed_time_ms, 30 * 60 * 1000);
  });

  // the route pairs the cached projection with the
  // offset read now. An offset change shifts the stored starts, so the
  // cache must be fresh by the time the PATCH returns — not one debounce
  // later. A long debounce makes the old window deterministic.
  test('test 2f: right after an offset change, the start still reads 09:00', async () => {
    const handle = openDatabase(':memory:');
    const nodeId = ensureNodeId(handle);
    const app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId,
      projectionDebounceMs: 60_000,
    });
    try {
      const { competitorId } = seedCompetition(handle, 'comp-2f');
      const DAY = '2026-05-14'; // default +120
      handle.db
        .update(competitors)
        .set({ startTimeMs: clockToEpochMs(DAY, 9 * 3600, 120) })
        .where(eq(competitors.id, competitorId))
        .run();
      insertCardRead(
        handle,
        nodeId,
        'comp-2f',
        7524126,
        clockToEpochMs(DAY, 9 * 3600 + 35 * 60, 120),
        1,
        [31],
        null
      );
      type Body = { clock_offset_min: number; history: Array<{ start_time_ms: number }> };
      const get = async (): Promise<Body> =>
        (
          await app.inject({ method: 'GET', url: '/api/competitions/comp-2f/readout' })
        ).json() as Body;
      const startText = (b: Body): string =>
        formatClockTime(b.history[0]!.start_time_ms, b.clock_offset_min);

      assert.equal(startText(await get()), '09:00:00'); // caches the projection
      const patch = await app.inject({
        method: 'PATCH',
        url: '/api/competitions/comp-2f',
        payload: { clock_offset_min: 60 },
      });
      assert.equal(patch.statusCode, 200, patch.body);
      const after = await get();
      assert.equal(after.clock_offset_min, 60);
      assert.equal(startText(after), '09:00:00');
    } finally {
      await app.close();
      handle.close();
    }
  });

  // every history row carried the latest read's
  // running time, so selecting an older read paired its finish with
  // another read's time.
  test("test 2e: each history row has its own read's running time", async () => {
    const { competitorId } = seedCompetition(ctx.handle, 'comp-2e');
    const DAY = '2026-05-14'; // default +120
    ctx.handle.db
      .update(competitors)
      .set({ startTimeMs: clockToEpochMs(DAY, 9 * 3600, 120) })
      .where(eq(competitors.id, competitorId))
      .run();
    const finishAt = (min: number): HalfDayClock => ({
      half_day: 0,
      seconds_in_half_day: 9 * 3600 + min * 60,
      weekday: null,
    });
    // No start punch: both reads time from the 09:00 start time.
    const read = (seq: number, finishMin: number, readMin: number): void =>
      insertCardRead(
        ctx.handle,
        ctx.nodeId,
        'comp-2e',
        7524126,
        clockToEpochMs(DAY, 9 * 3600 + readMin * 60, 120),
        seq,
        [31],
        null,
        null,
        finishAt(finishMin)
      );
    read(1, 30, 35);
    read(2, 45, 50);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-2e/readout' });
    const rows = (res.json() as { history: Array<{ elapsed_time_ms: number | null }> }).history;
    assert.deepEqual(
      rows.map((r) => r.elapsed_time_ms),
      [45 * 60 * 1000, 30 * 60 * 1000]
    );
  });

  // Corrections are scored into the latest read: an older row is the card as
  // read, with its own time and no corrections next to it.
  test('test 2g: corrections are on the latest row only, with the time they give', async () => {
    const { competitorId } = seedCompetition(ctx.handle, 'comp-2g');
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-2g', 7524126, 2_000, 1);
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-2g', 7524126, 3_000, 2);
    const add = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/comp-2g/competitors/${competitorId}/time-addition`,
      payload: { minutes: 2, reason: 'Tjuvstart' },
    });
    assert.equal(add.statusCode, 201);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-2g/readout' });
    const rows = (
      res.json() as {
        history: Array<{ elapsed_time_ms: number | null; time_addition_min: number }>;
      }
    ).history;
    assert.deepEqual(
      rows.map((r) => [r.elapsed_time_ms, r.time_addition_min]),
      [
        [32 * 60 * 1000, 2],
        [30 * 60 * 1000, 0],
      ]
    );
  });

  // late start warning on the row (SOFT TR 4.18.9 (2026-07-01)).
  test('test 2c: start punch 3:12 after the start time → late_start_ms on the row', async () => {
    const { competitorId } = seedCompetition(ctx.handle, 'comp-2c');
    const readAt = localToEpochMs('2026-05-14', 9 * 3600 + 40 * 60);
    const startTime = localToEpochMs('2026-05-14', 9 * 3600) - 192_000; // 08:56:48
    ctx.handle.db
      .update(competitors)
      .set({ startTimeMs: startTime })
      .where(eq(competitors.id, competitorId))
      .run();
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-2c', 7524126, readAt, 1); // punch 09:00:00
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-2c/readout' });
    const row = (
      res.json() as {
        history: Array<{ late_start_ms: number | null; early_start_ms: number | null }>;
      }
    ).history[0]!;
    assert.equal(row.late_start_ms, 192_000);
    assert.equal(row.early_start_ms, null);
  });

  test('ADR-0013 step 2: first and last finish on the row where they differ; none without a reserve', async () => {
    seedCompetition(ctx.handle, 'comp-fl');
    const readAt = localToEpochMs('2026-05-14', 9 * 3600 + 40 * 60);
    const finish = { half_day: 0 as const, seconds_in_half_day: 9 * 3600 + 30 * 60, weekday: null };
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-fl', 7524126, readAt - 60_000, 1);
    ctx.handle.db
      .insert(events)
      .values({
        nodeId: ctx.nodeId,
        localSeq: 2,
        competitionId: 'comp-fl',
        eventType: 'card_read',
        eventTimeMs: readAt,
        recordedAtMs: readAt,
        source: 'readout',
        payload: {
          event_type: 'card_read',
          card_number: 7524126,
          card_type: 'SIAC',
          start: { half_day: 0, seconds_in_half_day: 9 * 3600, weekday: null, code: 1 },
          start_first: { half_day: 0, seconds_in_half_day: 9 * 3600, weekday: null, code: 1 },
          finish: { ...finish, code: 100 },
          finish_first: { ...finish, seconds_in_half_day: finish.seconds_in_half_day - 30 },
          check: null,
          clear: null,
          punch_count: 1,
          punches: [{ code: 31, seconds_in_half_day: 9 * 3600 + 900, half_day: 0, weekday: null }],
          card_holder: null,
        },
      })
      .run();
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-fl/readout' });
    type Row = {
      first_last: { start: unknown; finish: unknown };
      start_source: string | null;
      elapsed_time_ms: number | null;
    };
    const [latest, old] = (res.json() as { history: Row[] }).history;
    const at = (sec: number): number => localToEpochMs('2026-05-14', sec);
    assert.deepEqual(latest!.first_last, {
      start: null,
      finish: {
        first: { ms: at(9 * 3600 + 30 * 60 - 30), code: null },
        last: { ms: at(9 * 3600 + 30 * 60), code: 100 },
      },
    });
    assert.equal(latest!.start_source, 'punch');
    // Shown only: the time still runs to the last finish punch.
    assert.equal(latest!.elapsed_time_ms, 30 * 60 * 1000);
    assert.deepEqual(old!.first_last, { start: null, finish: null });
  });

  test('test 3: 15 card_read events → history.length === 12 (cap)', async () => {
    seedCompetition(ctx.handle, 'comp-3');
    for (let i = 1; i <= 15; i++) {
      insertCardRead(ctx.handle, ctx.nodeId, 'comp-3', 7524126, i * 100, i);
    }
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-3/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ReadoutBody;
    assert.equal(body.history.length, 12);
    // Newest first: the first row is the highest event_time_ms (i=15 → 1500).
    assert.equal(body.history[0]?.event_time_ms, 1500);
    // The last row in the (capped) history is event_time_ms = 400 (i=4),
    // because i=1..3 fell off (15 events - 12 cap = 3 dropped from oldest).
    assert.equal(body.history[11]?.event_time_ms, 400);
    assert.equal(body.history_total, 15);
    // ?all=1: every read, still newest first.
    const all = (
      await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-3/readout?all=1' })
    ).json() as ReadoutBody;
    assert.deepEqual(
      [all.history.length, all.history[0]?.event_time_ms, all.history[14]?.event_time_ms],
      [15, 1500, 100]
    );
    assert.equal(all.history_total, 15);
  });

  test('test 4: unknown card → history[0].unmatched=true; pending_unknown_cards contains the card', async () => {
    seedCompetition(ctx.handle, 'comp-4');
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-4', 9_999_999, 100, 1);
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-4/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ReadoutBody;
    assert.equal(body.history.length, 1);
    assert.equal(body.history[0]?.unmatched, true);
    assert.equal(body.history[0]?.competitor_id, null);
    assert.equal(body.history[0]?.status, 'PEND');
    assert.deepEqual(body.pending_unknown_cards, [9_999_999]);
  });

  test('test 4b: an unknown card suggests the name kept in memory, or from an old event (ADR-0013)', async () => {
    seedCompetition(ctx.handle, 'comp-4b');
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-4b', 9_999_998, 100, 1);
    rememberHolderName(ctx.nodeId, 1, 'Anna Test');
    // An event stored before ADR-0006 still carries the holder record.
    ctx.handle.db
      .insert(events)
      .values({
        nodeId: ctx.nodeId,
        localSeq: 2,
        competitionId: 'comp-4b',
        eventType: 'card_read',
        eventTimeMs: 200,
        recordedAtMs: 200,
        source: 'readout',
        payload: {
          event_type: 'card_read',
          card_number: 9_999_997,
          card_type: 'SI10',
          start: null,
          finish: null,
          check: null,
          clear: null,
          punch_count: 0,
          punches: [],
          card_holder: { first_name: 'Old', last_name: 'Read' },
        },
      })
      .run();
    const res = await ctx.app.inject({ method: 'GET', url: '/api/competitions/comp-4b/readout' });
    const hints = (
      res.json() as { history: Array<{ card_number: number; card_holder_hint: string | null }> }
    ).history.map((h) => [h.card_number, h.card_holder_hint]);
    assert.deepEqual(hints, [
      [9_999_997, 'Old Read'],
      [9_999_998, 'Anna Test'],
    ]);
  });

  test('test 5: active flag mirrors the active competition', async () => {
    seedCompetition(ctx.handle, 'comp-5a');
    seedCompetition(ctx.handle, 'comp-5b');

    // No active competition: both report active=false.
    const r1 = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-5a/readout',
    });
    assert.equal(r1.statusCode, 200);
    assert.equal((r1.json() as ReadoutBody).active, false);

    // Set comp-5a active via the sessions REST surface.
    const setActive = await ctx.app.inject({
      method: 'POST',
      url: '/api/sessions/active-competition',
      payload: { competition_id: 'comp-5a' },
    });
    assert.equal(setActive.statusCode, 200);

    const r2 = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-5a/readout',
    });
    const r3 = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-5b/readout',
    });
    assert.equal((r2.json() as ReadoutBody).active, true);
    assert.equal((r3.json() as ReadoutBody).active, false);
  });

  test('test 6: GET on non-existent competition → 200 with empty arrays (v1 deliberate)', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/does-not-exist/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as ReadoutBody;
    assert.equal(body.competition_id, 'does-not-exist');
    assert.equal(body.active, false);
    assert.deepEqual(body.history, []);
    assert.equal(body.current_read, null);
    assert.deepEqual(body.pending_unknown_cards, []);
  });

  // ===========================================================================
  // hired_card_open field on every history row.
  // Single source of truth for the Hyrbricka finish-readout toast.
  // ===========================================================================

  test('test 7: card with open hired_cards row gains hired_card_open payload', async () => {
    seedCompetition(ctx.handle, 'comp-7');
    // Open rental for card 7524126 (the same card the test competitor holds).
    ctx.handle.db
      .insert(hiredCards)
      .values({
        competitionId: 'comp-7',
        cardNumber: 7524126,
        markedAtMs: 50,
        returnedAtMs: null,
        contactName: 'Renter Person',
        contactPhone: '0701234567',
        contactEmail: 'renter@example.com',
        note: 'borrowed @ check-in',
      })
      .run();
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-7', 7524126, 100, 1);

    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-7/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      history: Array<{
        card_number: number;
        hired_card_open: {
          contact_name: string | null;
          contact_phone: string | null;
          contact_email: string | null;
          note: string | null;
        } | null;
      }>;
    };
    assert.equal(body.history.length, 1);
    const row = body.history[0];
    assert.ok(row);
    assert.equal(row.card_number, 7524126);
    assert.ok(row.hired_card_open);
    assert.equal(row.hired_card_open.contact_name, 'Renter Person');
    assert.equal(row.hired_card_open.contact_phone, '0701234567');
    assert.equal(row.hired_card_open.contact_email, 'renter@example.com');
    assert.equal(row.hired_card_open.note, 'borrowed @ check-in');
  });

  test('test 7b: card with NO open rental has hired_card_open === null (explicit)', async () => {
    seedCompetition(ctx.handle, 'comp-7b');
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-7b', 7524126, 100, 1);

    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-7b/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      history: Array<{
        card_number: number;
        hired_card_open: unknown;
      }>;
    };
    assert.equal(body.history.length, 1);
    const row = body.history[0];
    assert.ok(row);
    // Explicit null (not absent) so the web client can branch on
    // `hired_card_open !== null` without `in` checks.
    assert.equal('hired_card_open' in row, true);
    assert.equal(row.hired_card_open, null);
  });

  test('test 7c: RETURNED rental does NOT populate hired_card_open', async () => {
    seedCompetition(ctx.handle, 'comp-7c');
    // Card has a hired_cards row but it's been returned — toast should not fire.
    ctx.handle.db
      .insert(hiredCards)
      .values({
        competitionId: 'comp-7c',
        cardNumber: 7524126,
        markedAtMs: 50,
        returnedAtMs: 75, // returned BEFORE the read
        contactName: 'Renter Person',
        contactPhone: '0701234567',
        contactEmail: null,
        note: null,
      })
      .run();
    insertCardRead(ctx.handle, ctx.nodeId, 'comp-7c', 7524126, 100, 1);

    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-7c/readout',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      history: Array<{ hired_card_open: unknown }>;
    };
    assert.equal(body.history[0]?.hired_card_open, null);
  });
});
