// Authored for lool. Not ported from upstream.
//
// Tests for liveresultat trigger routes:
//
//   POST /api/competitions/:id/liveresultat/push → 202 (no_queue → 503)
//   GET  /api/competitions/:id/liveresultat/status → queue status JSON

import { describe, it, beforeEach, afterEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';

import { buildServer } from '../server.ts';
import type { FastifyInstance } from 'fastify';
import {
  createPushQueue,
  type PushQueueHandle,
  type PushQueueStatus,
} from '../integrations/liveresultat/queue.ts';
import { events } from '../db/schema.ts';
import { clockToEpochMs, competitionClockOffsetMin } from '../time/competitionClock.ts';
import { liveresultatClasses, liveresultatConfig } from './liveresultat.ts';
import { liveresultatPwdKey } from '../config/secrets.ts';
import { openDatabase } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import type { DbHandle } from '../db/index.ts';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  enqueuedIds: string[];
  queueStatus: PushQueueStatus;
}

async function boot(): Promise<Ctx> {
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const enqueuedIds: string[] = [];
  const queueStatus: PushQueueStatus = {
    lastPushAt: null,
    lastSuccessAt: 1000,
    lastError: null,
    queueSize: 0,
    retryCount: 0,
  };

  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId,
    projectionDebounceMs: 0,
  });

  // Attach a mock queue as a decoration
  const mockQueue: PushQueueHandle = {
    enqueue(id: string) {
      enqueuedIds.push(id);
    },
    stop() {
      /* noop */
    },
    status(): PushQueueStatus {
      return { ...queueStatus };
    },
  };
  app.decorate('liveresultatQueue', mockQueue);

  return { app, handle, enqueuedIds, queueStatus };
}

async function bootNoQueue(): Promise<{ app: FastifyInstance; handle: DbHandle }> {
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId,
    projectionDebounceMs: 0,
  });
  // Do NOT decorate liveresultatQueue — test the no_queue path
  return { app, handle };
}

describe('liveresultat routes', () => {
  let ctx: Ctx;

  beforeEach(async () => {
    ctx = await boot();
  });

  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  it('POST /api/competitions/:id/liveresultat/push returns 202', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions/comp-1/liveresultat/push',
    });
    assert.equal(res.statusCode, 202);
    const body = res.json() as { ok: boolean };
    assert.equal(body.ok, true);
  });

  it('POST enqueues the competition id without blocking', async () => {
    await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions/comp-abc/liveresultat/push',
    });
    assert.deepEqual(ctx.enqueuedIds, ['comp-abc']);
  });

  it('GET /api/competitions/:id/liveresultat/status returns queue status', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/competitions/comp-1/liveresultat/status',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as PushQueueStatus;
    assert.equal(body.lastSuccessAt, 1000);
    assert.equal(body.lastPushAt, null);
    assert.equal(body.lastError, null);
    assert.equal(body.queueSize, 0);
    assert.equal(body.retryCount, 0);
  });

  it('POST returns 503 when no queue decorated', async () => {
    const { app, handle } = await bootNoQueue();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/competitions/x/liveresultat/push',
      });
      assert.equal(res.statusCode, 503);
      const body = res.json() as { ok: boolean; error: string };
      assert.equal(body.error, 'no_queue');
    } finally {
      await app.close();
      handle.close();
    }
  });

  it('GET returns 503 when no queue decorated', async () => {
    const { app, handle } = await bootNoQueue();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/competitions/x/liveresultat/status',
      });
      assert.equal(res.statusCode, 503);
    } finally {
      await app.close();
      handle.close();
    }
  });
});

// SOFT TR 7.7.1: liveresultat ska (nivå 1) / bör (nivå 2) erbjudas — the
// operator sets the competition id and password, and the push queue runs.
describe('liveresultat credentials (SOFT TR 7.7.1)', () => {
  let ctx: Ctx;
  const PWD = 'hemligt-CANARY-7731';

  beforeEach(async () => {
    ctx = await boot();
  });

  afterEach(async () => {
    await ctx.app.close();
    ctx.handle.close();
  });

  async function createComp(app: FastifyInstance): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Live', date: '2026-10-04' },
    });
    return (res.json() as { id: string }).id;
  }

  it('SOFT TR 7.7.1: liveresultat id and password are set and cleared via the route; the password is never returned', async () => {
    const id = await createComp(ctx.app);
    const url = `/api/competitions/${id}/liveresultat/credentials`;

    const before = await ctx.app.inject({ method: 'GET', url });
    assert.deepEqual(before.json(), { liveresultat_id: null, has_password: false });

    const set = await ctx.app.inject({
      method: 'PATCH',
      url,
      payload: { liveresultat_id: '1234', liveresultat_pwd: PWD },
    });
    assert.equal(set.statusCode, 200);
    assert.deepEqual(set.json(), { liveresultat_id: '1234', has_password: true });
    assert.ok(!set.body.includes(PWD));
    // Setting them starts the push.
    assert.deepEqual(ctx.enqueuedIds, [id]);

    const got = await ctx.app.inject({ method: 'GET', url });
    assert.deepEqual(got.json(), { liveresultat_id: '1234', has_password: true });
    const comp = await ctx.app.inject({ method: 'GET', url: `/api/competitions/${id}` });
    assert.ok(!comp.body.includes(PWD), 'the competition DTO must not carry the password');
    // The password is in the secrets file, never in the database.
    assert.equal(ctx.handle.secrets.get(liveresultatPwdKey(id)), PWD);
    const rows = ctx.handle.sqlite.prepare(`SELECT * FROM competitions`).all();
    assert.ok(!JSON.stringify(rows).includes(PWD));

    const bad = await ctx.app.inject({
      method: 'PATCH',
      url,
      payload: { liveresultat_id: 'abc', liveresultat_pwd: PWD },
    });
    assert.equal(bad.statusCode, 400);
    assert.ok(!bad.body.includes(PWD));

    // Operator-guarded like the other write routes: a LAN client without an
    // event-code cookie is refused.
    for (const method of ['PATCH', 'DELETE'] as const) {
      const lan = await ctx.app.inject({
        method,
        url,
        remoteAddress: '192.168.1.50',
        payload: { liveresultat_id: '9', liveresultat_pwd: 'x' },
      });
      assert.equal(lan.statusCode, 403, method);
    }

    const cleared = await ctx.app.inject({ method: 'DELETE', url });
    assert.deepEqual(cleared.json(), { liveresultat_id: null, has_password: false });
    assert.equal(liveresultatConfig(ctx.handle, id), null);
  });

  /** Liveresultat's answers, in place of the network. */
  function stubApi(t: TestContext, answer: (req: Request) => Response | Promise<Response>) {
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) =>
      answer(new Request(url, init))
    );
  }

  it('SOFT TR 7.7.1: lool creates the competition on liveresultat, keeps its id and password, and starts sending', async (t) => {
    const id = await createComp(ctx.app);
    const base = `/api/competitions/${id}/liveresultat`;
    const asked: unknown[] = [];
    stubApi(t, async (req) => {
      asked.push([req.method, req.url, await req.json()]);
      return Response.json({ eventid: 40123, pass: PWD }, { status: 201 });
    });
    const create = (payload: object, remoteAddress = '127.0.0.1') =>
      ctx.app.inject({ method: 'POST', url: `${base}/create`, remoteAddress, payload });
    const payload = { email: 'arr@example.test', is_public: false };

    assert.equal((await create({ ...payload, email: 'ingen adress' })).statusCode, 400);
    assert.equal((await create(payload, '192.168.1.50')).statusCode, 403);
    assert.deepEqual(asked, []);

    const made = await create(payload);
    assert.equal(made.statusCode, 200, made.body);
    assert.deepEqual(made.json(), { liveresultat_id: '40123', has_password: true });
    assert.deepEqual(asked, [
      [
        'POST',
        'https://api.orienteering.services/competitions',
        {
          email: 'arr@example.test',
          name: 'Live',
          date: '2026-10-04',
          timezone: 'Europe/Stockholm',
          isPublic: false,
        },
      ],
    ]);
    assert.deepEqual(ctx.enqueuedIds, [id]);
    assert.equal(liveresultatConfig(ctx.handle, id)?.liveresultatPwd, PWD);
    const rows = JSON.stringify(ctx.handle.sqlite.prepare(`SELECT * FROM competitions`).all());
    assert.ok(!rows.includes('arr@example.test'), 'the email is not kept');

    // Once linked, another is not made.
    assert.equal((await create(payload)).statusCode, 409);
    assert.equal(asked.length, 1);
  });

  it('liveresultat out of reach, or an answer without a password: 502 and nothing is linked', async (t) => {
    const id = await createComp(ctx.app);
    const answers = [
      () => Promise.reject(new TypeError('fetch failed')),
      () => new Response('no', { status: 500 }),
      () => Response.json({ eventid: 40123 }, { status: 201 }),
    ];
    for (const answer of answers) {
      stubApi(t, answer);
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${id}/liveresultat/create`,
        payload: { email: 'arr@example.test', is_public: true },
      });
      assert.equal(res.statusCode, 502, res.body);
      assert.deepEqual(res.json(), { error: 'liveresultat_failed' });
      t.mock.restoreAll();
    }
    assert.equal(liveresultatConfig(ctx.handle, id), null);
    assert.deepEqual(ctx.enqueuedIds, []);
  });

  it('the linked competition is shown, hidden, and opened; the password goes only to the secretariat', async (t) => {
    const id = await createComp(ctx.app);
    const base = `/api/competitions/${id}/liveresultat`;
    assert.equal((await ctx.app.inject({ url: `${base}/event` })).statusCode, 404);
    await ctx.app.inject({
      method: 'PATCH',
      url: `${base}/credentials`,
      payload: { liveresultat_id: '1234', liveresultat_pwd: PWD },
    });
    const bodies: unknown[] = [];
    stubApi(t, async (req) => {
      assert.equal(req.url, 'https://api.orienteering.services/competitions/1234');
      if (req.method === 'PUT') bodies.push(await req.json());
      return Response.json({ id: 1234, name: 'Live', isPublic: req.method === 'GET' });
    });

    const shown = await ctx.app.inject({ url: `${base}/event` });
    assert.deepEqual(shown.json(), { name: 'Live', is_public: true });
    const hidden = await ctx.app.inject({
      method: 'PATCH',
      url: `${base}/event`,
      payload: { is_public: false },
    });
    assert.deepEqual(hidden.json(), { name: 'Live', is_public: false });
    assert.deepEqual(bodies, [{ password: PWD, isPublic: false }]);

    const link = (remoteAddress: string) =>
      ctx.app.inject({ method: 'POST', url: `${base}/admin-link`, remoteAddress });
    assert.equal(
      (await link('127.0.0.1')).json<{ url: string }>().url,
      `https://liveresultat.orientering.se/beta/organizer?eventid=1234&password=${PWD}`
    );
    const lan = await link('192.168.1.50');
    assert.equal(lan.statusCode, 403);
    assert.ok(!lan.body.includes(PWD));
  });

  it('a hidden class is not sent', async () => {
    const id = await createComp(ctx.app);
    const add = async (name: string) =>
      (
        await ctx.app.inject({
          method: 'POST',
          url: `/api/competitions/${id}/classes`,
          payload: { name },
        })
      ).json<{ id: string }>().id;
    await add('H21');
    const fika = await add('Fika');
    await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}/classes/${fika}`,
      payload: { hidden: true },
    });
    assert.deepEqual(
      liveresultatClasses(ctx.handle, id).map((c) => c.name),
      ['H21']
    );
  });

  it("SOFT TR 7.7.1: once the credentials are set the push queue posts the runners' results to liveresultat", async () => {
    const id = await createComp(ctx.app);
    const cls = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/classes`,
      payload: { name: 'H21' },
    });
    const classId = (cls.json() as { id: string }).id;
    for (const [name, card] of [
      ['Anna Andersson', 101],
      ['Bo Berg', 102],
    ] as const) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/competitors',
        payload: {
          competition_id: id,
          name,
          club: 'OK Täby',
          class_id: classId,
          card_number: card,
          consent: true,
        },
      });
      assert.equal(res.statusCode, 201);
    }
    ctx.handle.sqlite
      .prepare('UPDATE competitions SET race_started_at_ms = 1 WHERE id = ?')
      .run(id);
    const clock = (sec: number) => ({
      half_day: 0 as const,
      seconds_in_half_day: sec,
      weekday: null,
    });
    const readAtMs = clockToEpochMs(
      '2026-10-04',
      36_000 + 1800 + 60,
      competitionClockOffsetMin('2026-10-04', null)
    );
    ctx.handle.db
      .insert(events)
      .values({
        nodeId: 'test-node',
        localSeq: 1,
        competitionId: id,
        eventType: 'card_read',
        // Read a minute after the finish on the competition day, not now:
        // the card's 10:00-10:30 would otherwise land on the day before
        // whenever the test runs before 10:30.
        eventTimeMs: readAtMs,
        recordedAtMs: readAtMs,
        source: 'readout',
        payload: {
          event_type: 'card_read',
          card_number: 101,
          card_type: 'SI10',
          start: clock(36_000),
          finish: clock(36_000 + 1800),
          check: null,
          clear: null,
          punch_count: 0,
          punches: [],
          card_holder: null,
        },
      })
      .run();
    await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${id}/liveresultat/credentials`,
      payload: { liveresultat_id: '1234', liveresultat_pwd: PWD },
    });
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      posted.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    const silent = { info() {}, warn() {} } as unknown as FastifyInstance['log'];
    // As bin/lool.ts wires it, with the same class lookup.
    const queue = createPushQueue({
      log: silent,
      getProjection: (cid) => ctx.app.projectionStore.recomputeNow(cid),
      getConfig: (cid) => liveresultatConfig(ctx.handle, cid),
      getClasses: (cid) => liveresultatClasses(ctx.handle, cid),
      debounceMs: 0,
      fetchImpl,
    });
    queue.enqueue(id);
    await new Promise((r) => setTimeout(r, 50));
    queue.stop();
    assert.equal(queue.status().lastError, null);
    assert.equal(posted.length, 1);
    // https://liveresultat.orientering.se/beta/docs
    assert.equal(posted[0]!.url, 'https://api.orienteering.services/upload');
    const body = posted[0]!.body as {
      runners: Array<{ id: number; name: string; club: string; class: string }>;
    } & Record<string, unknown>;
    assert.deepEqual(
      [body['eventid'], body['password'], body['mode'], body['classes']],
      [1234, PWD, 'complete', [{ name: 'H21' }]]
    );
    const [anna, bo] = ['Anna Andersson', 'Bo Berg'].map((n) =>
      body.runners.find((r) => r.name === n)
    );
    assert.deepEqual([anna?.club, anna?.class, bo?.class], ['OK Täby', 'H21', 'H21']);
    // Anna read out OK in 30:00, in hundredths; Bo is still out, without a result.
    assert.deepEqual(body['results'], [
      { runnerId: anna!.id, control: 1000, time: 180_000, status: 0 },
    ]);
  });

  it('SOFT TR 7.7.1: the liveresultat password never reaches the log', async () => {
    const handle = openDatabase(':memory:');
    const chunks: string[] = [];
    const app = await buildServer({
      logger: {
        level: 'trace',
        stream: new Writable({
          write(chunk: Buffer, _enc, cb): void {
            chunks.push(chunk.toString('utf8'));
            cb();
          },
        }),
      },
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
    });
    try {
      const id = await createComp(app);
      const body = { liveresultat_id: '1234', liveresultat_pwd: PWD };
      // A careless debug line logging the body is scrubbed too.
      app.log.info({ req: { body } }, 'debug');
      app.log.info({ body }, 'debug');
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/competitions/${id}/liveresultat/credentials`,
        payload: body,
      });
      assert.equal(res.statusCode, 200);
      await new Promise((r) => setTimeout(r, 50));
      const joined = chunks.join('');
      assert.ok(joined.length > 0);
      assert.ok(!joined.includes(PWD), `password in the log:\n${joined}`);
    } finally {
      await app.close();
      handle.close();
    }
  });
});
