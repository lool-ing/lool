// Authored for lool. Not ported from upstream.
//
// The fika board (ADR-0019): a stable joke table that never goes down.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { FIKA_ITEMS, type FikaBoardDTO } from '@lool-ing/shared-types';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { fikaBoard, simulated } from './fikaBoard.ts';
import { PROTECTED_NAME } from '../privacy/protectedIdentity.ts';

const START = Date.UTC(2026, 0, 15, 9, 0, 0);
const MIN = 60_000;

describe('fika board: simulated part', () => {
  test('the same inputs give the same counts, and they never go down', () => {
    for (const item of FIKA_ITEMS) {
      let prev = 0;
      for (let t = START - 60 * MIN; t <= START + 3 * 60 * MIN; t += 37_000) {
        const n = simulated('c|g1', item, START, t);
        assert.equal(n, simulated('c|g1', item, START, t));
        assert.ok(n >= prev, `${item} went down at ${t}`);
        prev = n;
      }
      assert.ok(prev > 0, `${item} never ticked`);
    }
    assert.equal(simulated('c|g1', 'grot', null, START + 60 * MIN), 0);
    // It stops growing six hours after the start, so an old board is cheap.
    assert.equal(
      simulated('c|g1', 'grot', START, START + 6 * 60 * MIN),
      simulated('c|g1', 'grot', START, START + 30 * 24 * 60 * MIN)
    );
    assert.equal(simulated('c|g1', 'grot', START, START - 46 * MIN), 0);
  });

  test('guests are told apart, and the board sorts by total, then name', () => {
    const board = fikaBoard({
      competitionId: 'c',
      plannedStartMs: START,
      guests: [
        { id: 'g1', name: 'Ada' },
        { id: 'g2', name: 'Bo' },
        { id: 'g3', name: 'Cia' },
      ],
      added: new Map(),
      nowMs: START + 90 * MIN,
    });
    const totals = board.guests.map((g) => g.total);
    assert.deepEqual(
      totals,
      [...totals].sort((a, b) => b - a)
    );
    assert.ok(new Set(board.guests.map((g) => JSON.stringify(g.counts))).size > 1);
  });
});

describe('fika board: route and staff buttons', () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  const R = '/api/competitions/comp-fika';

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
      projectionDebounceMs: 0,
    });
    const run = (sql: string) => handle.sqlite.prepare(sql).run();
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms, result_form) VALUES ('comp-fika', 'C', '2026-01-15', 0, 'guess_time')`
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('kort', 'comp-fika', 'Kort')`);
    run(
      `INSERT INTO classes (id, competition_id, name, guesses) VALUES ('fika', 'comp-fika', 'Fika', 0)`
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id) VALUES ('r1', 'comp-fika', 'Bo Berg', 'kort')`
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id) VALUES ('g1', 'comp-fika', 'Ada Fika', 'fika')`
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id, protected) VALUES ('g2', 'comp-fika', 'Eva Fika', 'fika', 1)`
    );
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const board = async () => {
    const res = await app.inject({
      method: 'GET',
      url: `${R}/fika-board`,
      remoteAddress: '192.168.1.50',
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<FikaBoardDTO>();
  };
  const add = (competitor_id: string, item: string) =>
    app.inject({ method: 'POST', url: `${R}/fika`, payload: { competitor_id, item } });

  test('public; only the guests of fika classes, names masked', async () => {
    const b = await board();
    assert.deepEqual(b.items, FIKA_ITEMS);
    assert.deepEqual(b.guests.map((g) => [g.competitor_id, g.name]).sort(), [
      ['g1', 'Ada Fika'],
      ['g2', PROTECTED_NAME],
    ]);
  });

  test('added items stack on top of the simulated part; undo removes one', async () => {
    const before = (await board()).guests.find((g) => g.competitor_id === 'g1')!.counts.grot;
    const first = await add('g1', 'grot');
    assert.equal(first.statusCode, 201, first.body);
    assert.equal((await add('g1', 'grot')).statusCode, 201);
    assert.equal(
      (await board()).guests.find((g) => g.competitor_id === 'g1')!.counts.grot,
      before + 2
    );

    const undo = await app.inject({ method: 'POST', url: `${R}/fika/undo`, payload: first.json() });
    assert.equal(undo.statusCode, 201, undo.body);
    assert.equal(
      (await board()).guests.find((g) => g.competitor_id === 'g1')!.counts.grot,
      before + 1
    );
    assert.equal(
      (await app.inject({ method: 'POST', url: `${R}/fika/undo`, payload: first.json() }))
        .statusCode,
      409
    );
  });

  test('a withdrawn guest (Återbud, Ej start) is off the board and gets no fika', async () => {
    const status = (id: string, verb: string, payload: object = {}) =>
      app.inject({ method: 'POST', url: `${R}/competitors/${id}/${verb}`, payload });
    // The projection catches up after a moment.
    const names = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return (await board()).guests.map((g) => g.competitor_id).sort();
    };
    for (const [id, s] of [
      ['g1', 'CANCEL'],
      ['g2', 'DNS'],
    ] as const) {
      const res = await status(id, 'status', { status: s, reason: 'prov' });
      assert.ok(res.statusCode < 300, res.body);
    }
    assert.deepEqual(await names(), []);
    assert.equal((await add('g1', 'grot')).statusCode, 409);
    assert.ok((await status('g1', 'clear-status')).statusCode < 300);
    assert.deepEqual(await names(), ['g1']);
  });

  test('"Ej start" for everyone not read out leaves the guests: they never read a card', async () => {
    const res = await app.inject({ method: 'POST', url: `${R}/unread-dns`, payload: {} });
    assert.equal(res.statusCode, 201, res.body);
    assert.ok(res.json<{ count: number }>().count >= 2);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual((await board()).guests.map((g) => g.competitor_id).sort(), ['g1', 'g2']);
  });

  test('a runner is not a fika guest; an unknown item is refused; adding is staff only', async () => {
    assert.equal((await add('r1', 'grot')).statusCode, 409);
    assert.equal((await add('g1', 'kaffe')).statusCode, 400);
    const lan = await app.inject({
      method: 'POST',
      url: `${R}/fika`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: { competitor_id: 'g1', item: 'grot' },
    });
    assert.equal(lan.statusCode, 403);
  });
});
