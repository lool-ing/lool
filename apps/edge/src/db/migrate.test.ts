// Authored for lool. Not ported from upstream.
//
// node:test coverage for the embedded Drizzle migrator:
// - Idempotency on the same handle (mirror at infra layer).
// - Every journal entry applies on cold start, with the append-only
//   triggers (__drizzle_migrations row count and trigger count).
// - Cross-process restart-safety — close handle, reopen on
//   the same dbPath, schema persists, node_id stable.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import crypto from 'node:crypto';

import { openDatabase } from './index.ts';
import { runMigrations } from './migrate.ts';
import { ensureNodeId } from './node-id.ts';

interface MigrationRow {
  id: number;
  hash: string;
}

interface CountRow {
  count: number;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXPECTED_MIGRATION_COUNT = 1;

describe('migrator: idempotency + cold-start coverage', () => {
  test('test 1: calling runMigrations twice on the same sqlite is a no-op', () => {
    const handle = openDatabase(':memory:');
    try {
      // openDatabase already ran the migrator once: every journal entry.
      const initialCount = handle.sqlite
        .prepare<unknown[], CountRow>('SELECT count(*) as count FROM __drizzle_migrations')
        .get();
      assert.ok(initialCount);
      assert.equal(
        initialCount.count,
        EXPECTED_MIGRATION_COUNT,
        `expected ${EXPECTED_MIGRATION_COUNT} migrations applied, got ${initialCount.count}`
      );

      // Call again — should be a no-op.
      runMigrations(handle.sqlite);
      const after = handle.sqlite
        .prepare<unknown[], CountRow>('SELECT count(*) as count FROM __drizzle_migrations')
        .get();
      assert.ok(after);
      assert.equal(after.count, EXPECTED_MIGRATION_COUNT, 'count must not change on second run');
    } finally {
      handle.close();
    }
  });

  test('test 2: every journal entry applied with distinct hashes; triggers present', () => {
    const handle = openDatabase(':memory:');
    try {
      const rows = handle.sqlite
        .prepare<unknown[], MigrationRow>(
          'SELECT id, hash FROM __drizzle_migrations ORDER BY id ASC'
        )
        .all();
      assert.equal(
        rows.length,
        EXPECTED_MIGRATION_COUNT,
        `expected ${EXPECTED_MIGRATION_COUNT} migrations, got ${rows.length}`
      );
      // All hashes pairwise distinct.
      const hashes = new Set(rows.map((r) => r.hash));
      assert.equal(hashes.size, EXPECTED_MIGRATION_COUNT, 'migration hashes must all be distinct');

      // Idempotent re-application.
      runMigrations(handle.sqlite);
      const after = handle.sqlite
        .prepare<unknown[], MigrationRow>(
          'SELECT id, hash FROM __drizzle_migrations ORDER BY id ASC'
        )
        .all();
      assert.equal(
        after.length,
        EXPECTED_MIGRATION_COUNT,
        `still ${EXPECTED_MIGRATION_COUNT} migrations after re-run`
      );

      // 2 append-only on events; the 6 keeping the FTS mirrors in step
      // live in the Eventor register's own file (eventorRegister.ts).
      const triggers = (schema: string) =>
        handle.sqlite
          .prepare<unknown[], CountRow>(
            `SELECT count(*) as count FROM ${schema}.sqlite_master WHERE type='trigger'`
          )
          .get()?.count;
      assert.equal(triggers('main'), 2, 'expected 2 triggers on events');
      assert.equal(triggers('eventor'), 6, 'expected 6 FTS sync triggers in the register');
    } finally {
      handle.close();
    }
  });

  test('test 3: file-based db survives close + reopen', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-migrate-test-'));
    const dbPath = path.join(dir, `${crypto.randomUUID()}.db`);
    try {
      const h1 = openDatabase(dbPath);
      const beforeCount = h1.sqlite
        .prepare<unknown[], CountRow>('SELECT count(*) as count FROM __drizzle_migrations')
        .get();
      assert.equal(beforeCount?.count, EXPECTED_MIGRATION_COUNT);
      h1.close();

      const h2 = openDatabase(dbPath);
      try {
        const afterCount = h2.sqlite
          .prepare<unknown[], CountRow>('SELECT count(*) as count FROM __drizzle_migrations')
          .get();
        assert.equal(
          afterCount?.count,
          EXPECTED_MIGRATION_COUNT,
          'reopening must NOT replay migrations (idempotent on disk)'
        );
        const triggers = h2.sqlite
          .prepare<unknown[], CountRow>(
            "SELECT (SELECT count(*) FROM main.sqlite_master WHERE type='trigger') + (SELECT count(*) FROM eventor.sqlite_master WHERE type='trigger') as count"
          )
          .get();
        assert.equal(triggers?.count, 8, 'triggers persist across reopen');
      } finally {
        h2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('test 4: node_id is stable across openDatabase close/reopen cycles', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-nodeid-test-'));
    const dbPath = path.join(dir, `${crypto.randomUUID()}.db`);
    try {
      const h1 = openDatabase(dbPath);
      const id1 = ensureNodeId(h1);
      h1.close();
      assert.match(id1, UUID_V4, `expected UUIDv4, got ${id1}`);

      const h2 = openDatabase(dbPath);
      try {
        const id2 = ensureNodeId(h2);
        assert.equal(id2, id1, 'node_id must be stable across restart');
      } finally {
        h2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('test 5: ensureNodeId is idempotent within a single handle', () => {
    const handle = openDatabase(':memory:');
    try {
      const id1 = ensureNodeId(handle);
      const id2 = ensureNodeId(handle);
      assert.equal(id1, id2, 'second call must return the same UUID');
      assert.match(id1, UUID_V4);
    } finally {
      handle.close();
    }
  });
});
