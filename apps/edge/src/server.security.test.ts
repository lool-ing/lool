// Authored for lool. Not ported from upstream.
//
// The operator machine's trust (GAP R21): a page open in the operator's
// browser, or a DNS-rebinding name, must not reach the API. Host allow-list,
// Origin check on writes, body formats per route, security headers.

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';

import type { FastifyInstance } from 'fastify';
import { buildServer } from './server.ts';
import { openDatabase, type DbHandle } from './db/index.ts';
import { ensureNodeId } from './db/node-id.ts';

const CID = 'comp-sec-1';

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
}

async function boot(allowLan = false, staticRoot?: string): Promise<Ctx> {
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId,
    allowLan,
    ...(staticRoot ? { staticRoot } : {}),
  });
  handle.sqlite
    .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
    .run(CID, 'Security', '2026-12-31', Date.now());
  return { app, handle };
}

async function teardown(ctx: Ctx): Promise<void> {
  await ctx.app.close();
  ctx.handle.close();
}

/** This machine's first non-loopback IPv4 address, as a helper's phone uses it. */
function lanIp(): string | undefined {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return undefined;
}

const raceStarted = (ctx: Ctx) =>
  (
    ctx.handle.sqlite
      .prepare(`SELECT race_started_at_ms FROM competitions WHERE id = ?`)
      .get(CID) as { race_started_at_ms: number | null }
  ).race_started_at_ms;

describe('GAP R21: a foreign page in the operator browser cannot write', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot(true);
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  for (const action of ['start-race', 'reset-race']) {
    test(`cross-origin text/plain POST to /${action} → 403`, async () => {
      const res = await ctx.app.inject({
        method: 'POST',
        url: `/api/competitions/${CID}/${action}`,
        headers: { origin: 'http://evil.example', 'content-type': 'text/plain' },
        payload: 'x',
      });
      assert.equal(res.statusCode, 403, res.body);
      assert.equal(res.json<{ error: string }>().error, 'forbidden_origin');
    });

    test(`cross-origin bodyless POST to /${action} → 403`, async () => {
      for (const origin of ['http://evil.example', 'null', 'http://192.168.77.77:3000']) {
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/competitions/${CID}/${action}`,
          headers: { origin },
        });
        assert.equal(res.statusCode, 403, `${origin}: ${res.body}`);
      }
    });
  }

  test('nothing was written', async () => {
    await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${CID}/start-race`,
      headers: { origin: 'http://evil.example' },
    });
    assert.equal(raceStarted(ctx), null);
  });

  test('a foreign Host header (DNS rebinding) → 403, also on GET', async () => {
    for (const host of ['attacker.example', 'attacker.example:3000', '10.255.255.254:3000']) {
      const res = await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { host } });
      assert.equal(res.statusCode, 403, `${host}: ${res.body}`);
      assert.equal(res.json<{ error: string }>().error, 'forbidden_host');
    }
  });

  test('a text/plain body from the app itself → 415 (JSON only)', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${CID}/start-race`,
      headers: { origin: 'http://localhost', 'content-type': 'text/plain' },
      payload: '{}',
    });
    assert.equal(res.statusCode, 415, res.body);
    assert.equal(raceStarted(ctx), null);
  });

  test('OPTIONS is not blocked', async () => {
    const res = await ctx.app.inject({
      method: 'OPTIONS',
      url: `/api/competitions/${CID}/start-race`,
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
    });
    assert.equal(res.statusCode, 204, res.body);
    assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
  });
});

describe('GAP R21: the app, helpers, dev servers and MeOS still get through', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await boot(true);
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  test('same-origin POST on the operator machine starts the race', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${CID}/start-race`,
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.notEqual(raceStarted(ctx), null);
  });

  test('dev and e2e origins (Vite 5173, 5174, preview 4173) through the proxy', async () => {
    for (const origin of [
      'http://localhost:5173',
      'http://127.0.0.1:5174',
      'http://[::1]:4173',
      'http://localhost:3001',
    ]) {
      const res = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/competitions/${CID}`,
        headers: { host: 'localhost:3001', origin },
        payload: { name: 'Security' },
      });
      assert.equal(res.statusCode, 200, `${origin}: ${res.body}`);
    }
  });

  test('a tool on the operator machine without Origin (CLI) still writes', async () => {
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${CID}`,
      payload: { name: 'Security' },
    });
    assert.equal(res.statusCode, 200, res.body);
  });

  test("a helper's phone with an event code, via this machine's LAN IP", async (t) => {
    const ip = lanIp();
    if (ip === undefined) return t.skip('no LAN interface on this machine');
    const host = `${ip}:3000`;
    const origin = `http://${host}`;
    const gen = await ctx.app.inject({
      method: 'POST',
      url: `/api/competitions/${CID}/event-codes`,
      payload: { role: 'secretariat' },
    });
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/access',
      remoteAddress: '192.0.2.50',
      headers: { host, origin },
      payload: { competition_id: CID, code: gen.json<{ code: string }>().code },
    });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${CID}`,
      remoteAddress: '192.0.2.50',
      headers: { host, origin, cookie },
      payload: { name: 'Security' },
    });
    assert.equal(res.statusCode, 200, res.body);
    // The same write without Origin, from the LAN: refused.
    const bare = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${CID}`,
      remoteAddress: '192.0.2.50',
      headers: { host, cookie },
      payload: { name: 'Security' },
    });
    assert.equal(bare.statusCode, 403, bare.body);
    assert.equal(bare.json<{ error: string }>().error, 'origin_required');
  });

  test('this machine by <hostname>.local', async () => {
    const host = `${hostname().toLowerCase()}.local:3000`;
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/competitions/${CID}`,
      headers: { host, origin: `http://${host}` },
      payload: { name: 'Security' },
    });
    assert.equal(res.statusCode, 200, res.body);
  });

  test('MeOS /mop from the LAN with its password and no Origin; a browser Origin is refused', async () => {
    const put = await ctx.app.inject({
      method: 'PUT',
      url: '/api/settings/meos',
      payload: { meos_password: 'hemligt-123' },
    });
    assert.equal(put.statusCode, 200, put.body);
    const xml = readFileSync(
      path.join(import.meta.dirname, 'integrations/meos/__fixtures__/mop-complete-small.xml'),
      'utf8'
    );
    const mop = (headers: Record<string, string>) =>
      ctx.app.inject({
        method: 'POST',
        url: '/mop',
        remoteAddress: '192.0.2.60',
        headers: { 'content-type': 'text/xml', pwd: 'hemligt-123', ...headers },
        payload: xml,
      });
    assert.equal((await mop({})).statusCode, 200);
    assert.equal((await mop({ origin: 'http://evil.example' })).statusCode, 403);
    const mip = await ctx.app.inject({
      method: 'GET',
      url: '/mip',
      remoteAddress: '192.0.2.60',
      headers: { pwd: 'hemligt-123' },
    });
    assert.equal(mip.statusCode, 200);
  });
});

describe('GAP R21: loopback only without --allow-lan', () => {
  test('a LAN IP or .local Host is refused when the server is not on the LAN', async () => {
    const ctx = await boot(false);
    try {
      for (const host of [`${hostname().toLowerCase()}.local`, `${lanIp() ?? '192.0.2.1'}:3000`]) {
        const res = await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { host } });
        assert.equal(res.statusCode, 403, host);
      }
      for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) {
        const res = await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { host } });
        assert.equal(res.statusCode, 200, host);
      }
    } finally {
      await teardown(ctx);
    }
  });
});

describe('GAP R21: WebSocket upgrades', () => {
  let ctx: Ctx;
  let port: number;
  beforeEach(async () => {
    ctx = await boot(true);
    await ctx.app.listen({ host: '127.0.0.1', port: 0 });
    port = (ctx.app.server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    await teardown(ctx);
  });

  const opens = (headers: Record<string, string>) =>
    new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
      ws.once('open', () => {
        ws.close();
        resolve(true);
      });
      ws.once('unexpected-response', () => resolve(false));
      ws.once('error', () => resolve(false));
    });

  test('same origin opens; a foreign Host or a foreign LAN origin does not', async () => {
    assert.equal(await opens({ origin: `http://127.0.0.1:${port}` }), true);
    assert.equal(await opens({ origin: 'http://localhost:5174', host: 'localhost:5174' }), true);
    assert.equal(await opens({ host: 'attacker.example' }), false);
    assert.equal(
      await opens({ host: 'attacker.example', origin: 'http://attacker.example' }),
      false
    );
    assert.equal(await opens({ origin: 'http://192.168.77.77:3000' }), false);
  });
});

describe('security headers', () => {
  let dir: string;
  let ctx: Ctx;
  const script = '\n\t\t\t\t{ __sveltekit_x = { base: "" }; }\n\t\t\t';
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'lool-csp-'));
    writeFileSync(
      path.join(dir, '200.html'),
      `<!doctype html><html><body><div><script>${script}</script></div></body></html>`
    );
    ctx = await boot(true, dir);
  });
  afterEach(async () => {
    await teardown(ctx);
    rmSync(dir, { recursive: true, force: true });
  });

  test("the SPA gets a CSP allowing exactly its inline bootstrap and this host's WebSocket", async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/competition/x/readout',
      headers: { host: 'localhost:3000' },
    });
    assert.equal(res.statusCode, 200);
    const hash = crypto.createHash('sha256').update(script, 'utf8').digest('base64');
    const csp = String(res.headers['content-security-policy']);
    assert.match(csp, new RegExp(`script-src 'self' 'sha256-${hash.replace(/[+/]/g, '\\$&')}'`));
    assert.match(csp, /connect-src 'self' ws:\/\/localhost:3000/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    // The built CSS inlines its fonts as data: URIs.
    assert.match(csp, /font-src 'self' data:/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    // Not no-referrer: Fetch then sends Origin: null on the app's own writes.
    assert.equal(res.headers['referrer-policy'], 'same-origin');
  });

  test('API responses carry the headers too', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(String(res.headers['content-security-policy']), /frame-ancestors 'none'/);
  });
});
