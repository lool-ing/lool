// Authored for lool. Not ported from upstream.

import { formatClockTime } from '@lool-ing/shared-types';
import { t } from '../i18n/index.ts';

/** What to ask before a start by hand moves a common start (ADR-0019),
 * planned ahead or already passed. Times on the competition clock. */
export function movesStartQuestion(plannedMs: number, offsetMin: number): string {
  const clock = (ms: number) => formatClockTime(ms, offsetMin).replace(/:00$/, '');
  const time = clock(plannedMs);
  return plannedMs > Date.now()
    ? t('race.confirm.movesStart', { time })
    : t('race.confirm.movesPassed', {
        time,
        now: formatClockTime(Date.now(), offsetMin).slice(0, 5),
      });
}
