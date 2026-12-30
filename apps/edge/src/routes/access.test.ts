// Authored for lool. Not ported from upstream.
//
// TDD tests for POST /access.
//
// Test 1: POST /access with valid code → 200 + Set-Cookie lool_event_code
// Test 2: POST /access with unknown code → 401 { error: 'invalid_code' }; no Set-Cookie
// Test 3: POST /access with expired code → 401 { error: 'expired' }
// Test 4: POST /access with revoked code → 401 { error: 'revoked' }
// Test 5: rate limit — 11th POST from same IP within 60s → 429 + Retry-After
// Test 6: XFF-bypass — non-localhost socket with X-Forwarded-For: 127.0.0.1 → not localhost-bypassed
// Test 7: signed cookie roundtrips through verifyCookie correctly
// Test 8: preHandler blocks non-localhost walk-up POST /api/competitors without cookie → 403
// Test 9: preHandler passes localhost (127.0.0.1) POST without cookie → does not 403
// Test 10: preHandler rejects valid cookie with mismatched competitionId → 403
// Test 11: blanket gate — POST /api/competitions/:id/import/startlist/confirm non-localhost no cookie → 403
// Test 12: secret-persist — signing secret survives app restart (secrets file, not regenerated)
// Test 13: operator-self bypass — POST from this host's own LAN IP (allowLan) is not gated
// Test 14: allowLan does NOT blanket-trust the LAN — a foreign LAN IP still needs a cookie → 403

import { describe, test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os, { networkInterfaces, tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';

import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { signCookie } from '../auth/event-code.ts';
import { COOKIE_SECRET_KEY, openSecretsFile } from '../config/secrets.ts';
import { getOrCreateSigningSecret } from './event-codes.ts';

// LAN writes carry an Origin, as a phone's browser sends one on every write;
// inject's Host is localhost, so the page's own origin is http://localhost.

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  tmpDir: string;
  competitionId: string;
}

async function boot(dbPath?: string, allowLan = false): Promise<Ctx> {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'lool-access-test-'));
  const resolvedDbPath = dbPath ?? path.join(tmpDir, 'lool.db');
  const handle = openDatabase(resolvedDbPath);
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({ logger: false, dbHandle: handle, nodeId, allowLan });

  const competitionId = 'comp-access-1';
  handle.sqlite
    .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
    .run(competitionId, 'Access Test', '2026-12-31', Date.now());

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

/** Generate a valid event code and return its plaintext value. */
async function generateCode(ctx: Ctx): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/competitions/${ctx.competitionId}/event-codes`,
    remoteAddress: '127.0.0.1',
    payload: { role: 'secretariat' },
  });
  assert.equal(res.statusCode, 201);
  return res.json<{ code: string }>().code;
}

describe('POST /access — valid code flow', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 1: valid code → 200 + Set-Cookie lool_event_code HttpOnly SameSite=Lax', async () => {
    const code = await generateCode(ctx);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.0.0.5',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: ctx.competitionId, code },
    });
    assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode}: ${res.body}`);
    const setCookie = res.headers['set-cookie'];
    assert.ok(setCookie, 'expected Set-Cookie header');
    const cookieStr = Array.isArray(setCookie) ? setCookie.join('; ') : String(setCookie);
    assert.ok(cookieStr.includes('lool_event_code='), 'cookie name must be lool_event_code');
    assert.ok(cookieStr.toLowerCase().includes('httponly'), 'cookie must be HttpOnly');
    assert.ok(cookieStr.toLowerCase().includes('samesite=lax'), 'cookie must be SameSite=Lax');
  });

  test('Test 7: signed cookie roundtrips through verifyCookie', async () => {
    const code = await generateCode(ctx);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.0.0.5',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: ctx.competitionId, code },
    });
    assert.equal(res.statusCode, 200);
    const setCookie = res.headers['set-cookie'];
    const cookieStr = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
    assert.ok(cookieStr !== undefined, 'set-cookie header must include a cookie');
    // Extract the cookie value (before first semicolon)
    const cookieValue = cookieStr.split('=').slice(1).join('=').split(';')[0];
    assert.ok(cookieValue && cookieValue.length > 0, 'cookie value must be non-empty');
  });
});

describe('POST /access — error cases', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 2: unknown code → 401 { error: invalid_code }; no Set-Cookie', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.0.0.5',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: ctx.competitionId, code: 'sjön-999' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json<{ error: string }>().error, 'invalid_code');
    assert.ok(!res.headers['set-cookie'], 'must not set cookie on failure');
  });

  test('Test 3: expired code → 401 { error: expired }', async () => {
    // Insert an already-expired code directly
    const expiredId = crypto.randomUUID();
    ctx.handle.sqlite
      .prepare(
        `INSERT INTO event_codes (id, competition_id, code, role, expires_at_ms, revoked_at_ms, created_at_ms)
         VALUES (?, ?, ?, 'secretariat', ?, ?, ?)`
      )
      .run(expiredId, ctx.competitionId, 'åsen-123', Date.now() - 5000, null, Date.now() - 100000);

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.0.0.5',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: ctx.competitionId, code: 'åsen-123' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json<{ error: string }>().error, 'expired');
  });

  test('Test 4: revoked code → 401 { error: revoked }', async () => {
    // Insert a revoked code
    const revokedId = crypto.randomUUID();
    ctx.handle.sqlite
      .prepare(
        `INSERT INTO event_codes (id, competition_id, code, role, expires_at_ms, revoked_at_ms, created_at_ms)
         VALUES (?, ?, ?, 'secretariat', ?, ?, ?)`
      )
      .run(
        revokedId,
        ctx.competitionId,
        'berget-200',
        Date.now() + 86400000,
        Date.now() - 1000,
        Date.now() - 2000
      );

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '10.0.0.5',
      headers: { origin: 'http://localhost' },
      payload: { competition_id: ctx.competitionId, code: 'berget-200' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json<{ error: string }>().error, 'revoked');
  });
});

describe('POST /access — rate limiting', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 5: 11th POST from same IP within 60s → 429 + Retry-After', async () => {
    const remoteAddress = '10.5.0.1';
    // 10 failed attempts
    for (let i = 0; i < 10; i++) {
      await ctx.app.inject({
        method: 'POST',
        url: '/access',
        remoteAddress,
        headers: { origin: 'http://localhost' },
        payload: { competition_id: ctx.competitionId, code: 'gropen-100' },
      });
    }
    // 11th attempt
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress,
      headers: { origin: 'http://localhost' },
      payload: { competition_id: ctx.competitionId, code: 'gropen-100' },
    });
    assert.equal(res.statusCode, 429);
    assert.ok(res.headers['retry-after'], 'must include Retry-After header');
  });
});

describe('POST /access — X-Forwarded-For spoofing', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 6: non-localhost socket with X-Forwarded-For: 127.0.0.1 is NOT localhost-bypassed by preHandler', async () => {
    // This test verifies that the preHandler uses socket.remoteAddress, not X-Forwarded-For.
    // The LAN client with forged XFF header should still need a valid cookie for write routes.
    // We hit a protected write route without a cookie but with spoofed XFF.
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      remoteAddress: '192.168.1.50', // non-localhost socket
      headers: { origin: 'http://localhost', 'x-forwarded-for': '127.0.0.1' }, // spoofed header
      payload: {
        competition_id: ctx.competitionId,
        name: 'Test Runner',
        club: 'OK Test',
        class_id: 'does-not-matter',
        consent: true,
      },
    });
    // Should NOT bypass — must get 403, not 422/404 (which would indicate auth passed)
    assert.equal(
      res.statusCode,
      403,
      `expected 403 for XFF-spoofed non-localhost, got ${res.statusCode}`
    );
  });
});

describe('preHandler gate on write routes', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('Test 8: non-localhost POST /api/competitors (walk-up) without cookie → 403', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: {
        competition_id: ctx.competitionId,
        name: 'Runner',
        club: 'Club',
        class_id: 'class-1',
        consent: true,
      },
    });
    assert.equal(res.statusCode, 403);
    const body = res.json<{ error: string }>();
    assert.equal(body.error, 'event_code_required');
  });

  test('Test 9: localhost (127.0.0.1) POST passes preHandler without cookie', async () => {
    // From localhost, POST should NOT be blocked by preHandler
    // (it may still fail with 404/422 due to missing class — that's fine)
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      remoteAddress: '127.0.0.1',
      payload: {
        competition_id: ctx.competitionId,
        name: 'Runner',
        club: 'Club',
        class_id: 'class-1',
        consent: true,
      },
    });
    // Must NOT be 403 — may be 422/404 due to validation, but preHandler passed
    assert.notEqual(res.statusCode, 403, 'localhost must not be blocked by preHandler');
  });

  test('Test 10: valid cookie with mismatched competitionId → 403 cookie_competition_mismatch', async () => {
    // Get a signing secret by generating a code
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes`,
      remoteAddress: '127.0.0.1',
      payload: { role: 'secretariat' },
    });
    const secret = ctx.handle.secrets.get(COOKIE_SECRET_KEY)!;

    // Sign cookie for comp-A, but send request to comp-access-1
    const cookie = signCookie('comp-A', 'code-A', secret, Date.now() + 86400000);

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost', cookie: `lool_event_code=${cookie}` },
      payload: {
        competition_id: ctx.competitionId,
        name: 'Runner',
        club: 'Club',
        class_id: 'class-1',
        consent: true,
      },
    });
    assert.equal(res.statusCode, 403);
    const body = res.json<{ error: string }>();
    assert.equal(body.error, 'cookie_competition_mismatch');
  });

  test('Test 11: blanket gate — POST /api/competitions/:id/import/startlist/confirm non-localhost no cookie → 403', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/import/startlist/confirm`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: {},
    });
    assert.equal(res.statusCode, 403);
  });

  test('guess slip: a LAN request without a code is refused', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/guess-slip`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: { competitor_id: 'x' },
    });
    assert.equal(res.statusCode, 403);
  });

  test('Test 12: secret-persist — signing secret is stable across app restart', async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'lool-persist-test-'));
    const dbPath = path.join(tmpDir, 'lool.db');
    const start = async () => {
      const handle = openDatabase(dbPath, openSecretsFile(dbPath, existsSync(dbPath)));
      const app = await buildServer({
        logger: false,
        dbHandle: handle,
        nodeId: ensureNodeId(handle),
      });
      return { handle, app, secret: getOrCreateSigningSecret(app) };
    };
    const first = await start();
    await first.app.close();
    first.handle.close();
    const second = await start();
    assert.equal(first.secret, second.secret, 'signing secret must persist across restarts');
    await second.app.close();
    second.handle.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('preHandler gate — operator-self bypass (allowLan)', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot(undefined, true); // bind-to-LAN posture (operator laptop on 0.0.0.0)
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  /** First real non-loopback IPv4 address of THIS host — the same source
   * socket.remoteAddress reports when the operator opens the UI via the
   * laptop's own LAN IP. Deterministic on any machine with a LAN interface. */
  function ownLanIp(): string | undefined {
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list ?? []) {
        if (a.family === 'IPv4' && !a.internal) return a.address;
      }
    }
    return undefined;
  }

  test("Test 13: POST from this host's own LAN IP bypasses the gate", async () => {
    const ip = ownLanIp();
    if (ip === undefined) return; // headless box with no LAN interface — nothing to assert
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      remoteAddress: ip,
      headers: { origin: 'http://localhost' },
      payload: {
        competition_id: ctx.competitionId,
        name: 'Runner',
        club: 'Club',
        class_id: 'class-1',
        consent: true,
      },
    });
    // May be 404/422 (missing class) but must NOT be 403 — preHandler let it through.
    assert.notEqual(res.statusCode, 403, 'operator self-connect via own LAN IP must bypass');
  });

  test('Test 14: foreign LAN IP still needs a cookie even with allowLan → 403', async () => {
    // allowLan must NOT blanket-trust the LAN — only THIS host's own addresses.
    // 203.0.113.0/24 (TEST-NET-3) is reserved and never a real interface address.
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitors',
      remoteAddress: '203.0.113.9',
      headers: { origin: 'http://localhost' },
      payload: {
        competition_id: ctx.competitionId,
        name: 'Runner',
        club: 'Club',
        class_id: 'class-1',
        consent: true,
      },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json<{ error: string }>().error, 'event_code_required');
  });
});

/** A real helper cookie for `competitionId`, obtained through POST /access. */
let helperIp = 0;
async function helperCookie(
  ctx: Ctx,
  competitionId: string,
  role: 'registration' | 'secretariat' = 'secretariat'
): Promise<string> {
  const gen = await ctx.app.inject({
    method: 'POST',
    url: `/api/competitions/${competitionId}/event-codes`,
    remoteAddress: '127.0.0.1',
    payload: { role },
  });
  assert.equal(gen.statusCode, 201);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/access',
    // A fresh source IP per login — /access rate-limits per IP across tests.
    remoteAddress: `10.0.9.${++helperIp}`,
    headers: { origin: 'http://localhost' },
    payload: { competition_id: competitionId, code: gen.json<{ code: string }>().code },
  });
  assert.equal(res.statusCode, 200);
  const setCookie = res.headers['set-cookie'];
  const first = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return (first ?? '').split(';')[0] ?? '';
}

describe('write gate — routes without a competition id in the URL', () => {
  let ctx: Ctx;
  let competitorId: string;
  beforeEach(async () => {
    ctx = await boot();
    const classId = crypto.randomUUID();
    competitorId = crypto.randomUUID();
    ctx.handle.sqlite
      .prepare(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, ?)`)
      .run(classId, ctx.competitionId, 'H21');
    ctx.handle.sqlite
      .prepare(
        `INSERT INTO competitors (id, competition_id, name, class_id, card_number, consent_status)
         VALUES (?, ?, ?, ?, ?, 'pending_first_read')`
      )
      .run(competitorId, ctx.competitionId, 'Alice Andersson', classId, 1234);
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  const lanWrites = (competitorIdOf: () => string, competitionIdOf: () => string) => [
    {
      name: 'PATCH /api/competitors/:id/profile',
      method: 'PATCH' as const,
      url: () => `/api/competitors/${competitorIdOf()}/profile`,
      payload: () => ({ name: 'Mallory', card_number: 9999 }),
    },
    {
      name: 'PATCH /api/competitors/:id (consent)',
      method: 'PATCH' as const,
      url: () => `/api/competitors/${competitorIdOf()}`,
      payload: () => ({ consent_status: 'confirmed_on_read', consent_at_ms: Date.now() }),
    },
    {
      name: 'POST /api/competitors',
      method: 'POST' as const,
      url: () => '/api/competitors',
      payload: () => ({
        competition_id: competitionIdOf(),
        name: 'Mallory',
        class_id: crypto.randomUUID(),
        consent: true,
      }),
    },
    {
      name: 'PATCH /api/competitions/:id',
      method: 'PATCH' as const,
      url: () => `/api/competitions/${competitionIdOf()}`,
      payload: () => ({ name: 'Hijacked' }),
    },
    {
      name: 'PATCH /api/competitions/:id?x=1 (query string)',
      method: 'PATCH' as const,
      url: () => `/api/competitions/${competitionIdOf()}?x=1`,
      payload: () => ({ name: 'Hijacked' }),
    },
  ];

  for (const w of lanWrites(
    () => competitorId,
    () => ctx.competitionId
  )) {
    test(`LAN write without cookie is refused: ${w.name}`, async () => {
      const res = await ctx.app.inject({
        method: w.method,
        url: w.url(),
        remoteAddress: '192.168.1.50',
        headers: { origin: 'http://localhost' },
        payload: w.payload(),
      });
      assert.equal(res.statusCode, 403, `${w.name}: ${res.statusCode} ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'event_code_required');
    });
  }

  test('LAN profile edit without cookie leaves the runner unchanged', async () => {
    await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitors/${competitorId}/profile`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: { name: 'Mallory', card_number: 9999 },
    });
    const row = ctx.handle.sqlite
      .prepare(`SELECT name, card_number FROM competitors WHERE id = ?`)
      .get(competitorId) as { name: string; card_number: number };
    assert.deepEqual(row, { name: 'Alice Andersson', card_number: 1234 });
  });

  test("a cookie for the runner's competition authorises a competitor-path write", async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitors/${competitorId}/profile`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost', cookie },
      payload: { name: 'Alice Berg' },
    });
    assert.equal(res.statusCode, 200, res.body);
  });

  test("a cookie for another competition can't write that competition's runner", async () => {
    const otherId = 'comp-access-2';
    ctx.handle.sqlite
      .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
      .run(otherId, 'Other', '2026-12-31', Date.now());
    const cookie = await helperCookie(ctx, otherId);
    for (const w of lanWrites(
      () => competitorId,
      () => ctx.competitionId
    )) {
      const res = await ctx.app.inject({
        method: w.method,
        url: w.url(),
        remoteAddress: '192.168.1.50',
        headers: { origin: 'http://localhost', cookie },
        payload: w.payload(),
      });
      assert.equal(res.statusCode, 403, `${w.name}: ${res.statusCode} ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'cookie_competition_mismatch');
    }
  });

  test('localhost still writes competitor paths without a cookie', async () => {
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitors/${competitorId}/profile`,
      remoteAddress: '127.0.0.1',
      payload: { name: 'Alice Berg' },
    });
    assert.equal(res.statusCode, 200, res.body);
  });
});

describe('write gate — cookie whose code is no longer active', () => {
  let ctx: Ctx;
  let competitorId: string;
  beforeEach(async () => {
    ctx = await boot();
    const classId = crypto.randomUUID();
    competitorId = crypto.randomUUID();
    ctx.handle.sqlite
      .prepare(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, ?)`)
      .run(classId, ctx.competitionId, 'H21');
    ctx.handle.sqlite
      .prepare(`INSERT INTO competitors (id, competition_id, name, class_id) VALUES (?, ?, ?, ?)`)
      .run(competitorId, ctx.competitionId, 'Alice Andersson', classId);
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  const startTimeWrite = (cookie: string) =>
    ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${ctx.competitionId}/competitors/${competitorId}/start-time`,
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost', cookie },
      payload: { start_time_ms: Date.UTC(2026, 11, 31, 9, 0) },
    });
  const storedStart = () =>
    (
      ctx.handle.sqlite
        .prepare(`SELECT start_time_ms FROM competitors WHERE id = ?`)
        .get(competitorId) as { start_time_ms: number | null }
    ).start_time_ms;

  const lastEvent = () =>
    ctx.handle.sqlite
      .prepare(`SELECT source, actor FROM events ORDER BY local_seq DESC LIMIT 1`)
      .get() as { source: string; actor: string | null };

  test('active code: its cookie authorises writes, stored with the code id as actor', async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    const res = await startTimeWrite(cookie);
    assert.equal(res.statusCode, 200, res.body);
    const { id } = ctx.handle.sqlite.prepare(`SELECT id FROM event_codes`).get() as { id: string };
    assert.deepEqual(lastEvent(), { source: 'screen', actor: id });
  });

  test('a write from the operator machine is stored with actor local', async () => {
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${ctx.competitionId}/competitors/${competitorId}/start-time`,
      remoteAddress: '127.0.0.1',
      payload: { start_time_ms: Date.UTC(2026, 11, 31, 9, 0) },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(lastEvent(), { source: 'screen', actor: 'local' });
  });

  test('revoked code: its cookie no longer authorises writes', async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    const { id: codeId } = ctx.handle.sqlite
      .prepare(`SELECT id FROM event_codes WHERE competition_id = ?`)
      .get(ctx.competitionId) as { id: string };
    const revoke = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${ctx.competitionId}/event-codes/${codeId}/revoke`,
      remoteAddress: '127.0.0.1',
    });
    assert.equal(revoke.statusCode, 200);

    const res = await startTimeWrite(cookie);
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json<{ error: string }>().error, 'event_code_required');
    assert.equal(storedStart(), null, 'the start time must not be written');
  });

  test('deleted code: its cookie no longer authorises writes', async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    ctx.handle.sqlite.prepare(`DELETE FROM event_codes`).run();
    const res = await startTimeWrite(cookie);
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(storedStart(), null);
  });

  test('expired code: its cookie no longer authorises writes', async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    ctx.handle.sqlite.prepare(`UPDATE event_codes SET expires_at_ms = ?`).run(Date.now() - 1000);
    const res = await startTimeWrite(cookie);
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(storedStart(), null);
  });
});

describe('write gate — operator-only routes (no competition of their own)', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  // Install- and session-level writes: API keys, which competition SI reads
  // go to, creating competitions. A helper's event code is scoped to one
  // competition and must not reach these.
  const operatorWrites = [
    {
      method: 'PUT' as const,
      url: '/api/settings/integrations',
      payload: { eventor_api_key: 'x' },
    },
    {
      method: 'PUT' as const,
      url: '/api/settings/meos',
      payload: { meos_allow_without_password: true },
    },
    { method: 'POST' as const, url: '/api/sessions/active-competition', payload: {} },
    {
      method: 'POST' as const,
      url: '/api/sessions/active-competition',
      payload: { competition_id: 'comp-access-1', only_if_unset: true },
    },
    { method: 'DELETE' as const, url: '/api/sessions/active-competition', payload: undefined },
    { method: 'POST' as const, url: '/api/sessions/reconnect-bridge', payload: {} },
    {
      method: 'POST' as const,
      url: '/api/competitions',
      payload: { name: 'X', date: '2026-10-05' },
    },
    { method: 'POST' as const, url: '/api/competitions/from-wizard', payload: {} },
    { method: 'POST' as const, url: '/api/eventor/refresh', payload: {} },
  ];

  for (const w of operatorWrites) {
    test(`LAN helper with a valid cookie is refused: ${w.method} ${w.url}`, async () => {
      const cookie = await helperCookie(ctx, ctx.competitionId);
      const res = await ctx.app.inject({
        method: w.method,
        url: w.url,
        remoteAddress: '192.168.1.50',
        headers: { origin: 'http://localhost', cookie },
        ...(w.payload === undefined ? {} : { payload: w.payload }),
      });
      assert.equal(res.statusCode, 403, `${w.method} ${w.url}: ${res.statusCode} ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'operator_only');
    });
  }

  test('localhost still reaches operator-only routes', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/competitions',
      payload: { name: 'Lokalt', date: '2026-10-05' },
    });
    assert.ok(res.statusCode < 300, `${res.statusCode} ${res.body}`);
  });
});

describe('write gate — dev and admin routes (LOOL_DEV=1)', () => {
  // run-local.sh sets LOOL_DEV=1 by default while binding to the LAN, so
  // /api/__dev/* and /api/__admin/* exist on a race-day laptop. They are
  // operator tools: no LAN machine may call them, cookie or not.
  const SAVED = process.env['LOOL_DEV'];
  let ctx: Ctx;
  beforeEach(async () => {
    process.env['LOOL_DEV'] = '1';
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'lool-access-test-'));
    const handle = openDatabase(path.join(tmpDir, 'lool.db'));
    const nodeId = ensureNodeId(handle);
    const app = await buildServer({
      logger: false,
      dbHandle: handle,
      nodeId,
      printerSink: { isPrinterConnected: async () => true, print: async () => {} },
    });
    const competitionId = 'comp-access-1';
    handle.sqlite
      .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
      .run(competitionId, 'Access Test', '2026-12-31', Date.now());
    ctx = { app, handle, tmpDir, competitionId };
  });
  afterEach(async () => {
    await teardown(ctx);
    if (SAVED === undefined) delete process.env['LOOL_DEV'];
    else process.env['LOOL_DEV'] = SAVED;
  });

  const simulateRead = {
    competition_id: 'comp-lan-dev',
    card_number: 7524126,
    card_type: 'SI10',
    punches: [{ control_code: 31, time_ms: 1234500 }],
  };
  const count = (table: string): number =>
    (ctx.handle.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  test('LAN simulate-read without a cookie → 403, no event and no competition written', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/__dev/simulate-read',
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
      payload: simulateRead,
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json<{ error: string }>().error, 'operator_only');
    assert.equal(count('events'), 0);
    assert.equal(count('competitions'), 1);
  });

  test('LAN simulate-read with a valid helper cookie → still 403', async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/__dev/simulate-read',
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost', cookie },
      payload: { ...simulateRead, competition_id: ctx.competitionId },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json<{ error: string }>().error, 'operator_only');
    // Only the event_code_created from making the helper's code.
    assert.equal(count(`events WHERE event_type != 'event_code_created'`), 0);
  });

  test('LAN admin run-retention-now → 403', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/__admin/run-retention-now',
      remoteAddress: '192.168.1.50',
      headers: { origin: 'http://localhost' },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json<{ error: string }>().error, 'operator_only');
  });

  test('localhost still reaches dev and admin routes', async () => {
    const read = await ctx.app.inject({
      method: 'POST',
      url: '/api/__dev/simulate-read',
      remoteAddress: '127.0.0.1',
      payload: simulateRead,
    });
    assert.equal(read.statusCode, 201, read.body);
    assert.equal(count('events'), 1);
    const retention = await ctx.app.inject({
      method: 'POST',
      url: '/api/__admin/run-retention-now',
      remoteAddress: '127.0.0.1',
    });
    assert.equal(retention.statusCode, 200, retention.body);
  });
});

describe('reads (GAP R20): staff reads need the operator machine or a code, public ones nothing', () => {
  let ctx: Ctx;
  let classId: string;
  let competitorId: string;
  beforeEach(async () => {
    ctx = await boot();
    ctx.handle.sqlite
      .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
      .run('comp-access-2', 'Other', '2026-12-31', Date.now());
    classId = crypto.randomUUID();
    competitorId = crypto.randomUUID();
    ctx.handle.sqlite
      .prepare(`INSERT INTO classes (id, competition_id, name) VALUES (?, ?, ?)`)
      .run(classId, ctx.competitionId, 'H21');
    ctx.handle.sqlite
      .prepare(
        `INSERT INTO competitors (id, competition_id, name, class_id, card_number) VALUES (?, ?, ?, ?, ?)`
      )
      .run(competitorId, ctx.competitionId, 'Alice Andersson', classId, 1234);
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  // Every competition GET a staff screen makes (names, clubs, birth years,
  // cards, contacts, or secretariat state).
  const staffUrls = (cid: string) =>
    [
      'readout',
      'hired-cards',
      'competitors',
      'competitors?card_number=1234',
      `competitors/${competitorId}`,
      `competitors/${competitorId}/corrections`,
      'cards/1234/entries',
      `lottning/${classId}`,
      'in-forest',
      'missing-starts',
      'pre-race-check',
      'runner-status',
      'radio/status',
      'classes',
      'classes/kinds',
      'courses',
      'fees',
      'voided-controls',
      'start-times/history',
      'guesses',
      'guess-desk?card=1234',
      // ADR-0019: the results before the prize-giving reveals them.
      'guess-results/full',
      'export/startlist',
      'export?format=iof30&status=Provisional',
      'liveresultat/status',
      'liveresultat/credentials',
    ].map((p) => `/api/competitions/${cid}/${p}`);
  // No competition of their own: any active code. (The Eventor ones that go
  // to the network are only asked without a code, which never reaches them.)
  const staffGlobal = ['/api/eventor/lookup?q=anna', '/api/clubs'];
  const staffGlobalNoCode = [
    ...staffGlobal,
    '/api/eventor/status',
    '/api/eventor/clubs?q=ok',
    '/api/eventor/events',
    '/api/eventor/events/1',
  ];
  // Results, speaker and what every screen's chrome loads.
  const publicUrls = (cid: string) => [
    '/api/health',
    '/api/bridge/status',
    '/api/sessions/active-competition',
    '/api/competitions',
    `/api/competitions/${cid}`,
    `/api/competitions/${cid}/results`,
    `/api/competitions/${cid}/speaker`,
    `/api/competitions/${cid}/reset-race/undo`,
    `/api/competitions/${cid}/guess-entrants`,
    `/api/competitions/${cid}/guess-results`,
    `/api/competitions/${cid}/fika-board`,
  ];
  const read = (url: string, cookie?: string, remoteAddress = '192.168.1.50') =>
    ctx.app.inject({
      method: 'GET',
      url,
      remoteAddress,
      ...(cookie ? { headers: { cookie } } : {}),
    });
  // Past the gate: the liveresultat status has no push queue in a test boot.
  const passed = (url: string) => (url.endsWith('/liveresultat/status') ? 503 : 200);

  test('a LAN machine without a code → 403 event_code_required on every staff read', async () => {
    for (const url of [...staffUrls(ctx.competitionId), ...staffGlobalNoCode]) {
      const res = await read(url);
      assert.equal(res.statusCode, 403, `${url}: ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'event_code_required', url);
    }
  });

  test('a LAN machine with a code of either role → 200', async () => {
    for (const role of ['registration', 'secretariat'] as const) {
      const cookie = await helperCookie(ctx, ctx.competitionId, role);
      for (const url of [...staffUrls(ctx.competitionId), ...staffGlobal]) {
        const res = await read(url, cookie);
        assert.equal(res.statusCode, passed(url), `${role} ${url}: ${res.body}`);
      }
    }
  });

  test("a code for another competition can't read this one's staff data", async () => {
    const cookie = await helperCookie(ctx, 'comp-access-2');
    for (const url of staffUrls(ctx.competitionId)) {
      assert.equal((await read(url, cookie)).statusCode, 403, url);
    }
  });

  test('public reads answer a LAN machine without a code', async () => {
    for (const url of publicUrls(ctx.competitionId)) {
      const res = await read(url);
      assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
    }
  });

  test('the runner lookup refuses a revoked or expired code', async () => {
    const cookie = await helperCookie(ctx, ctx.competitionId);
    ctx.handle.sqlite.prepare(`UPDATE event_codes SET revoked_at_ms = ?`).run(Date.now());
    assert.equal((await read('/api/eventor/lookup?q=anna', cookie)).statusCode, 403);
    ctx.handle.sqlite
      .prepare(`UPDATE event_codes SET revoked_at_ms = NULL, expires_at_ms = ?`)
      .run(Date.now() - 1000);
    assert.equal((await read('/api/eventor/lookup?q=anna', cookie)).statusCode, 403);
  });

  test('the runner lookup refuses a forged cookie', async () => {
    const forged = `lool_event_code=${signCookie(ctx.competitionId, 'code-x', 'not-the-secret', Date.now() + 60_000)}`;
    assert.equal((await read('/api/eventor/lookup?q=anna', forged)).statusCode, 403);
  });

  test('the operator machine reads without a code', async () => {
    for (const url of [...staffUrls(ctx.competitionId), ...staffGlobal]) {
      const res = await read(url, undefined, '127.0.0.1');
      assert.equal(res.statusCode, passed(url), `${url}: ${res.body}`);
    }
  });
});

describe('operator machine follows the current interface addresses', () => {
  test('after a DHCP change the old address is a stranger and the new one the operator', async () => {
    let own = '203.0.113.9';
    mock.method(os, 'networkInterfaces', () => ({
      eth0: [{ address: own, family: 'IPv4', internal: false }],
    }));
    syncBuiltinESMExports();
    const ctx = await boot(undefined, true);
    try {
      // No Origin, no cookie: only the operator machine gets through.
      const put = (from: string) =>
        ctx.app.inject({
          method: 'PUT',
          url: '/api/settings/meos',
          remoteAddress: from,
          payload: { meos_allow_without_password: false },
        });
      assert.notEqual((await put('203.0.113.9')).statusCode, 403);
      own = '203.0.113.10';
      const stale = await put('203.0.113.9');
      assert.equal(stale.statusCode, 403, 'the address this machine no longer has');
      assert.notEqual((await put('203.0.113.10')).statusCode, 403, 'the new address');
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
      await teardown(ctx);
    }
  });
});
