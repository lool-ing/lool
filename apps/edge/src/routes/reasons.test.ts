// Authored for lool. Not ported from upstream.
//
// Reasons on result-affecting manual events (⅃ooL policy): a leg waiver
// needs a non-blank reason; voiding a control, resetting the race, undoing
// a correction and editing a start by hand take an optional one, stored in
// the event. Without one the event has no `reason` key, as old events.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { localToEpochMs } from '../time/competitionClock.ts';

const COMP = 'comp-reasons';
const DATE = '2026-10-04';
const R = `/api/competitions/${COMP}`;
const C = `${R}/competitors/r1`;

describe('reasons on manual events', () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let nodeId: string;

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    nodeId = ensureNodeId(handle);
    app = await buildServer({ logger: false, dbHandle: handle, nodeId, projectionDebounceMs: 0 });
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, 'C', ?, 0)`,
      COMP,
      DATE
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('c1', ?, 'H21')`, COMP);
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id, card_number) VALUES ('r1', ?, 'Anna', 'c1', 9000001)`,
      COMP
    );
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const send = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload } : {}) });
  /** Payload of the newest event of this type. */
  const last = (type: string): Record<string, unknown> => {
    const row = handle.sqlite
      .prepare(`SELECT payload FROM events WHERE event_type = ? ORDER BY local_seq DESC LIMIT 1`)
      .get(type) as { payload: string } | undefined;
    assert.ok(row, `no ${type} event`);
    return JSON.parse(row.payload) as Record<string, unknown>;
  };

  test('a leg waiver needs a non-blank reason', async () => {
    assert.equal((await send('POST', `${C}/void-leg`, { control_code: 31 })).statusCode, 400);
    assert.equal(
      (await send('POST', `${C}/void-leg`, { control_code: 31, reason: '  ' })).statusCode,
      400
    );
    const ok = await send('POST', `${C}/void-leg`, { control_code: 31, reason: 'Skärm trasig' });
    assert.equal(ok.statusCode, 201, ok.body);
    assert.equal(last('leg_voided')['reason'], 'Skärm trasig');
  });

  test('undo of corrections and statuses carries the reason', async () => {
    const cases: Array<[string, object, string, object?]> = [
      ['unvoid-leg', { control_code: 31 }, 'leg_unvoided'],
      ['un-dnf', {}, 'un_dnf'],
      ['clear-manual-finish', {}, 'manual_finish_cleared'],
      ['remove-manual-punch', { control_code: 31 }, 'manual_punch_removed'],
      ['clear-time-addition', {}, 'time_addition_cleared'],
    ];
    for (const [path, body, type] of cases) {
      const res = await send('POST', `${C}/${path}`, { ...body, reason: `ångra ${path}` });
      assert.equal(res.statusCode, 201, `${path}: ${res.body}`);
      assert.equal(last(type)['reason'], `ångra ${path}`, type);
    }
    await send('POST', `${C}/status`, { status: 'DNS', reason: 'Kom inte' });
    const clear = await send('POST', `${C}/clear-status`, { reason: 'Startade ändå' });
    assert.equal(clear.statusCode, 201, clear.body);
    assert.equal(last('clear_manual_status')['reason'], 'Startade ändå');
  });

  test('no reason, or a blank one: the event has no reason key (as old events)', async () => {
    await send('POST', `${C}/un-dnf`);
    assert.equal('reason' in last('un_dnf'), false);
    await send('POST', `${C}/clear-time-addition`, { reason: ' ' });
    assert.equal('reason' in last('time_addition_cleared'), false);
  });

  test('voiding and restoring a control', async () => {
    assert.equal(
      (await send('POST', `${R}/voided-controls/31`, { reason: 'Stulen' })).statusCode,
      201
    );
    assert.equal(last('control_voided')['reason'], 'Stulen');
    assert.equal(
      (await send('DELETE', `${R}/voided-controls/31`, { reason: 'Hittad' })).statusCode,
      201
    );
    assert.equal(last('control_unvoided')['reason'], 'Hittad');
    assert.equal((await send('POST', `${R}/voided-controls/32`)).statusCode, 201);
  });

  test('a start set by hand and its undo', async () => {
    const start = localToEpochMs(DATE, 10 * 3600);
    const set = await send('PATCH', `${C}/start-time`, {
      start_time_ms: start,
      reason: 'Byte med klubbkamrat',
    });
    assert.equal(set.statusCode, 200, set.body);
    assert.equal(last('start_times_set')['reason'], 'Byte med klubbkamrat');
    const seq = (
      handle.sqlite
        .prepare(`SELECT local_seq FROM events WHERE event_type = 'start_times_set'`)
        .get() as { local_seq: number }
    ).local_seq;
    const undo = await send('POST', `${R}/start-times/undo`, {
      node_id: nodeId,
      local_seq: seq,
      reason: 'Fel löpare',
    });
    assert.equal(undo.statusCode, 201, undo.body);
    assert.equal(last('start_times_set')['reason'], 'Fel löpare');
  });

  test('a race reset and its undo', async () => {
    const started = localToEpochMs(DATE, 9 * 3600);
    await send('POST', `${R}/start-race`);
    handle.sqlite
      .prepare(`UPDATE competitions SET race_started_at_ms = ? WHERE id = ?`)
      .run(started, COMP);
    insertEvent(
      handle,
      nodeId,
      'card_read',
      started + 3_600_000,
      {
        event_type: 'card_read',
        card_number: 9000001,
        card_type: 'SI10',
        start: null,
        finish: null,
        check: null,
        clear: null,
        punch_count: 0,
        punches: [],
      },
      COMP,
      { source: 'readout', actor: null }
    );
    const reset = await send('POST', `${R}/reset-race`, {
      force: true,
      started_at_ms: started,
      reason: 'Fel tävling startad',
    });
    assert.equal(reset.statusCode, 201, reset.body);
    const resetEvent = last('race_reset');
    assert.equal(resetEvent['reason'], 'Fel tävling startad');
    const ref = handle.sqlite
      .prepare(`SELECT node_id, local_seq FROM events WHERE event_type = 'race_reset'`)
      .get() as { node_id: string; local_seq: number };
    const undo = await send('POST', `${R}/reset-race/undo`, { ...ref, reason: 'Ångrar' });
    assert.ok(undo.statusCode === 200 || undo.statusCode === 201, undo.body);
    assert.equal(last('race_reset_undone')['reason'], 'Ångrar');
  });

  test('a reason of the wrong type or too long: 400 and nothing written', async () => {
    const started = localToEpochMs(DATE, 9 * 3600);
    handle.sqlite
      .prepare(`UPDATE competitions SET race_started_at_ms = ? WHERE id = ?`)
      .run(started, COMP);
    const count = () =>
      (handle.sqlite.prepare(`SELECT COUNT(*) AS n FROM events`).get() as { n: number }).n;
    const before = count();
    for (const reason of [123, 'x'.repeat(501)]) {
      for (const [method, url] of [
        ['POST', `${R}/voided-controls/31`],
        ['DELETE', `${R}/voided-controls/31`],
        ['POST', `${R}/reset-race`],
      ] as const) {
        const res = await send(method, url, { reason });
        assert.equal(res.statusCode, 400, `${method} ${url} ${typeof reason}: ${res.body}`);
      }
    }
    assert.equal(count(), before);
  });
});
