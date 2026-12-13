// Authored for lool. Not ported from upstream.
//
// node:test coverage for /api/__admin/run-backup-now + run-retention-now.
//
// test 1: LOOL_DEV='1' + scheduler attached → 200 { ok: true, dest } and
//   a real backup file exists on disk.
// test 2: LOOL_DEV unset → 404 (the dev gate).
// test 3: LOOL_DEV='1' + scheduler NOT attached → 200 { ok: false,
//   error: 'no_backup' } (so tests that don't wire bin/lool.ts can
//   distinguish "endpoint missing" from "no scheduler").
// test 4: LOOL_DEV='1' + retention scheduler attached → 200
//   { ok: true, scrubbed_count, cutoff_date }.
// test 5: LOOL_DEV unset → POST /api/__admin/run-retention-now → 404.
//

import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { scheduleDailyBackup } from '../backup/daily.ts';
import type { FastifyInstance } from 'fastify';

interface Ctx {
  app: FastifyInstance;
  handle: DbHandle;
  tmpDir: string;
  backupDir: string;
}

async function boot(): Promise<Ctx> {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'lool-admin-test-'));
  const dbPath = path.join(tmpDir, 'lool.db');
  const backupDir = path.join(tmpDir, 'backups');
  const handle = openDatabase(dbPath);
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({ logger: false, dbHandle: handle, nodeId });
  return { app, handle, tmpDir, backupDir };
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

describe('/api/__admin/run-backup-now — gate + happy path', () => {
  const SAVED = process.env['LOOL_DEV'];

  afterEach(() => {
    if (SAVED === undefined) delete process.env['LOOL_DEV'];
    else process.env['LOOL_DEV'] = SAVED;
  });

  test('test 2: without LOOL_DEV, POST returns 404', async () => {
    delete process.env['LOOL_DEV'];
    const ctx = await boot();
    try {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/run-backup-now',
      });
      assert.equal(res.statusCode, 404);
    } finally {
      await teardown(ctx);
    }
  });

  test('test 1: with LOOL_DEV=1 and scheduler attached, POST returns 200 + dest file exists', async () => {
    process.env['LOOL_DEV'] = '1';
    const ctx = await boot();
    try {
      const fixedNow = new Date('2026-05-15T12:00:00.000Z').getTime();
      const backup = scheduleDailyBackup(ctx.handle, {
        backupDir: ctx.backupDir,
        testClock: { now: () => fixedNow },
      });
      ctx.app.loolBackup = backup;
      try {
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/api/__admin/run-backup-now',
        });
        assert.equal(res.statusCode, 200);
        const body = res.json() as { ok: boolean; dest: string };
        assert.equal(body.ok, true);
        assert.equal(body.dest, path.join(ctx.backupDir, 'lool.db.bak-2026-05-15'));
        assert.ok(existsSync(body.dest), 'backup file must be created on disk');
      } finally {
        backup.stop();
      }
    } finally {
      await teardown(ctx);
    }
  });

  test('test 3: with LOOL_DEV=1 but no scheduler attached, POST returns ok=false', async () => {
    process.env['LOOL_DEV'] = '1';
    const ctx = await boot();
    try {
      // Deliberately do NOT set ctx.app.loolBackup.
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/run-backup-now',
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.equal(body.error, 'no_backup');
    } finally {
      await teardown(ctx);
    }
  });
});

describe('/api/__admin/run-retention-now — gate + happy path', () => {
  const SAVED = process.env['LOOL_DEV'];

  afterEach(() => {
    if (SAVED === undefined) delete process.env['LOOL_DEV'];
    else process.env['LOOL_DEV'] = SAVED;
  });

  test('test 5: without LOOL_DEV, POST returns 404', async () => {
    delete process.env['LOOL_DEV'];
    const ctx = await boot();
    try {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/run-retention-now',
      });
      assert.equal(res.statusCode, 404);
    } finally {
      await teardown(ctx);
    }
  });

  test('test 4: with LOOL_DEV=1 and retention scheduler attached, POST returns 200 + result', async () => {
    process.env['LOOL_DEV'] = '1';
    const ctx = await boot();
    try {
      // Recording stub: returns a known shape so the route's mapping is
      // verified without booting the full retention scrub (that's covered
      // in retention.test.ts).
      ctx.app.loolRetention = {
        runNow: async () => ({ scrubbed_count: 3, cutoff_date: '2026-04-15' }),
        stop: () => {},
      };
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/run-retention-now',
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        ok: boolean;
        scrubbed_count: number;
        cutoff_date: string;
      };
      assert.equal(body.ok, true);
      assert.equal(body.scrubbed_count, 3);
      assert.equal(body.cutoff_date, '2026-04-15');
    } finally {
      await teardown(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// /api/__admin/eventor/refresh.
// ---------------------------------------------------------------------------

describe('/api/__admin/eventor/refresh — gate + happy path', () => {
  const SAVED = process.env['LOOL_DEV'];

  afterEach(() => {
    if (SAVED === undefined) delete process.env['LOOL_DEV'];
    else process.env['LOOL_DEV'] = SAVED;
  });

  test('without LOOL_DEV, POST returns 404', async () => {
    delete process.env['LOOL_DEV'];
    const ctx = await boot();
    try {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/eventor/refresh',
      });
      assert.equal(res.statusCode, 404);
    } finally {
      await teardown(ctx);
    }
  });

  test('with LOOL_DEV=1 + eventor handle attached, POST returns 200 + row counts', async () => {
    process.env['LOOL_DEV'] = '1';
    const ctx = await boot();
    try {
      // Recording stub mirrors the EventorBootResult shape for the
      // success path. ok=true wraps the spread runNow result.
      ctx.app.loolEventor = {
        fetchState: () => ({ fetching: false, error: null }),
        runNow: async () => ({ skipped: false, competitors: 252919, clubs: 1234, nulledClubs: 0 }),
        stop: () => {},
      };
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/eventor/refresh',
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        ok: boolean;
        skipped: boolean;
        competitors: number;
        clubs: number;
      };
      assert.equal(body.ok, true);
      assert.equal(body.skipped, false);
      assert.equal(body.competitors, 252919);
      assert.equal(body.clubs, 1234);
    } finally {
      await teardown(ctx);
    }
  });

  test('with LOOL_DEV=1 but no eventor handle, POST returns ok=false / no_eventor', async () => {
    process.env['LOOL_DEV'] = '1';
    const ctx = await boot();
    try {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/__admin/eventor/refresh',
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.equal(body.error, 'no_eventor');
    } finally {
      await teardown(ctx);
    }
  });
});
