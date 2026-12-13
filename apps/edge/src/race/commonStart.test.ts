// Authored for lool. Not ported from upstream.
//
// The common start and the automatic race start (ADR-0019): the race start
// is stamped with the planned time, also when the server comes up after it.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { insertEvent } from '../si/eventInserter.ts';

const COMP = '00000000-0000-4000-8000-0000000000c5';
const KORT = '00000000-0000-4000-8000-0000000000a5';
const R = `/api/competitions/${COMP}`;
const DATE = '2026-01-15';
// 10:00:00 on the competition clock (+01:00 in January, ADR-0009).
const PLANNED = Date.UTC(2026, 0, 15, 9, 0, 0);
const MIN = 60_000;

describe('common start and automatic race start', () => {
  let handle: DbHandle;
  let nodeId: string;
  let app: FastifyInstance;
  const boot = async () =>
    (app = await buildServer({ logger: false, dbHandle: handle, nodeId, projectionDebounceMs: 0 }));

  beforeEach(async () => {
    handle = openDatabase(':memory:');
    nodeId = ensureNodeId(handle);
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms, result_form) VALUES (?, 'C', ?, 0, 'guess_time')`,
      COMP,
      DATE
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, 'Kort')`, KORT, COMP);
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id, card_number) VALUES ('r1', ?, 'Bo Berg', ?, 9000001)`,
      COMP,
      KORT
    );
    run(
      `INSERT INTO classes (id, competition_id, name, guesses) VALUES ('fika', ?, 'Fika', 0)`,
      COMP
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, class_id) VALUES ('g1', ?, 'Cia Fika', 'fika')`,
      COMP
    );
    await boot();
  });
  afterEach(async () => {
    await app.close();
    handle.close();
  });

  const commonStart = (startMs: number) =>
    app.inject({ method: 'POST', url: `${R}/common-start`, payload: { start_time_ms: startMs } });
  const startNow = (replaces: number) =>
    app.inject({
      method: 'POST',
      url: `${R}/start-race`,
      payload: { replaces_start_ms: replaces },
    });
  const comp = () =>
    handle.sqlite
      .prepare('SELECT planned_start_ms, race_started_at_ms FROM competitions WHERE id = ?')
      .get(COMP) as { planned_start_ms: number | null; race_started_at_ms: number | null };
  const raceStarts = () =>
    handle.sqlite
      .prepare(`SELECT event_time_ms, source FROM events WHERE event_type = 'race_started'`)
      .all() as Array<{ event_time_ms: number; source: string }>;
  /** A read of r1's card at `atMs`, finish punch at that time of day. */
  const read = (atMs: number, finish: boolean, finishAtMs = atMs) => {
    const local = (finishAtMs + 60 * MIN) % (24 * 3_600_000);
    insertEvent(
      handle,
      nodeId,
      'card_read',
      atMs + 5000,
      {
        event_type: 'card_read',
        card_number: 9000001,
        card_type: 'SI10',
        start: null,
        finish: finish
          ? {
              half_day: local >= 12 * 3_600_000 ? 1 : 0,
              seconds_in_half_day: Math.floor((local % (12 * 3_600_000)) / 1000),
              weekday: null,
            }
          : null,
        check: null,
        clear: null,
        punch_count: 0,
        punches: [],
      },
      COMP,
      { source: 'readout', actor: null }
    );
    app.projectionStore.recomputeNow(COMP);
  };
  const view = () => app.projectionStore.recomputeNow(COMP)!.competitors.get('r1')!;
  const until = async (ok: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end && !ok();)
      await new Promise((r) => setTimeout(r, 20));
  };

  test('sets the planned start, start_time for every class and the start of every runner, also one added later', async () => {
    const at = Date.now() + 3_600_000;
    const res = await commonStart(at);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(comp().planned_start_ms, at);
    assert.deepEqual(handle.sqlite.prepare('SELECT DISTINCT start_method FROM classes').all(), [
      { start_method: 'start_time' },
    ]);
    assert.equal(view().start_time_ms, at);

    const walkup = await app.inject({
      method: 'POST',
      url: '/api/competitors',
      payload: {
        competition_id: COMP,
        name: 'Cia Sen',
        club: null,
        class_id: KORT,
        card_number: 9000002,
        consent: true,
      },
    });
    assert.equal(walkup.statusCode, 201, walkup.body);
    assert.equal(walkup.json<{ start_time_ms: number }>().start_time_ms, at);
    const id = walkup.json<{ id: string }>().id;
    assert.equal(app.projectionStore.recomputeNow(COMP)!.competitors.get(id)!.start_time_ms, at);
  });

  test('the race starts at the planned time, stamped with it', async () => {
    const at = Date.now() + 1500;
    assert.equal((await commonStart(at)).statusCode, 200);
    assert.equal(comp().race_started_at_ms, null);
    await until(() => comp().race_started_at_ms !== null, 5000);
    assert.equal(comp().race_started_at_ms, at);
    assert.deepEqual(raceStarts(), [{ event_time_ms: at, source: 'system' }]);
  });

  test('a moved start cancels the old timer', async () => {
    await commonStart(Date.now() + 1500);
    await commonStart(Date.now() + 3_600_000);
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(comp().race_started_at_ms, null);
    assert.deepEqual(raceStarts(), []);
  });

  test('after a restart past the planned time the start is stamped with it; a finish read then scores; a second boot does nothing', async () => {
    // Set while the server was down (the route would start it at once).
    handle.sqlite.prepare('UPDATE competitions SET planned_start_ms = ?').run(PLANNED);
    await commonStartRows();
    await app.close();
    await boot();
    assert.equal(comp().race_started_at_ms, PLANNED);
    assert.deepEqual(raceStarts(), [{ event_time_ms: PLANNED, source: 'system' }]);

    read(PLANNED + 31 * MIN + 12_000, true);
    assert.equal(view().status, 'OK');
    assert.equal(view().elapsed_time_ms, 31 * MIN + 12_000);

    await app.close();
    await boot();
    assert.equal(raceStarts().length, 1);
  });

  test('a desk scan before the start is never scored', async () => {
    read(PLANNED - 20 * MIN, false);
    assert.equal((await commonStart(PLANNED)).statusCode, 200);
    assert.equal(comp().race_started_at_ms, PLANNED);
    assert.equal(view().status, 'PEND');
  });

  test('a reset stands: no automatic start in the past after it, only a start moved ahead', async () => {
    await commonStart(PLANNED);
    const reset = await app.inject({ method: 'POST', url: `${R}/reset-race` });
    assert.equal(reset.statusCode, 201, reset.body);
    await app.close();
    await boot();
    assert.equal(comp().race_started_at_ms, null);
    // Stamped before the reset, the start would replay before it and score nothing.
    await commonStart(PLANNED + MIN);
    assert.equal(comp().race_started_at_ms, null);
    const ahead = Date.now() + 1500;
    await commonStart(ahead);
    await until(() => comp().race_started_at_ms !== null, 5000);
    assert.equal(comp().race_started_at_ms, ahead);
    read(ahead + 31 * MIN, true);
    assert.equal(view().status, 'OK');
  });

  test('a start by hand before the planned time moves the common start to now: one time everywhere', async () => {
    const planned = Date.now() + 3_600_000;
    await commonStart(planned);
    const bare = await app.inject({ method: 'POST', url: `${R}/start-race` });
    assert.equal(bare.statusCode, 409, bare.body);
    assert.equal(comp().race_started_at_ms, null);
    const before = Date.now();
    assert.equal((await startNow(planned)).statusCode, 201);
    const at = comp().race_started_at_ms!;
    assert.ok(at >= before && at <= Date.now());
    assert.equal(comp().planned_start_ms, at);
    assert.equal(view().start_time_ms, at);
    assert.deepEqual(raceStarts(), [{ event_time_ms: at, source: 'screen' }]);
    assert.equal(
      app.projectionStore.recomputeNow(COMP)!.competitors.get('g1')!.start_time_ms,
      null
    );
  });

  test('a start by hand after the planned time has passed, race not started: one time everywhere; undoing the reset moves back together', async () => {
    await commonStart(PLANNED);
    read(PLANNED + 31 * MIN, true);
    const reset = await app.inject({
      method: 'POST',
      url: `${R}/reset-race`,
      payload: { force: true, started_at_ms: PLANNED },
    });
    assert.equal(reset.statusCode, 201, reset.body);
    assert.equal((await app.inject({ method: 'POST', url: `${R}/start-race` })).statusCode, 409);
    assert.equal((await startNow(PLANNED)).statusCode, 201);
    const at = comp().race_started_at_ms!;
    assert.ok(at > PLANNED);
    assert.equal(comp().planned_start_ms, at);
    assert.equal(view().start_time_ms, at);

    const offer = await app.inject({ method: 'GET', url: `${R}/reset-race/undo` });
    const { node_id, local_seq } = offer.json<{ undo: { node_id: string; local_seq: number } }>()
      .undo;
    const undo = await app.inject({
      method: 'POST',
      url: `${R}/reset-race/undo`,
      payload: { node_id, local_seq },
    });
    assert.equal(undo.statusCode, 201, undo.body);
    assert.equal(comp().race_started_at_ms, PLANNED);
    assert.equal(comp().planned_start_ms, PLANNED);
    assert.equal(view().start_time_ms, PLANNED);
  });

  test('the starts a guess race started with cannot be undone on their own', async () => {
    const planned = Date.now() + 3_600_000;
    await commonStart(planned);
    await startNow(planned);
    const history = await app.inject({ method: 'GET', url: `${R}/start-times/history` });
    const { items } = history.json<{ items: Array<{ node_id: string; local_seq: number }> }>();
    const res = await app.inject({
      method: 'POST',
      url: `${R}/start-times/undo`,
      payload: { node_id: items[0]!.node_id, local_seq: items[0]!.local_seq },
    });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json<{ error: string }>().error, 'race_start_not_undoable');
    assert.equal(view().start_time_ms, comp().race_started_at_ms);
  });

  test('a standard competition started by hand keeps its planned start and the runners’ starts', async () => {
    const at = Date.now() + 3_600_000;
    await commonStart(at);
    handle.sqlite.prepare(`UPDATE competitions SET result_form = 'standard'`).run();
    // Asked to move it, but the form changed meanwhile: not started.
    assert.equal((await startNow(at)).statusCode, 409);
    assert.equal((await app.inject({ method: 'POST', url: `${R}/start-race` })).statusCode, 201);
    assert.equal(comp().planned_start_ms, at);
    assert.equal(view().start_time_ms, at);
    assert.notEqual(comp().race_started_at_ms, at);
  });

  const move = (to: number, from: number) =>
    app.inject({
      method: 'POST',
      url: `${R}/common-start`,
      payload: { start_time_ms: to, replaces_start_ms: from },
    });

  test('a late gun: setting the start again moves race and runners together and rescores a finish', async () => {
    await commonStart(PLANNED);
    read(PLANNED + 31 * MIN, true);
    assert.equal((await commonStart(PLANNED + MIN)).statusCode, 409);
    const res = await move(PLANNED + 2 * MIN, PLANNED);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(comp().planned_start_ms, PLANNED + 2 * MIN);
    assert.equal(comp().race_started_at_ms, PLANNED + 2 * MIN);
    assert.equal(view().start_time_ms, PLANNED + 2 * MIN);
    assert.equal(view().elapsed_time_ms, 29 * MIN);
    // And back again.
    assert.equal((await move(PLANNED, PLANNED + 2 * MIN)).statusCode, 200);
    assert.equal(comp().race_started_at_ms, PLANNED);
  });

  test('a card scanned between the old and the new start was before the race after all', async () => {
    await commonStart(PLANNED);
    read(PLANNED + MIN, false);
    assert.notEqual(view().status, 'PEND');
    assert.equal((await move(PLANNED + 2 * MIN, PLANNED)).statusCode, 200);
    assert.equal(view().status, 'PEND');
  });

  test('an old finish on a card scanned before the real gun does not stop the move', async () => {
    await commonStart(PLANNED);
    read(PLANNED + MIN, true, PLANNED - 30 * MIN);
    const res = await move(PLANNED + 2 * MIN, PLANNED);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(view().status, 'PEND');
  });

  test('a short run read out before the new time stops the move; a fika guest does not', async () => {
    await commonStart(PLANNED);
    handle.sqlite.prepare(`UPDATE competitors SET card_number = 9000009 WHERE id = 'g1'`).run();
    read(PLANNED + 5 * MIN, true);
    const res = await move(PLANNED + 7 * MIN, PLANNED);
    assert.equal(res.json<{ error: string }>().error, 'start_after_finish', res.body);
    handle.sqlite.prepare(`UPDATE competitors SET class_id = 'fika' WHERE id = 'r1'`).run();
    assert.equal((await move(PLANNED + 7 * MIN, PLANNED)).statusCode, 200);
  });

  test('after a reset and a new start, moving it back before a finish read since the reset scores it', async () => {
    await commonStart(PLANNED);
    const reset = await app.inject({ method: 'POST', url: `${R}/reset-race` });
    assert.equal(reset.statusCode, 201, reset.body);
    const resetAt = Date.now();
    // Read after the reset, before the operator got round to Starta.
    read(resetAt - 4990, true); // logged 10 ms after the reset
    await new Promise((r) => setTimeout(r, 30));
    assert.equal((await startNow(PLANNED)).statusCode, 201);
    const started = comp().race_started_at_ms!;
    assert.equal(view().status, 'PEND');
    assert.equal((await move(resetAt - 10 * MIN, started)).statusCode, 200);
    assert.equal(view().status, 'OK');
  });

  test('a cleared start can be restored before the race', async () => {
    await commonStart(Date.now() + 3_600_000);
    const { writeStartTimes } = await import('../db/startTimes.ts');
    writeStartTimes(handle, nodeId, COMP, {
      origin: { source: 'screen', actor: 'local' },
      cause: 'manual',
      classId: null,
      changes: [{ competitorId: 'r1', startTimeMs: null }],
    });
    const history = await app.inject({ method: 'GET', url: `${R}/start-times/history` });
    const { items } = history.json<{ items: Array<{ node_id: string; local_seq: number }> }>();
    const res = await app.inject({
      method: 'POST',
      url: `${R}/start-times/undo`,
      payload: { node_id: items[0]!.node_id, local_seq: items[0]!.local_seq },
    });
    assert.equal(res.statusCode, 201, res.body);
  });

  test('a started race cannot move into the future or past the first finish', async () => {
    await commonStart(PLANNED);
    read(PLANNED + 31 * MIN, true);
    for (const [to, error] of [
      [Date.now() + 3_600_000, 'start_in_future'],
      [PLANNED + 31 * MIN, 'start_after_finish'],
      // Also past a finish that was read out before the new time.
      [PLANNED + 40 * MIN, 'start_after_finish'],
    ] as const) {
      const res = await move(to, PLANNED);
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json<{ error: string }>().error, error);
    }
    assert.equal(comp().race_started_at_ms, PLANNED);
    assert.equal(view().start_time_ms, PLANNED);
  });

  test('only a guess-your-time competition has a common start', async () => {
    handle.sqlite.prepare(`UPDATE competitions SET result_form = 'standard'`).run();
    const res = await commonStart(PLANNED);
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json<{ error: string }>().error, 'not_guess_time');
    assert.equal(comp().planned_start_ms, null);
  });

  test('fika guests get no start; a runner imported after the common start gets it at the race start', async () => {
    await commonStart(Date.now() + 1500);
    // An import writes the row directly, without a start.
    handle.sqlite
      .prepare(
        `INSERT INTO competitors (id, competition_id, name, class_id) VALUES ('r2', ?, 'Dan Sen', ?)`
      )
      .run(COMP, KORT);
    await until(() => comp().race_started_at_ms !== null, 5000);
    const state = app.projectionStore.recomputeNow(COMP)!;
    assert.equal(state.competitors.get('r2')!.start_time_ms, comp().planned_start_ms);
    assert.equal(state.competitors.get('g1')!.start_time_ms, null);
  });

  /** Upload an Eventor entry list: [given name, class] per runner. */
  const importList = async (...runners: Array<[string, string]>) => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<EntryList xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0">
  <Event><Name>C</Name></Event>
  ${runners
    .map(
      ([given, cls]) => `<PersonEntry>
    <Person><Name><Family>Sen</Family><Given>${given}</Given></Name></Person>
    <Class><Name>${cls}</Name></Class>
  </PersonEntry>`
    )
    .join('')}
</EntryList>`;
    const form = new FormData();
    form.set('file', new File([xml], 'e.xml', { type: 'application/xml' }));
    const req = new Request('http://x/', { method: 'POST', body: form });
    const res = await app.inject({
      method: 'POST',
      url: `${R}/import`,
      payload: Buffer.from(await req.arrayBuffer()),
      headers: { 'content-type': req.headers.get('content-type')! },
    });
    assert.equal(res.statusCode, 201, res.body);
  };
  const startOf = (name: string) =>
    (
      handle.sqlite
        .prepare('SELECT start_time_ms AS t FROM competitors WHERE name = ?')
        .get(name) as { t: number | null }
    ).t;

  test('a runner imported after the common start has it at once, a fika guest does not', async () => {
    const at = Date.now() + 3_600_000;
    await commonStart(at);
    await importList(['Dan', 'Kort'], ['Eva', 'Fika']);
    assert.equal(startOf('Dan Sen'), at);
    assert.equal(startOf('Eva Sen'), null);
    // In the log, so a replay gives it too (ADR-0003).
    const { id } = handle.sqlite
      .prepare(`SELECT id FROM competitors WHERE name = 'Dan Sen'`)
      .get() as { id: string };
    const { payload, source } = handle.sqlite
      .prepare(
        `SELECT payload, source FROM events WHERE event_type = 'start_times_set' ORDER BY local_seq DESC`
      )
      .get() as { payload: string; source: string };
    assert.equal(source, 'import');
    assert.deepEqual((JSON.parse(payload) as { changes: unknown }).changes, [
      { competitor_id: id, start_time_ms: at, previous_ms: null },
    ]);
  });

  test('a runner imported after the race start has the race start', async () => {
    const at = Date.now() + 3_600_000;
    await commonStart(at);
    assert.equal((await startNow(at)).statusCode, 201);
    await importList(['Dan', 'Kort'], ['Eva', 'Fika']);
    assert.equal(startOf('Dan Sen'), comp().race_started_at_ms);
    assert.equal(startOf('Eva Sen'), null);
  });

  test('after a clock correction an imported runner starts with the others', async () => {
    const at = Date.now() + 3_600_000;
    await commonStart(at);
    assert.equal((await startNow(at)).statusCode, 201);
    const res = await app.inject({ method: 'PATCH', url: R, payload: { clock_offset_min: 120 } });
    assert.equal(res.statusCode, 200, res.body);
    await importList(['Dan', 'Kort']);
    assert.equal(startOf('Dan Sen'), startOf('Bo Berg'));
  });

  test('without a common start an imported runner has no start', async () => {
    await importList(['Dan', 'Kort']);
    assert.equal(startOf('Dan Sen'), null);
  });

  test('a new clock offset moves the planned start with the runners', async () => {
    const at = Date.now() + 3_600_000;
    await commonStart(at);
    const res = await app.inject({ method: 'PATCH', url: R, payload: { clock_offset_min: 120 } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(comp().planned_start_ms, at - 60 * MIN);
    assert.equal(view().start_time_ms, at - 60 * MIN);
  });

  /** The starts and class methods the route writes, without arming. */
  async function commonStartRows() {
    handle.sqlite.prepare(`UPDATE classes SET start_method = 'start_time'`).run();
    const { writeStartTimes } = await import('../db/startTimes.ts');
    writeStartTimes(handle, nodeId, COMP, {
      origin: { source: 'screen', actor: 'local' },
      cause: 'manual',
      classId: null,
      changes: [{ competitorId: 'r1', startTimeMs: PLANNED }],
    });
  }
});
