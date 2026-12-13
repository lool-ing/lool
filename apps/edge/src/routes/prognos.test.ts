// Authored for lool. Not ported from upstream.
//
// The prognosis page's routes: staff only, the fetch runs in the
// background one call a second, and only unprotected runners and fika
// guests with an Eventor id are looked up. Eventor is always stubbed.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { PrognosDTO } from '@lool-ing/shared-types';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { setPrognosFetchForTest } from './prognos.ts';

const COMP = 'comp-prognos';
const R = `/api/competitions/${COMP}`;

/** Three OK races at 10:00 min/km over 3 km for whoever is asked. */
const eventorXml = (personId: string) =>
  `<ResultListList><ResultList><ClassResult>${[1, 2, 3]
    .map(
      () =>
        `<PersonResult><Person><PersonId>${personId}</PersonId></Person><Result><Time>30:00</Time><CompetitorStatus value="OK" /><KilometreTime>10:00</KilometreTime></Result></PersonResult>`
    )
    .join('')}</ClassResult></ResultList></ResultListList>`;

describe('prognos routes', () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let asked: string[];
  let failing: Set<string>;
  let pauses: number[];
  let now: number;
  let release: () => void;
  const SAVED_KEY = process.env['EVENTOR_API_KEY'];

  beforeEach(async () => {
    delete process.env['EVENTOR_API_KEY'];
    asked = [];
    failing = new Set(['403']);
    pauses = [];
    now = 0;
    let gate = Promise.resolve();
    release = () => {};
    setPrognosFetchForTest(
      (async (url: string) => {
        const id = new URL(url).searchParams.get('personId')!;
        asked.push(id);
        await gate;
        return failing.has(id) ? new Response('', { status: 500 }) : new Response(eventorXml(id));
      }) as typeof fetch,
      async (ms) => {
        pauses.push(ms);
        now += ms;
      },
      () => now
    );
    // Hold the first call until the test releases it.
    gate = new Promise((r) => (release = r));

    handle = openDatabase(':memory:');
    const nodeId = ensureNodeId(handle);
    app = await buildServer({ logger: false, dbHandle: handle, nodeId, projectionDebounceMs: 0 });
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms, result_form) VALUES (?, 'C', '2099-12-12', 0, 'guess_time')`,
      COMP
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('kort', ?, 'Kort')`, COMP);
    run(
      `INSERT INTO classes (id, competition_id, name, guesses) VALUES ('fika', ?, 'Fika', 0)`,
      COMP
    );
    run(
      `INSERT INTO courses (id, competition_id, name, class_id, length_m) VALUES ('c1', ?, 'Kort', 'kort', 3300)`,
      COMP
    );
    const add = (id: string, cls: string, personId: number | null, prot = 0) =>
      run(
        `INSERT INTO competitors (id, competition_id, name, club, class_id, eventor_person_id, protected) VALUES (?, ?, ?, 'OK Test', ?, ?, ?)`,
        id,
        COMP,
        `Löpare ${id}`,
        cls,
        personId,
        prot
      );
    add('r1', 'kort', 101);
    add('r2', 'kort', 403);
    add('r3', 'kort', null);
    add('p1', 'kort', 102, 1);
    add('g1', 'fika', 103);
  });
  afterEach(async () => {
    await app.close();
    handle.close();
    if (SAVED_KEY === undefined) delete process.env['EVENTOR_API_KEY'];
    else process.env['EVENTOR_API_KEY'] = SAVED_KEY;
  });

  const get = async () => {
    const res = await app.inject({ method: 'GET', url: `${R}/prognos` });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<PrognosDTO>();
  };
  const fetchNow = () => app.inject({ method: 'POST', url: `${R}/prognos/fetch` });
  const idle = async () => {
    for (let i = 0; i < 100 && (await get()).fetch.running; i++)
      await new Promise((r) => setImmediate(r));
  };

  test('staff only: no code from the LAN → 403, for the page and the fetch', async () => {
    for (const method of ['GET', 'POST'] as const) {
      const res = await app.inject({
        method,
        url: method === 'GET' ? `${R}/prognos` : `${R}/prognos/fetch`,
        remoteAddress: '192.168.1.50',
        headers: { origin: 'http://localhost' },
      });
      assert.equal(res.statusCode, 403, `${method}: ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'event_code_required', method);
    }
  });

  test('without an Eventor key the fetch answers 503 and asks nobody', async () => {
    const res = await fetchNow();
    assert.equal(res.statusCode, 503);
    assert.equal(res.json<{ error: string }>().error, 'eventor_no_key');
    assert.deepEqual(asked, []);
  });

  test('before a fetch every runner says why there is no prognosis', async () => {
    const page = await get();
    assert.deepEqual(Object.fromEntries(page.rows.map((r) => [r.competitor_id, r.missing])), {
      r1: 'not_fetched',
      r2: 'not_fetched',
      r3: 'no_eventor_id',
      p1: 'protected',
    });
    assert.equal(page.fetch.running, false);
  });

  test('the fetch runs in the background, a second apart, and fills the page', async () => {
    handle.secrets.set('EVENTOR_API_KEY', 'test-key');
    const res = await fetchNow();
    assert.equal(res.statusCode, 202, res.body);
    // The reply came back while the first call is still held.
    const during = await get();
    assert.equal(during.fetch.running, true);
    assert.equal(during.fetch.total, 3);
    // A second press while it runs starts nothing new.
    assert.equal((await fetchNow()).json<{ started: boolean }>().started, false);

    release();
    await idle();
    // Protected runners are never looked up.
    assert.deepEqual(asked.sort(), ['101', '103', '403']);
    assert.deepEqual(pauses, [1000, 1000], 'a second between calls');
    const page = await get();
    assert.deepEqual(page.fetch, {
      running: false,
      done: 3,
      total: 3,
      failed: 1,
      finished_at_ms: page.fetch.finished_at_ms,
    });
    // The course reaches the class by its class_id (the older link).
    const r1 = page.rows.find((r) => r.competitor_id === 'r1')!;
    assert.deepEqual(r1.prognos, {
      ms: 1_980_000,
      low_ms: 1_980_000,
      high_ms: 1_980_000,
      races: 3,
    });
    assert.equal(page.rows.find((r) => r.competitor_id === 'r2')!.missing, 'failed');

    // Fetching again asks only for the runner still missing; what was
    // fetched before stays, also while Eventor fails.
    failing.add('101');
    asked = [];
    assert.equal((await fetchNow()).statusCode, 202);
    await idle();
    assert.deepEqual(asked, ['403']);
    const again = await get();
    // The fika guest (103) is fetched too, for auto-fika.
    assert.deepEqual([again.fetch.done, again.fetch.total, again.fetch.failed], [3, 3, 1]);
    assert.equal(again.rows.find((r) => r.competitor_id === 'r1')!.prognos?.races, 3);

    // A new competition date is another year: the old runs no longer count.
    handle.sqlite.prepare(`UPDATE competitions SET date = '2099-06-01' WHERE id = ?`).run(COMP);
    const moved = await get();
    assert.equal(moved.rows.find((r) => r.competitor_id === 'r1')!.missing, 'not_fetched');
    assert.equal(moved.fetch.total, 0, 'nor are its counts');
  });

  test('a restart keeps what was fetched, and a new fetch asks only for runners still missing', async () => {
    handle.secrets.set('EVENTOR_API_KEY', 'test-key');
    assert.equal((await fetchNow()).statusCode, 202);
    release();
    await idle();
    assert.deepEqual(asked.sort(), ['101', '103', '403']);

    // A new process: nothing in memory, the same database.
    await app.close();
    asked = [];
    setPrognosFetchForTest(
      (async (url: string) => {
        const id = new URL(url).searchParams.get('personId')!;
        asked.push(id);
        return new Response(eventorXml(id));
      }) as typeof fetch,
      async () => {},
      () => 0
    );
    app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
      projectionDebounceMs: 0,
    });
    const after = await get();
    assert.equal(after.rows.find((r) => r.competitor_id === 'r1')!.prognos?.races, 3);
    assert.equal(after.rows.find((r) => r.competitor_id === 'r2')!.missing, 'failed');
    assert.deepEqual([after.fetch.done, after.fetch.total, after.fetch.failed], [3, 3, 1]);

    assert.equal((await fetchNow()).statusCode, 202);
    await idle();
    assert.deepEqual(asked, ['403'], 'r1 is not fetched again');
    assert.equal((await get()).rows.find((r) => r.competitor_id === 'r2')!.prognos?.races, 3);
  });

  test('a runner protected after the press is never looked up', async () => {
    handle.secrets.set('EVENTOR_API_KEY', 'test-key');
    assert.equal((await fetchNow()).statusCode, 202);
    // r1's call is held; r2 is protected before its turn.
    handle.sqlite.prepare(`UPDATE competitors SET protected = 1 WHERE id = 'r2'`).run();
    release();
    await idle();
    assert.deepEqual(asked, ['101', '103']);
  });

  test('a database error stops the fetch without taking the server down', async () => {
    handle.secrets.set('EVENTOR_API_KEY', 'test-key');
    assert.equal((await fetchNow()).statusCode, 202);
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      handle.sqlite.exec('ALTER TABLE competitors RENAME TO competitors_gone');
      release();
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
      handle.sqlite.exec('ALTER TABLE competitors_gone RENAME TO competitors');
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.deepEqual(unhandled, []);
    assert.equal((await get()).fetch.running, false);
  });

  test('the fika desk gets each guest a pace or none, never a protected one', async () => {
    const pace = async (headers = {}) =>
      app.inject({ method: 'GET', url: `${R}/prognos/fika`, ...headers });
    const paceBody = async () => {
      const { now_ms, ...rest } = (await pace()).json<{ now_ms: number }>();
      assert.ok(Math.abs(now_ms - Date.now()) < 60_000, 'the edge clock');
      return rest;
    };
    assert.deepEqual(await paceBody(), {
      race_started_at_ms: null,
      guests: [{ competitor_id: 'g1', pace_s_per_km: null }],
    });
    handle.secrets.set('EVENTOR_API_KEY', 'test-key');
    release();
    await fetchNow();
    await idle();
    handle.sqlite.prepare(`UPDATE competitions SET race_started_at_ms = 5 WHERE id = ?`).run(COMP);
    assert.deepEqual(await paceBody(), {
      race_started_at_ms: 5,
      guests: [{ competitor_id: 'g1', pace_s_per_km: 600 }],
    });
    // Protected since the fetch: the fetched races no longer count.
    handle.sqlite.prepare(`UPDATE competitors SET protected = 1 WHERE id = 'g1'`).run();
    assert.equal(
      (await pace()).json<{ guests: Array<{ pace_s_per_km: unknown }> }>().guests[0]!.pace_s_per_km,
      null
    );
    handle.sqlite
      .prepare(`UPDATE competitions SET result_form = 'standard' WHERE id = ?`)
      .run(COMP);
    assert.deepEqual((await pace()).json<{ guests: unknown[] }>().guests, []);
    const lan = await pace({
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
    });
    assert.equal(lan.statusCode, 403, lan.body);
  });

  test('no fetch for a standard competition or an impossible date', async () => {
    handle.secrets.set('EVENTOR_API_KEY', 'test-key');
    const setComp = (sql: string) => handle.sqlite.prepare(sql).run(COMP);
    setComp(`UPDATE competitions SET result_form = 'standard' WHERE id = ?`);
    assert.equal((await fetchNow()).json<{ error: string }>().error, 'not_guess_form');
    setComp(`UPDATE competitions SET result_form = 'guess_time', date = '2099-13-12' WHERE id = ?`);
    assert.equal((await fetchNow()).json<{ error: string }>().error, 'invalid_date');
    setComp(`UPDATE competitions SET date = '2099-02-31' WHERE id = ?`);
    assert.equal((await fetchNow()).json<{ error: string }>().error, 'invalid_date');
    setComp(`UPDATE competitions SET date = '2099-12-12' WHERE id = ?`);
    release();
    assert.equal((await fetchNow()).statusCode, 202, 'a corrected date can be fetched');
    await idle();
    assert.deepEqual(asked, ['101', '403', '103']);
  });

  test('an unconfirmed web guess shows on the staff page only, marked, and counts as a guess', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-prognos-'));
    const file = path.join(dir, 'pre-guesses.json');
    const DRAFT = 30 * 60_000 + 7_000;
    // r1 has only a draft; r2 has a saved guess, which wins over its draft.
    writeFileSync(file, JSON.stringify({ r1: { guess_ms: DRAFT }, r2: { guess_ms: 25 * 60_000 } }));
    const SAVED_FILE = process.env['LOOL_PRE_GUESS_FILE'];
    process.env['LOOL_PRE_GUESS_FILE'] = file;
    try {
      await app.inject({
        method: 'POST',
        url: `${R}/guesses`,
        payload: { competitor_id: 'r2', guess_ms: 32 * 60_000 },
      });
      handle.secrets.set('EVENTOR_API_KEY', 'test-key');
      await fetchNow();
      release();
      await idle();
      const rows = (await get()).rows;
      const r1 = rows.find((r) => r.competitor_id === 'r1')!;
      assert.deepEqual([r1.guess_ms, r1.guess_draft], [DRAFT, true]);
      // Like a saved guess: 30:07 against a prognosis of 33:00.
      assert.equal(r1.guess_vs_prognos_s, 1807 - 1980);
      const r2 = rows.find((r) => r.competitor_id === 'r2')!;
      assert.deepEqual([r2.guess_ms, r2.guess_draft], [32 * 60_000, false]);

      // Public routes, and so the mirror, never carry it, also after the start.
      handle.sqlite
        .prepare(`UPDATE competitions SET race_started_at_ms = 1 WHERE id = ?`)
        .run(COMP);
      for (const url of [`${R}/guess-results`, `${R}/guess-entrants`]) {
        const res = await app.inject({
          method: 'GET',
          url,
          remoteAddress: '192.168.1.50',
          headers: { origin: 'http://localhost' },
        });
        assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
        assert.ok(!res.body.includes(String(DRAFT)), `${url} leaks the draft`);
      }
      const lan = await app.inject({
        method: 'GET',
        url: `${R}/prognos`,
        remoteAddress: '192.168.1.50',
        headers: { origin: 'http://localhost' },
      });
      assert.equal(lan.statusCode, 403);
    } finally {
      if (SAVED_FILE === undefined) delete process.env['LOOL_PRE_GUESS_FILE'];
      else process.env['LOOL_PRE_GUESS_FILE'] = SAVED_FILE;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a guess shows on the staff page before the race has started', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${R}/guesses`,
      payload: { competitor_id: 'r1', guess_ms: 32 * 60_000 },
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal((await get()).rows.find((r) => r.competitor_id === 'r1')!.guess_ms, 32 * 60_000);
  });
});
