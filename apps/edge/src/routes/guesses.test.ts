// Authored for lool. Not ported from upstream.
//
// The "Gissa din tid" form (ADR-0019): its settings on the competition and
// the classes, and the public list of who may guess.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { GuessEntrantDTO, GuessResultsDTO } from '@lool-ing/shared-types';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { PROTECTED_NAME } from '../privacy/protectedIdentity.ts';

const COMP = 'comp-guess';
const R = `/api/competitions/${COMP}`;
const LAN = '192.168.1.50';

describe('guess-your-time form', () => {
  let app: FastifyInstance;
  let handle: DbHandle;

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    const nodeId = ensureNodeId(handle);
    app = await buildServer({ logger: false, dbHandle: handle, nodeId, projectionDebounceMs: 0 });
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, 'C', '2099-12-31', 0)`,
      COMP
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('kort', ?, 'Kort')`, COMP);
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('fika', ?, 'Bara fika')`, COMP);
    run(
      `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number) VALUES ('r1', ?, 'Bo Berg', 'OK Syd', 'kort', 9000001)`,
      COMP
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number, protected) VALUES ('r2', ?, 'Ada Al', 'OK Nord', 'kort', 9000002, 1)`,
      COMP
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, club, class_id) VALUES ('g1', ?, 'Cia Fika', NULL, 'fika')`,
      COMP
    );
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const patch = (url: string, payload: object) => app.inject({ method: 'PATCH', url, payload });
  const competition = async () =>
    (await app.inject({ method: 'GET', url: R })).json<{
      competition: Record<string, unknown>;
      classes: Array<Record<string, unknown>>;
    }>();
  const startRace = () =>
    handle.sqlite.prepare('UPDATE competitions SET race_started_at_ms = 1 WHERE id = ?').run(COMP);

  test('PATCH round-trips the form, the theme, the label and the reveal; the planned start is not patchable', async () => {
    assert.equal((await competition()).competition['results_revealed'], false);
    const res = await patch(R, {
      result_form: 'guess_time',
      theme: 'jul',
      worst_label: 'Bakom granen',
      results_revealed: true,
      planned_start_ms: 123,
    });
    assert.equal(res.statusCode, 200, res.body);
    const { competition: c } = await competition();
    assert.equal(c['result_form'], 'guess_time');
    assert.equal(c['theme'], 'jul');
    assert.equal(c['worst_label'], 'Bakom granen');
    assert.equal(c['results_revealed'], true);
    assert.equal(c['planned_start_ms'], null);

    // A blank label goes back to the default.
    assert.equal((await patch(R, { worst_label: '  ' })).statusCode, 200);
    assert.equal((await competition()).competition['worst_label'], null);
  });

  test('an unknown form or theme, or a reveal that is not true or false → 400', async () => {
    assert.equal((await patch(R, { result_form: 'guess' })).statusCode, 400);
    assert.equal((await patch(R, { theme: 'easter' })).statusCode, 400);
    assert.equal((await patch(R, { results_revealed: 'yes' })).statusCode, 400);
  });

  test('PATCH class round-trips guesses and counts_worst, shown by both class lists', async () => {
    const res = await patch(`${R}/classes/fika`, { guesses: false, counts_worst: false });
    assert.equal(res.statusCode, 200, res.body);
    const fromCompetition = (await competition()).classes.find((c) => c['id'] === 'fika');
    assert.equal(fromCompetition?.['guesses'], false);
    assert.equal(fromCompetition?.['counts_worst'], false);
    const list = (await app.inject({ method: 'GET', url: `${R}/classes` })).json<{
      classes: Array<Record<string, unknown>>;
    }>();
    const kort = list.classes.find((c) => c['id'] === 'kort');
    assert.equal(kort?.['guesses'], true);
    assert.equal(kort?.['counts_worst'], true);
  });

  test('after the race start the form and the class rules are locked; theme, label and reveal are not', async () => {
    await patch(R, { result_form: 'guess_time' });
    startRace();
    const form = await patch(R, { result_form: 'standard' });
    assert.equal(form.statusCode, 409, form.body);
    assert.equal(form.json<{ error: string }>().error, 'race_started');
    // The same value again is not a change.
    assert.equal((await patch(R, { result_form: 'guess_time', theme: 'jul' })).statusCode, 200);
    assert.equal((await patch(R, { worst_label: 'Sist i spåret' })).statusCode, 200);
    // The prize-giving reveals the results after the race, and may hide them again.
    assert.equal((await patch(R, { results_revealed: true })).statusCode, 200);
    assert.equal((await competition()).competition['results_revealed'], true);
    assert.equal((await patch(R, { results_revealed: false })).statusCode, 200);
    assert.equal((await competition()).competition['results_revealed'], false);

    const cls = await patch(`${R}/classes/kort`, { counts_worst: false });
    assert.equal(cls.statusCode, 409, cls.body);
    assert.equal(cls.json<{ error: string }>().error, 'race_started');
    assert.equal((await patch(`${R}/classes/kort`, { guesses: false })).statusCode, 409);
    assert.equal((await patch(`${R}/classes/kort`, { guesses: true })).statusCode, 200);
  });

  test('the prize rules default to the old ones and change until the results are revealed, after the start too', async () => {
    const rules = async () => {
      const c = (await competition()).competition;
      return [c['organiser_rule'], c['organiser_scope'], c['winner_scope']];
    };
    assert.deepEqual(await rules(), ['furthest', 'class', 'class']);
    await patch(R, { result_form: 'guess_time' });
    startRace();
    const change = { organiser_rule: 'closest', organiser_scope: 'race', winner_scope: 'race' };
    assert.equal((await patch(R, change)).statusCode, 200);
    assert.deepEqual(await rules(), ['closest', 'race', 'race']);
    assert.equal((await patch(R, { organiser_rule: 'lottad' })).statusCode, 400);

    // Once everyone has seen who it is, the rule stands.
    await patch(R, { results_revealed: true });
    const late = await patch(R, { organiser_rule: 'none' });
    assert.equal(late.statusCode, 409, late.body);
    assert.equal(late.json<{ error: string }>().error, 'results_revealed');
    // The same value again is not a change, and hidden again it can change.
    assert.equal((await patch(R, { organiser_rule: 'closest' })).statusCode, 200);
    await patch(R, { results_revealed: false });
    assert.equal((await patch(R, { organiser_rule: 'none' })).statusCode, 200);
  });

  test('guess-entrants: public, masked, fika guests marked, empty unless the form is on', async () => {
    const entrants = async () => {
      const res = await app.inject({
        method: 'GET',
        url: `${R}/guess-entrants`,
        remoteAddress: LAN,
      });
      assert.equal(res.statusCode, 200, res.body);
      return res.json<GuessEntrantDTO[]>();
    };
    assert.deepEqual(await entrants(), []);

    await patch(R, { result_form: 'guess_time' });
    await patch(`${R}/classes/fika`, { guesses: false });
    // A second protected runner, whose real name sorts first: masked names
    // tie, and the tie must not follow the real names.
    handle.sqlite
      .prepare(
        `INSERT INTO competitors (id, competition_id, name, club, class_id, protected) VALUES ('r3', ?, 'Aa Ab', NULL, 'kort', 1)`
      )
      .run(COMP);
    assert.deepEqual(await entrants(), [
      {
        competitor_id: 'g1',
        name: 'Cia Fika',
        club: null,
        class_id: 'fika',
        class_name: 'Bara fika',
        fika: true,
      },
      {
        competitor_id: 'r1',
        name: 'Bo Berg',
        club: 'OK Syd',
        class_id: 'kort',
        class_name: 'Kort',
      },
      {
        competitor_id: 'r2',
        name: PROTECTED_NAME,
        club: null,
        class_id: 'kort',
        class_name: 'Kort',
      },
      {
        competitor_id: 'r3',
        name: PROTECTED_NAME,
        club: null,
        class_id: 'kort',
        class_name: 'Kort',
      },
    ]);
  });

  test('guess-entrants of an unknown competition → 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/competitions/nope/guess-entrants' });
    assert.equal(res.statusCode, 404);
  });

  // --- Guesses as events -------------------------------------------------

  type Ref = { node_id: string; local_seq: number };
  const guessOn = () => patch(R, { result_form: 'guess_time' });
  const guess = (payload: object) => app.inject({ method: 'POST', url: `${R}/guesses`, payload });
  const undo = (payload: object) =>
    app.inject({ method: 'POST', url: `${R}/guesses/undo`, payload });
  const desk = async (card: number) => {
    const res = await app.inject({ method: 'GET', url: `${R}/guess-desk?card=${card}` });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<{
      competitor: { id: string; name: string; class_name: string; guesses: boolean } | null;
      guess_ms: number | null;
      draft_ms: number | null;
    }>();
  };
  const saved = async (payload: object): Promise<Ref> => {
    const res = await guess(payload);
    assert.equal(res.statusCode, 201, res.body);
    return res.json<Ref>();
  };

  test('two guesses give the latest; undo goes back one guess at a time', async () => {
    await guessOn();
    const first = await saved({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    const second = await saved({ competitor_id: 'r1', guess_ms: 35 * 60_000 });
    assert.equal((await desk(9000001)).guess_ms, 35 * 60_000);

    const back = await undo(second);
    assert.equal(back.statusCode, 201, back.body);
    assert.equal(back.json<{ guess_ms: number | null }>().guess_ms, 32 * 60_000);
    assert.equal((await desk(9000001)).guess_ms, 32 * 60_000);
    // The undone guess is no longer the latest; undoing it again changes nothing.
    assert.equal((await undo(second)).statusCode, 409);

    assert.equal((await undo(first)).statusCode, 201);
    assert.equal((await desk(9000001)).guess_ms, null);
  });

  test('only the latest guess can be undone', async () => {
    await guessOn();
    const first = await saved({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    await saved({ competitor_id: 'r1', guess_ms: 35 * 60_000 });
    const stale = await undo(first);
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json<{ error: string }>().error, 'stale_undo');
    assert.equal((await undo({ node_id: 'x', local_seq: 999 })).statusCode, 404);
  });

  test('a guess outside 1:00–4:00:00, for a fika guest or an unknown runner is refused', async () => {
    await guessOn();
    await patch(`${R}/classes/fika`, { guesses: false });
    assert.equal((await guess({ competitor_id: 'r1', guess_ms: 59_000 })).statusCode, 400);
    assert.equal(
      (await guess({ competitor_id: 'r1', guess_ms: 4 * 3_600_000 + 1000 })).statusCode,
      400
    );
    assert.equal((await guess({ competitor_id: 'r1', guess_ms: 61_500 })).statusCode, 400);
    const fika = await guess({ competitor_id: 'g1', guess_ms: 30 * 60_000 });
    assert.equal(fika.statusCode, 409, fika.body);
    assert.equal(fika.json<{ error: string }>().error, 'not_guessing');
    assert.equal((await guess({ competitor_id: 'nobody', guess_ms: 30 * 60_000 })).statusCode, 404);
    // Without the form, nobody guesses.
    await patch(R, { result_form: 'standard' });
    assert.equal((await guess({ competitor_id: 'r1', guess_ms: 30 * 60_000 })).statusCode, 409);
  });

  test('after the race start only the operator machine changes a guess, with a reason', async () => {
    await guessOn();
    const before = await saved({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    startRace();
    const locked = await guess({ competitor_id: 'r1', guess_ms: 40 * 60_000 });
    assert.equal(locked.statusCode, 409, locked.body);
    assert.equal(locked.json<{ error: string }>().error, 'guess_locked');
    assert.equal((await undo(before)).statusCode, 409);

    // A secretariat code on another machine is not the operator.
    const gen = await app.inject({
      method: 'POST',
      url: `${R}/event-codes`,
      payload: { role: 'secretariat' },
    });
    assert.equal(gen.statusCode, 201, gen.body);
    const login = await app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.1.0.7',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: COMP, code: gen.json<{ code: string }>().code },
    });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const helper = await app.inject({
      method: 'POST',
      url: `${R}/guesses`,
      remoteAddress: '10.1.0.7',
      headers: { origin: 'http://localhost', cookie },
      payload: { competitor_id: 'r1', guess_ms: 40 * 60_000, reason: 'Fel inmatat' },
    });
    assert.equal(helper.statusCode, 409, helper.body);

    const fixed = await saved({
      competitor_id: 'r1',
      guess_ms: 40 * 60_000,
      reason: 'Fel inmatat',
    });
    assert.equal((await desk(9000001)).guess_ms, 40 * 60_000);
    const row = handle.sqlite
      .prepare('SELECT payload, actor FROM events WHERE node_id = ? AND local_seq = ?')
      .get(fixed.node_id, fixed.local_seq) as { payload: string; actor: string };
    assert.equal(JSON.parse(row.payload).reason, 'Fel inmatat');
    assert.equal(row.actor, 'local');
    assert.equal((await undo({ ...fixed, reason: 'Ångrar' })).statusCode, 201);
    assert.equal((await desk(9000001)).guess_ms, 32 * 60_000);
  });

  test('GET guesses: every runner of a guessing class with the guess in force, real names, staff only', async () => {
    await guessOn();
    await patch(`${R}/classes/fika`, { guesses: false });
    await saved({ competitor_id: 'r1', guess_ms: 31 * 60_000 });
    await saved({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    const res = await app.inject({ method: 'GET', url: `${R}/guesses` });
    assert.equal(res.statusCode, 200, res.body);
    const runners = res.json<{
      runners: Array<{ competitor_id: string; name: string; guess_ms: number | null }>;
    }>().runners;
    // The fika guest is listed too, never with a time guess.
    assert.deepEqual(runners.map((r) => [r.competitor_id, r.guess_ms]).sort(), [
      ['g1', null],
      ['r1', 32 * 60_000],
      ['r2', null],
    ]);
    assert.equal(runners.find((r) => r.competitor_id === 'r2')!.name, 'Ada Al');
    const lan = await app.inject({ method: 'GET', url: `${R}/guesses`, remoteAddress: LAN });
    assert.equal(lan.statusCode, 403);
  });

  test('GET guesses: the web draft of each runner without a guess, never of one not in the competition; no public route carries it', async () => {
    await guessOn();
    await patch(`${R}/classes/fika`, { guesses: false });
    await saved({ competitor_id: 'r1', guess_ms: 33 * 60_000 });
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-pre-guess-'));
    const file = path.join(dir, 'pre-guesses.json');
    const savedEnv = process.env['LOOL_PRE_GUESS_FILE'];
    process.env['LOOL_PRE_GUESS_FILE'] = file;
    // Odd values, so a leak shows: a guess and a time it came in.
    const AT = 1_797_001_234_567;
    writeFileSync(
      file,
      JSON.stringify({
        r1: { guess_ms: 31 * 60_000 + 7_000, at_ms: AT },
        r2: { guess_ms: 32 * 60_000 + 13_000, at_ms: AT + 1 },
        ghost: { guess_ms: 29 * 60_000 + 11_000, at_ms: AT + 2 },
      })
    );
    try {
      const res = await app.inject({ method: 'GET', url: `${R}/guesses` });
      assert.equal(res.statusCode, 200, res.body);
      const runners = res.json<{
        runners: Array<{
          competitor_id: string;
          guess_ms: number | null;
          draft: { guess_ms: number; at_ms: number | null } | null;
        }>;
      }>().runners;
      // r1 has a desk guess, so the draft is done with; r2 waits.
      assert.deepEqual(runners.map((r) => [r.competitor_id, r.guess_ms, r.draft]).sort(), [
        ['g1', null, null],
        ['r1', 33 * 60_000, null],
        ['r2', null, { guess_ms: 32 * 60_000 + 13_000, at_ms: AT + 1 }],
      ]);
      assert.ok(!res.body.includes('ghost'));
      // Staff only, and no public read has a draft.
      const lan = await app.inject({ method: 'GET', url: `${R}/guesses`, remoteAddress: LAN });
      assert.equal(lan.statusCode, 403);
      for (const url of [
        '/api/competitions',
        R,
        `${R}/results`,
        `${R}/speaker`,
        `${R}/guess-entrants`,
        `${R}/guess-results`,
        `${R}/fika-board`,
      ]) {
        const pub = await app.inject({ method: 'GET', url, remoteAddress: LAN });
        assert.equal(pub.statusCode, 200, `${url}: ${pub.body}`);
        for (const leak of ['draft', String(32 * 60_000 + 13_000), String(AT + 1)])
          assert.ok(!pub.body.includes(leak), `${url} carries ${leak}`);
      }
    } finally {
      if (savedEnv === undefined) delete process.env['LOOL_PRE_GUESS_FILE'];
      else process.env['LOOL_PRE_GUESS_FILE'] = savedEnv;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const fikaOn = async () => {
    await guessOn();
    await patch(`${R}/classes/fika`, { guesses: false });
  };
  const full = async () =>
    (await app.inject({ method: 'GET', url: `${R}/guess-results/full` })).json<GuessResultsDTO>();
  const staffRow = async (id: string) =>
    (await app.inject({ method: 'GET', url: `${R}/guesses` }))
      .json<{ runners: Array<Record<string, unknown>> }>()
      .runners.find((r) => r['competitor_id'] === id)!;

  test('a fika guest guesses a count, never a time; a runner never a count', async () => {
    await fikaOn();
    for (const payload of [
      { competitor_id: 'g1', guess_ms: 30 * 60_000 },
      { competitor_id: 'r1', fika_count: 8 },
    ])
      assert.equal((await guess(payload)).statusCode, 409, JSON.stringify(payload));
    for (const fika_count of [0, 1000, 2.5])
      assert.equal((await guess({ competitor_id: 'g1', fika_count })).statusCode, 400);
    assert.equal(
      (await guess({ competitor_id: 'g1', fika_count: 8, guess_ms: 60_000 })).statusCode,
      400
    );

    await saved({ competitor_id: 'g1', fika_count: 999 });
    await saved({ competitor_id: 'g1', fika_count: 8 });
    const second = await saved({ competitor_id: 'g1', fika_count: 11 });
    assert.equal((await staffRow('g1'))['fika_count'], 11);
    assert.deepEqual((await full()).fika_guesses, [{ competitor_id: 'g1', fika_count: 11 }]);
    const undone = await undo(second);
    assert.equal(undone.statusCode, 201, undone.body);
    assert.equal(undone.json<{ fika_count: number }>().fika_count, 8);
    assert.equal((await staffRow('g1'))['fika_count'], 8);
    // No time result and no place on any list for the guest.
    const r = await full();
    assert.deepEqual(r.classes.find((c) => c.id === 'fika')!.finished, []);
    assert.deepEqual(r.organisers, []);
  });

  test('a withdrawn fika guest is not asked to guess; a body that is no object is refused', async () => {
    await fikaOn();
    const res = await app.inject({
      method: 'POST',
      url: `${R}/competitors/g1/status`,
      payload: { status: 'CANCEL', reason: 'prov' },
    });
    assert.ok(res.statusCode < 300, res.body);
    await new Promise((r) => setTimeout(r, 20));
    const entrants = await app.inject({ method: 'GET', url: `${R}/guess-entrants` });
    assert.ok(!entrants.body.includes('g1'), entrants.body);
    assert.equal(await staffRow('g1'), undefined);
    const raw = await app.inject({
      method: 'POST',
      url: `${R}/guesses`,
      headers: { 'content-type': 'application/json' },
      payload: '42',
    });
    assert.equal(raw.statusCode, 400, raw.body);
  });

  test('"Ej start" for everyone unread leaves the fika guests to guess', async () => {
    await fikaOn();
    const res = await app.inject({ method: 'POST', url: `${R}/unread-dns`, payload: {} });
    assert.equal(res.statusCode, 201, res.body);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await staffRow('g1'))?.['fika'], true);
  });

  test('a fika guess locks at the start like a time guess', async () => {
    await fikaOn();
    startRace();
    const res = await guess({ competitor_id: 'g1', fika_count: 8 });
    assert.equal(res.json<{ error: string }>().error, 'guess_locked');
  });

  test('a fika web draft waits at the desk; neither it nor the guess is on a public route', async () => {
    await fikaOn();
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-pre-guess-'));
    const file = path.join(dir, 'pre-guesses.json');
    const savedEnv = process.env['LOOL_PRE_GUESS_FILE'];
    process.env['LOOL_PRE_GUESS_FILE'] = file;
    writeFileSync(file, JSON.stringify({ g1: { fika_count: 77, at_ms: 5 } }));
    const noLeak = async () => {
      for (const url of [
        '/api/competitions',
        R,
        `${R}/results`,
        `${R}/speaker`,
        `${R}/guess-entrants`,
        `${R}/guess-results`,
        `${R}/fika-board`,
      ]) {
        const pub = await app.inject({ method: 'GET', url, remoteAddress: LAN });
        assert.equal(pub.statusCode, 200, `${url}: ${pub.body}`);
        assert.ok(!/fika_count|fika_guess|draft/.test(pub.body), `${url}: ${pub.body}`);
      }
    };
    try {
      assert.deepEqual((await staffRow('g1'))['draft'], { fika_count: 77, at_ms: 5 });
      await noLeak();
      await saved({ competitor_id: 'g1', fika_count: 66 });
      assert.equal((await staffRow('g1'))['draft'], null);
      await noLeak();
      // Revealed: still only on the staff results.
      await patch(R, { results_revealed: true });
      await noLeak();
      const lan = await app.inject({
        method: 'GET',
        url: `${R}/guess-results/full`,
        remoteAddress: LAN,
      });
      assert.equal(lan.statusCode, 403);
    } finally {
      if (savedEnv === undefined) delete process.env['LOOL_PRE_GUESS_FILE'];
      else process.env['LOOL_PRE_GUESS_FILE'] = savedEnv;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('guess-desk: the runner, the guess and a checked draft from the pre-guess file', async () => {
    await guessOn();
    await patch(`${R}/classes/fika`, { guesses: false });
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-pre-guess-'));
    const file = path.join(dir, 'pre-guesses.json');
    const saved_env = process.env['LOOL_PRE_GUESS_FILE'];
    process.env['LOOL_PRE_GUESS_FILE'] = file;
    try {
      // No file yet.
      assert.equal((await desk(9000001)).draft_ms, null);
      writeFileSync(
        file,
        JSON.stringify({
          r1: { guess_ms: 31 * 60_000, at_ms: 1 },
          r2: { guess_ms: 5 * 3_600_000, at_ms: 1 },
        })
      );
      const d = await desk(9000001);
      assert.deepEqual(d.competitor, {
        id: 'r1',
        name: 'Bo Berg',
        club: 'OK Syd',
        class_name: 'Kort',
        guesses: true,
      });
      assert.equal(d.guess_ms, null);
      assert.equal(d.draft_ms, 31 * 60_000);
      // Out of range: never offered.
      assert.equal((await desk(9000002)).draft_ms, null);
      // Once there is a desk guess, the draft is gone.
      await saved({ competitor_id: 'r1', guess_ms: 33 * 60_000 });
      assert.deepEqual(
        [(await desk(9000001)).guess_ms, (await desk(9000001)).draft_ms],
        [33 * 60_000, null]
      );
      // Moved to a fika class: no time guess at the desk, a count instead.
      await patch(`${R}/classes/kort`, { guesses: false });
      assert.deepEqual(
        [(await desk(9000001)).guess_ms, (await desk(9000001)).competitor],
        [
          null,
          {
            id: 'r1',
            name: 'Bo Berg',
            club: 'OK Syd',
            class_name: 'Kort',
            guesses: true,
            fika: true,
          },
        ]
      );
      await patch(`${R}/classes/kort`, { guesses: true });
      // A broken file is no draft.
      writeFileSync(file, '{ not json');
      assert.equal((await desk(9000002)).draft_ms, null);
    } finally {
      if (saved_env === undefined) delete process.env['LOOL_PRE_GUESS_FILE'];
      else process.env['LOOL_PRE_GUESS_FILE'] = saved_env;
      rmSync(dir, { recursive: true, force: true });
    }
    // An unknown card: no runner.
    assert.deepEqual(await desk(1234), { competitor: null, guess_ms: null, draft_ms: null });
    const lan = await app.inject({
      method: 'GET',
      url: `${R}/guess-desk?card=9000001`,
      remoteAddress: LAN,
    });
    assert.equal(lan.statusCode, 403);
  });
});
