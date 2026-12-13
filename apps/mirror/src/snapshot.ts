// Authored for lool. Not ported from upstream.
//
// The file the poller writes and the public server reads. The two
// processes share nothing else.

import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { hideGuessResults, type MirrorSnapshot } from '@lool-ing/shared-types';

export const SNAPSHOT_FILE = 'snapshot.json';

/** Older than this, the snapshot is shown as stale and pre-guesses close. */
export const STALE_MS = 60_000;

/** Older than this, a snapshot left behind by a stopped poller serves no names. */
const EXPIRE_MS = 24 * 3_600_000;

/** The competition as the mirror keeps it: the contract's fields plus
 * the competition clock's offset, so pages show times of day on that
 * clock (ADR-0009). */
export type MirrorCompetition = NonNullable<MirrorSnapshot['competition']> & {
  clock_offset_min: number | null;
};

/** What `/api/state` and the stream send: the snapshot as of now. */
export interface MirrorState extends MirrorSnapshot {
  server_time_ms: number;
  stale: boolean;
}

export const EMPTY_SNAPSHOT: MirrorSnapshot = {
  written_at_ms: 0,
  competition: null,
  entrants: null,
  results: null,
  fika: null,
};

export const toState = (s: MirrorSnapshot, now: number): MirrorState => ({
  ...(now - s.written_at_ms > EXPIRE_MS
    ? { ...EMPTY_SNAPSHOT, written_at_ms: s.written_at_ms }
    : s),
  server_time_ms: now,
  stale: now - s.written_at_ms > STALE_MS,
});

/** Hidden again on read: a snapshot an older poller wrote may hold it all.
 * Results too broken to hide throw, and the last good snapshot stays. */
const hidden = (s: MirrorSnapshot): MirrorSnapshot => ({
  ...s,
  results: s.results && hideGuessResults(s.results),
});

let tmpSeq = 0;

/** Readers see the old file or the new one, never half of one. */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${tmpSeq++}`);
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, file);
}

/** The snapshot in `dataDir`, or null when it is missing or unreadable. */
export async function readSnapshot(dataDir: string): Promise<MirrorSnapshot | null> {
  try {
    const s = JSON.parse(await readFile(path.join(dataDir, SNAPSHOT_FILE), 'utf8')) as Record<
      string,
      unknown
    > | null;
    const part = (k: string) => typeof s?.[k] === 'object'; // an object, an array or null
    return typeof s?.['written_at_ms'] === 'number' &&
      ['competition', 'entrants', 'results', 'fika'].every(part)
      ? hidden(s as unknown as MirrorSnapshot)
      : null;
  } catch {
    return null;
  }
}
