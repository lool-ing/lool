// Authored for lool. Not ported from upstream.
//
// Local-calendar helpers shared by the daily backup and the daily retention
// scrub, so both run on the same midnight anchor.

/** Return the epoch-ms of the next local midnight strictly AFTER `nowMs`.
 * `setHours(24, 0, 0, 0)` jumps to the next day 00:00:00 (local TZ). */
export function nextMidnightMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

/** Format `d` as `YYYY-MM-DD` in the LOCAL TZ. `toISOString()` would shift to
 * UTC — at Stockholm local midnight (CEST) UTC is still the previous day,
 * which would produce off-by-one filenames and cutoff dates. */
export function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
