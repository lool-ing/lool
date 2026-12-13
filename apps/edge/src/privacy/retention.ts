// Authored for lool. Not ported from upstream.
//
// scheduleDailyRetention — cron-in-process daily PII scrub. Runs at the
// next local midnight + every 24h thereafter; updates competitor rows
// belonging to competitions whose `date` is older than `retentionDays`
// (default 30) so name='Anonymiserad', club=null, scrubbed_at_ms=now().
// A competition on evidence hold (competitions.retention_hold_since_ms) is
// skipped, competitors and hired-card contacts alike, until it is released.
//
// IMPORTANT — what is scrubbed:
//   - competitors.name (PII) → 'Anonymiserad'
//   - competitors.club (PII) → NULL
//   - competitors.birth_year (PII) → NULL
//   - competitors.scrubbed_at_ms (audit trail) → now()
//   - hired_cards.contact_name (PII) → NULL
//   - hired_cards.contact_phone (PII) → NULL
//   - hired_cards.contact_email (PII) → NULL
//   - hired_cards.note (may contain PII) → NULL
//
// What is KEPT (so this is pseudonymisation, not anonymisation, ADR-0006):
//   - competitors.card_number — personal data while it links a person to
//     a race; it can still be joined with the national runner cache
//   - competitors.consent_status + consent_at_ms — that the publication
//     notice was given (the field names say consent; it is a notice)
//   - hired_cards.card_number, marked_at_ms, returned_at_ms
//   - events.payload — append-only: card numbers, punches and times, and
//     competitor ids; never a name (card_bound names the competitor id).
//     card_read payloads stored before ADR-0006 carry card_holder (the
//     on-card owner data); new ones carry neither that nor the chip UID.
//     Operators are advised to encrypt the disk.
//
// SCRUB vs DELETE: A7 confirmed SCRUB. DELETE would cascade onto event
// rows that have FK references and would mutate the append-only log;
// SCRUB removes names and contacts while keeping the results structure for
// post-event analysis and IOF XML export of historical events.
//
// Idempotent: rows already scrubbed (scrubbed_at_ms IS NOT NULL) are
// skipped by the WHERE clause, so re-runs are safe and the result count
// drops to 0 once a competition has been fully scrubbed.
//
// On error: log to stderr, retry in 1h (transient SQLite lock contention,
// disk-full, etc.). Mirrors the backup scheduler's error policy.
//
// Notes:
// - SCRUB interpretation, card_number kept
// - hired_cards.contact_* added to scrub list; note may carry PII
// - 30 days covers a protest and an appeal in the common case (SOFT TR
//   10.3: 14 days per instance); a longer case is an evidence hold

import { sql, and, isNull } from 'drizzle-orm';

import { competitors, hiredCards } from '../db/schema.ts';
import type { DbHandle } from '../db/index.ts';

export interface RetentionOpts {
  /** Days post-event-date after which PII is scrubbed. Default 30. */
  retentionDays?: number;
  /** Tests inject a fixed clock so the cutoff_date is
   * deterministic regardless of when the test runs. */
  testClock?: { now: () => number };
  /** The competitions whose runners were just scrubbed, so the cached
   * public results drop the names (bin/lool.ts recomputes them). */
  onScrubbed?: (competitionIds: string[]) => void;
}

export interface RetentionResult {
  scrubbed_count: number;
  /** ISO date 'YYYY-MM-DD' — competitions with `date < cutoff_date` were in scope. */
  cutoff_date: string;
}

export interface RetentionHandle {
  /** Trigger a one-off scrub right now (admin endpoint + tests). */
  runNow: () => Promise<RetentionResult>;
  /** Cancel the scheduled chain. Idempotent. */
  stop: () => void;
}

/** Match the backup scheduler's next-midnight calc — both run on the same
 * anchor so a single laptop never sees the two schedulers race for the
 * SQLite write lock at exactly midnight (they queue, but coincident
 * scheduling is still cleaner). */
function nextMidnightMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

/** Format `d` as `YYYY-MM-DD` in the LOCAL TZ. `toISOString()` would shift to
 * UTC — at Stockholm local midnight (CEST) UTC is still the previous day,
 * which would produce a cutoff_date off by one. */
export function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** One-hour retry interval after a transient failure. */
const RETRY_MS = 60 * 60 * 1000;

export function scheduleDailyRetention(
  handle: DbHandle,
  opts: RetentionOpts = {}
): RetentionHandle {
  const now = opts.testClock?.now ?? Date.now;
  const retentionDays = opts.retentionDays ?? 30;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  async function runOnce(): Promise<RetentionResult> {
    const cutoffMs = now() - retentionDays * 86400000;
    const cutoffDate = formatLocalDate(new Date(cutoffMs));
    // UPDATE competitors SET name='Anonymiserad', club=NULL, scrubbed_at_ms=now()
    //   WHERE scrubbed_at_ms IS NULL
    //     AND competition_id IN (SELECT id FROM competitions WHERE date < ?)
    // The subquery + isNull combine to make the update idempotent (already-
    // scrubbed rows skipped) and to scope the scrub to the correct dated
    // competitions only — same-day competitions aren't touched.
    const scrubbed = handle.db
      .update(competitors)
      .set({ name: 'Anonymiserad', club: null, birthYear: null, scrubbedAtMs: now() })
      .where(
        and(
          isNull(competitors.scrubbedAtMs),
          sql`competition_id IN (SELECT id FROM competitions WHERE date < ${cutoffDate} AND retention_hold_since_ms IS NULL)`
        )
      )
      .returning({ competitionId: competitors.competitionId })
      .all();

    // Hired_cards.contact_* scrub extension. Same cutoff
    // as competitors; same "skip already-clean rows" idempotency guard
    // (achieved via the contact_* IS NOT NULL clause rather than a
    // scrubbed_at_ms column, because the audit trail we want to preserve
    // on hired_cards is marked_at_ms / returned_at_ms — adding another
    // timestamp would be redundant).
    const hiredResult = handle.db
      .update(hiredCards)
      .set({
        contactName: null,
        contactPhone: null,
        contactEmail: null,
        note: null,
      })
      .where(
        sql`competition_id IN (SELECT id FROM competitions WHERE date < ${cutoffDate}
                                   AND retention_hold_since_ms IS NULL)
            AND (contact_name IS NOT NULL OR contact_phone IS NOT NULL
                 OR contact_email IS NOT NULL OR note IS NOT NULL)`
      )
      .run();

    const ids = [...new Set(scrubbed.map((r) => r.competitionId))];
    if (ids.length > 0) opts.onScrubbed?.(ids);

    return {
      scrubbed_count: scrubbed.length + hiredResult.changes,
      cutoff_date: cutoffDate,
    };
  }

  /** Retry the failed job after 1h. The previous version called
   * `schedule()` here, which re-computed the delay to the NEXT midnight and
   * effectively skipped the day. We must call `runOnce()` itself. */
  function retry(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void (async () => {
        try {
          await runOnce();
        } catch (e) {
          process.stderr.write(`[retention] retry failed: ${(e as Error).message}\n`);
          retry();
          return;
        }
        schedule();
      })();
    }, RETRY_MS);
  }

  function schedule(): void {
    if (stopped) return;
    const delay = nextMidnightMs(now()) - now();
    timer = setTimeout(() => {
      void (async () => {
        try {
          await runOnce();
        } catch (e) {
          process.stderr.write(`[retention] failed: ${(e as Error).message}\n`);
          retry();
          return;
        }
        schedule();
      })();
    }, delay);
  }

  schedule();

  return {
    runNow: runOnce,
    stop: () => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
