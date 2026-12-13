// Authored for lool. Not ported from upstream.
//
// DELETE /api/competitions/:id — a competition made by mistake goes away
// with its set-up; one with events never does (ADR-0003).

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { liveresultatPwdKey, resolveSecret } from '../config/secrets.ts';

let app: FastifyInstance;
let handle: DbHandle;

beforeEach(async () => {
  handle = openDatabase(':memory:');
  app = await buildServer({ logger: false, dbHandle: handle, nodeId: ensureNodeId(handle) });
});
afterEach(async () => {
  await app.close();
  handle.close();
});

const TABLES = [
  'competitions',
  'classes',
  'controls',
  'courses',
  'course_controls',
  'competitors',
  'hired_cards',
  'course_replacements',
  'event_codes',
];
const count = (table: string): number =>
  (handle.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

/** A competition with one row in every table that hangs on it. */
async function setUp(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/competitions',
    payload: { name: 'Fel tävling', date: '2026-12-12' },
  });
  const { id } = res.json() as { id: string };
  handle.sqlite.exec(`
    INSERT INTO classes (id, competition_id, name) VALUES ('k', '${id}', 'H21');
    INSERT INTO controls (id, competition_id, code) VALUES ('c', '${id}', 31);
    INSERT INTO courses (id, competition_id, name, class_id) VALUES ('b', '${id}', 'A', 'k');
    UPDATE classes SET course_id = 'b';
    INSERT INTO course_controls (id, course_id, control_id, order_idx) VALUES ('cc', 'b', 'c', 0);
    INSERT INTO competitors (id, competition_id, name, class_id, consent_status)
      VALUES ('p', '${id}', 'Test Löpare', 'k', 'pending_first_read');
    INSERT INTO hired_cards (competition_id, card_number, marked_at_ms)
      VALUES ('${id}', 8000001, 0);
    INSERT INTO course_replacements (id, competition_id, course_id, control_code, alternative_code)
      VALUES ('r', '${id}', 'b', 31, 32);
    INSERT INTO event_codes (id, competition_id, code, created_at_ms, expires_at_ms, role)
      VALUES ('e', '${id}', '1234', 0, 1, 'secretariat');
  `);
  return id;
}

const del = (id: string) => app.inject({ method: 'DELETE', url: `/api/competitions/${id}` });
const listed = async (id: string) =>
  (
    (await app.inject({ url: '/api/competitions' })).json() as {
      competitions: Array<{ id: string; deletable?: boolean }>;
    }
  ).competitions.find((c) => c.id === id);

test('a competition with no events goes, with everything set up in it', async () => {
  const id = await setUp();
  await app.inject({
    method: 'POST',
    url: '/api/sessions/active-competition',
    payload: { competition_id: id },
  });
  assert.equal((await listed(id))?.deletable, true);
  const res = await del(id);
  assert.equal(res.statusCode, 204, res.body);
  for (const t of TABLES) assert.equal(count(t), 0, t);
  // The next card read must not point at a competition that is gone.
  assert.deepEqual((await app.inject({ url: '/api/sessions/active-competition' })).json(), {
    competition_id: null,
  });
  assert.equal((await del(id)).statusCode, 404);
});

test('a competition with events stays, and its log is untouched', async () => {
  const id = await setUp();
  await app.inject({ method: 'POST', url: `/api/competitions/${id}/start-race` });
  const events = count('events');
  assert.equal((await listed(id))?.deletable, false);
  const res = await del(id);
  assert.equal(res.statusCode, 409, res.body);
  assert.deepEqual(res.json(), { error: 'competition_has_events' });
  assert.equal(count('competitions'), 1);
  assert.equal(count('classes'), 1);
  assert.equal(count('events'), events);
});

test('a competition under an evidence hold stays (ADR-0006)', async () => {
  const id = await setUp();
  const held = await app.inject({
    method: 'PUT',
    url: `/api/competitions/${id}/retention-hold`,
    payload: { hold: true, reason: 'protest' },
  });
  assert.equal(held.statusCode, 200, held.body);
  assert.equal((await listed(id))?.deletable, false);
  const res = await del(id);
  assert.equal(res.statusCode, 409, res.body);
  assert.deepEqual(res.json(), { error: 'retention_hold' });
  assert.equal(count('competitions'), 1);
});

test('the liveresultat password and the cached results go too', async () => {
  const id = await setUp();
  const key = liveresultatPwdKey(id);
  handle.secrets.set(key, 'test-pwd');
  await app.inject({ url: `/api/competitions/${id}/results` });
  assert.ok(app.projectionStore.get(id));
  assert.equal((await del(id)).statusCode, 204);
  assert.equal(resolveSecret(handle, key), undefined);
  assert.equal(app.projectionStore.get(id), null);
});

test('a check-unit read keeps the competition: the in-forest list needs it', async () => {
  const id = await setUp();
  handle.sqlite.exec(`UPDATE competitions SET checkunit_cards = '[8000001]'`);
  assert.equal((await listed(id))?.deletable, false);
  const res = await del(id);
  assert.equal(res.statusCode, 409, res.body);
  assert.equal(count('competitors'), 1);
});

test('if the password cannot be removed nothing is deleted, so it can be tried again', async () => {
  const id = await setUp();
  const set = handle.secrets.set;
  handle.secrets.set = () => {
    throw new Error('disk full');
  };
  assert.equal((await del(id)).statusCode, 500);
  assert.equal(count('competitions'), 1);
  handle.secrets.set = set;
  assert.equal((await del(id)).statusCode, 204);
});

test('only the operator machine is offered the delete', async () => {
  const id = await setUp();
  const res = await app.inject({ url: '/api/competitions', remoteAddress: '192.168.1.50' });
  const { competitions } = res.json() as {
    competitions: Array<{ id: string; deletable: boolean }>;
  };
  assert.equal(competitions.find((c) => c.id === id)?.deletable, false);
});

test('only the operator machine deletes (ADR-0007)', async () => {
  const id = await setUp();
  const res = await app.inject({
    method: 'DELETE',
    url: `/api/competitions/${id}`,
    remoteAddress: '192.168.1.50',
    headers: { origin: 'http://localhost' },
  });
  assert.equal(res.statusCode, 403, res.body);
  assert.deepEqual(res.json(), { error: 'operator_only' });
  assert.equal(count('competitions'), 1);
});
