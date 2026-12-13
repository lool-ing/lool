// Authored for lool. Not ported from upstream.
//
// In-memory push queue for liveresultat result pushes.
//
// Architecture:
//
//   createPushQueue(opts) → PushQueueHandle
//   PushQueueHandle.enqueue(competitionId) → schedules debounced push
//   PushQueueHandle.stop() → clears all timers
//   PushQueueHandle.status() → { lastPushAt, lastSuccessAt, lastError, queueSize, retryCount }
//
// Debounce semantics (no push per punch):
//   - enqueue(competitionId) schedules a push AFTER debounceMs (default 15_000 ms).
//   - Multiple calls within the window are coalesced: only one push fires,
//     always using the LATEST snapshot so stale data never overwrites fresh data.
//   - The pending timer is replaced on each call; no stale closures.
//
// Retry semantics (mitigate):
//   - On failure: exponential backoff (retryDelayMs * 2^attempt), capped at maxRetries.
//   - Max 3 retries by default. After that the queue is idle until next enqueue().
//   - stop() clears all pending timers immediately.
//
// Known limitation (accept):
//   In-memory only. Queue state is lost on server crash/restart. This is
//   acceptable for now because:
//   (1) auto-push re-triggers on next card_read (the queue recovers naturally),
//   (2) liveresultat is idempotent — re-pushing the same snapshot is safe,
//   (3) operator can trigger a manual push via POST .../liveresultat/push.
//   Candidate: persist last_push_at + retry_count to SQLite.

import type { FastifyBaseLogger } from 'fastify';
import type { CompetitionState } from '../../projection/types.ts';
import { buildUpload, type UploadInput } from './upload.ts';
import { LIVERESULTAT_API } from './api.ts';
import { pushToLiveresultat } from './push.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PushQueueStatus {
  lastPushAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  queueSize: number;
  retryCount: number;
}

export interface PushQueueHandle {
  /** Schedule a debounced push for the given competition. Coalesces rapid calls. */
  enqueue(competitionId: string): void;
  /** Cancel all pending timers. Call during server shutdown. */
  stop(): void;
  /** Snapshot of the queue state for the status endpoint. */
  status(): PushQueueStatus;
}

export interface PushQueueConfig {
  /** Liveresultat numeric competition ID. */
  liveresultatId: string;
  /** Liveresultat upload password. */
  liveresultatPwd: string;
  /** Liveresultat push endpoint URL. Default production URL. */
  liveresultatUrl?: string;
  /** YYYY-MM-DD; starts count from its midnight. */
  competitionDate: string;
  /** The competition clock's UTC offset in minutes (ADR-0009), for `st`. */
  clockOffsetMin: number;
}

export interface PushQueueOpts {
  /** Get the current projection state for a competition. Returns null if unknown. */
  getProjection: (competitionId: string) => CompetitionState | null;
  /** Get liveresultat config for a competition (id + pwd). Returns null when not configured. */
  getConfig: (competitionId: string) => PushQueueConfig | null;
  /** The classes to send. */
  getClasses: (competitionId: string) => UploadInput['classes'];
  /** Fastify logger for warn/info output. */
  log: FastifyBaseLogger;
  /** Debounce window in ms. Default 15_000 ms (15 s). */
  debounceMs?: number;
  /** Delay before first retry after failure in ms. Default 5_000 ms. */
  retryDelayMs?: number;
  /** Maximum retry attempts. Default 3. */
  maxRetries?: number;
  /** Fetch implementation (for testing). */
  fetchImpl?: typeof fetch;
}

const DEFAULT_LIVERESULTAT_URL = `${LIVERESULTAT_API}/upload`;
const DEFAULT_DEBOUNCE_MS = 15_000;
const DEFAULT_RETRY_DELAY_MS = 5_000;
const DEFAULT_MAX_RETRIES = 3;

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createPushQueue(opts: PushQueueOpts): PushQueueHandle {
  const debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;

  // One debounce timer per competitionId. When a new enqueue() call arrives
  // within the window, the existing timer is cleared and replaced.
  const debounceTimers = new Map<string, NodeJS.Timeout>();
  // One retry timer per competitionId (at most one retry in flight at a time).
  const retryTimers = new Map<string, NodeJS.Timeout>();

  // Status tracking (per queue, not per competition — this is a single-competition
  // queue in practice because each Fastify instance is for one active competition).
  let lastPushAt: number | null = null;
  let lastSuccessAt: number | null = null;
  let lastError: string | null = null;
  let retryCount = 0;

  function clearCompetitionTimers(competitionId: string): void {
    const dt = debounceTimers.get(competitionId);
    if (dt !== undefined) {
      clearTimeout(dt);
      debounceTimers.delete(competitionId);
    }
    const rt = retryTimers.get(competitionId);
    if (rt !== undefined) {
      clearTimeout(rt);
      retryTimers.delete(competitionId);
    }
  }

  async function attemptPush(competitionId: string, attempt: number): Promise<void> {
    const state = opts.getProjection(competitionId);
    if (state === null) {
      opts.log.warn({ competitionId }, 'liveresultat push skipped: no projection state');
      return;
    }

    const config = opts.getConfig(competitionId);
    if (config === null) {
      opts.log.warn({ competitionId }, 'liveresultat push skipped: no liveresultat config');
      return;
    }

    const upload = buildUpload({
      state,
      date: config.competitionDate,
      clockOffsetMin: config.clockOffsetMin,
      classes: opts.getClasses(competitionId),
    });

    const url = config.liveresultatUrl ?? DEFAULT_LIVERESULTAT_URL;
    const pushOpts = {
      url,
      competitionId: config.liveresultatId,
      password: config.liveresultatPwd,
      upload,
    };
    if (opts.fetchImpl !== undefined) {
      Object.assign(pushOpts, { fetchImpl: opts.fetchImpl });
    }

    lastPushAt = Date.now();
    try {
      await pushToLiveresultat(pushOpts);
      lastSuccessAt = Date.now();
      lastError = null;
      retryCount = 0;
      opts.log.info({ competitionId }, 'liveresultat push succeeded');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = msg;
      opts.log.warn({ competitionId, attempt, err: msg }, 'liveresultat push failed');

      if (attempt < maxRetries) {
        retryCount++;
        // Exponential backoff: retryDelayMs * 2^attempt (capped implicitly by maxRetries)
        const delay = retryDelayMs * Math.pow(2, attempt);
        opts.log.info(
          { competitionId, delay, nextAttempt: attempt + 1 },
          'liveresultat push retry scheduled'
        );
        const timer = setTimeout(() => {
          retryTimers.delete(competitionId);
          void attemptPush(competitionId, attempt + 1);
        }, delay);
        retryTimers.set(competitionId, timer);
      } else {
        opts.log.warn(
          { competitionId, maxRetries },
          'liveresultat push exhausted retries; will retry on next enqueue'
        );
        retryCount = 0; // Reset so next enqueue starts fresh
      }
    }
  }

  function enqueue(competitionId: string): void {
    // Cancel any existing debounce timer for this competition (coalesce).
    // Also cancel any pending retry — the fresh enqueue supersedes it.
    clearCompetitionTimers(competitionId);
    retryCount = 0; // Reset retry counter on new enqueue

    const timer = setTimeout(() => {
      debounceTimers.delete(competitionId);
      void attemptPush(competitionId, 0);
    }, debounceMs);
    debounceTimers.set(competitionId, timer);
  }

  function stop(): void {
    // Clear all debounce and retry timers.
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer);
    }
    debounceTimers.clear();
    for (const timer of retryTimers.values()) {
      clearTimeout(timer);
    }
    retryTimers.clear();
  }

  function status(): PushQueueStatus {
    return {
      lastPushAt,
      lastSuccessAt,
      lastError,
      queueSize: debounceTimers.size + retryTimers.size,
      retryCount,
    };
  }

  return { enqueue, stop, status };
}
