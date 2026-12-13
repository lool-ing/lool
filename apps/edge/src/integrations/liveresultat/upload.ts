// Authored for lool. Not ported from upstream.
//
// The whole competition as Liveresultat's JSON upload takes it
// (https://liveresultat.orientering.se/beta/docs). "complete" deletes what is
// not in it, so a runner or class removed here disappears there. The MeOS
// format it also takes (MOPComplete) leaves them standing.
//
// Times are hundredths of a second: starts from midnight of the competition
// date on the competition clock (ADR-0009), not wrapped at 24 h; results as
// running time.

import { createHash } from 'node:crypto';

import type { CompetitionState, PunchStatus } from '../../projection/types.ts';
import { clockToEpochMs } from '../../time/competitionClock.ts';
import { publicIdentity } from '../../privacy/protectedIdentity.ts';

const FINISH = 1000;
const NO_TIME = -1;
/** Liveresultat's codes. A runner without a status yet sends no result. */
const STATUS: Record<Exclude<PunchStatus, 'PEND'>, number> = {
  OK: 0,
  DNS: 1,
  DNF: 2,
  MP: 3,
  DQ: 4,
  MAX: 5,
  CANCEL: 11,
};
const OK_WITHOUT_TIME = 20;

export interface LiveresultatUpload {
  mode: 'complete';
  classes: Array<{ name: string }>;
  runners: Array<{ id: number; name: string; club?: string; class: string; start?: number }>;
  results: Array<{ runnerId: number; control: number; time: number; status: number }>;
}

export interface UploadInput {
  state: CompetitionState;
  /** YYYY-MM-DD */
  date: string;
  /** The competition clock's UTC offset in minutes (ADR-0009). */
  clockOffsetMin: number;
  /** The classes to send; nobody in any other class is sent. */
  classes: ReadonlyArray<{ id: string; name: string }>;
}

/** Liveresultat keeps runners by an integer, ours are text: a number for
 * each id, the same in every upload. 31 bits of a hash; on a collision the
 * later id takes the next free. */
export function runnerNumbers(ids: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  const taken = new Set<number>();
  for (const id of [...new Set(ids)].sort()) {
    let n = createHash('sha256').update(id).digest().readUInt32BE() >>> 1;
    while (n === 0 || taken.has(n)) n = (n + 1) % 2 ** 31;
    taken.add(n);
    out.set(id, n);
  }
  return out;
}

export function buildUpload(input: UploadInput): LiveresultatUpload {
  const className = new Map(input.classes.map((c) => [c.id, c.name]));
  const numbers = runnerNumbers(input.state.competitors.keys());
  const midnightMs = clockToEpochMs(input.date, 0, input.clockOffsetMin);
  const runners: LiveresultatUpload['runners'] = [];
  const results: LiveresultatUpload['results'] = [];
  for (const cv of input.state.competitors.values()) {
    const cls = className.get(cv.class_id);
    if (cls === undefined) continue;
    const id = numbers.get(cv.id)!;
    const shown = publicIdentity(cv);
    runners.push({
      id,
      name: shown.name,
      ...(shown.club ? { club: shown.club } : {}),
      class: cls,
      ...(cv.start_time_ms === null
        ? {}
        : { start: Math.round((cv.start_time_ms - midnightMs) / 10) }),
    });
    if (cv.status === 'PEND') continue;
    const timed = cv.status === 'OK' && !cv.no_timing && cv.elapsed_time_ms !== null;
    results.push({
      runnerId: id,
      control: FINISH,
      time: timed ? Math.round(cv.elapsed_time_ms! / 10) : NO_TIME,
      status: cv.status === 'OK' && !timed ? OK_WITHOUT_TIME : STATUS[cv.status],
    });
  }
  const used = new Set(runners.map((r) => r.class));
  return {
    mode: 'complete',
    classes: [...className.values()].filter((name) => used.has(name)).map((name) => ({ name })),
    runners,
    results,
  };
}
