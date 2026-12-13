// Authored for lool. Not ported from upstream.
//
// PUT /api/competitions/:id/retention-hold: the secretariat holds a
// competition's personal data as evidence (protest, appeal) with a reason,
// and releases it by hand. Both are events.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';

const COMP = 'comp-hold';

describe('evidence hold', () => {
  let app: FastifyInstance;
  let handle: DbHandle;

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    app = await buildServer({ logger: false, dbHandle: handle, nodeId: ensureNodeId(handle) });
    handle.sqlite
      .prepare(
        `INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, 'C', '2026-05-01', 0)`
      )
      .run(COMP);
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const put = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: `/api/competitions/${COMP}/retention-hold`, payload });
  const holdSince = () =>
    (
      handle.sqlite
        .prepare(`SELECT retention_hold_since_ms AS v FROM competitions WHERE id = ?`)
        .get(COMP) as { v: number | null }
    ).v;
  const holdEvents = () =>
    (
      handle.sqlite
        .prepare(
          `SELECT event_type, payload, actor FROM events WHERE competition_id = ? AND event_type LIKE 'retention_hold%' ORDER BY local_seq`
        )
        .all(COMP) as Array<{ event_type: string; payload: string; actor: string | null }>
    ).map((e) => ({
      type: e.event_type,
      payload: JSON.parse(e.payload) as unknown,
      actor: e.actor,
    }));

  test('a hold needs a reason', async () => {
    assert.equal((await put({ hold: true })).statusCode, 400);
    assert.equal((await put({ hold: true, reason: '   ' })).statusCode, 400);
    assert.equal(holdSince(), null);
  });

  test('set with a reason, then released by hand: column and events', async () => {
    const set = await put({ hold: true, reason: 'Protest H21, jury 2026-05-02' });
    assert.equal(set.statusCode, 200, set.body);
    assert.ok(
      typeof set.json<{ retention_hold_since_ms: number }>().retention_hold_since_ms === 'number'
    );
    assert.ok(holdSince() !== null);
    const released = await put({ hold: false, reason: 'Överklagan avgjord' });
    assert.equal(released.statusCode, 200);
    assert.equal(holdSince(), null);
    assert.deepEqual(holdEvents(), [
      {
        type: 'retention_hold_set',
        payload: { event_type: 'retention_hold_set', reason: 'Protest H21, jury 2026-05-02' },
        actor: 'local',
      },
      {
        type: 'retention_hold_released',
        payload: { event_type: 'retention_hold_released', reason: 'Överklagan avgjord' },
        actor: 'local',
      },
    ]);
  });

  test('the competition DTO shows the hold', async () => {
    await put({ hold: true, reason: 'Protest' });
    const res = await app.inject({ method: 'GET', url: `/api/competitions/${COMP}` });
    const dto = res.json<{ competition: { retention_hold_since_ms: number | null } }>().competition;
    assert.equal(typeof dto.retention_hold_since_ms, 'number');
  });
});
