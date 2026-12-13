// Authored for lool. Not ported from upstream.
//
// scheduleEventorBoot — the staleness-gated, fire-and-forget Eventor
// cache refresher. Mirrors the BackupHandle shape
// from backup/daily.ts so admin/route binding is uniform.
//
//   scheduleEventorBoot(handle, opts) → { runNow, fetchState, stop }
//
// Runs never overlap: a call made during a run starts after it, with the key
// as it then is. The staleness gate (step 2) is for the call at start, so a
// restart does not fetch a fresh register again; runNow({ force: true }),
// from "Uppdatera" and a saved key, always fetches. fetchState() is what
// GET /api/eventor/status reports; memory only, a restart fetches again.
//
// Behavior of runNow():
//
//   1. Call opts.apiKey() to resolve the key at refresh time (NOT boot
//      time). If the resolver returns
//      undefined/empty → log info "Eventor: nyckel saknas
//      (EVENTOR_API_KEY) — falling back to firmware hint" and
//      return { skipped: true, reason: 'no_key' }. NEVER call downloadFn.
//      The per-call resolution is what lets the settings UI's "Spara +
//      Uppdatera Eventor" workflow succeed without a bridge restart.
//   2. Unless forced, read the config row `eventor_cache_refreshed_at_ms`.
//      If it exists AND `now - parseInt(value) < staleThresholdMs` (default
//      7 days) → log info "Eventor: cache N dagar gammal — skipping
//      refresh" and return { skipped: true, reason: 'fresh' }.
//   3. If the marker is missing → reason is 'empty' (same downstream
//      code path as 'fresh' but distinguishable in logs).
//   4. Call downloadFn({ apiKey }). On rejection → log warn "Eventor:
//      refresh failed" and return { skipped: true, reason:
//      'network_error', error } WITHOUT THROWING.
//   5. On resolve, call ingestFn(handle, paths, nowFn()); log the row
//      counts; return { skipped: false, competitors, clubs }.
//
// stop() is a no-op: the refresher deliberately has no cron,
// so there is no setTimeout chain to cancel. The method is kept in
// the API for parity with BackupHandle so the admin route binding doesn't
// need a type-guard.

import { promises as fsp } from 'node:fs';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { EventorFetchError } from '@lool-ing/shared-types';

import type { DbHandle } from '../db/index.ts';
import { config as configTable, eventorCompetitors } from '../db/schema.ts';
import { downloadEventorPayloads } from './download.ts';
import { ingestEventorCache } from './cache.ts';

export interface EventorBootOpts {
  /** Eventor API key resolver. Called fresh on every runNow() so that
   * keys written via the settings UI (PUT /api/settings/integrations →
   * config table) are picked up without a bridge restart. Returns
   * undefined/empty when the bridge runs without Eventor — boot.ts logs
   * and skips. */
  apiKey: () => string | undefined;
  /** Fastify logger — info for normal staleness checks, warn for the
   * network-failure path. */
  logger: FastifyBaseLogger;
  /** Tests inject a mock download / ingest so the
   * staleness gate can be exercised deterministically. */
  downloadFn?: typeof downloadEventorPayloads;
  ingestFn?: typeof ingestEventorCache;
  /** Staleness window in ms; default 7 days. */
  staleThresholdMs?: number;
  /** Clock injection so tests can drive the gate. */
  nowFn?: () => number;
}

export type EventorBootResult =
  | {
      skipped: false;
      competitors: number;
      clubs: number;
      /** competitors whose Eventor club_id had no matching
       * row in the just-loaded clubs.xml; nulled to keep the runner
       * searchable. Surfaced for observability. */
      nulledClubs: number;
    }
  | {
      skipped: true;
      reason: 'fresh' | 'empty' | 'no_key' | 'network_error' | 'ingest_error';
      /** Only present when reason='network_error' or 'ingest_error'. */
      error?: unknown;
    };

export interface EventorHandle {
  /** force: fetch even a fresh register (an explicit refresh or a new key). */
  runNow: (opts?: { force?: boolean }) => Promise<EventorBootResult>;
  fetchState: () => { fetching: boolean; error: EventorFetchError | null };
  stop: () => void;
}

/** Why a run failed, from the download's error or the failed step. */
function failureReason(r: EventorBootResult): EventorFetchError | null {
  if (!r.skipped) return null;
  if (r.reason === 'ingest_error') return 'read_failed';
  if (r.reason !== 'network_error') return null;
  const err = r.error as Error;
  const status = /eventor fetch failed: (\d+)/.exec(err.message)?.[1];
  if (status) return status === '401' || status === '403' ? 'key_rejected' : 'eventor_error';
  // A pasted curly quote or line break: fetch refuses the header, unsent.
  if (/ByteString|header value/.test(err.message)) return 'key_rejected';
  // fetch throws TypeError when it cannot connect; the timeout aborts.
  return err.name === 'TypeError' || err.name === 'AbortError' ? 'no_connection' : 'read_failed';
}

const DEFAULT_STALE_MS = 7 * 86_400_000;
const CONFIG_MARKER_KEY = 'eventor_cache_refreshed_at_ms';

export function scheduleEventorBoot(handle: DbHandle, opts: EventorBootOpts): EventorHandle {
  const downloadFn = opts.downloadFn ?? downloadEventorPayloads;
  const ingestFn = opts.ingestFn ?? ingestEventorCache;
  const staleThresholdMs = opts.staleThresholdMs ?? DEFAULT_STALE_MS;
  const nowFn = opts.nowFn ?? Date.now;

  async function run(force: boolean): Promise<EventorBootResult> {
    // (1) Resolve the API key fresh on every call:
    // settings UI writes land in the config table; we need to pick them
    // up without a restart. No API key → log + skip BEFORE any DB read
    // or HTTP call.
    const apiKey = opts.apiKey();
    if (!apiKey || apiKey.length === 0) {
      opts.logger.info('Eventor: nyckel saknas (EVENTOR_API_KEY) — falling back to firmware hint');
      return { skipped: true, reason: 'no_key' };
    }

    // (2) Staleness gate — read the config marker.
    const now = nowFn();
    const markerRow = handle.db
      .select({ value: configTable.value })
      .from(configTable)
      .where(eq(configTable.key, CONFIG_MARKER_KEY))
      .get();

    // The register is not in lool.db's backups: a marker restored with one
    // stands over an empty register.
    const registerEmpty = !handle.db
      .select({ id: eventorCompetitors.personId })
      .from(eventorCompetitors)
      .limit(1)
      .get();
    if (markerRow && !force && !registerEmpty) {
      const markerMs = Number.parseInt(markerRow.value, 10);
      if (Number.isFinite(markerMs) && now - markerMs < staleThresholdMs) {
        const ageDays = Math.floor((now - markerMs) / 86_400_000);
        opts.logger.info(`Eventor: cache ${ageDays} dagar gammal — skipping refresh`);
        return { skipped: true, reason: 'fresh' };
      }
    }
    // If marker is missing we still proceed to refresh, with reason
    // 'empty' reserved for logging (downstream behavior is identical to
    // stale). The skipped-vs-not status is encoded in result.skipped.

    // (3) Download — wrap in try/catch so a network failure DEGRADES
    //     gracefully (warn-and-run with prior cache).
    let paths;
    try {
      paths = await downloadFn({ apiKey });
    } catch (err) {
      opts.logger.warn({ err }, 'Eventor: refresh failed');
      return { skipped: true, reason: 'network_error', error: err };
    }

    // (4) Ingest — same defensive wrapper. A failed ingest leaves the
    //     prior snapshot intact (cache.ts is transactional). The finally
    //     block unlinks the ~86 MB tempfiles regardless of outcome so a
    //     long-running bridge doesn't fill its disk over weeks of refreshes.
    try {
      const result = await ingestFn(handle, paths.competitorsPath, paths.clubsPath, nowFn());
      // Surface nulledClubs in the log. A jump in
      // this counter (e.g. from 0 to thousands) means clubs.xml lost a
      // popular org between runs — operator should investigate before
      // event start. WARN threshold of >100 keeps normal background
      // noise (single-digit orphans) silent.
      const NULLED_CLUB_WARN_THRESHOLD = 100;
      const nulledTail =
        result.nulledClubs > 0 ? ` (${result.nulledClubs} runners nulled — orphan club)` : '';
      opts.logger.info(
        `Eventor: refresh ok — ${result.competitors} competitors, ${result.clubs} clubs${nulledTail}`
      );
      if (result.nulledClubs >= NULLED_CLUB_WARN_THRESHOLD) {
        opts.logger.warn(
          { nulledClubs: result.nulledClubs },
          `Eventor: ${result.nulledClubs} runners had unresolved club FK — clubs.xml may be missing orgs`
        );
      }
      return {
        skipped: false,
        competitors: result.competitors,
        clubs: result.clubs,
        nulledClubs: result.nulledClubs,
      };
    } catch (err) {
      // Distinguish ingest-side failures (parser,
      // SQLite, FK violation) from network-side failures. Operators
      // reading the log shouldn't be steered toward "check internet"
      // when the real cause is a malformed XML or a transactional
      // rollback. Network errors are handled by the (3) catch above.
      opts.logger.warn({ err }, 'Eventor: ingest failed');
      return { skipped: true, reason: 'ingest_error', error: err };
    } finally {
      await fsp.unlink(paths.competitorsPath).catch(() => undefined);
      await fsp.unlink(paths.clubsPath).catch(() => undefined);
    }
  }

  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let error: EventorFetchError | null = null;

  function runNow({ force = false } = {}): Promise<EventorBootResult> {
    pending += 1;
    const result = queue
      .then(() => run(force))
      .then((r) => {
        error = failureReason(r);
        return r;
      })
      .finally(() => {
        pending -= 1;
      });
    queue = result.catch(() => undefined);
    return result;
  }

  const fetchState = () => ({ fetching: pending > 0, error });

  function stop(): void {
    // The refresher deliberately has no cron, so there is no timer to cancel. Parity stub.
  }

  return { runNow, fetchState, stop };
}
