// Authored for lool. Not ported from upstream.
//
// TDD tests for admin event-code routes.
//
//   POST /api/competitions/:id/event-codes — generate code (localhost only)
//   GET  /api/competitions/:id/event-codes — list masked codes (localhost only)
//   POST /api/competitions/:id/event-codes/:codeId/revoke — revoke (localhost only)
//
// Test 1: POST generates code, returns 201 { id, code, expires_at_ms }
// Test 2: POST auto-generates and persists the cookie signing secret on first call
// Test 3: GET returns masked codes (masked_code = first3****last2), not plaintext
// Test 4: POST :codeId/revoke sets revoked_at_ms; subsequent validateCode returns null
// Test 5: POST response code field is NOT present in logs (redaction)
// Test 6: POST returns 404 when competition_id doesn't exist
// Test 7: POST and revoke reject non-localhost with 403

import { describe, test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { validateCode } from '../auth/event-code.ts';
import { COOKIE_SECRET_KEY } from '../config/secrets.ts';
import { Writable } from 'node:stream';

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  tmpDir: string;
  competitionId: string;
}

async function boot(): Promise<Ctx> {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'lool-event-codes-test-'));
  const dbPath = path.join(tmpDir, 'lool.db');
  const handle = openDatabase(dbPath);
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({ logger: false, dbHandle: handle, nodeId });

  // Insert a competition to use across tests.
  const competitionId = 'comp-test-1';
  handle.sqlite
    .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
    .run(competitionId, 'Testvasan', '2026-12-31', Date.now());

  return { app, handle, tmpDir, competitionId };
}

async function teardown(ctx: Ctx): Promise<void> {
  await ctx.app.close();
  try {
    ctx.handle.close();
  } catch {
    /* already closed */
  }
  rmSync(ctx.tmpDir, { recursive: true, force: true });
}

describe('POST /api/competitions/:id/event-codes', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 1: generates code, returns 201 { id, code, expires_at_ms }', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    assert.equal(res.statusCode, 201, `expected 201, got ${res.statusCode}: ${res.body}`);
    const body = res.json<{ id: string; code: string; expires_at_ms: number }>();
    assert.ok(typeof body.id === 'string' && body.id.length > 0, 'missing id');
    assert.ok(typeof body.code === 'string', 'missing code');
    assert.match(
      body.code,
      /^[a-zåäö]+-[1-9][0-9]{2}$/,
      `code '${body.code}' does not match expected pattern`
    );
    assert.ok(typeof body.expires_at_ms === 'number', 'missing expires_at_ms');
    assert.ok(body.expires_at_ms > Date.now(), 'expires_at_ms must be in the future');
  });

  test('Test 2: auto-generates and persists signing secret on first call, reuses on subsequent', async () => {
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    const secret1 = ctx.handle.secrets.get(COOKIE_SECRET_KEY);
    assert.ok(secret1 !== undefined && secret1.length > 0, 'signing secret must be persisted');

    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    // Second call must reuse the same secret
    assert.equal(ctx.handle.secrets.get(COOKIE_SECRET_KEY), secret1, 'stable across calls');
  });

  test('a code already given in this competition is never given again', async () => {
    // The generator draws the same code twice, then another one.
    let draws = 0;
    mock.method(crypto, 'randomInt', (min: number) => (draws++ < 4 ? min : min + 1));
    syncBuiltinESMExports();
    try {
      const post = (role: string) =>
        ctx.app.inject({
          method: 'POST',
          url: `/api/competitions/${ctx.competitionId}/event-codes`,
          remoteAddress: '127.0.0.1',
          payload: { role },
        });
      const first = await post('secretariat');
      const second = await post('registration');
      assert.equal(first.statusCode, 201, first.body);
      assert.equal(second.statusCode, 201, second.body);
      assert.notEqual(second.json<{ code: string }>().code, first.json<{ code: string }>().code);
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
    const insert = () =>
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO event_codes (id, competition_id, code, role, expires_at_ms, created_at_ms) VALUES (?, ?, 'sänkan-127', 'registration', 0, 0)`
        )
        .run(crypto.randomUUID(), ctx.competitionId);
    insert();
    assert.throws(insert, /UNIQUE/, 'the database refuses a second row with the same code');
  });

  test('Test 6: returns 404 when competition_id does not exist', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/nonexistent-comp/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    assert.equal(res.statusCode, 404);
  });

  test('Test 7: rejects non-localhost POST with 403', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '10.0.0.50',
      headers: { origin: 'http://localhost' },
      payload: { role: 'secretariat' },
    });
    assert.equal(res.statusCode, 403);
    const body = res.json<{ error: string }>();
    assert.equal(body.error, 'localhost_required');
  });
});

describe('GET /api/competitions/:id/event-codes', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
    // Generate a code first
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 3: returns masked codes, never plaintext; includes id, masked_code, expires_at_ms, revoked_at_ms', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json<{
      codes: Array<{
        id: string;
        masked_code: string;
        expires_at_ms: number;
        revoked_at_ms: number | null;
      }>;
    }>();
    assert.ok(Array.isArray(body.codes) && body.codes.length > 0, 'expected at least one code');
    for (const c of body.codes) {
      assert.ok(typeof c.id === 'string');
      assert.ok(typeof c.masked_code === 'string');
      // masked_code should contain **** and NOT be a full word-NNN pattern
      assert.ok(c.masked_code.includes('*'), `masked_code '${c.masked_code}' should be masked`);
      // full code should not be present in the response
      assert.ok(
        !c.masked_code.match(/^[a-zåäö]+-[1-9][0-9]{2}$/),
        'full plaintext code must not appear'
      );
      assert.ok(typeof c.expires_at_ms === 'number');
      assert.ok(c.revoked_at_ms === null || typeof c.revoked_at_ms === 'number');
    }
  });
});

describe('POST /api/competitions/:id/event-codes/:codeId/revoke', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 4: revoke sets revoked_at_ms; subsequent validateCode returns null', async () => {
    const genRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    const { id: codeId, code } = genRes.json<{ id: string; code: string; expires_at_ms: number }>();

    // Validate before revoke — should be valid
    const beforeRevoke = await validateCode(ctx.handle, ctx.competitionId, code, Date.now());
    assert.ok(beforeRevoke !== null, 'code should be valid before revoke');

    const revokeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes/${codeId}/revoke`,
      remoteAddress: '127.0.0.1',
      payload: {},
    });
    assert.equal(revokeRes.statusCode, 200);

    // Validate after revoke — should be null
    const afterRevoke = await validateCode(ctx.handle, ctx.competitionId, code, Date.now());
    assert.equal(afterRevoke, null, 'code should be invalid after revoke');
  });

  test('Test 7: rejects non-localhost revoke with 403', async () => {
    const genRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    const { id: codeId } = genRes.json<{ id: string }>();

    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes/${codeId}/revoke`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: {},
    });
    assert.equal(res.statusCode, 403);
  });
});

describe('event-code expiry: end of the day after the competition date (Stockholm)', () => {
  let ctx: Ctx;
  let savedTz: string | undefined;
  beforeEach(async () => {
    savedTz = process.env['TZ'];
    ctx = await boot();
  });
  afterEach(async () => {
    if (savedTz === undefined) delete process.env['TZ'];
    else process.env['TZ'] = savedTz;
    await teardown(ctx);
  });

  async function expiryFor(date: string, hostTz: string): Promise<number> {
    process.env['TZ'] = hostTz;
    const id = `comp-${date}`;
    ctx.handle.sqlite
      .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
      .run(id, 'Expiry', date, Date.now());
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${id}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    assert.equal(res.statusCode, 201);
    return res.json<{ expires_at_ms: number }>().expires_at_ms;
  }

  test('a summer event on a UTC host expires 00:00 CEST two midnights on, not 02:00', async () => {
    assert.equal(await expiryFor('2026-07-15', 'UTC'), Date.parse('2026-07-16T22:00:00Z'));
  });

  test('a code made 00:30 the day after the date works until the end of that day, then is refused', async () => {
    const expiresAt = await expiryFor('2026-07-15', 'UTC');
    const code = ctx.handle.sqlite
      .prepare(
        `INSERT INTO event_codes (id, competition_id, code, role, expires_at_ms, created_at_ms) VALUES ('c1', 'comp-2026-07-15', 'sänkan-128', 'secretariat', ?, 0)`
      )
      .run(expiresAt);
    assert.ok(code);
    const at = (iso: string) =>
      validateCode(ctx.handle, 'comp-2026-07-15', 'sänkan-128', Date.parse(iso));
    assert.ok(await at('2026-07-15T22:30:00Z')); // 00:30 CEST, day after
    assert.ok(await at('2026-07-16T21:59:00Z')); // 23:59 CEST, day after
    assert.equal(await at('2026-07-16T22:00:00Z'), null);
  });

  test('over the 25 h day 2026-10-25 it still ends at midnight a day later', async () => {
    assert.equal(
      await expiryFor('2026-10-25', 'Europe/Stockholm'),
      Date.parse('2026-10-26T23:00:00Z')
    );
  });
});

describe('event code audit events (B7)', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('creating and revoking a code are events with its id, role and expiry, never the code', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    assert.equal(created.statusCode, 201);
    const { id, code, expires_at_ms } = created.json<{
      id: string;
      code: string;
      expires_at_ms: number;
    }>();
    const revoked = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes/${id}/revoke`,
      remoteAddress: '127.0.0.1',
      payload: {},
    });
    assert.equal(revoked.statusCode, 200);
    const rows = ctx.handle.sqlite
      .prepare(
        `SELECT event_type, payload, competition_id, actor FROM events WHERE event_type LIKE 'event_code_%' ORDER BY local_seq`
      )
      .all() as Array<{
      event_type: string;
      payload: string;
      competition_id: string;
      actor: string;
    }>;
    assert.deepEqual(
      rows.map((r) => [r.event_type, r.competition_id, r.actor]),
      [
        ['event_code_created', ctx.competitionId, 'local'],
        ['event_code_revoked', ctx.competitionId, 'local'],
      ]
    );
    assert.deepEqual(JSON.parse(rows[0]!.payload), {
      event_type: 'event_code_created',
      code_id: id,
      role: 'secretariat',
      expires_at_ms,
    });
    assert.deepEqual(JSON.parse(rows[1]!.payload), {
      event_type: 'event_code_revoked',
      code_id: id,
      role: 'secretariat',
      expires_at_ms,
    });
    for (const r of rows) assert.ok(!r.payload.includes(code));
  });

  test('a failed code attempt is logged without the code or the address, and is no event', async () => {
    const chunks: string[] = [];
    const handle = openDatabase(':memory:');
    const app = await buildServer({
      logger: {
        level: 'info',
        stream: new Writable({
          write(chunk: Buffer, _enc, cb): void {
            chunks.push(chunk.toString('utf8'));
            cb();
          },
        }),
      },
      dbHandle: handle,
      nodeId: ensureNodeId(handle),
    });
    handle.sqlite
      .prepare(
        `INSERT INTO competitions (id, name, date, created_at_ms) VALUES ('c', 'C', '2026-12-31', 0)`
      )
      .run();
    const res = await app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.9.8.7',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: 'c', code: 'sänkan-999' },
    });
    assert.equal(res.statusCode, 401);
    await app.close();
    handle.close();
    const failed = chunks.filter((c) => c.includes('event code attempt failed'));
    assert.equal(failed.length, 1, chunks.join(''));
    assert.ok(failed[0]!.includes('invalid_code'));
    assert.ok(!failed[0]!.includes('10.9.8.7'));
    assert.ok(!chunks.join('').includes('sänkan-999'));
  });
});
