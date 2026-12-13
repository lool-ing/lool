// Authored for lool. Not ported from upstream.
//
// node:test coverage for the courses REST CRUD. Covers:
//
//   - POST course with embedded controls (auto-created in the same tx);
//     GET returns the controls in order_idx ASC.
//   - POST course against a non-existent competition_id returns 404.
//   - GET listing returns courses ordered by name ASC; controls per course
//     ordered by order_idx ASC.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { buildServer } from '../server.ts';
import { openDatabase } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import type { DbHandle } from '../db/index.ts';
import type { FastifyInstance } from 'fastify';
import { insertEvent } from '../si/eventInserter.ts';

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
}

async function boot(): Promise<Ctx> {
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({ logger: false, dbHandle: handle, nodeId });
  return { app, handle };
}

async function newCompetition(app: FastifyInstance, name = 'Comp'): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/competitions',
    payload: { name, date: '2026-05-22' },
  });
  return (res.json() as { id: string }).id;
}

describe('courses REST CRUD', () => {
  let ctx: Ctx;

  beforeEach(async () => {
    ctx = await boot();
  });

  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  test('test 1: POST course with controls; GET returns it with controls in order_idx ASC', async () => {
    const compId = await newCompetition(ctx.app);
    const postRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {
        name: 'Blå',
        controls: [
          { control_code: 31, order_idx: 0 },
          { control_code: 32, order_idx: 1 },
        ],
      },
    });
    assert.equal(postRes.statusCode, 201);
    const created = postRes.json() as {
      id: string;
      name: string;
      controls: { control_code: number; order_idx: number }[];
    };
    assert.equal(created.name, 'Blå');
    assert.equal(created.controls.length, 2);

    const getRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${compId}/courses`,
    });
    assert.equal(getRes.statusCode, 200);
    const list = (
      getRes.json() as {
        courses: { id: string; controls: { control_code: number; order_idx: number }[] }[];
      }
    ).courses;
    assert.equal(list.length, 1);
    const course = list[0];
    assert.ok(course);
    assert.equal(course.controls.length, 2);
    assert.equal(course.controls[0]?.control_code, 31);
    assert.equal(course.controls[0]?.order_idx, 0);
    assert.equal(course.controls[1]?.control_code, 32);
    assert.equal(course.controls[1]?.order_idx, 1);
  });

  test('test 2: POST course with non-existent competition_id returns 404', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions/00000000-0000-0000-0000-000000000000/courses',
      payload: {
        name: 'Phantom',
        controls: [{ control_code: 31, order_idx: 0 }],
      },
    });
    assert.equal(res.statusCode, 404);
  });

  test('test 3: GET courses returns courses sorted by name ASC; controls per course sorted by order_idx', async () => {
    const compId = await newCompetition(ctx.app);
    // Insert in non-alpha order; expect GET to sort ASC.
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {
        name: 'Röd',
        controls: [
          { control_code: 50, order_idx: 1 },
          { control_code: 40, order_idx: 0 },
        ],
      },
    });
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {
        name: 'Blå',
        controls: [{ control_code: 31, order_idx: 0 }],
      },
    });

    const getRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${compId}/courses`,
    });
    const list = (
      getRes.json() as {
        courses: { name: string; controls: { control_code: number; order_idx: number }[] }[];
      }
    ).courses;
    assert.equal(list.length, 2);
    // Blå < Röd in JS string compare.
    assert.equal(list[0]?.name, 'Blå');
    assert.equal(list[1]?.name, 'Röd');
    // Röd's controls sorted by order_idx: 40 (order 0) before 50 (order 1).
    const röd = list[1];
    assert.ok(röd);
    assert.equal(röd.controls[0]?.control_code, 40);
    assert.equal(röd.controls[1]?.control_code, 50);
  });

  test('test 4: POST course with empty body returns 400', async () => {
    const compId = await newCompetition(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {},
    });
    assert.equal(res.statusCode, 400);
  });

  test('test 6: POST course with class_id from a DIFFERENT competition → 422', async () => {
    const compA = await newCompetition(ctx.app, 'A');
    const compB = await newCompetition(ctx.app, 'B');
    // Create a class under competition B.
    const classBRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compB}/classes`,
      payload: { name: 'H21' },
    });
    assert.equal(classBRes.statusCode, 201);
    const classB = (classBRes.json() as { id: string }).id;

    // Attempt to create a course under competition A referencing B's class.
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compA}/courses`,
      payload: {
        name: 'Cross',
        class_id: classB,
        controls: [{ control_code: 31, order_idx: 0 }],
      },
    });
    assert.equal(res.statusCode, 422);
    const body = res.json() as { errors: { path: string; code: string; message: string }[] };
    assert.ok(Array.isArray(body.errors));
    assert.equal(body.errors[0]?.path, 'class_id');
    assert.equal(body.errors[0]?.code, 'cross_competition');

    // GET competition A's courses should be empty — the cross-comp insert
    // must not have happened.
    const listRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${compA}/courses`,
    });
    const list = (listRes.json() as { courses: unknown[] }).courses;
    assert.equal(list.length, 0);
  });

  test('test 7: POST course with class_id points the class at the course', async () => {
    const compId = await newCompetition(ctx.app);
    const classRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/classes`,
      payload: { name: 'H21' },
    });
    const classId = (classRes.json() as { id: string }).id;
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {
        name: 'Bana 1',
        class_id: classId,
        controls: [{ control_code: 31, order_idx: 0 }],
      },
    });
    assert.equal(res.statusCode, 201, res.body);
    const courseId = (res.json() as { id: string }).id;
    const row = ctx.handle.sqlite
      .prepare<[string], { course_id: string | null }>('SELECT course_id FROM classes WHERE id = ?')
      .get(classId);
    assert.equal(row?.course_id, courseId);
  });

  test('test 5: classes nested route — POST then GET roundtrip', async () => {
    const compId = await newCompetition(ctx.app);
    const postRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/classes`,
      payload: { name: 'H21', short_name: 'H21E' },
    });
    assert.equal(postRes.statusCode, 201);
    const created = postRes.json() as { id: string; name: string; short_name: string | null };
    assert.equal(created.name, 'H21');
    assert.equal(created.short_name, 'H21E');

    const listRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${compId}/classes`,
    });
    const list = (listRes.json() as { classes: { id: string }[] }).classes;
    assert.equal(list.length, 1);
    assert.equal(list[0]?.id, created.id);
  });
});

// course-wide voided control, operator route + projection.
describe('voided-controls routes', () => {
  let ctx: Ctx;

  beforeEach(async () => {
    ctx = await boot();
  });

  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  async function seedRunnerMissing32(): Promise<{ compId: string; runnerId: string }> {
    const compId = await newCompetition(ctx.app);
    const classRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/classes`,
      payload: { name: 'H21' },
    });
    const classId = (classRes.json() as { id: string }).id;
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {
        name: 'Blå',
        class_id: classId,
        controls: [31, 32, 33].map((control_code, order_idx) => ({ control_code, order_idx })),
      },
    });
    const runnerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      payload: {
        competition_id: compId,
        name: 'Anna',
        club: null,
        class_id: classId,
        card_number: 101,
        consent: true,
      },
    });
    assert.equal(runnerRes.statusCode, 201);
    const runnerId = (runnerRes.json() as { id: string }).id;
    const nodeId = ensureNodeId(ctx.handle);
    const t0 = Date.now() - 60_000;
    insertEvent(
      ctx.handle,
      nodeId,
      'race_started',
      t0,
      {
        event_type: 'race_started',
        started_at_ms: t0,
      },
      compId,
      { source: 'screen', actor: null }
    );
    const clock = (sec: number) => ({
      seconds_in_half_day: sec,
      half_day: 0 as const,
      weekday: null,
    });
    insertEvent(
      ctx.handle,
      nodeId,
      'card_read',
      t0 + 1000,
      {
        event_type: 'card_read',
        card_number: 101,
        card_type: 'SI10',
        start: clock(36000),
        finish: clock(36600),
        check: null,
        clear: null,
        punch_count: 2,
        punches: [31, 33].map((code) => ({ code, ...clock(36100) })),
        card_holder: null,
      },
      compId,
      { source: 'readout', actor: null }
    );
    return { compId, runnerId };
  }

  const status = (compId: string, runnerId: string): string | undefined =>
    ctx.app.projectionStore.recomputeNow(compId)?.competitors.get(runnerId)?.status;

  test('POST voids course-wide (MP → OK, listed); DELETE unvoids (→ MP)', async () => {
    const { compId, runnerId } = await seedRunnerMissing32();
    assert.equal(status(compId, runnerId), 'MP');

    const post = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/voided-controls/32`,
    });
    assert.equal(post.statusCode, 201);
    assert.equal(status(compId, runnerId), 'OK');
    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${compId}/voided-controls`,
    });
    assert.deepEqual(list.json(), { control_codes: [32] });

    const del = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/competitions/${compId}/voided-controls/32`,
    });
    assert.equal(del.statusCode, 201);
    assert.equal(status(compId, runnerId), 'MP');
    const after = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${compId}/voided-controls`,
    });
    assert.deepEqual(after.json(), { control_codes: [] });
  });

  test('a new course for a class re-scores the projection the server holds', async () => {
    const debounced = () => new Promise((r) => setTimeout(r, 80)); // past the 50 ms debounce
    const { compId, runnerId } = await seedRunnerMissing32();
    await debounced(); // the recompute the new runner asked for is done
    assert.equal(status(compId, runnerId), 'MP'); // the server now holds a projection
    const classId = ctx.handle.sqlite
      .prepare<[string], { class_id: string }>('SELECT class_id FROM competitors WHERE id = ?')
      .get(runnerId)!.class_id;
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${compId}/courses`,
      payload: {
        name: 'Röd',
        class_id: classId,
        controls: [31, 33].map((control_code, order_idx) => ({ control_code, order_idx })),
      },
    });
    assert.equal(res.statusCode, 201, res.body);
    await debounced();
    assert.equal(ctx.app.projectionStore.get(compId)?.competitors.get(runnerId)?.status, 'OK');
  });

  test('bad code → 400; unknown competition → 404', async () => {
    const compId = await newCompetition(ctx.app);
    for (const bad of ['abc', '0', '-3', '3.5']) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${compId}/voided-controls/${bad}`,
      });
      assert.equal(res.statusCode, 400, `code ${bad}`);
    }
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions/nope/voided-controls/32',
    });
    assert.equal(res.statusCode, 404);
    const get = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/nope/voided-controls',
    });
    assert.equal(get.statusCode, 404);
  });
});
