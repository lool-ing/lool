// Authored for lool. Not ported from upstream.
//
// Protected identity (skyddad identitet): a runner flagged `protected` by
// the secretariat shows as PROTECTED_NAME with no club and no Eventor
// person id in every public output; the secretariat's own screens keep the
// real name.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { resultsChannel } from '@lool-ing/shared-types';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { localToEpochMs } from '../time/competitionClock.ts';
import { buildUpload } from '../integrations/liveresultat/upload.ts';
import { liveresultatClasses } from '../routes/liveresultat.ts';
import { PROTECTED_NAME } from './protectedIdentity.ts';

const COMP = '00000000-0000-4000-8000-0000000000c1';
const CLS = '00000000-0000-4000-8000-0000000000a1';
const DATE = '2026-10-04';
const START = localToEpochMs(DATE, 10 * 3600);
const SECRET = ['Hemligsson', 'Skyddade OK', '4711'];

/** The protected runner's name, club or Eventor id in `text`. */
function leaked(text: string): string[] {
  return SECRET.filter((s) => text.includes(s));
}

describe('protected identity', () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let nodeId: string;
  let pia: string;

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    nodeId = ensureNodeId(handle);
    app = await buildServer({ logger: false, dbHandle: handle, nodeId, projectionDebounceMs: 0 });
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, 'C1', ?, 0)`,
      COMP,
      DATE
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, 'H21')`, CLS, COMP);
    run(
      `INSERT INTO courses (id, competition_id, name, class_id) VALUES ('k1', ?, 'A', ?)`,
      COMP,
      CLS
    );
    run(`INSERT INTO controls (id, competition_id, code) VALUES ('ctl31', ?, 31)`, COMP);
    run(
      `INSERT INTO course_controls (id, course_id, control_id, order_idx) VALUES ('cc0', 'k1', 'ctl31', 0)`
    );
    const active = await app.inject({
      method: 'POST',
      url: '/api/sessions/active-competition',
      payload: { competition_id: COMP },
    });
    assert.equal(active.statusCode, 200);
    const walkUp = async (name: string, club: string, card: number): Promise<string> => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/competitors',
        payload: {
          competition_id: COMP,
          name,
          club,
          class_id: CLS,
          card_number: card,
          consent: true,
        },
      });
      assert.equal(res.statusCode, 201, res.body);
      return res.json<{ id: string }>().id;
    };
    pia = await walkUp('Hemligsson, Pia', 'Skyddade OK', 9000001);
    await walkUp('Öppen, Olle', 'Synliga OK', 9000002);
    const flag = await app.inject({
      method: 'PATCH',
      url: `/api/competitors/${pia}/profile`,
      payload: { protected: true },
    });
    assert.equal(flag.statusCode, 200, flag.body);
    assert.equal(flag.json<{ competitor: { protected: boolean } }>().competitor.protected, true);
    run(`UPDATE competitors SET eventor_person_id = 4711 WHERE id = ?`, pia);
    const st = await app.inject({
      method: 'PATCH',
      url: `/api/competitions/${COMP}/competitors/${pia}/start-time`,
      payload: { start_time_ms: START },
    });
    assert.equal(st.statusCode, 200, st.body);

    const clock = (min: number) => ({
      seconds_in_half_day: 10 * 3600 + min * 60,
      half_day: 0 as const,
      weekday: null,
    });
    const ev = (type: string, atMs: number, payload: Record<string, unknown>) =>
      insertEvent(
        handle,
        nodeId,
        type as never,
        atMs,
        { event_type: type, ...payload } as never,
        COMP,
        {
          source: 'screen',
          actor: null,
        }
      );
    ev('race_started', START - 60_000, { started_at_ms: START - 60_000 });
    ev('card_read', START + 31 * 60_000, {
      card_number: 9000001,
      card_type: 'SI10',
      start: clock(0),
      finish: clock(30),
      check: null,
      clear: null,
      punch_count: 1,
      punches: [{ code: 31, ...clock(10) }],
    });
    app.projectionStore.recomputeNow(COMP);
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const get = async (url: string): Promise<string> => {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
    return res.body;
  };

  test('results: placeholder name, no club; other runners unchanged', async () => {
    const body = await get(`/api/competitions/${COMP}/results`);
    assert.deepEqual(leaked(body), []);
    assert.ok(body.includes(PROTECTED_NAME));
    assert.ok(body.includes('Öppen, Olle') && body.includes('Synliga OK'));
  });

  test('every public read, from a LAN machine without a code: no protected name, no birth year', async () => {
    handle.sqlite.prepare(`UPDATE competitors SET birth_year = 1987`).run();
    for (const url of [
      `/api/competitions/${COMP}`,
      `/api/competitions/${COMP}/results`,
      `/api/competitions/${COMP}/speaker`,
      `/api/competitions/${COMP}/reset-race/undo`,
      '/api/competitions',
      '/api/sessions/active-competition',
    ]) {
      const res = await app.inject({ method: 'GET', url, remoteAddress: '192.168.1.50' });
      assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
      assert.deepEqual(leaked(res.body), [], url);
      assert.ok(!res.body.includes('birth_year') && !res.body.includes('1987'), url);
      // Unknown cards read in the race: the readout's business, not a public screen's.
      assert.ok(!res.body.includes('pending_unknown_cards'), url);
    }
  });

  test('speaker board', async () => {
    assert.deepEqual(leaked(await get(`/api/competitions/${COMP}/speaker`)), []);
  });

  test('IOF result list and start list (also what Eventor gets)', async () => {
    const results = await get(`/api/competitions/${COMP}/export?format=iof30&status=Provisional`);
    assert.deepEqual(leaked(results), []);
    assert.ok(results.includes('<PersonResult>'));
    const starts = await get(`/api/competitions/${COMP}/export/startlist`);
    assert.deepEqual(leaked(starts), []);
    assert.ok(starts.includes('<PersonStart>'));
  });

  test('MeOS MIP', async () => {
    const body = await get('/mip?lastid=0');
    assert.deepEqual(leaked(body), []);
    assert.ok(body.includes('Öppen'));
  });

  test('liveresultat push', () => {
    const state = app.projectionStore.recomputeNow(COMP);
    assert.ok(state);
    const sent = JSON.stringify(
      buildUpload({
        state,
        date: DATE,
        clockOffsetMin: 120,
        classes: liveresultatClasses(handle, COMP),
      })
    );
    assert.deepEqual(leaked(sent), []);
    assert.ok(sent.includes('Synliga OK'));
  });

  test('WebSocket results_full to a results screen', async () => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const frame = new Promise<string>((resolve) => {
      ws.on('message', (data: Buffer) => {
        const text = data.toString('utf8');
        if (text.includes('results_full')) resolve(text);
      });
    });
    ws.send(JSON.stringify({ type: 'hello', channels: [resultsChannel(COMP)], last_seen_seq: 0 }));
    const text = await frame;
    ws.close();
    assert.deepEqual(leaked(text), []);
    assert.ok(text.includes(PROTECTED_NAME));
    assert.ok(!text.includes('pending_unknown_cards'));
  });

  test('the secretariat screens keep the real name', async () => {
    const list = await get(`/api/competitions/${COMP}/competitors`);
    assert.ok(list.includes('Hemligsson, Pia'));
    const readout = await get(`/api/competitions/${COMP}/readout`);
    assert.ok(readout.includes('Hemligsson, Pia'));
  });
});

describe('protecting a runner reaches the cached public results at once', () => {
  test('the next public read after 200 hides the name, with the default debounce', async () => {
    const handle = openDatabase(':memory:');
    // The default 50 ms debounce: the cache is stale until it fires.
    const app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
    });
    try {
      const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
      run(
        `INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, 'C', ?, 0)`,
        COMP,
        DATE
      );
      run(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, 'H21')`, CLS, COMP);
      run(
        `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number) VALUES ('p1', ?, 'Hemligsson, Pia', 'Skyddade OK', ?, 9000001)`,
        COMP,
        CLS
      );
      const results = async () =>
        (await app.inject({ method: 'GET', url: `/api/competitions/${COMP}/results` })).body;
      assert.notDeepEqual(leaked(await results()), [], 'the cache is primed with the name');
      const flag = await app.inject({
        method: 'PATCH',
        url: '/api/competitors/p1/profile',
        payload: { protected: true },
      });
      assert.equal(flag.statusCode, 200, flag.body);
      assert.deepEqual(leaked(await results()), []);
    } finally {
      await app.close();
      handle.close();
    }
  });
});
