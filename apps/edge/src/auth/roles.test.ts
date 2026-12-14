// Authored for lool. Not ported from upstream.
//
// Roles on event codes (ADR-0007): a code is made for `registration` or
// `secretariat`, chosen explicitly. A registration code may register,
// bind cards, handle hired cards and view the readout; changing results or
// timing, the draw, the race phase, integrations and result-affecting
// settings need a secretariat code (or the operator machine). The role is
// read from the database on every request.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { PatchProfileSchema } from '../routes/competitors.ts';

const COMP = '00000000-0000-4000-8000-0000000000c2';
const CLS = '00000000-0000-4000-8000-0000000000a2';
const RUNNER = '00000000-0000-4000-8000-0000000000b2';
const C = `/api/competitions/${COMP}`;
let ip = 0;

describe('event code roles', () => {
  let app: FastifyInstance;
  let handle: DbHandle;

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    app = await buildServer({ logger: false, dbHandle: handle, nodeId: ensureNodeId(handle) });
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, 'C', '2099-12-31', 0)`,
      COMP
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, 'H21')`, CLS, COMP);
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id, card_number) VALUES (?, ?, 'Anna', ?, 9000001)`,
      RUNNER,
      COMP,
      CLS
    );
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const makeCode = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `${C}/event-codes`, remoteAddress: '127.0.0.1', payload });

  /** A LAN helper's cookie for a fresh code of this role. */
  const cookieFor = async (role: string): Promise<{ cookie: string; codeId: string }> => {
    const gen = await makeCode({ role });
    assert.equal(gen.statusCode, 201, gen.body);
    const login = await app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: `10.1.0.${++ip}`,
      headers: { origin: 'http://localhost' },
      payload: { competition_id: COMP, code: gen.json<{ code: string }>().code },
    });
    assert.equal(login.statusCode, 200);
    const set = login.headers['set-cookie'];
    const first = Array.isArray(set) ? set[0]! : String(set);
    return { cookie: first.split(';')[0]!, codeId: gen.json<{ id: string }>().id };
  };

  const asHelper = (cookie: string, method: string, url: string, payload?: object) =>
    app.inject({
      method: method as 'POST',
      url,
      remoteAddress: '10.2.0.1',
      headers: { origin: 'http://localhost', cookie },
      ...(payload !== undefined ? { payload } : {}),
    });

  test('a code needs an explicit role; the role is in the list and in the event', async () => {
    assert.equal((await makeCode({})).statusCode, 400);
    assert.equal((await makeCode({ role: 'admin' })).statusCode, 400);
    const made = await makeCode({ role: 'registration' });
    assert.equal(made.statusCode, 201);
    assert.equal(made.json<{ role: string }>().role, 'registration');
    const list = await app.inject({
      method: 'GET',
      url: `${C}/event-codes`,
      remoteAddress: '127.0.0.1',
    });
    assert.equal(list.json<{ codes: Array<{ role: string }> }>().codes[0]!.role, 'registration');
    const ev = handle.sqlite
      .prepare(`SELECT payload FROM events WHERE event_type = 'event_code_created'`)
      .get() as { payload: string };
    assert.equal((JSON.parse(ev.payload) as { role: string }).role, 'registration');
  });

  // Every route here changes results, timing or result-affecting settings.
  const secretariatOnly: Array<[string, string, object?]> = [
    ['POST', `${C}/start-race`],
    ['POST', `${C}/reset-race`],
    ['POST', `${C}/competitors/${RUNNER}/status`, { status: 'DNS', reason: 'x' }],
    ['POST', `${C}/competitors/${RUNNER}/manual-punch`, { control_code: 31, reason: 'x' }],
    [
      'POST',
      `${C}/competitors/${RUNNER}/manual-finish`,
      { finish_ms: 4_000_000_000_000, reason: 'x' },
    ],
    ['POST', `${C}/competitors/${RUNNER}/time-addition`, { minutes: 1, reason: 'x' }],
    ['POST', `${C}/competitors/${RUNNER}/void-leg`, { control_code: 31, reason: 'x' }],
    ['PATCH', `${C}/competitors/${RUNNER}/start-time`, { start_time_ms: null }],
    ['POST', `${C}/voided-controls/31`],
    ['POST', `${C}/lottning/${CLS}`, {}],
    ['POST', `${C}/start-times/undo`, { node_id: 'n', local_seq: 1 }],
    ['POST', `${C}/unread-dns`],
    ['POST', `${C}/station-clock/check`],
    ['POST', `${C}/station-clock/set`],
    ['POST', `${C}/station-clock/probe`],
    ['POST', `${C}/station-clock/round`],
    ['POST', `${C}/eventor/push-results`],
    ['PATCH', `${C}/liveresultat/credentials`, { liveresultat_id: '1', liveresultat_pwd: 'x' }],
    ['PATCH', C, { name: 'Ny' }],
    ['PATCH', `${C}/max-time`, { max_time_sec: 3600 }],
    ['POST', `${C}/classes`, { name: 'D21' }],
    ['PATCH', `${C}/classes/${CLS}`, { name: 'H21K' }],
    ['POST', `${C}/courses`, { name: 'B' }],
    ['PUT', `${C}/retention-hold`, { hold: true, reason: 'x' }],
    ['PATCH', `/api/competitors/${RUNNER}/profile`, { protected: true }],
  ];

  test('a registration code is refused every result or timing change', async () => {
    const { cookie } = await cookieFor('registration');
    for (const [method, url, body] of secretariatOnly) {
      const res = await asHelper(cookie, method, url, body);
      assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'secretariat_required', `${method} ${url}`);
    }
    const written = handle.sqlite
      .prepare(`SELECT COUNT(*) AS n FROM events WHERE event_type NOT LIKE 'event_code_%'`)
      .get() as { n: number };
    assert.equal(written.n, 0);
  });

  test('a secretariat code passes the role check on the same routes', async () => {
    const { cookie } = await cookieFor('secretariat');
    for (const [method, url, body] of secretariatOnly) {
      const res = await asHelper(cookie, method, url, body);
      assert.notEqual(
        res.statusCode === 403 ? res.json<{ error: string }>().error : '',
        'secretariat_required',
        `${method} ${url}`
      );
      assert.notEqual(res.statusCode, 403, `${method} ${url}: ${res.body}`);
    }
  });

  test('a registration code registers, binds cards, handles hired cards and reads the readout', async () => {
    const { cookie } = await cookieFor('registration');
    const walkUp = await asHelper(cookie, 'POST', '/api/competitors', {
      competition_id: COMP,
      name: 'Bo Direkt',
      class_id: CLS,
      card_number: 9000002,
      consent: true,
    });
    assert.equal(walkUp.statusCode, 201, walkUp.body);
    const bind = await asHelper(cookie, 'PATCH', `/api/competitors/${RUNNER}/profile`, {
      card_number: 9000003,
    });
    assert.equal(bind.statusCode, 200, bind.body);
    const hired = await asHelper(cookie, 'PATCH', `${C}/hired-cards/9000003`, {
      contact_phone: '0701234567',
    });
    assert.notEqual(hired.statusCode, 403, hired.body);
    assert.equal((await asHelper(cookie, 'GET', `${C}/readout`)).statusCode, 200);
    assert.equal((await asHelper(cookie, 'GET', `${C}/hired-cards`)).statusCode, 200);
  });

  test('profile edit: registration may change only entry fields, every schema field decided', async () => {
    const { cookie } = await cookieFor('registration');
    const sample: Record<string, unknown> = {
      name: 'Anna B',
      club: 'OK Test',
      class_id: CLS,
      card_number: 9000005,
      bib: '12',
      paid_amount: 100,
      paid_method: 'cash',
      lose_result: {},
      protected: true,
    };
    // Everything else on the runner decides a result or a published name.
    const entryFields = ['name', 'club', 'card_number', 'bib', 'paid_amount', 'paid_method'];
    for (const field of Object.keys(PatchProfileSchema.shape)) {
      assert.ok(
        field in sample,
        `${field}: add a sample and decide whether registration may set it`
      );
      const res = await asHelper(cookie, 'PATCH', `/api/competitors/${RUNNER}/profile`, {
        [field]: sample[field],
      });
      if (entryFields.includes(field))
        assert.notEqual(res.statusCode, 403, `${field}: ${res.body}`);
      else assert.equal(res.json<{ error?: string }>().error, 'secretariat_required', field);
    }
  });

  /** Anna's card is read after the start: she is scored. */
  const score = (card: number) => {
    const started = 4_000_000_000_000;
    handle.sqlite
      .prepare(`UPDATE competitions SET race_started_at_ms = ? WHERE id = ?`)
      .run(started, COMP);
    insertEvent(
      handle,
      ensureNodeId(handle),
      'card_read',
      started + 1_800_000,
      {
        event_type: 'card_read',
        card_number: card,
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
  };

  test('a registration code cannot confirm taking a result away: card replacement', async () => {
    score(9000001);
    const { cookie } = await cookieFor('registration');
    const body = {
      competition_id: COMP,
      card_number: 9000009,
      replace_card_for_competitor_id: RUNNER,
    };
    const refused = await asHelper(cookie, 'POST', '/api/competitors', body);
    assert.equal(refused.statusCode, 409, refused.body);
    const echo = { ...body, lose_result: refused.json<{ lose_result: object }>().lose_result };
    const res = await asHelper(cookie, 'POST', '/api/competitors', echo);
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json<{ error: string }>().error, 'secretariat_required');
    const { cookie: secretariat } = await cookieFor('secretariat');
    assert.equal((await asHelper(secretariat, 'POST', '/api/competitors', echo)).statusCode, 200);
  });

  test('a registration code cannot confirm taking a result away: card-bind undo', async () => {
    const { cookie } = await cookieFor('registration');
    const changed = await asHelper(cookie, 'POST', '/api/competitors', {
      competition_id: COMP,
      card_number: 9000002,
      replace_card_for_competitor_id: RUNNER,
    });
    assert.equal(changed.statusCode, 200, changed.body);
    const ref = changed.json<{ card_event: { node_id: string; local_seq: number } }>().card_event;
    score(9000002);
    const undo = { node_id: ref.node_id, local_seq: ref.local_seq };
    const refused = await asHelper(cookie, 'POST', `${C}/card-binds/undo`, undo);
    assert.equal(refused.statusCode, 409, refused.body);
    const echo = { ...undo, lose_result: refused.json<{ lose_result: object }>().lose_result };
    const res = await asHelper(cookie, 'POST', `${C}/card-binds/undo`, echo);
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json<{ error: string }>().error, 'secretariat_required');
  });

  test('the role is read on every request: a code changed in the database applies at once', async () => {
    const { cookie, codeId } = await cookieFor('secretariat');
    handle.sqlite.prepare(`UPDATE event_codes SET role = 'registration' WHERE id = ?`).run(codeId);
    const res = await asHelper(cookie, 'POST', `${C}/start-race`);
    assert.equal(res.statusCode, 403);
  });

  test('the operator machine needs no code for any of them', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${C}/start-race`,
      remoteAddress: '127.0.0.1',
    });
    assert.notEqual(res.statusCode, 403);
  });
});
