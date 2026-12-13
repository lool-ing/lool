// Authored for lool. Not ported from upstream.
//
// Typed db handle factory for apps/edge. Opens a better-sqlite3 connection,
// sets the locked WAL pragmas, runs the embedded migrator (the journal
// walk), and returns the drizzle handle + the raw sqlite instance + a
// close() helper.
//
// Pattern S-2 (sink injection): production code calls `openDatabase(dbPath)`
// once at boot; tests pass `':memory:'` or a tmpdir-rooted path and never
// touch a shared global. No top-level side effects.
//
// Notes:
// - sink injection for testability
//
// WAL pragma set is the standard better-sqlite3 + WAL recipe:
//   journal_mode=WAL — concurrent readers + a single writer, crash-safe
//   synchronous=NORMAL — fast + safe under WAL (FULL is unnecessary)
//   foreign_keys=ON — enforce the FK declarations in schema.ts
//   cache_size=-32000 — 32 MB page cache (negative = KB; positive = pages)
//   temp_store=MEMORY — keep temp tables off disk for speed

import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';

import * as schema from './schema.ts';
import { runMigrations } from './migrate.ts';
import { rebuildStartTimeCache } from './startTimes.ts';
import { attachEventorRegister, attachedRegisterFile } from './eventorRegister.ts';
import { memorySecrets, type SecretsStore } from '../config/secrets.ts';

export type DrizzleDb = ReturnType<typeof drizzle<typeof schema>>;

export interface DbHandle {
  db: DrizzleDb;
  sqlite: Database.Database;
  /** API keys, passwords and the cookie secret (config/secrets.ts): the
   * secrets file in production, memory elsewhere. Never the database. */
  secrets: SecretsStore;
  close: () => void;
}

/** Open (or create) a SQLite database at `dbPath`, configure the locked
 * WAL pragmas, run pending migrations, and return a typed handle. Pass
 * `':memory:'` in tests; pass a real path in production. */
export function openDatabase(dbPath: string, secrets: SecretsStore = memorySecrets()): DbHandle {
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('cache_size = -32000');
  sqlite.pragma('temp_store = MEMORY');
  // Multi-reader concurrent inserts from multiple BridgeLifecycle instances
  // can race on the same SQLite file. busy_timeout lets a writer retry for
  // up to 5 s before returning SQLITE_BUSY (WAL already allows one writer +
  // concurrent readers; this covers the brief write-lock contention window).
  sqlite.pragma('busy_timeout = 5000');
  runMigrations(sqlite);
  const memory = dbPath === ':memory:';
  // The Eventor register is a file of its own (db/eventorRegister.ts).
  attachEventorRegister(sqlite, memory ? ':memory:' : `${dbPath}-eventor`);
  const db = drizzle(sqlite, { schema });
  const close = () => {
    // An in-memory database's register moved to a temporary file at its first import.
    const register = memory && sqlite.open ? attachedRegisterFile(sqlite) : '';
    sqlite.close();
    if (register) rmSync(register, { force: true });
  };
  const handle: DbHandle = { db, sqlite, secrets, close };
  // ADR-0003 update: competitors.start_time_ms is a cache of the events.
  rebuildStartTimeCache(handle);
  return handle;
}
