// Authored for lool. Not ported from upstream.
//
// node:test coverage for the competitions REST CRUD. Exercises the full Zod
// + Drizzle + Fastify boundary the SvelteKit wizard consumes:
//
//   - POST 201 + persistence
//   - POST 400 on Zod failure (missing required fields)
//   - GET :id with embedded classes + courses (initially both empty)
//   - GET :id 404 on unknown id
//   - PATCH :id flips auto_print and the next GET reflects it
//   - POST with malformed ISO date — regex catches structural failures
//     ('2026-13-99' is structurally valid but semantically invalid; the
//     regex pattern accepts it by design, documented in dtos.ts)
//   - PATCH with empty body returns 200 (idempotent no-op)
//
// All requests use app.inject() — no real listener, no ports
// consumed. dbHandle is in-memory per test.

import { describe, test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';

import { buildServer } from '../server.ts';
import { openDatabase } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import type { DbHandle } from '../db/index.ts';
import { classes, competitions, competitors, events } from '../db/schema.ts';
import { loadCompetitionInputs } from '../projection/loader.ts';
import { reduce } from '../projection/reduce.ts';
import { clockToEpochMs, competitionClockOffsetMin } from '../time/competitionClock.ts';
import type { FastifyInstance } from 'fastify';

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

describe('competitions REST CRUD', () => {
  let ctx: Ctx;

  beforeEach(async () => {
    ctx = await boot();
  });

  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  test('test 1: POST /api/competitions with valid body returns 201; row persisted', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Club Tuesday', date: '2026-05-19' },
    });
    assert.equal(res.statusCode, 201);
    const body = res.json() as {
      id: string;
      name: string;
      date: string;
      receipt_template: string;
      auto_print: boolean;
      created_at_ms: number;
    };
    assert.equal(body.name, 'Club Tuesday');
    assert.equal(body.date, '2026-05-19');
    assert.equal(body.receipt_template, 'classic');
    assert.equal(body.auto_print, false);
    assert.ok(/^[0-9a-fA-F-]{36}$/.test(body.id));
    assert.ok(body.created_at_ms > 0);

    // Verify it was persisted: GET /api/competitions includes it.
    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/competitions' });
    assert.equal(listRes.statusCode, 200);
    const list = listRes.json() as { competitions: { id: string }[] };
    assert.ok(list.competitions.some((c) => c.id === body.id));
  });

  test('test 2: POST without required fields returns 400 with errors array', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'no-date' },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { errors: { path: string; code: string; message: string }[] };
    assert.ok(Array.isArray(body.errors));
    assert.ok(body.errors.length > 0);
    assert.ok(body.errors.some((e) => e.path === 'date'));
  });

  test('test 3: GET /api/competitions/:id returns 200 with empty classes + courses arrays', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Wednesday', date: '2026-06-10' },
    });
    const { id } = createRes.json() as { id: string };

    const getRes = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` });
    assert.equal(getRes.statusCode, 200);
    const body = getRes.json() as {
      competition: { id: string; name: string };
      classes: unknown[];
      courses: unknown[];
    };
    assert.equal(body.competition.id, id);
    assert.equal(body.competition.name, 'Wednesday');
    assert.deepEqual(body.classes, []);
    assert.deepEqual(body.courses, []);
  });

  test('test 4: GET /api/competitions/:id with unknown id returns 404', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/00000000-0000-0000-0000-000000000000',
    });
    assert.equal(res.statusCode, 404);
  });

  test('test 5: PATCH /api/competitions/:id sets auto_print: true; subsequent GET reflects it', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Patchable', date: '2026-05-21' },
    });
    const { id } = createRes.json() as { id: string; auto_print: boolean };

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}`,
      payload: { auto_print: true },
    });
    assert.equal(patchRes.statusCode, 200);
    const patched = patchRes.json() as { auto_print: boolean };
    assert.equal(patched.auto_print, true);

    const getRes = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` });
    const detail = getRes.json() as { competition: { auto_print: boolean } };
    assert.equal(detail.competition.auto_print, true);
  });

  test('SOFT TR 3.3.1: competition level — unset on create, set and cleared by PATCH, niva4 is its own level, unknown value → 400', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Nivå', date: '2026-05-21' },
    });
    const { id, level } = created.json() as { id: string; level: string | null };
    assert.equal(level, null);
    const patch = (payload: Record<string, unknown>) =>
      ctx.app.inject({ method: 'PATCH', url: `/api/competitions/${id}`, payload });
    for (const value of ['niva1', 'niva2', 'niva3', 'niva4', 'traning', null]) {
      const res = await patch({ level: value });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal((res.json() as { level: string | null }).level, value);
    }
    assert.equal((await patch({ level: 'niva5' })).statusCode, 400);
  });

  test('SOFT TA till TR 7.4.4: competition distance — unset on create, set and cleared by PATCH, unknown value → 400', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Distans', date: '2026-05-21' },
    });
    const { id, distance } = created.json() as { id: string; distance: string | null };
    assert.equal(distance, null);
    const patch = (payload: Record<string, unknown>) =>
      ctx.app.inject({ method: 'PATCH', url: `/api/competitions/${id}`, payload });
    for (const value of ['sprint', 'medel', 'lang', 'ultralang', 'natt', null]) {
      const res = await patch({ distance: value });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal((res.json() as { distance: string | null }).distance, value);
    }
    assert.equal((await patch({ distance: 'stafett' })).statusCode, 400);
  });

  test('SOFT TR 4.16.3/4.22.1: GET returns the closing time — the latest start plus its max time (the competition’s, else the class’s) over every runner, null while a starter has none', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Stängning', date: '2026-05-24' },
    });
    const { id } = created.json() as { id: string };
    const at = (h: number, m = 0) =>
      clockToEpochMs(
        '2026-05-24',
        h * 3600 + m * 60,
        competitionClockOffsetMin('2026-05-24', null)
      );
    const cls = async (name: string) =>
      (
        (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/competitions/${id}/classes`,
            payload: { name },
          })
        ).json() as { id: string }
      ).id;
    const h21 = await cls('H21');
    const d21 = await cls('D21');
    const runner = (classId: string, startTimeMs: number | null) =>
      ctx.handle.db
        .insert(competitors)
        .values({
          id: crypto.randomUUID(),
          competitionId: id,
          name: 'Löpare',
          classId,
          consentStatus: 'explicit',
          source: 'walkup',
          startTimeMs,
        })
        .run();
    runner(h21, at(10));
    runner(h21, at(11, 30)); // last start
    runner(d21, at(9));
    runner(d21, null); // free start: not counted
    const closing = async () =>
      (
        (await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` })).json() as {
          closing: { closing_time_ms: number | null; last_start_ms: number | null };
        }
      ).closing;

    // No max time yet: the last start is known, the closing time is not.
    assert.deepEqual(await closing(), { closing_time_ms: null, last_start_ms: at(11, 30) });

    // Written directly: the PATCH routes lock once the first start has passed.
    const classMax = (classId: string, sec: number) =>
      ctx.handle.db.update(classes).set({ maxTimeSec: sec }).where(eq(classes.id, classId)).run();
    // Without a competition max time the class values apply; H21 has none yet.
    classMax(d21, 5 * 3600);
    assert.deepEqual(await closing(), { closing_time_ms: null, last_start_ms: at(11, 30) });
    classMax(h21, 3600);
    // 09:00 + 5 h = 14:00 is later than 11:30 + 1 h.
    assert.deepEqual(await closing(), { closing_time_ms: at(14), last_start_ms: at(11, 30) });

    // TR 4.21.1: the competition's max time applies to every class, as in
    // the reducer (projection/reduce.ts): 11:30 + 2 h.
    ctx.handle.db
      .update(competitions)
      .set({ maxTimeSec: 2 * 3600 })
      .where(eq(competitions.id, id))
      .run();
    assert.deepEqual(await closing(), { closing_time_ms: at(13, 30), last_start_ms: at(11, 30) });
  });

  test('test 6 (date format): POST with malformed date returns 400', async () => {
    // The regex ^\d{4}-\d{2}-\d{2}$ catches structural failures (wrong
    // number of digits, missing separators). It does NOT validate semantic
    // month/day — '2026-13-99' passes the regex by design (documented in
    // dtos.ts; SQLite doesn't validate either).
    const malformed = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'bad', date: '2026/05/22' },
    });
    assert.equal(malformed.statusCode, 400);
    const body = malformed.json() as { errors: { path: string }[] };
    assert.ok(body.errors.some((e) => e.path === 'date'));
  });

  test('test 7: PATCH with empty body returns 200 (idempotent no-op)', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'noop', date: '2026-05-22' },
    });
    const { id, name, auto_print } = createRes.json() as {
      id: string;
      name: string;
      auto_print: boolean;
    };

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}`,
      payload: {},
    });
    assert.equal(patchRes.statusCode, 200);
    const after = patchRes.json() as { id: string; name: string; auto_print: boolean };
    assert.equal(after.id, id);
    assert.equal(after.name, name);
    assert.equal(after.auto_print, auto_print);
  });

  test('test 8: list ordered by created_at_ms DESC', async () => {
    const a = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'A', date: '2026-05-22' },
    });
    // Small gap so timestamps differ — Date.now resolution is ms.
    await new Promise((r) => setTimeout(r, 5));
    const b = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'B', date: '2026-05-23' },
    });
    const idA = (a.json() as { id: string }).id;
    const idB = (b.json() as { id: string }).id;

    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/competitions' });
    const list = (listRes.json() as { competitions: { id: string; created_at_ms: number }[] })
      .competitions;
    const idxA = list.findIndex((c) => c.id === idA);
    const idxB = list.findIndex((c) => c.id === idB);
    assert.ok(idxA >= 0 && idxB >= 0);
    assert.ok(idxB < idxA, 'B (newer) should sort before A (older) in DESC order');
  });

  test('test 9: PATCH with unknown id returns 404', async () => {
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/competitions/00000000-0000-0000-0000-000000000000',
      payload: { auto_print: true },
    });
    assert.equal(res.statusCode, 404);
  });

  test('test 10: PATCH with malformed receipt_template returns 400', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'X', date: '2026-05-22' },
    });
    const { id } = createRes.json() as { id: string };
    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}`,
      payload: { receipt_template: 'rainbow' },
    });
    assert.equal(patchRes.statusCode, 400);
  });

  // race-phase gate.

  test('new competitions default to race_started_at_ms=null', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Pre-race comp', date: '2026-05-25' },
    });
    assert.equal(createRes.statusCode, 201);
    const body = createRes.json() as { race_started_at_ms: number | null };
    assert.equal(body.race_started_at_ms, null);
  });

  test('POST /start-race sets race_started_at_ms and returns 201', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Start-race test', date: '2026-05-26' },
    });
    const { id } = createRes.json() as { id: string };
    const before = Date.now();
    const startRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/start-race`,
      payload: {},
    });
    const after = Date.now();
    assert.equal(startRes.statusCode, 201);
    const body = startRes.json() as { race_started_at_ms: number | null };
    assert.ok(body.race_started_at_ms !== null);
    assert.ok(body.race_started_at_ms! >= before);
    assert.ok(body.race_started_at_ms! <= after);
  });

  test('POST /start-race on already-started competition is idempotent (returns existing ts)', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Idempotent start', date: '2026-05-26' },
    });
    const { id } = createRes.json() as { id: string };
    const first = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/start-race`,
      payload: {},
    });
    const firstStamp = (first.json() as { race_started_at_ms: number }).race_started_at_ms;
    // Second call must NOT overwrite the timestamp — return 200 with the
    // existing stamp, no new event written.
    const second = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/start-race`,
      payload: {},
    });
    assert.equal(second.statusCode, 200);
    const secondStamp = (second.json() as { race_started_at_ms: number }).race_started_at_ms;
    assert.equal(secondStamp, firstStamp);
  });

  test('POST /start-race on unknown id returns 404', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions/00000000-0000-0000-0000-000000000000/start-race',
      payload: {},
    });
    assert.equal(res.statusCode, 404);
  });

  test('POST /reset-race clears race_started_at_ms and returns 201', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Reset comp', date: '2026-05-27' },
    });
    const { id } = createRes.json() as { id: string };
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/start-race`,
      payload: {},
    });
    const resetRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/reset-race`,
      payload: {},
    });
    assert.equal(resetRes.statusCode, 201);
    const body = resetRes.json() as { race_started_at_ms: number | null };
    assert.equal(body.race_started_at_ms, null);
  });

  test('POST /reset-race on already-pre-race competition is idempotent (200, no new event)', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Reset idem', date: '2026-05-28' },
    });
    const { id } = createRes.json() as { id: string };
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/reset-race`,
      payload: {},
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { race_started_at_ms: number | null };
    assert.equal(body.race_started_at_ms, null);
  });

  test('POST /reset-race on unknown id returns 404', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions/00000000-0000-0000-0000-000000000000/reset-race',
      payload: {},
    });
    assert.equal(res.statusCode, 404);
  });

  // 2026-10-12: "Återställ" then "Starta tävling" during a real race made
  // 623 of 631 read-outs stop counting, with no way back.
  describe('reset-race during a real race', () => {
    let id: string;
    let t1: number;
    const post = (action: string, payload: object = {}) =>
      ctx.app.inject({ method: 'POST', url: `/api/competitions/${id}/${action}`, payload });
    // /results serves the cache until the debounced recompute; recompute here.
    const status = async (competitorId = 'cmp-1'): Promise<string> =>
      ctx.app.projectionStore.recomputeNow(id)!.competitors.get(competitorId)!.status;
    const column = () =>
      ctx.handle.db.select().from(competitions).where(eq(competitions.id, id)).get()!
        .raceStartedAtMs;
    // "Återställ ändå": the confirmation names the start it was given for.
    const forceReset = () => post('reset-race', { force: true, started_at_ms: column() });
    const eventCount = (eventType: string) =>
      ctx.handle.db.select().from(events).where(eq(events.eventType, eventType)).all().length;
    const undoInfo = async () =>
      (
        await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}/reset-race/undo` })
      ).json() as {
        undo: { node_id: string; local_seq: number; started_at_ms: number; reads: number } | null;
      };
    // What the screen shows before the undo: the start it restores and what counts again.
    const preview = async () => {
      const u = (await undoInfo()).undo;
      return u && { started_at_ms: u.started_at_ms, reads: u.reads };
    };
    const refOf = (u: { node_id: string; local_seq: number }) => ({
      node_id: u.node_id,
      local_seq: u.local_seq,
    });
    // Confirm the undo the preview offers.
    const undoShown = async () => post('reset-race/undo', refOf((await undoInfo()).undo!));
    const tick = () => new Promise((r) => setTimeout(r, 5));
    // A card read now (cmp-1's card), in a millisecond of its own.
    const readNow = async (localSeq: number) => {
      await tick();
      const now = Date.now();
      ctx.handle.db
        .insert(events)
        .values({
          nodeId: 'test-node',
          competitionId: id,
          localSeq,
          eventType: 'card_read',
          eventTimeMs: now,
          recordedAtMs: now,
          source: 'readout',
          payload: {
            event_type: 'card_read',
            card_number: 100,
            card_type: 'SI10',
            start: { half_day: 0, seconds_in_half_day: 9 * 3600, weekday: null },
            finish: { half_day: 0, seconds_in_half_day: 9 * 3600 + 700, weekday: null },
            check: null,
            clear: null,
            punch_count: 0,
            punches: [],
            card_holder: null,
          },
        })
        .run();
      await tick();
    };

    // The race started a minute ago and one runner has read out since.
    beforeEach(async () => {
      id = (
        (
          await ctx.app.inject({
            method: 'POST',
            url: '/api/competitions',
            payload: { name: 'Reset', date: '2026-10-04' },
          })
        ).json() as { id: string }
      ).id;
      const classId = ((await post('classes', { name: 'H21' })).json() as { id: string }).id;
      t1 = Date.now() - 60_000;
      const base = { nodeId: 'test-node', competitionId: id };
      ctx.handle.db
        .insert(events)
        .values([
          {
            ...base,
            localSeq: 1,
            eventType: 'race_started',
            eventTimeMs: t1,
            recordedAtMs: t1,
            source: 'screen',
            payload: { event_type: 'race_started', started_at_ms: t1 },
          },
          {
            ...base,
            localSeq: 2,
            eventType: 'card_read',
            eventTimeMs: t1 + 30_000,
            recordedAtMs: t1 + 30_000,
            source: 'readout',
            payload: {
              event_type: 'card_read',
              card_number: 100,
              card_type: 'SI10',
              start: { half_day: 0, seconds_in_half_day: 9 * 3600, weekday: null },
              finish: { half_day: 0, seconds_in_half_day: 9 * 3600 + 700, weekday: null },
              check: null,
              clear: null,
              punch_count: 0,
              punches: [],
              card_holder: null,
            },
          },
        ])
        .run();
      ctx.handle.db
        .update(competitions)
        .set({ raceStartedAtMs: t1 })
        .where(eq(competitions.id, id))
        .run();
      ctx.handle.db
        .insert(competitors)
        .values({ id: 'cmp-1', competitionId: id, name: 'Anna', classId, cardNumber: 100 })
        .run();
    });

    test('the loss: forced reset, start again → the read-out no longer counts', async () => {
      assert.equal(await status(), 'OK');
      assert.equal((await forceReset()).statusCode, 201);
      assert.equal((await post('start-race')).statusCode, 201);
      assert.equal(await status(), 'PEND');
    });

    test('reset-race is refused when read-outs exist since the start, and says how many', async () => {
      const res = await post('reset-race');
      assert.equal(res.statusCode, 409);
      assert.deepEqual(res.json(), { error: 'reads_since_start', reads: 1, started_at_ms: t1 });
      assert.equal(column(), t1);
      assert.equal(eventCount('race_reset'), 0);
      assert.equal(await status(), 'OK');
    });

    // a confirmation names what was confirmed.
    test('a forced reset names the start it was warned about: a stale one is refused', async () => {
      // "force" alone is not a confirmation of anything.
      const bare = await post('reset-race', { force: true });
      assert.equal(bare.statusCode, 409);
      assert.deepEqual(bare.json(), { error: 'reads_since_start', reads: 1, started_at_ms: t1 });
      assert.equal(column(), t1);
      // The warning was for the start at t1. Meanwhile the race is reset and
      // started again (another operator, or an old request sent again).
      assert.equal((await forceReset()).statusCode, 201);
      await post('start-race');
      const t3 = column()!;
      const plain = await post('reset-race', { started_at_ms: t1 });
      assert.equal(plain.statusCode, 409);
      assert.deepEqual(plain.json(), { error: 'start_changed' });
      await readNow(10);
      const stale = await post('reset-race', { force: true, started_at_ms: t1 });
      assert.equal(stale.statusCode, 409);
      assert.deepEqual(stale.json(), { error: 'start_changed' });
      assert.equal(column(), t3);
      assert.equal(eventCount('race_reset'), 1);
    });

    test('a start by mistake (no read-outs since) resets without force', async () => {
      assert.equal((await forceReset()).statusCode, 201);
      assert.equal((await post('start-race')).statusCode, 201);
      assert.equal((await post('reset-race')).statusCode, 201);
      assert.equal(column(), null);
    });

    test('undo after the reset restores the start and the read-out counts again', async () => {
      assert.equal(await preview(), null);
      await forceReset();
      assert.deepEqual(await preview(), { started_at_ms: t1, reads: 1 });
      const ref = refOf((await undoInfo()).undo!);
      const res = await post('reset-race/undo', ref);
      assert.equal(res.statusCode, 201);
      assert.equal((res.json() as { race_started_at_ms: number }).race_started_at_ms, t1);
      assert.equal(column(), t1);
      assert.equal(await status(), 'OK');
      assert.equal(await preview(), null);
      // The same request again (lost answer, double click) writes no event.
      const again = await post('reset-race/undo', ref);
      assert.equal(again.statusCode, 200);
      assert.equal((again.json() as { race_started_at_ms: number }).race_started_at_ms, t1);
      assert.equal(eventCount('race_reset_undone'), 1);
    });

    // the undo took no target, so a repeat walked back
    // one more reset.
    test('an undo names its reset: a repeated request does not go back to an older start', async () => {
      await forceReset();
      await post('start-race');
      const tB = column()!;
      await readNow(10);
      assert.equal((await forceReset()).statusCode, 201);
      const shown = (await undoInfo()).undo!;
      assert.equal(shown.started_at_ms, tB);
      assert.equal((await post('reset-race/undo', refOf(shown))).statusCode, 201);
      assert.equal(column(), tB);
      assert.equal((await post('reset-race/undo', refOf(shown))).statusCode, 200);
      assert.equal(column(), tB);
      assert.equal(eventCount('race_reset_undone'), 1);
      // Going back to the first start is a step of its own, with its own preview.
      const older = (await undoInfo()).undo!;
      assert.equal(older.started_at_ms, t1);
      assert.notDeepEqual(refOf(older), refOf(shown));
      assert.equal((await post('reset-race/undo', refOf(older))).statusCode, 201);
      assert.equal(column(), t1);
    });

    test('a confirmation for an undo that is no longer the one offered is refused', async () => {
      await forceReset();
      const stale = refOf((await undoInfo()).undo!);
      await post('start-race');
      await readNow(10);
      await forceReset();
      const res = await post('reset-race/undo', stale);
      assert.equal(res.statusCode, 409);
      assert.deepEqual(res.json(), { error: 'undo_changed' });
      assert.equal(column(), null);
      assert.equal(eventCount('race_reset_undone'), 0);
      // The undo names a reset: without one the request is not valid.
      assert.equal((await post('reset-race/undo')).statusCode, 400);
    });

    test('undo after reset and a new start: the earlier start wins, replay agrees', async () => {
      await forceReset();
      await post('start-race');
      assert.equal(await status(), 'PEND');
      assert.deepEqual(await preview(), { started_at_ms: t1, reads: 1 });
      assert.equal((await undoShown()).statusCode, 201);
      assert.equal(column(), t1);
      assert.equal(await status(), 'OK');
      // The event log alone (no cached column) gives the live result.
      const input = loadCompetitionInputs(ctx.handle, id)!;
      assert.equal(input.race_started_at_ms, t1);
      assert.deepEqual(reduce({ ...input, race_started_at_ms: null }), reduce(input));
    });

    test('a second reset that took nothing away does not hide the first: undo takes back both', async () => {
      await forceReset();
      await post('start-race');
      assert.equal((await post('reset-race')).statusCode, 201);
      assert.deepEqual(await preview(), { started_at_ms: t1, reads: 1 });
      assert.equal((await undoShown()).statusCode, 201);
      assert.equal(column(), t1);
      assert.equal(await status(), 'OK');
      const input = loadCompetitionInputs(ctx.handle, id)!;
      assert.deepEqual(reduce({ ...input, race_started_at_ms: null }), reduce(input));
    });

    // SOFT TR 4.20.6, card missing: a runner with a
    // finish entered by hand and no card read is scored too.
    test('a runner timed by hand, with no card read, is covered by the guard and the undo', async () => {
      const classId = ((await post('classes', { name: 'D21' })).json() as { id: string }).id;
      ctx.handle.db
        .insert(competitors)
        .values({
          id: 'cmp-hand',
          competitionId: id,
          name: 'Berit',
          classId,
          cardNumber: null,
          startTimeMs: t1 + 1_000,
        })
        .run();
      const byHand = (localSeq: number, competitorId: string) => ({
        nodeId: 'test-node',
        competitionId: id,
        localSeq,
        eventType: 'manual_finish_set',
        eventTimeMs: t1 + 40_000,
        recordedAtMs: t1 + 40_000,
        source: 'screen' as const,
        payload: {
          event_type: 'manual_finish_set' as const,
          competitor_id: competitorId,
          finish_ms: t1 + 35_000,
          reason: 'bricka saknas',
        },
      });
      // Anna (cmp-1) has a card read and a finish by hand: one, not two.
      ctx.handle.db
        .insert(events)
        .values([byHand(3, 'cmp-hand'), byHand(4, 'cmp-1')])
        .run();
      const before = await status('cmp-hand');
      assert.notEqual(before, 'PEND');

      const refused = await post('reset-race');
      assert.equal(refused.statusCode, 409);
      assert.deepEqual(refused.json(), { error: 'reads_since_start', reads: 2, started_at_ms: t1 });
      await forceReset();
      await post('start-race');
      assert.equal(await status('cmp-hand'), 'PEND');
      assert.deepEqual(await preview(), { started_at_ms: t1, reads: 2 });
      assert.equal((await undoShown()).statusCode, 201);
      assert.equal(await status('cmp-hand'), before);
    });

    test('a reset with only a runner timed by hand is refused and can be undone', async () => {
      id = (
        (
          await ctx.app.inject({
            method: 'POST',
            url: '/api/competitions',
            payload: { name: 'By hand', date: '2026-10-04' },
          })
        ).json() as { id: string }
      ).id;
      const classId = ((await post('classes', { name: 'H21' })).json() as { id: string }).id;
      assert.equal((await post('start-race')).statusCode, 201);
      const start = column()!;
      ctx.handle.db
        .insert(competitors)
        .values({
          id: 'cmp-only',
          competitionId: id,
          name: 'Cecilia',
          classId,
          cardNumber: null,
          startTimeMs: start + 1_000,
        })
        .run();
      const set = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${id}/competitors/cmp-only/manual-finish`,
        payload: { finish_ms: start + 600_000, reason: 'bricka saknas' },
      });
      assert.equal(set.statusCode, 201, set.body);
      assert.notEqual(await status('cmp-only'), 'PEND');
      assert.equal(eventCount('card_read'), 1); // the other competition's
      assert.deepEqual((await post('reset-race')).json(), {
        error: 'reads_since_start',
        reads: 1,
        started_at_ms: start,
      });
      assert.equal((await forceReset()).statusCode, 201);
      assert.equal(await status('cmp-only'), 'PEND');
      assert.deepEqual(await preview(), { started_at_ms: start, reads: 1 });
      assert.equal((await undoShown()).statusCode, 201);
      assert.notEqual(await status('cmp-only'), 'PEND');
    });

    // what a reset took away is recorded when
    // it is made, so later history cannot change it.
    const ownCompetition = async (): Promise<{ classId: string; start: number }> => {
      id = (
        (
          await ctx.app.inject({
            method: 'POST',
            url: '/api/competitions',
            payload: { name: 'Own', date: '2026-10-04' },
          })
        ).json() as { id: string }
      ).id;
      const classId = ((await post('classes', { name: 'H21' })).json() as { id: string }).id;
      assert.equal((await post('start-race')).statusCode, 201);
      return { classId, start: column()! };
    };
    const cardRead = (nodeId: string, localSeq: number, cardNumber: number, atMs: number) =>
      ctx.handle.db
        .insert(events)
        .values({
          nodeId,
          competitionId: id,
          localSeq,
          eventType: 'card_read',
          eventTimeMs: atMs,
          recordedAtMs: atMs,
          source: 'readout',
          payload: {
            event_type: 'card_read',
            card_number: cardNumber,
            card_type: 'SI10',
            start: { half_day: 0, seconds_in_half_day: 9 * 3600, weekday: null },
            finish: { half_day: 0, seconds_in_half_day: 9 * 3600 + 700, weekday: null },
            check: null,
            clear: null,
            punch_count: 0,
            punches: [],
            card_holder: null,
          },
        })
        .run();

    test('a card scanned after the reset does not take the undo away from a runner timed by hand', async () => {
      const { classId, start } = await ownCompetition();
      ctx.handle.db
        .insert(competitors)
        .values({
          id: 'cmp-late',
          competitionId: id,
          name: 'Doris',
          classId,
          cardNumber: 200,
          startTimeMs: start + 1_000,
        })
        .run();
      const set = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${id}/competitors/cmp-late/manual-finish`,
        payload: { finish_ms: start + 600_000, reason: 'bricka saknas' },
      });
      assert.equal(set.statusCode, 201, set.body);
      assert.notEqual(await status('cmp-late'), 'PEND');
      assert.equal((await forceReset()).statusCode, 201);
      const offered = (await undoInfo()).undo!;
      assert.equal(offered.reads, 1);
      // The card turns up and is scanned before the race is started again.
      await tick();
      cardRead('node-b', 1, 200, Date.now());
      assert.deepEqual((await undoInfo()).undo, offered);
      assert.equal((await post('reset-race/undo', refOf(offered))).statusCode, 201);
      assert.notEqual(await status('cmp-late'), 'PEND');
    });

    test('a card read in the same millisecond as the reset, ordered before it, can be undone', async () => {
      const { classId, start } = await ownCompetition();
      ctx.handle.db
        .insert(competitors)
        .values({ id: 'cmp-same', competitionId: id, name: 'Eva', classId, cardNumber: 300 })
        .run();
      const at = start + 10;
      // local_seq 1 on its own node: before the reset in the reducer's order.
      cardRead('node-b', 1, 300, at);
      assert.equal(await status('cmp-same'), 'OK');
      const now = mock.method(Date, 'now', () => at);
      try {
        assert.deepEqual((await post('reset-race')).json(), {
          error: 'reads_since_start',
          reads: 1,
          started_at_ms: start,
        });
        assert.equal((await forceReset()).statusCode, 201);
      } finally {
        now.mock.restore();
      }
      assert.equal(await status('cmp-same'), 'PEND');
      assert.deepEqual(await preview(), { started_at_ms: start, reads: 1 });
      assert.equal((await undoShown()).statusCode, 201);
      assert.equal(await status('cmp-same'), 'OK');
    });

    test('a reset after a start by mistake has nothing to undo', async () => {
      id = (
        (
          await ctx.app.inject({
            method: 'POST',
            url: '/api/competitions',
            payload: { name: 'Mistake', date: '2026-10-04' },
          })
        ).json() as { id: string }
      ).id;
      assert.equal((await post('start-race')).statusCode, 201);
      assert.equal((await post('reset-race')).statusCode, 201);
      assert.equal(await preview(), null);
      const res = await post('reset-race/undo', { node_id: 'test-node', local_seq: 99 });
      assert.equal(res.statusCode, 409);
      assert.deepEqual(res.json(), { error: 'undo_changed' });
    });
  });

  // eventor_event_id linkage

  test('POST /api/competitions with eventor_event_id stores and echoes it', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Eventor Linked', date: '2026-06-01', eventor_event_id: 42001 },
    });
    assert.equal(res.statusCode, 201);
    const body = res.json() as { id: string; eventor_event_id: number | null };
    assert.equal(body.eventor_event_id, 42001);

    // GET should also return it.
    const getRes = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${body.id}` });
    const detail = getRes.json() as { competition: { eventor_event_id: number | null } };
    assert.equal(detail.competition.eventor_event_id, 42001);
  });

  test('POST /api/competitions without eventor_event_id returns null', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'No Eventor', date: '2026-06-02' },
    });
    assert.equal(res.statusCode, 201);
    const body = res.json() as { eventor_event_id: number | null };
    assert.equal(body.eventor_event_id, null);
  });

  test('PATCH /api/competitions/:id with eventor_event_id links', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Patch Link', date: '2026-06-03' },
    });
    const { id } = createRes.json() as { id: string };

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}`,
      payload: { eventor_event_id: 55000 },
    });
    assert.equal(patchRes.statusCode, 200);
    const patched = patchRes.json() as { eventor_event_id: number | null };
    assert.equal(patched.eventor_event_id, 55000);
  });

  test('PATCH /api/competitions/:id with null eventor_event_id unlinks', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Unlink Test', date: '2026-06-04', eventor_event_id: 99001 },
    });
    const { id } = createRes.json() as { id: string };

    // Verify it's linked first.
    const linked = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` });
    assert.equal(
      (linked.json() as { competition: { eventor_event_id: number | null } }).competition
        .eventor_event_id,
      99001
    );

    // Unlink via PATCH.
    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}`,
      payload: { eventor_event_id: null },
    });
    assert.equal(patchRes.statusCode, 200);
    const unlinked = patchRes.json() as { eventor_event_id: number | null };
    assert.equal(unlinked.eventor_event_id, null);
  });
  // SOFT TR 4.21.1 / 4.21.2 — one max time for the whole competition.
  async function createComp(): Promise<string> {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Maxtid', date: '2026-10-04' },
    });
    return (res.json() as { id: string }).id;
  }

  test('SOFT TR 4.21.1: PATCH max-time sets one max time for the competition, used for every class', async () => {
    const id = await createComp();
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}/max-time`,
      payload: { max_time_sec: 150 * 60 },
    });
    assert.equal(res.statusCode, 200);
    assert.equal((res.json() as { max_time_sec: number }).max_time_sec, 9000);
    const got = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` });
    assert.equal(
      (got.json() as { competition: { max_time_sec: number } }).competition.max_time_sec,
      9000
    );
    // The projection reads it for every class (the reducer test covers the
    // MAX status itself).
    assert.equal(loadCompetitionInputs(ctx.handle, id)?.max_time_sec, 9000);
    const cleared = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}/max-time`,
      payload: { max_time_sec: null },
    });
    assert.equal((cleared.json() as { max_time_sec: number | null }).max_time_sec, null);
    const bad = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}/max-time`,
      payload: { max_time_sec: -5 },
    });
    assert.equal(bad.statusCode, 400);
  });

  test('SOFT TR 4.21.1: via the routes, the competition max time decides MAX in every class, over a class value', async () => {
    const id = await createComp();
    const set = (url: string, payload: object) => ctx.app.inject({ method: 'PATCH', url, payload });
    const classIds: string[] = [];
    for (const name of ['H21', 'D21']) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${id}/classes`,
        payload: { name },
      });
      classIds.push((res.json() as { id: string }).id);
    }
    // D21 has its own 900 s; the competition max time is 600 s.
    assert.equal(
      (await set(`/api/competitions/${id}/classes/${classIds[1]}`, { maxTimeSec: 900 })).statusCode,
      200
    );
    assert.equal(
      (await set(`/api/competitions/${id}/max-time`, { max_time_sec: 600 })).statusCode,
      200
    );
    assert.equal(
      (await ctx.app.inject({ method: 'POST', url: `/api/competitions/${id}/start-race` }))
        .statusCode,
      201
    );
    // A 700 s run in each class, read a minute after the finish on the
    // competition day (a read stamped now would put 09:00-09:11 on the day
    // before whenever the test runs before 09:12).
    const readAtMs = clockToEpochMs(
      '2026-10-04',
      9 * 3600 + 760,
      competitionClockOffsetMin('2026-10-04', null)
    );
    // start-race stamps now; the race must have started before the read.
    ctx.handle.sqlite
      .prepare('UPDATE competitions SET race_started_at_ms = 1 WHERE id = ?')
      .run(id);
    classIds.forEach((classId, i) => {
      ctx.handle.db
        .insert(competitors)
        .values({ id: `cmp-${i}`, competitionId: id, name: `R${i}`, classId, cardNumber: 100 + i })
        .run();
      ctx.handle.db
        .insert(events)
        .values({
          nodeId: 'test-node',
          localSeq: 1000 + i,
          competitionId: id,
          eventType: 'card_read',
          eventTimeMs: readAtMs,
          recordedAtMs: readAtMs,
          source: 'readout',
          payload: {
            event_type: 'card_read',
            card_number: 100 + i,
            card_type: 'SI10',
            start: { half_day: 0, seconds_in_half_day: 9 * 3600, weekday: null },
            finish: { half_day: 0, seconds_in_half_day: 9 * 3600 + 700, weekday: null },
            check: null,
            clear: null,
            punch_count: 0,
            punches: [],
            card_holder: null,
          },
        })
        .run();
    });
    ctx.app.projectionStore.markDirty(id);
    const res = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}/results` });
    assert.equal(res.statusCode, 200);
    const rows = (
      res.json() as { classes: Array<{ class_name: string; rows: Array<{ status: string }> }> }
    ).classes.map((c) => [c.class_name, c.rows.map((r) => r.status)]);
    assert.deepEqual(rows.sort(), [
      ['D21', ['MAX']],
      ['H21', ['MAX']],
    ]);
  });

  test('SOFT TR 4.21.2: the max time cannot be changed after the first start (409)', async () => {
    const id = await createComp();
    const set = (url: string, payload: object) => ctx.app.inject({ method: 'PATCH', url, payload });
    assert.equal(
      (await set(`/api/competitions/${id}/max-time`, { max_time_sec: 5400 })).statusCode,
      200
    );
    const cls = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/classes`,
      payload: { name: 'H21' },
    });
    const classUrl = `/api/competitions/${id}/classes/${(cls.json() as { id: string }).id}`;

    await ctx.app.inject({ method: 'POST', url: `/api/competitions/${id}/start-race` });

    const locked = await set(`/api/competitions/${id}/max-time`, { max_time_sec: 7200 });
    assert.equal(locked.statusCode, 409);
    assert.deepEqual(locked.json(), { error: 'max_time_locked' });
    // The class override is locked too; other class settings are not.
    assert.equal((await set(classUrl, { maxTimeSec: 7200 })).statusCode, 409);
    assert.equal((await set(classUrl, { no_timing: true })).statusCode, 200);
    // Re-sending the stated value is not a change.
    assert.equal(
      (await set(`/api/competitions/${id}/max-time`, { max_time_sec: 5400 })).statusCode,
      200
    );
  });

  test('SOFT TR 4.21.2: the lock survives reset-race (started once = first start has happened)', async () => {
    const id = await createComp();
    const maxTime = (sec: number) =>
      ctx.app.inject({
        method: 'PATCH',
        url: `/api/competitions/${id}/max-time`,
        payload: { max_time_sec: sec },
      });
    const post = (action: string) =>
      ctx.app.inject({ method: 'POST', url: `/api/competitions/${id}/${action}` });
    assert.equal((await maxTime(5400)).statusCode, 200);
    assert.equal((await post('start-race')).statusCode, 201);
    assert.equal((await maxTime(7200)).statusCode, 409);
    assert.equal((await post('reset-race')).statusCode, 201);
    const after = await maxTime(7200);
    assert.equal(after.statusCode, 409);
    assert.deepEqual(after.json(), { error: 'max_time_locked' });
  });

  test('SOFT TR 4.21.2: GET says whether the max time is locked, also after reset-race', async () => {
    const id = await createComp();
    const locked = async () =>
      (
        (await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` })).json() as {
          max_time_locked: boolean;
        }
      ).max_time_locked;
    const post = (action: string) =>
      ctx.app.inject({ method: 'POST', url: `/api/competitions/${id}/${action}` });
    assert.equal(await locked(), false);
    await post('start-race');
    assert.equal(await locked(), true);
    await post('reset-race');
    assert.equal(await locked(), true);
  });

  test('SOFT TR 4.21.2: a drawn start time that has passed counts as the first start', async () => {
    const id = await createComp();
    const cls = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/classes`,
      payload: { name: 'H21' },
    });
    ctx.handle.db
      .insert(competitors)
      .values({
        id: 'cmp-1',
        competitionId: id,
        name: 'Anna',
        classId: (cls.json() as { id: string }).id,
        startTimeMs: Date.now() - 60_000,
      })
      .run();
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}/max-time`,
      payload: { max_time_sec: 5400 },
    });
    assert.equal(res.statusCode, 409);
  });
});
