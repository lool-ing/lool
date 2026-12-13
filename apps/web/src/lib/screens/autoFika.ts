// Authored for lool. Not ported from upstream.
//
// Auto-fika (ADR-0019): the fika desk serves its guests by itself, a
// faster runner more often.

import { FIKA_ITEMS, type FikaItem } from '@lool-ing/shared-types';

/** One portion every 60–180 s: 5 min/km or faster is 60 s, 15 min/km or
 * slower 180 s. No prognosis: the middle, 120 s. */
export const intervalMs = (paceSPerKm: number | null): number =>
  paceSPerKm === null ? 120_000 : Math.min(180, Math.max(60, paceSPerKm / 5)) * 1000;

/** Pepparkaka three times as often as each other item; r in [0, 1). */
export function pickItem(r: number): FikaItem {
  const weighted: FikaItem[] = ['pepparkaka', 'pepparkaka', ...FIKA_ITEMS];
  return weighted[Math.floor(r * weighted.length)]!;
}

/** From the start and six hours on, where the board stops growing too:
 * there is no "race over", and a forgotten tab must not serve all night. */
export const autoRunning = (startedAtMs: number | null, nowMs: number): boolean =>
  startedAtMs !== null && nowMs >= startedAtMs && nowMs < startedAtMs + 6 * 3_600_000;
