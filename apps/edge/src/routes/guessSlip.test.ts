// Authored for lool. Not ported from upstream.
//
// POST /api/competitions/:id/guess-slip: the slip at the guess desk shows
// the guess to the runner alone, so the official need not say it aloud.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import type { PrintEnvelope, PrinterSink } from '../print/sink.ts';

const COMP = 'comp-slip';
const R = `/api/competitions/${COMP}`;

describe('guess slip', () => {
  let app: FastifyInstance;
  let handle: DbHandle;
  let printed: PrintEnvelope[];
  let fail: string | null;

  beforeEach(async () => {
    printed = [];
    fail = null;
    handle = openDatabase(':memory:');
    const sink: PrinterSink = {
      async isPrinterConnected() {
        return true;
      },
      async print(envelope) {
        if (fail !== null) throw new Error(fail);
        printed.push(envelope);
      },
    };
    app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
      printerSink: sink,
      projectionDebounceMs: 0,
    });
    const run = (sql: string, ...args: unknown[]) => handle.sqlite.prepare(sql).run(...args);
    run(
      `INSERT INTO competitions (id, name, date, created_at_ms, result_form, auto_print) VALUES (?, 'Skinkloppet', '2099-12-31', 0, 'guess_time', 1)`,
      COMP
    );
    run(`INSERT INTO classes (id, competition_id, name) VALUES ('kort', ?, 'Kort')`, COMP);
    run(
      `INSERT INTO classes (id, competition_id, name, guesses) VALUES ('fika', ?, 'Bara fika', 0)`,
      COMP
    );
    run(
      `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number) VALUES ('r1', ?, 'Bo Berg', 'OK Syd', 'kort', 9000001)`,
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

  const guess = (payload: object) => app.inject({ method: 'POST', url: `${R}/guesses`, payload });
  const slip = (payload: object) => app.inject({ method: 'POST', url: `${R}/guess-slip`, payload });
  const value = (e: PrintEnvelope) => (e.data as { slip: { value: string } }).slip.value;

  test('a saved guess prints one slip with the time and nothing that names the runner', async () => {
    assert.equal((await guess({ competitor_id: 'r1', guess_ms: 32 * 60_000 })).statusCode, 201);
    const res = await slip({ competitor_id: 'r1' });
    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual(res.json(), { printed: true });
    assert.equal(printed.length, 1);
    assert.equal(printed[0]!.template, 'guess_slip');
    assert.equal(value(printed[0]!), '32:00');
    const sent = JSON.stringify(printed[0]);
    for (const who of ['Bo Berg', 'OK Syd', '9000001', 'Kort', 'r1'])
      assert.ok(!sent.includes(who), `${who} in ${sent}`);
  });

  test("a fika guest's slip says the count", async () => {
    assert.equal((await guess({ competitor_id: 'g1', fika_count: 8 })).statusCode, 201);
    assert.equal((await slip({ competitor_id: 'g1' })).statusCode, 201);
    assert.equal(value(printed[0]!), '8 fika');
  });

  test('a web guess prints until the desk has saved one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-slip-'));
    const file = path.join(dir, 'pre-guess.json');
    writeFileSync(file, JSON.stringify({ r1: { guess_ms: 31 * 60_000 + 30_000, at_ms: 1 } }));
    const saved = process.env['LOOL_PRE_GUESS_FILE'];
    process.env['LOOL_PRE_GUESS_FILE'] = file;
    try {
      assert.equal((await slip({ competitor_id: 'r1' })).statusCode, 201);
      assert.equal(value(printed[0]!), '31:30');
    } finally {
      if (saved === undefined) delete process.env['LOOL_PRE_GUESS_FILE'];
      else process.env['LOOL_PRE_GUESS_FILE'] = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('no slip without a guess, after the start, or with printing off', async () => {
    const no = await slip({ competitor_id: 'r1' });
    assert.equal(no.statusCode, 409);
    assert.deepEqual(no.json(), { error: 'no_guess' });
    await guess({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    handle.sqlite.prepare('UPDATE competitions SET auto_print = 0').run();
    assert.deepEqual((await slip({ competitor_id: 'r1' })).json(), { error: 'printing_off' });
    handle.sqlite.prepare('UPDATE competitions SET auto_print = 1, race_started_at_ms = 1').run();
    assert.deepEqual((await slip({ competitor_id: 'r1' })).json(), { error: 'race_started' });
    assert.equal((await slip({ competitor_id: 'nobody' })).statusCode, 404);
    assert.equal(printed.length, 0);
  });

  test('the same guess again within a minute prints nothing, unless asked again', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    await guess({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    assert.deepEqual((await slip({ competitor_id: 'r1' })).json(), { printed: true });
    t.mock.timers.tick(59_000);
    const again = await slip({ competitor_id: 'r1' });
    assert.equal(again.statusCode, 200);
    assert.deepEqual(again.json(), { printed: false });
    assert.deepEqual((await slip({ competitor_id: 'r1', again: true })).json(), { printed: true });
    // A changed guess is a new slip.
    await guess({ competitor_id: 'r1', guess_ms: 33 * 60_000 });
    assert.deepEqual((await slip({ competitor_id: 'r1' })).json(), { printed: true });
    t.mock.timers.tick(61_000);
    assert.deepEqual((await slip({ competitor_id: 'r1' })).json(), { printed: true });
    assert.deepEqual(printed.map(value), ['32:00', '32:00', '33:00', '33:00']);
  });

  test('a printer error says so, and the next try prints', async () => {
    await guess({ competitor_id: 'r1', guess_ms: 32 * 60_000 });
    fail = 'printer_offline';
    const res = await slip({ competitor_id: 'r1' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.json<{ error: string }>().error, 'printer_offline');
    fail = null;
    assert.deepEqual((await slip({ competitor_id: 'r1' })).json(), { printed: true });
  });
});
