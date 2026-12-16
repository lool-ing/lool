// Authored for lool. Not ported from upstream.
//
// scheduleDailyBackup — cron-in-process daily SQLite backup. Runs at the
// next local midnight + every 24h thereafter; produces `lool.db.bak-
// YYYY-MM-DD` files in `opts.backupDir` (default './backups'), retains the
// most recent N (default 7), prunes older snapshots.
//
// Uses better-sqlite3's online `db.backup(filename)` API — NOT a file copy.
// File copies under WAL produce torn snapshots (the -wal sidecar holds
// uncommitted pages that the main file has not yet checkpointed). This is why `backup()` is the safe
// recipe SQLite ships for live-database snapshotting.
//
// Also runs once at start, so a machine that is never up at midnight still
// backs up (and the date-stamped file is overwritten, not duplicated).
//
// Pattern: setTimeout chain anchored on next midnight. Pure JS, no
// node-cron dep (we DO hand-roll here because
// the schedule is one-shot-at-midnight, not generic cron, so a 25-line
// setTimeout chain beats the dependency).
//
// On error: log to stderr, retry in 1h (transient FS error / disk-full).
//
// Evidence hold (ADR-0006): while a competition has
// retention_hold_since_ms set, the run also keeps
// `lool.db.held-YYYY-MM-DD-<competition id>-<hold since ms>`, written once on
// the first run after that hold began. It is never overwritten or pruned;
// the operator deletes it after the hold is released.
// It is a whole-database snapshot, so it also keeps every other
// competition's personal data as of that day.
//
// Notes:
// - daily SQLite backup; no human action
// - testClock injection so tests can drive scheduling without waiting wall-clock hours

import path from 'node:path';
import { mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';

import type { DbHandle } from '../db/index.ts';
import { formatLocalDate, nextMidnightMs } from '../localDate.ts';

export interface BackupOpts {
  /** Directory where backup snapshots are written. Created if missing. */
  backupDir: string;
  /** How many recent snapshots to retain. Older files are pruned. Default 7. */
  keepLast?: number;
  /** Tests inject `{ now: () => fixedMs }` so the setTimeout
   * delay math + the filename's YYYY-MM-DD stamp are deterministic. */
  testClock?: { now: () => number };
}

export interface BackupHandle {
  /** Trigger a one-off backup right now (admin endpoint + tests). */
  runNow: () => Promise<{ dest: string }>;
  /** Cancel the scheduled chain. Idempotent. */
  stop: () => void;
}

/** One-hour retry interval after a transient failure. */
const RETRY_MS = 60 * 60 * 1000;

/** Delete all-but-the-most-recent `keepLast` snapshots in `dir`. Newest by
 * the date embedded in the filename (lexicographic sort on YYYY-MM-DD).
 * Filename match is anchored to the bak- date pattern so unrelated files in
 * the same directory are NOT touched.
 *
 * Filename date is preferred over filesystem mtime because mtime drifts on
 * copy/clone/restore-from-backup operations while the embedded date is the
 * canonical identity (one backup per day, see runOnce()). */
function prune(dir: string, keepLast: number): void {
  if (!existsSync(dir)) return;
  const files = readdirSync(dir).filter((f) => /^lool\.db\.bak-\d{4}-\d{2}-\d{2}$/.test(f));
  // YYYY-MM-DD sorts lexicographically. Sort ascending then reverse so the
  // newest sits at index 0, matching the prior mtime-DESC semantics.
  files.sort();
  files.reverse();
  for (const f of files.slice(keepLast)) {
    try {
      unlinkSync(path.join(dir, f));
    } catch {
      /* best-effort — a concurrent operator-rm doesn't break the scheduler */
    }
  }
}

export function scheduleDailyBackup(handle: DbHandle, opts: BackupOpts): BackupHandle {
  const now = opts.testClock?.now ?? Date.now;
  const keepLast = opts.keepLast ?? 7;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  mkdirSync(opts.backupDir, { recursive: true });

  /** One pinned snapshot per hold, named by the competition and the time
   * the hold began, so it was taken while that hold was on. A hold set
   * later (even the same day) gets its own. */
  async function pinForHold(dateStr: string): Promise<void> {
    const holds = handle.sqlite
      .prepare(
        `SELECT id, retention_hold_since_ms AS since FROM competitions WHERE retention_hold_since_ms IS NOT NULL`
      )
      .all() as Array<{ id: string; since: number }>;
    const files = readdirSync(opts.backupDir);
    for (const { id, since } of holds) {
      const tag = `-${id}-${since}`;
      if (files.some((f) => f.startsWith('lool.db.held-') && f.endsWith(tag))) continue;
      await handle.sqlite.backup(path.join(opts.backupDir, `lool.db.held-${dateStr}${tag}`));
    }
  }

  async function runOnce(): Promise<{ dest: string }> {
    const dateStr = formatLocalDate(new Date(now()));
    const dest = path.join(opts.backupDir, `lool.db.bak-${dateStr}`);
    // better-sqlite3 db.backup(filename) is the WAL-consistent online API.
    // Two calls on the same day overwrite the same destination — node will
    // unlink the existing file inside the native binding.
    await handle.sqlite.backup(dest);
    prune(opts.backupDir, keepLast);
    await pinForHold(dateStr);
    return { dest };
  }

  /** Run the job, then chain to the next midnight; on failure retry in 1h
   * (disk full, permission glitch) instead of waiting another 24h. */
  async function attempt(): Promise<void> {
    if (stopped) return;
    // Anchor on the day the run began: one that crosses midnight must not skip a day.
    const startedAt = now();
    try {
      await runOnce();
    } catch (e) {
      process.stderr.write(`[backup] failed: ${(e as Error).message}\n`);
      if (!stopped) timer = setTimeout(() => void attempt(), RETRY_MS);
      return;
    }
    if (stopped) return;
    timer = setTimeout(() => void attempt(), nextMidnightMs(startedAt) - now());
  }

  // The start-up run; runNow waits for it so the two never overlap.
  const started = attempt();

  return {
    runNow: async () => {
      await started;
      return runOnce();
    },
    stop: () => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
