// Authored for lool. Not ported from upstream.
//
// TDD tests for the lottning (start list draw) route.
//
// Routes tested:
//   POST /api/competitions/:id/lottning/:classId
//   GET  /api/competitions/:id/lottning/:classId

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, asc } from 'drizzle-orm';

import type { ClassKind, CompetitionDistance, CompetitionLevel } from '@lool-ing/shared-types';

import { buildServer } from '../server.ts';
import { openDatabase } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import type { DbHandle } from '../db/index.ts';
import type { FastifyInstance } from 'fastify';
import {
  competitions,
  classes,
  competitors,
  controls,
  courseControls,
  courses,
  events,
} from '../db/schema.ts';
import { localToEpochMs } from '../time/competitionClock.ts';

/** Epoch ms at h:m local on the test competition's date (2026-05-24). */
const at = (h: number, m = 0): number => localToEpochMs('2026-05-24', h * 3600 + m * 60);

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  competitionId: string;
  classId: string;
  otherClassId: string;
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

  // Create a competition
  const competitionId = crypto.randomUUID();
  handle.db
    .insert(competitions)
    .values({
      id: competitionId,
      name: 'Test Cup',
      date: '2026-05-24',
      receiptTemplate: 'classic',
      autoPrint: false,
      createdAtMs: Date.now(),
    })
    .run();

  // Create two classes
  const classId = crypto.randomUUID();
  const otherClassId = crypto.randomUUID();
  handle.db
    .insert(classes)
    .values([
      {
        id: classId,
        competitionId,
        name: 'H21',
        shortName: null,
        firstStartMs: null,
        startIntervalSec: null,
        maxTimeSec: null,
        classKind: 'senior',
        ageClass: 21,
        classKindSource: 'operator',
      },
      {
        id: otherClassId,
        competitionId,
        name: 'D21',
        shortName: null,
        firstStartMs: null,
        startIntervalSec: null,
        maxTimeSec: null,
        classKind: 'senior',
        ageClass: 21,
        classKindSource: 'operator',
      },
    ])
    .run();

  // Insert 5 competitors in H21 from 2 clubs
  const h21Runners: Array<[string, number]> = [
    ['Alpha', 3],
    ['Beta', 2],
  ];
  let idx = 0;
  for (const [club, count] of h21Runners) {
    for (let i = 0; i < count; i++) {
      handle.db
        .insert(competitors)
        .values({
          id: crypto.randomUUID(),
          competitionId,
          name: `Runner ${idx++}`,
          club,
          classId,
          cardNumber: null,
          consentAtMs: null,
          consentStatus: 'explicit',
          scrubbedAtMs: null,
          source: 'walkup',
          startTimeMs: null,
        })
        .run();
    }
  }

  // Insert 3 competitors in D21
  for (let i = 0; i < 3; i++) {
    handle.db
      .insert(competitors)
      .values({
        id: crypto.randomUUID(),
        competitionId,
        name: `D-Runner ${i}`,
        club: 'Gamma',
        classId: otherClassId,
        cardNumber: null,
        consentAtMs: null,
        consentStatus: 'explicit',
        scrubbedAtMs: null,
        source: 'walkup',
        startTimeMs: null,
      })
      .run();
  }

  return { app, handle, competitionId, classId, otherClassId };
}

describe('lottning route', () => {
  let ctx: Ctx;

  beforeEach(async () => {
    ctx = await boot();
  });

  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  test('test 1: POST SOFT → 201 with { drawn: 5 }, all competitors have start_time_ms', async () => {
    const firstStartMs = at(10);
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs, intervalSec: 60 },
    });
    assert.equal(res.statusCode, 201, res.body);
    const body = res.json() as { drawn: number };
    assert.equal(body.drawn, 5);

    const rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .all();
    const nonNull = rows.filter((r) => r.startTimeMs !== null);
    assert.equal(nonNull.length, 5);
  });

  test('test 2: start_time_ms values spaced by intervalSec', async () => {
    // Every runner in the class gets a time, and the times are exactly
    // first, first + interval, … — at two intervals (SOFT TR 7.4.1,
    // 7.4.4: the same interval through the class).
    const firstStartMs = localToEpochMs('2026-05-24', 10 * 3600);
    for (const [mode, intervalSec] of [
      ['SOFT', 60],
      ['SOFT', 120],
    ] as const) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
        payload: { mode, firstStartMs, intervalSec },
      });
      assert.equal(res.statusCode, 201, res.body);
      const times = ctx.handle.db
        .select({ startTimeMs: competitors.startTimeMs })
        .from(competitors)
        .where(eq(competitors.classId, ctx.classId))
        .all()
        .map((r) => r.startTimeMs)
        .sort((a, b) => (a ?? 0) - (b ?? 0));
      assert.deepEqual(
        times,
        [0, 1, 2, 3, 4].map((k) => firstStartMs + k * intervalSec * 1000),
        mode
      );
    }
  });

  test('SOFT TR 7.5.1: an entry without a name is not drawn (no start time)', async () => {
    const unnamed = crypto.randomUUID();
    ctx.handle.db
      .insert(competitors)
      .values({
        id: unnamed,
        competitionId: ctx.competitionId,
        name: '  ',
        club: 'Alpha',
        classId: ctx.classId,
      })
      .run();
    for (const mode of ['SOFT', 'Simultaneous'] as const) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
        payload: { mode, firstStartMs: localToEpochMs('2026-05-24', 36_000), intervalSec: 60 },
      });
      assert.equal(res.statusCode, 201, res.body);
      assert.equal((res.json() as { drawn: number }).drawn, 5, mode);
      const rows = ctx.handle.db
        .select({ id: competitors.id, startTimeMs: competitors.startTimeMs })
        .from(competitors)
        .where(eq(competitors.classId, ctx.classId))
        .all();
      assert.equal(rows.find((r) => r.id === unnamed)!.startTimeMs, null, mode);
      assert.equal(rows.filter((r) => r.startTimeMs !== null).length, 5, mode);
    }
  });

  test('test 3: vacant slots create gaps in the time sequence', async () => {
    const firstStartMs = at(10);
    const intervalSec = 60;
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs, intervalSec, vacantSlots: 2 },
    });
    assert.equal(res.statusCode, 201);
    const body = res.json() as { drawn: number };
    assert.equal(body.drawn, 5);

    // SOFT TR 7.3.2/7.5.2: the 2 vacancies are random places on the grid,
    // so the 5 runners take 5 distinct places among the 7.
    const rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .all();
    const slots = rows.map(
      (r) => ((r.startTimeMs as number) - firstStartMs) / (intervalSec * 1000)
    );
    assert.equal(new Set(slots).size, 5, `slots ${slots.join(',')}`);
    for (const k of slots) assert.ok(Number.isInteger(k) && k >= 0 && k < 7, `slot ${k}`);
  });

  test('test 4: POST mode=SOFT → 201, all competitors have start_time_ms', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: at(9), intervalSec: 120 },
    });
    assert.equal(res.statusCode, 201, res.body);
    const body = res.json() as { drawn: number };
    assert.equal(body.drawn, 5);

    const rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .all();
    const nonNull = rows.filter((r) => r.startTimeMs !== null);
    assert.equal(nonNull.length, 5);
  });

  test('test 5: POST mode=Simultaneous → all competitors have same start_time_ms', async () => {
    const firstStartMs = at(11);
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'Simultaneous', firstStartMs, intervalSec: 0 },
    });
    assert.equal(res.statusCode, 201, res.body);

    const rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .all();
    const times = rows.map((r) => r.startTimeMs);
    // The whole class (5 runners), all at the same time (SOFT TR 7.4.1).
    assert.deepEqual(times, [firstStartMs, firstStartMs, firstStartMs, firstStartMs, firstStartMs]);
  });

  test('test 6: re-lotta clears old times, other class untouched', async () => {
    // First draw on H21
    const firstStartMs = at(10);
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs, intervalSec: 60 },
    });

    // Draw D21
    const d21FirstStart = at(10, 5);
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.otherClassId}`,
      payload: { mode: 'SOFT', firstStartMs: d21FirstStart, intervalSec: 60 },
    });

    // Re-lotta H21 with different time
    const newFirstStartMs = at(11);
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: newFirstStartMs, intervalSec: 90 },
    });
    assert.equal(res.statusCode, 201);

    // H21 times must all be >= newFirstStartMs
    const h21Rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .all();
    const h21Times = h21Rows.map((r) => r.startTimeMs as number);
    assert.ok(
      h21Times.every((t) => t >= newFirstStartMs),
      `Some H21 times before new start: ${h21Times.join(',')}`
    );

    // D21 times should still be set (other class untouched)
    const d21Rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.otherClassId))
      .all();
    const d21NonNull = d21Rows.filter((r) => r.startTimeMs !== null);
    assert.equal(d21NonNull.length, 3, 'D21 times should still be set');
  });

  test('test 7: unknown class → 404', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${crypto.randomUUID()}`,
      payload: { mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 },
    });
    assert.equal(res.statusCode, 404);
  });

  test('test 8: class belongs to different competition → 404', async () => {
    const otherId = crypto.randomUUID();
    ctx.handle.db
      .insert(competitions)
      .values({
        id: otherId,
        name: 'Other Cup',
        date: '2026-05-25',
        receiptTemplate: 'classic',
        autoPrint: false,
        createdAtMs: Date.now(),
      })
      .run();

    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${otherId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 },
    });
    assert.equal(res.statusCode, 404);
  });

  test('test 9: classes.firstStartMs and startIntervalSec updated on class row after draw', async () => {
    const firstStartMs = at(10);
    const intervalSec = 90;
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs, intervalSec },
    });

    const cls = ctx.handle.db
      .select({ firstStartMs: classes.firstStartMs, startIntervalSec: classes.startIntervalSec })
      .from(classes)
      .where(eq(classes.id, ctx.classId))
      .get();
    assert.equal(cls?.firstStartMs, firstStartMs);
    assert.equal(cls?.startIntervalSec, intervalSec);
  });

  test('test 10: intervalSec=0 with mode=SOFT → 400', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: at(10), intervalSec: 0 },
    });
    assert.equal(res.statusCode, 400);
  });

  test('mode=Random was removed → 400', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'Random', firstStartMs: at(9), intervalSec: 120 },
    });
    assert.equal(res.statusCode, 400);
  });

  test('test 10b: intervalSec=0 with mode=SOFT → 400', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: at(10), intervalSec: 0 },
    });
    assert.equal(res.statusCode, 400);
  });

  test('test 11: intervalSec=0 with mode=Simultaneous → 201', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'Simultaneous', firstStartMs: at(10), intervalSec: 0 },
    });
    assert.equal(res.statusCode, 201);
  });

  test('a firstStartMs that is not epoch ms (old ms-since-midnight base) → 400, nothing drawn', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: 10 * 3600 * 1000, intervalSec: 60 },
    });
    assert.equal(res.statusCode, 400, res.body);
    const rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .all();
    assert.ok(rows.every((r) => r.startTimeMs === null));
  });

  test('test 12: epoch firstStartMs is stored as epoch', async () => {
    const firstStartMs = localToEpochMs('2026-05-24', 10 * 3600);
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs, intervalSec: 60 },
    });
    assert.equal(res.statusCode, 201, res.body);

    const rows = ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, ctx.classId))
      .orderBy(asc(competitors.startTimeMs))
      .all();
    assert.equal(rows[0]?.startTimeMs, firstStartMs);
    for (const r of rows) assert.ok((r.startTimeMs ?? 0) > 1e12, `not epoch: ${r.startTimeMs}`);
  });

  test('GET lottning returns sorted start list', async () => {
    const firstStartMs = at(10);
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs, intervalSec: 60 },
    });

    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      class: { id: string; first_start_ms: number; start_interval_sec: number };
      start_list: Array<{ id: string; start_time_ms: number }>;
    };
    assert.equal(body.class.id, ctx.classId);
    assert.equal(body.start_list.length, 5);
    for (let i = 1; i < body.start_list.length; i++) {
      assert.ok(
        body.start_list[i]!.start_time_ms >= body.start_list[i - 1]!.start_time_ms,
        'Start list not sorted'
      );
    }
  });

  test('SOFT TA till TR 7.4.4: GET lottning suggests the distance’s normal interval until the class has one', async () => {
    const get = async () =>
      (
        (
          await ctx.app.inject({
            method: 'GET',
            url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
          })
        ).json() as { class: { suggested_interval_sec: number | null } }
      ).class.suggested_interval_sec;
    const setDistance = (distance: CompetitionDistance | null) =>
      ctx.handle.db
        .update(competitions)
        .set({ distance })
        .where(eq(competitions.id, ctx.competitionId))
        .run();
    const norms: Array<[CompetitionDistance | null, number | null]> = [
      ['sprint', 60],
      ['medel', 120],
      ['natt', 120],
      ['lang', 180],
      ['ultralang', null], // normally a mass start
      [null, null],
    ];
    for (const [distance, sec] of norms) {
      setDistance(distance);
      assert.equal(await get(), sec, String(distance));
    }
    // The class's own interval (TR 7.5.3: one interval through the class) wins.
    setDistance('lang');
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: at(10), intervalSec: 90 },
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(await get(), 90);
    // A mass start stores interval 0: the distance's norm again, not 0.
    const mass = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'Simultaneous', firstStartMs: at(10), intervalSec: 0 },
    });
    assert.equal(mass.statusCode, 201, mass.body);
    assert.equal(await get(), 180);
  });

  test('SOFT TR 7.4.2: GET lottning says whether free start time is banned and counts the named runners without a start', async () => {
    const get = async () =>
      (
        (
          await ctx.app.inject({
            method: 'GET',
            url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
          })
        ).json() as { class: { free_start_banned: boolean | null; without_start_time: number } }
      ).class;
    const setUp = (level: CompetitionLevel | null, classKind: ClassKind) => {
      ctx.handle.db
        .update(competitions)
        .set({ level })
        .where(eq(competitions.id, ctx.competitionId))
        .run();
      ctx.handle.db
        .update(classes)
        .set({ classKind, ageClass: classKind === 'oppen' ? null : 21 })
        .where(eq(classes.id, ctx.classId))
        .run();
    };
    setUp('niva2', 'senior');
    const banned = await get();
    assert.equal(banned.free_start_banned, true);
    assert.equal(banned.without_start_time, 5);
    setUp('niva4', 'senior');
    assert.equal((await get()).free_start_banned, false);
    setUp('niva1', 'oppen');
    assert.equal((await get()).free_start_banned, false);
    // No level: the rule cannot apply yet (prerace's freeStartForbidden).
    setUp(null, 'senior');
    assert.equal((await get()).free_start_banned, false);

    // After a draw only the unnamed entry (TR 7.5.1) is left, and it is not counted.
    setUp('niva2', 'senior');
    ctx.handle.db
      .insert(competitors)
      .values({
        id: crypto.randomUUID(),
        competitionId: ctx.competitionId,
        name: ' ',
        classId: ctx.classId,
        consentStatus: 'explicit',
        source: 'walkup',
      })
      .run();
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload: { mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 },
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal((await get()).without_start_time, 0);
  });

  test('ADR-0012: GET lottning carries start_method and free_start_required', async () => {
    const get = async () =>
      (
        (
          await ctx.app.inject({
            method: 'GET',
            url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
          })
        ).json() as { class: { start_method: string; free_start_required: boolean } }
      ).class;
    assert.deepEqual(
      [(await get()).start_method, (await get()).free_start_required],
      ['auto', false]
    );
    ctx.handle.db
      .update(competitions)
      .set({ level: 'niva2' })
      .where(eq(competitions.id, ctx.competitionId))
      .run();
    ctx.handle.db
      .update(classes)
      .set({ classKind: 'oppen', ageClass: null, startMethod: 'start_time' })
      .where(eq(classes.id, ctx.classId))
      .run();
    assert.deepEqual(
      [(await get()).start_method, (await get()).free_start_required],
      ['start_time', true]
    );
  });

  test('ADR-0012: a free-start class, or an open one at nivå 1-3, is not drawn: 409, nothing written', async () => {
    const attempt = async (setup: () => void) => {
      setup();
      const res = await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 });
      assert.equal(res.statusCode, 409, res.body);
      assert.deepEqual(res.json(), { error: 'free_start_class' });
      const times = ctx.handle.db
        .select({ t: competitors.startTimeMs })
        .from(competitors)
        .where(eq(competitors.classId, ctx.classId))
        .all();
      assert.ok(times.every((r) => r.t === null));
      assert.equal(
        ctx.handle.db.select().from(events).where(eq(events.eventType, 'start_times_set')).all()
          .length,
        0
      );
    };
    await attempt(() =>
      ctx.handle.db
        .update(classes)
        .set({ startMethod: 'free_start' })
        .where(eq(classes.id, ctx.classId))
        .run()
    );
    await attempt(() => {
      ctx.handle.db
        .update(classes)
        .set({
          startMethod: 'start_punch',
          classKind: 'oppen',
          classKindSource: 'operator',
          ageClass: null,
        })
        .where(eq(classes.id, ctx.classId))
        .run();
      ctx.handle.db
        .update(competitions)
        .set({ level: 'niva1' })
        .where(eq(competitions.id, ctx.competitionId))
        .run();
    });
    // At nivå 4 the same open class may be drawn.
    ctx.handle.db
      .update(competitions)
      .set({ level: 'niva4' })
      .where(eq(competitions.id, ctx.competitionId))
      .run();
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 })).statusCode,
      201
    );
  });

  // ---- M1 helpers --------------------------------------------------------
  const post = (payload: Record<string, unknown>) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
      payload,
    });
  const addRunner = (
    name: string,
    club: string | null,
    startTimeMs: number | null = null
  ): string => {
    const id = crypto.randomUUID();
    ctx.handle.db
      .insert(competitors)
      .values({
        id,
        competitionId: ctx.competitionId,
        name,
        club,
        classId: ctx.classId,
        startTimeMs,
      })
      .run();
    return id;
  };
  const timesOf = (): Map<string, number | null> =>
    new Map(
      ctx.handle.db
        .select({ id: competitors.id, startTimeMs: competitors.startTimeMs })
        .from(competitors)
        .where(eq(competitors.classId, ctx.classId))
        .all()
        .map((r) => [r.id, r.startTimeMs])
    );

  test('SOFT TR 7.3.2: SOFT draws vacancies too; First puts them before the class', async () => {
    const firstStartMs = at(10);
    const res = await post({
      mode: 'SOFT',
      firstStartMs,
      intervalSec: 60,
      vacantSlots: 2,
      vacantPosition: 'First',
    });
    assert.equal(res.statusCode, 201, res.body);
    const times = [...timesOf().values()].map(Number).sort((a, b) => a - b);
    assert.deepEqual(
      times,
      [2, 3, 4, 5, 6].map((k) => firstStartMs + k * 60_000)
    );
  });

  test('vacantPosition Last: the class starts at the first start, vacancies after it', async () => {
    const firstStartMs = at(10);
    const res = await post({
      mode: 'SOFT',
      firstStartMs,
      intervalSec: 60,
      vacantSlots: 3,
      vacantPosition: 'Last',
    });
    assert.equal(res.statusCode, 201, res.body);
    const times = [...timesOf().values()].map(Number).sort((a, b) => a - b);
    assert.deepEqual(
      times,
      [0, 1, 2, 3, 4].map((k) => firstStartMs + k * 60_000)
    );
  });

  test('SOFT TR 7.5.8: late entrants after the class (night) — the drawn runners keep their times', async () => {
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    const before = timesOf();
    const x = addRunner('Late X', 'Gamma');
    const y = addRunner('Late Y', 'Delta');
    const res = await post({ mode: 'SOFT', drawType: 'RemainingAfter' });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal((res.json() as { drawn: number }).drawn, 2);
    const after = timesOf();
    for (const [id, t] of before) assert.equal(after.get(id), t, 'a drawn runner moved');
    assert.deepEqual(
      [after.get(x), after.get(y)].map(Number).sort((a, b) => a - b),
      [firstStartMs + 5 * 60_000, firstStartMs + 6 * 60_000]
    );
  });

  test('SOFT TR 4.16.3/4.22.1: a late draw that moves the last start returns the closing time before and after', async () => {
    ctx.handle.db
      .update(competitions)
      .set({ maxTimeSec: 3 * 3600 })
      .where(eq(competitions.id, ctx.competitionId))
      .run();
    const first = await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 });
    assert.equal(first.statusCode, 201, first.body);
    const drawn = first.json() as { previous_closing_time_ms: null; closing_time_ms: number };
    assert.equal(drawn.previous_closing_time_ms, null);
    assert.equal(drawn.closing_time_ms, at(13, 4));
    addRunner('Late X', 'Gamma');
    const late = await post({ mode: 'SOFT', drawType: 'RemainingAfter' });
    assert.equal(late.statusCode, 201, late.body);
    const body = late.json() as { previous_closing_time_ms: number; closing_time_ms: number };
    assert.equal(body.previous_closing_time_ms, at(13, 4));
    assert.equal(body.closing_time_ms, at(13, 5));
  });

  test('SOFT TR 7.5.8: late entrants before the class (day) — block ends one interval before the first start', async () => {
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    const x = addRunner('Late X', 'Gamma');
    const res = await post({ mode: 'SOFT', drawType: 'RemainingBefore' });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(timesOf().get(x), firstStartMs - 60_000);
    const cls = ctx.handle.db.select().from(classes).where(eq(classes.id, ctx.classId)).get()!;
    assert.equal(cls.firstStartMs, firstStartMs - 60_000);
  });

  test('SOFT TR 7.5.8: late entrants take vacant places; not in an elite class (422)', async () => {
    const firstStartMs = at(10);
    assert.equal(
      (
        await post({
          mode: 'SOFT',
          firstStartMs,
          intervalSec: 60,
          vacantSlots: 2,
          vacantPosition: 'First',
        })
      ).statusCode,
      201
    );
    const x = addRunner('Late X', 'Gamma');
    const res = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
    assert.equal(res.statusCode, 201, res.body);
    assert.ok(
      [firstStartMs, firstStartMs + 60_000].includes(timesOf().get(x)!),
      'not a vacant place'
    );

    ctx.handle.db
      .update(classes)
      .set({ classKind: 'elit', ageClass: 21 })
      .where(eq(classes.id, ctx.classId))
      .run();
    addRunner('Late Z', 'Gamma');
    const elite = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
    assert.equal(elite.statusCode, 422, elite.body);
    assert.equal((elite.json() as { error: string }).error, 'vacancies_not_offered_in_elite');
  });

  test('SOFT TR 7.5.1: late entrants beyond the vacant places keep clear of the last starter’s club', async () => {
    // Alpha×3/Beta×2 draws A B A B A: the class ends with Alpha, no vacancy.
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    for (let k = 0; k < 20; k++) {
      const a = addRunner(`Late A${k}`, 'Alpha');
      const g = addRunner(`Late G${k}`, 'Gamma');
      const res = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
      assert.equal(res.statusCode, 201, res.body);
      const times = timesOf();
      // Gamma right after the last Alpha, then Alpha.
      assert.ok(times.get(g)! < times.get(a)!, `round ${k}: Alpha next to Alpha`);
    }
  });

  test('SOFT TR 7.5.1: late entrants into vacant places and after the class → the placement with the fewest neighbours (B _ C A + late A, B → B A C A B)', async () => {
    // Alpha×3/Beta×2 draws A B A B A in places 0–4.
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    const place = (k: number) => firstStartMs + k * 60_000;
    for (let round = 0, last = 4; round < 10; round++, last += 5) {
      // B, a vacant place, C, A; then late A and B.
      addRunner(`B${round}`, 'Beta', place(last + 1));
      addRunner(`C${round}`, 'Gamma', place(last + 3));
      addRunner(`A${round}`, 'Alpha', place(last + 4));
      const a = addRunner(`Late A${round}`, 'Alpha');
      const b = addRunner(`Late B${round}`, 'Beta');
      const res = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
      assert.equal(res.statusCode, 201, res.body);
      const times = timesOf();
      assert.deepEqual(
        [times.get(a), times.get(b)],
        [place(last + 2), place(last + 5)],
        `round ${round}`
      );
    }
  });

  test('SOFT TR 7.5.1: two hand-edited starts in one grid place — the later one is the seam for late entrants after the class', async () => {
    // Alpha×3/Beta×2 draws A B A B A at 10:00–10:04.
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    // Both in the 10:05 place: Alpha at 10:05:30 (stored first), Beta at 10:05:00.
    addRunner('Hand A', 'Alpha', at(10, 5) + 30_000);
    addRunner('Hand B', 'Beta', at(10, 5));
    const a = addRunner('Late A', 'Alpha');
    const b = addRunner('Late B', 'Beta');
    const res = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
    assert.equal(res.statusCode, 201, res.body);
    const times = timesOf();
    // B A | B A: Beta follows the 10:05:30 Alpha, then Alpha.
    assert.deepEqual([times.get(b), times.get(a)], [at(10, 6), at(10, 7)]);
  });

  test('late entrants without a start list → 409 no_start_list, nothing written', async () => {
    const res = await post({ mode: 'SOFT', drawType: 'RemainingAfter' });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal((res.json() as { error: string }).error, 'no_start_list');
    assert.ok([...timesOf().values()].every((t) => t === null));
  });

  test('late entrants after an imported start list (no class interval) use the smallest gap', async () => {
    // A StartList import sets start times but not classes.start_interval_sec.
    const t0 = at(10);
    let k = 0;
    for (const id of timesOf().keys())
      ctx.handle.db
        .update(competitors)
        .set({ startTimeMs: t0 + k++ * 120_000 })
        .where(eq(competitors.id, id))
        .run();
    const x = addRunner('Late X', 'Gamma');
    const res = await post({ mode: 'SOFT', drawType: 'RemainingAfter' });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(timesOf().get(x), t0 + 5 * 120_000);
  });

  test('SOFT TR 7.5.8: an unnamed runner with a start still occupies its place', async () => {
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    ctx.handle.db
      .insert(competitors)
      .values({
        id: crypto.randomUUID(),
        competitionId: ctx.competitionId,
        name: '',
        club: null,
        classId: ctx.classId,
        startTimeMs: firstStartMs + 5 * 60_000,
      })
      .run();
    const x = addRunner('Late X', 'Gamma');
    assert.equal((await post({ mode: 'SOFT', drawType: 'RemainingAfter' })).statusCode, 201);
    assert.equal(timesOf().get(x), firstStartMs + 6 * 60_000);
  });

  test('a second late-entrant draw with nobody new is a no-op', async () => {
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 })).statusCode,
      201
    );
    addRunner('Late X', 'Gamma');
    assert.equal((await post({ mode: 'SOFT', drawType: 'RemainingAfter' })).statusCode, 201);
    const before = timesOf();
    const again = await post({ mode: 'SOFT', drawType: 'RemainingAfter' });
    assert.equal(again.statusCode, 201, again.body);
    assert.equal((again.json() as { drawn: number }).drawn, 0);
    assert.deepEqual(timesOf(), before);
  });

  test('a refusing rule needs a confirmed class kind: a name suggestion → 409 class_kind_unconfirmed', async () => {
    const firstStartMs = at(10);
    assert.equal((await post({ mode: 'SOFT', firstStartMs, intervalSec: 60 })).statusCode, 201);
    addRunner('Late X', 'Gamma');
    ctx.handle.db
      .update(classes)
      .set({ classKindSource: 'name' })
      .where(eq(classes.id, ctx.classId))
      .run();
    const res = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal((res.json() as { error: string }).error, 'class_kind_unconfirmed');
    ctx.handle.db
      .update(classes)
      .set({ classKind: null, classKindSource: null })
      .where(eq(classes.id, ctx.classId))
      .run();
    const none = await post({ mode: 'SOFT', drawType: 'RemainingVacant' });
    assert.equal((none.json() as { error: string }).error, 'class_kind_unknown');
  });

  const setKind = (classKind: ClassKind | null, ageClass: number | null = null) =>
    ctx.handle.db
      .update(classes)
      .set({ classKind, ageClass })
      .where(eq(classes.id, ctx.classId))
      .run();
  const setLevel = (level: CompetitionLevel | null) =>
    ctx.handle.db
      .update(competitions)
      .set({ level })
      .where(eq(competitions.id, ctx.competitionId))
      .run();
  const putSeeding = (groups: string[][]) =>
    ctx.app.inject({
      method: 'PUT',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}/seeding`,
      payload: { groups },
    });

  test('SOFT TR 7.4.5: Seeded — stored seeding groups start last, and a redraw reuses them', async () => {
    setKind('elit', 21);
    setLevel('niva1');
    const seededIds = [...timesOf().keys()].slice(0, 2);
    assert.equal((await putSeeding([seededIds])).statusCode, 200);
    for (const firstStartMs of [at(10), at(11)]) {
      const res = await post({ mode: 'Seeded', firstStartMs, intervalSec: 60 });
      assert.equal(res.statusCode, 201, res.body);
      const lastTwo = [...timesOf().entries()]
        .sort((a, b) => a[1]! - b[1]!)
        .slice(3)
        .map(([id]) => id);
      assert.deepEqual(lastTwo.sort(), [...seededIds].sort());
    }
  });

  test('SOFT TR 7.4.5: GET lottning returns the stored seeding groups of runners not yet drawn', async () => {
    const [a, b] = [...timesOf().keys()];
    assert.equal((await putSeeding([[a!], [b!]])).statusCode, 200);
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      start_list: unknown[];
      seeding: Array<{ id: string; seed_group: number }>;
    };
    assert.equal(body.start_list.length, 0);
    assert.deepEqual(
      [...body.seeding].sort((x, y) => x.seed_group - y.seed_group),
      [
        { id: a, seed_group: 1 },
        { id: b, seed_group: 2 },
      ]
    );
  });

  test('SOFT TR 7.4.5: seeding in elite classes at nivå 1 and in any class at a training, refused otherwise (422)', async () => {
    const body = { mode: 'Seeded', firstStartMs: at(10), intervalSec: 60 };
    assert.equal((await putSeeding([[...timesOf().keys()].slice(0, 2)])).statusCode, 200);
    const cases: Array<[CompetitionLevel, ClassKind, number]> = [
      ['niva1', 'elit', 201],
      ['niva1', 'senior', 422],
      ['niva2', 'elit', 422],
      ['niva3', 'elit', 422],
      ['niva4', 'senior', 201],
      ['traning', 'senior', 201],
    ];
    for (const [level, kind, status] of cases) {
      setLevel(level);
      setKind(kind, 21);
      const res = await post(body);
      assert.equal(res.statusCode, status, `${level} ${kind}: ${res.body}`);
      if (status === 422)
        assert.deepEqual(res.json(), { error: 'seeding_not_allowed', rule: 'SOFT TR 7.4.5' });
    }
    // A refusing rule needs a confirmed kind: a name suggestion is not enough.
    setLevel('niva1');
    ctx.handle.db
      .update(classes)
      .set({ classKind: 'elit', classKindSource: 'name' })
      .where(eq(classes.id, ctx.classId))
      .run();
    const guessed = await post(body);
    assert.equal(guessed.statusCode, 409, guessed.body);
    assert.equal((guessed.json() as { error: string }).error, 'class_kind_unconfirmed');
    setLevel(null);
    const unknown = await post(body);
    assert.equal(unknown.statusCode, 409);
    assert.equal((unknown.json() as { error: string }).error, 'competition_level_unknown');
  });

  test('seed_group is cleared when a competitor moves to another class', async () => {
    const [id] = [...timesOf().keys()];
    assert.equal((await putSeeding([[id!]])).statusCode, 200);
    const other = ctx.handle.db
      .select({ id: classes.id })
      .from(classes)
      .where(eq(classes.name, 'D21'))
      .get()!.id;
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitors/${id}/profile`,
      payload: { class_id: other },
    });
    assert.equal(res.statusCode, 200, res.body);
    const row = ctx.handle.db.select().from(competitors).where(eq(competitors.id, id!)).get()!;
    assert.equal(row.seedGroup, null);
  });

  test('Seeded: bad groups → 400; one group → 409', async () => {
    setKind('elit', 21);
    setLevel('niva1');
    assert.equal((await putSeeding([['nope']])).statusCode, 400);
    const id = [...timesOf().keys()][0]!;
    assert.equal((await putSeeding([[id], [id]])).statusCode, 400);
    assert.equal((await putSeeding([[...timesOf().keys()]])).statusCode, 200);
    const one = await post({ mode: 'Seeded', firstStartMs: at(10), intervalSec: 60 });
    assert.equal(one.statusCode, 409, one.body);
    assert.equal((one.json() as { error: string }).error, 'one_seeding_group');
  });

  /** Earlier-stage results as the ResultList import stores them. */
  const setInput = (byName: Record<string, [number | null, string | null]>) => {
    for (const [name, [inputTimeMs, inputStatus]] of Object.entries(byName))
      ctx.handle.db
        .update(competitors)
        .set({ inputTimeMs, inputStatus })
        .where(eq(competitors.name, name))
        .run();
  };
  const pursuitBody = {
    firstStartMs: at(10),
    intervalSec: 60,
    restartMs: at(11),
    maxBehindSec: 3600,
  };

  test('SOFT TR 7.4.1: GET lottning says how many previous-stage results the class has, and how many are OK', async () => {
    const get = async () =>
      (
        (
          await ctx.app.inject({
            method: 'GET',
            url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
          })
        ).json() as { previous_results: { results: number; ok: number } }
      ).previous_results;
    assert.deepEqual(await get(), { results: 0, ok: 0 });
    setInput({
      'Runner 0': [30 * 60_000, 'OK'],
      'Runner 1': [31 * 60_000, 'MissingPunch'],
      'Runner 3': [32 * 60_000, 'OK'],
    });
    assert.deepEqual(await get(), { results: 3, ok: 2 });
  });

  test('SOFT TR 7.4.1: Pursuit — start = first start + time behind the leader in the imported ResultList', async () => {
    setInput({
      'Runner 0': [30 * 60_000, 'OK'],
      'Runner 3': [32 * 60_000, 'OK'],
      'Runner 1': [31 * 60_000, 'MissingPunch'],
    });
    const res = await post({ ...pursuitBody, mode: 'Pursuit' });
    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual(res.json(), {
      drawn: 5,
      restarted: 3,
      without_result: 2,
      previous_closing_time_ms: null,
      closing_time_ms: null,
    });
    const byName = new Map(
      ctx.handle.db
        .select({ name: competitors.name, t: competitors.startTimeMs })
        .from(competitors)
        .where(eq(competitors.classId, ctx.classId))
        .all()
        .map((r) => [r.name, r.t])
    );
    assert.equal(byName.get('Runner 0'), pursuitBody.firstStartMs);
    assert.equal(byName.get('Runner 3'), pursuitBody.firstStartMs + 2 * 60_000);
    // Not OK or no result → restart block, one interval apart, in name order.
    assert.deepEqual(
      ['Runner 1', 'Runner 2', 'Runner 4'].map((n) => byName.get(n)),
      [pursuitBody.restartMs, pursuitBody.restartMs + 60_000, pursuitBody.restartMs + 120_000]
    );
  });

  test('start-list markers: restart block, hand edit and late entrant come back in GET lottning', async () => {
    setInput({ 'Runner 0': [30 * 60_000, 'OK'], 'Runner 3': [32 * 60_000, 'OK'] });
    assert.equal((await post({ ...pursuitBody, mode: 'Pursuit' })).statusCode, 201);
    const get = async () =>
      new Map(
        (
          (
            await ctx.app.inject({
              method: 'GET',
              url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
            })
          ).json() as { start_list: Array<{ name: string; marker: string | null }> }
        ).start_list.map((r) => [r.name, r.marker])
      );
    let m = await get();
    assert.deepEqual(
      ['Runner 0', 'Runner 3', 'Runner 1', 'Runner 2', 'Runner 4'].map((n) => m.get(n)),
      [null, null, 'restart', 'restart', 'restart']
    );
    const id0 = ctx.handle.db
      .select({ id: competitors.id })
      .from(competitors)
      .where(eq(competitors.name, 'Runner 0'))
      .get()!.id;
    const edit = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${ctx.competitionId}/competitors/${id0}/start-time`,
      payload: { start_time_ms: pursuitBody.firstStartMs + 30_000 },
    });
    assert.equal(edit.statusCode, 200, edit.body);
    addRunner('Late Y', 'Gamma');
    assert.equal(
      (await post({ mode: 'SOFT', drawType: 'RemainingAfter', intervalSec: 60 })).statusCode,
      201
    );
    m = await get();
    assert.equal(m.get('Runner 0'), 'new_time');
    assert.equal(m.get('Late Y'), 'late_entrant');
  });

  test('start-list markers: a pursuit without restarters marks nobody as restart', async () => {
    // Everyone within maxBehind: the restart time is not checked against
    // the pursuit starts, so a runner may start after it without restarting.
    setInput({
      'Runner 0': [30 * 60_000, 'OK'],
      'Runner 1': [31 * 60_000, 'OK'],
      'Runner 2': [32 * 60_000, 'OK'],
      'Runner 3': [33 * 60_000, 'OK'],
      'Runner 4': [34 * 60_000, 'OK'],
    });
    const res = await post({
      ...pursuitBody,
      mode: 'Pursuit',
      restartMs: pursuitBody.firstStartMs + 60_000,
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal((res.json() as { restarted: number }).restarted, 0);
    const list = (
      (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
        })
      ).json() as { start_list: Array<{ marker: string | null }> }
    ).start_list;
    assert.deepEqual(
      list.map((r) => r.marker),
      [null, null, null, null, null]
    );
  });

  test('SOFT TR 7.4.1: no pursuit and no reverse pursuit in Inskolning or D/H10–12 (422)', async () => {
    for (const [kind, age] of [
      ['ungdom', 10],
      ['ungdom', 12],
      ['inskolning', null],
    ] as const) {
      setKind(kind, age);
      for (const mode of ['Pursuit', 'ReversePursuit']) {
        const res = await post({ ...pursuitBody, mode });
        assert.equal(res.statusCode, 422, `${kind} ${age} ${mode}: ${res.body}`);
        assert.deepEqual(res.json(), { error: 'pursuit_not_allowed', rule: 'SOFT TR 7.4.1' });
      }
    }
    assert.ok(
      [...timesOf().values()].every((t) => t === null),
      'nothing written'
    );
    setKind('ungdom', 14);
    assert.equal((await post({ ...pursuitBody, mode: 'ReversePursuit' })).statusCode, 201);
  });

  test('a class without a kind → 409 class_kind_unknown for the rules that need it', async () => {
    setKind(null);
    setLevel('niva1');
    for (const body of [
      { ...pursuitBody, mode: 'Pursuit' },
      { mode: 'Seeded', firstStartMs: at(10), intervalSec: 60 },
      { mode: 'SOFT', drawType: 'RemainingVacant' },
    ]) {
      const res = await post(body);
      assert.equal(res.statusCode, 409, `${JSON.stringify(body)}: ${res.body}`);
      assert.equal((res.json() as { error: string }).error, 'class_kind_unknown');
    }
  });

  test('a pursuit needs a confirmed class kind: a name suggestion → 409 class_kind_unconfirmed', async () => {
    ctx.handle.db
      .update(classes)
      .set({ classKind: 'ungdom', ageClass: 14, classKindSource: 'name' })
      .where(eq(classes.id, ctx.classId))
      .run();
    const res = await post({ ...pursuitBody, mode: 'Pursuit' });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal((res.json() as { error: string }).error, 'class_kind_unconfirmed');
  });

  // ---- SOFT TR 7.5.4: bibs and the start list's class fields --------------
  const postBibs = (payload: Record<string, unknown>, classId = ctx.classId) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${classId}/bibs`,
      payload,
    });
  const bibsOf = (classId = ctx.classId) =>
    ctx.handle.db
      .select({ startTimeMs: competitors.startTimeMs, bib: competitors.bib })
      .from(competitors)
      .where(eq(competitors.classId, classId))
      .orderBy(asc(competitors.startTimeMs))
      .all();

  test('SOFT TR 7.5.4: bibs are numbered from the base in start order and stored on the class', async () => {
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 })).statusCode,
      201
    );
    addRunner('Not drawn', 'Gamma');
    const res = await postBibs({ bib_prefix: 'A', bib_base: 101 });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { numbered: 5 });
    assert.deepEqual(
      bibsOf().map((r) => r.bib),
      [null, 'A101', 'A102', 'A103', 'A104', 'A105'] // the runner without a start sorts first
    );
    const cls = ctx.handle.db
      .select({ p: classes.bibPrefix, b: classes.bibBase })
      .from(classes)
      .where(eq(classes.id, ctx.classId))
      .get();
    assert.deepEqual(cls, { p: 'A', b: 101 });
  });

  test('SOFT TR 7.5.4: renumbering after a redraw follows the new start order', async () => {
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 })).statusCode,
      201
    );
    assert.equal((await postBibs({ bib_prefix: null, bib_base: 1 })).statusCode, 200);
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(11), intervalSec: 60 })).statusCode,
      201
    );
    assert.equal((await postBibs({ bib_prefix: null, bib_base: 1 })).statusCode, 200);
    assert.deepEqual(
      bibsOf().map((r) => r.bib),
      ['1', '2', '3', '4', '5']
    );
  });

  test('SOFT TR 7.5.4: a bib held in another class → 409 bib_taken, nothing written', async () => {
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 })).statusCode,
      201
    );
    const other = ctx.handle.db
      .select({ id: competitors.id })
      .from(competitors)
      .where(eq(competitors.classId, ctx.otherClassId))
      .get()!;
    ctx.handle.db.update(competitors).set({ bib: '103' }).where(eq(competitors.id, other.id)).run();
    const res = await postBibs({ bib_prefix: null, bib_base: 101 });
    assert.equal(res.statusCode, 409, res.body);
    assert.deepEqual(res.json(), { error: 'bib_taken', bib: '103' });
    assert.ok(bibsOf().every((r) => r.bib === null));
  });

  test('SOFT TR 7.5.4: GET lottning returns bib, start place and course length', async () => {
    assert.equal(
      (await post({ mode: 'SOFT', firstStartMs: at(10), intervalSec: 60 })).statusCode,
      201
    );
    assert.equal((await postBibs({ bib_prefix: 'H', bib_base: 1 })).statusCode, 200);
    ctx.handle.db
      .insert(courses)
      .values({ id: 'co1', competitionId: ctx.competitionId, name: 'Bana 1', lengthM: 5400 })
      .run();
    ctx.handle.db
      .update(classes)
      .set({ courseId: 'co1', startName: 'Start 1' })
      .where(eq(classes.id, ctx.classId))
      .run();
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${ctx.competitionId}/lottning/${ctx.classId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      class: Record<string, unknown>;
      start_list: Array<{ bib: string | null }>;
    };
    assert.deepEqual(
      [
        body.class.bib_prefix,
        body.class.bib_base,
        body.class.start_name,
        body.class.course_length_m,
      ],
      ['H', 1, 'Start 1', 5400]
    );
    assert.deepEqual(
      body.start_list.map((r) => r.bib),
      ['H1', 'H2', 'H3', 'H4', 'H5']
    );
  });

  test('bibs: bad body → 400; unknown class → 404', async () => {
    assert.equal((await postBibs({ bib_base: -1, bib_prefix: null })).statusCode, 400);
    assert.equal(
      (await postBibs({ bib_base: 1, bib_prefix: null }, crypto.randomUUID())).statusCode,
      404
    );
  });
});

describe('lottning route: start clashes between classes', () => {
  let ctx: Ctx;

  /** A course with these control codes, for these classes. */
  const course = (id: string, codes: number[], classIds: string[]) => {
    ctx.handle.db.insert(courses).values({ id, competitionId: ctx.competitionId, name: id }).run();
    codes.forEach((code, k) => {
      const controlId = `c${code}`;
      ctx.handle.db
        .insert(controls)
        .values({ id: controlId, competitionId: ctx.competitionId, code })
        .onConflictDoNothing()
        .run();
      ctx.handle.db
        .insert(courseControls)
        .values({ id: `${id}-${k}`, courseId: id, controlId, orderIdx: k })
        .run();
    });
    for (const classId of classIds)
      ctx.handle.db.update(classes).set({ courseId: id }).where(eq(classes.id, classId)).run();
  };
  const draw = (classId: string, payload: Record<string, unknown>) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/lottning/${classId}`,
      payload: { mode: 'SOFT', intervalSec: 120, ...payload },
    });
  const startsOf = (classId: string) =>
    ctx.handle.db
      .select({ t: competitors.startTimeMs })
      .from(competitors)
      .where(eq(competitors.classId, classId))
      .all()
      .map((r) => r.t);
  const drawEvents = () =>
    ctx.handle.db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.eventType, 'start_times_set'))
      .all()
      .map((r) => r.payload as { class_id: string; start_clash_reason?: string });

  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  test('SOFT TA till TR 6.5.1 / TR 7.5.3: a class on the same course starting the same minute → 409 start_clash naming the class and minute, nothing written', async () => {
    // Bana 1 for both; D21 starts 10:00, 10:02, 10:04.
    course('bana1', [31, 32, 33], [ctx.classId, ctx.otherClassId]);
    assert.equal((await draw(ctx.otherClassId, { firstStartMs: at(10) })).statusCode, 201);
    // H21 from 10:04 every minute: 10:04 clashes.
    const res = await draw(ctx.classId, { firstStartMs: at(10, 4), intervalSec: 60 });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.json(), {
      error: 'start_clash',
      rule: 'SOFT TA till TR 6.5.1',
      clashes: [{ class_id: ctx.otherClassId, class_name: 'D21', minutes: ['10:04'] }],
    });
    assert.ok(startsOf(ctx.classId).every((t) => t === null));
    assert.deepEqual(
      drawEvents().map((e) => e.class_id),
      [ctx.otherClassId]
    );
    // Another minute on the same course is fine.
    const later = await draw(ctx.classId, { firstStartMs: at(10, 5) });
    assert.equal(later.statusCode, 201);
    assert.equal((later.json() as { warnings?: unknown[] }).warnings, undefined);
  });

  test('SOFT TA till TR 6.5.1 / TR 7.5.3: the operator may draw a start clash anyway with a reason, which the start_times_set event keeps', async () => {
    course('bana1', [31, 32, 33], [ctx.classId, ctx.otherClassId]);
    assert.equal((await draw(ctx.otherClassId, { firstStartMs: at(10) })).statusCode, 201);
    // No reason (or a blank one) → 400, nothing drawn.
    for (const extra of [{}, { startClashReason: '  ' }]) {
      const bad = await draw(ctx.classId, {
        firstStartMs: at(10),
        allowStartClash: true,
        ...extra,
      });
      assert.equal(bad.statusCode, 400);
    }
    assert.ok(startsOf(ctx.classId).every((t) => t === null));
    const res = await draw(ctx.classId, {
      firstStartMs: at(10),
      allowStartClash: true,
      startClashReason: 'Olika startplatser',
    });
    assert.equal(res.statusCode, 201);
    assert.deepEqual((res.json() as { warnings: unknown[] }).warnings, [
      {
        kind: 'same_course',
        class_id: ctx.otherClassId,
        class_name: 'D21',
        minutes: ['10:00', '10:02', '10:04'],
      },
    ]);
    assert.ok(startsOf(ctx.classId).every((t) => t !== null));
    const last = drawEvents().at(-1)!;
    assert.equal(last.class_id, ctx.classId);
    assert.equal(last.start_clash_reason, 'Olika startplatser');
  });

  test('SOFT TA till TR 6.5.1 / TR 7.5.3: the same first control on another course the same minute is drawn with a warning', async () => {
    course('bana1', [31, 32, 33], [ctx.classId]);
    course('bana2', [31, 40], [ctx.otherClassId]);
    assert.equal((await draw(ctx.otherClassId, { firstStartMs: at(10) })).statusCode, 201);
    const res = await draw(ctx.classId, { firstStartMs: at(10, 4), intervalSec: 60 });
    assert.equal(res.statusCode, 201);
    assert.deepEqual((res.json() as { warnings: unknown[] }).warnings, [
      {
        kind: 'same_first_control',
        class_id: ctx.otherClassId,
        class_name: 'D21',
        minutes: ['10:04'],
      },
    ]);
    assert.ok(startsOf(ctx.classId).every((t) => t !== null));
    assert.equal(drawEvents().at(-1)!.start_clash_reason, undefined);
  });

  test('SOFT TA till TR 6.5.1 / TR 7.5.3: a withdrawn or not-started runner does not clash, as in Kontroll', async () => {
    course('bana1', [31, 32, 33], [ctx.classId, ctx.otherClassId]);
    assert.equal((await draw(ctx.otherClassId, { firstStartMs: at(10) })).statusCode, 201);
    // D21's 10:04 starter withdraws (Återbud); H21 from 10:04 every minute
    // meets nobody who starts.
    const at1004 = ctx.handle.db
      .select({ id: competitors.id })
      .from(competitors)
      .where(eq(competitors.startTimeMs, at(10, 4)))
      .get()!.id;
    const withdrawn = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/competitors/${at1004}/status`,
      payload: { status: 'CANCEL', reason: 'Återbud' },
    });
    assert.equal(withdrawn.statusCode, 201);
    const res = await draw(ctx.classId, { firstStartMs: at(10, 4), intervalSec: 60 });
    assert.equal(res.statusCode, 201);
    const check = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${ctx.competitionId}/pre-race-check`,
    });
    assert.deepEqual((check.json() as { start_clashes: unknown[] }).start_clashes, []);
  });

  test('SOFT TA till TR 6.5.1 / TR 7.5.3: a pursuit is not an interval start — drawn with warnings, not refused', async () => {
    course('bana1', [31, 32, 33], [ctx.classId, ctx.otherClassId]);
    // D21 from 11:00 (11:00, 11:02, 11:04).
    assert.equal((await draw(ctx.otherClassId, { firstStartMs: at(11) })).statusCode, 201);
    // No previous results: all of H21 starts in the restart block from 11:00.
    const res = await draw(ctx.classId, {
      mode: 'Pursuit',
      firstStartMs: at(10),
      intervalSec: 60,
      restartMs: at(11),
      maxBehindSec: 3600,
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual((res.json() as { warnings: unknown[] }).warnings, [
      {
        kind: 'same_course',
        class_id: ctx.otherClassId,
        class_name: 'D21',
        minutes: ['11:00', '11:02', '11:04'],
      },
    ]);
    assert.equal(drawEvents().at(-1)!.start_clash_reason, undefined);
  });

  test('SOFT TA till TR 6.5.1 / TR 7.5.3: late entrants are checked by their own new starts', async () => {
    course('bana1', [31, 32, 33], [ctx.classId, ctx.otherClassId]);
    // H21 10:00–10:08, D21 from 10:10 (10:10, 10:12, 10:14).
    assert.equal((await draw(ctx.classId, { firstStartMs: at(10) })).statusCode, 201);
    assert.equal((await draw(ctx.otherClassId, { firstStartMs: at(10, 10) })).statusCode, 201);
    // A late entrant in H21 after the class lands on 10:10: D21 starts then.
    ctx.handle.db
      .insert(competitors)
      .values({ id: 'late', competitionId: ctx.competitionId, name: 'Sen', classId: ctx.classId })
      .run();
    const res = await draw(ctx.classId, { drawType: 'RemainingAfter' });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(
      (res.json() as { clashes: Array<{ minutes: string[] }> }).clashes.map((c) => c.minutes),
      [['10:10']]
    );
  });
});
