// Authored for lool. Not ported from upstream.
//
// POST /api/pre-guess: a runner's own guess before race day, kept as a
// draft in <data-dir>/pre-guesses.json, shaped
// { [competitor_id]: { guess_ms, at_ms } }, or { fika_count, at_ms } for
// a fika guest. Nothing here reaches lool:
// lool reads the file, treats every draft as untrusted, and the desk
// shows it only as a suggestion that the cardholder confirms.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parseFikaCount, parseGuess, type MirrorSnapshot } from '@lool-ing/shared-types';
import { STALE_MS, writeJsonAtomic } from './snapshot.ts';

export const DRAFTS_FILE = 'pre-guesses.json';

const MINUTE = 60_000;
const PER_ADDRESS = 10;
const TOTAL = 300;
const CHANGES_PER_ENTRANT = 5;

type Draft = ({ guess_ms: number } | { fika_count: number }) & { at_ms: number };

export interface Outcome {
  status: number;
  body?: { error: string };
}

/** A sliding one-minute window per key: true while under `limit`. */
function limiter(limit: number) {
  const hits = new Map<string, number[]>();
  let swept = 0;
  return (key: string, now: number): boolean => {
    // Forget quiet keys once a minute: memory follows recent traffic.
    if (now - swept >= MINUTE) {
      swept = now;
      for (const [k, ts] of hits) if (now - ts[ts.length - 1]! >= MINUTE) hits.delete(k);
    }
    const recent = (hits.get(key) ?? []).filter((at) => now - at < MINUTE);
    const ok = recent.length < limit;
    if (ok) recent.push(now);
    hits.set(key, recent);
    return ok;
  };
}

/** Throws on a file it cannot read, so serve refuses to start rather
 * than overwrite drafts it did not understand. */
async function loadDrafts(file: string): Promise<Map<string, Draft>> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw err;
  }
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} is not a drafts file`);
  }
  return new Map(Object.entries(parsed as Record<string, Draft>));
}

const fail = (status: number, error: string): Outcome => ({ status, body: { error } });

/** Closed, failing closed: no fresh snapshot, no entrant list, or the
 * planned start has passed or the race has started. */
function closed(s: MirrorSnapshot, now: number): boolean {
  const c = s.competition;
  return (
    c === null ||
    s.entrants === null ||
    now - s.written_at_ms > STALE_MS ||
    c.race_started_at_ms !== null ||
    (c.planned_start_ms !== null && now >= c.planned_start_ms)
  );
}

/** The handler for one parsed body (undefined when it was not JSON),
 * from the address in CF-Connecting-IP ('' without one). */
export async function createPreGuess(
  dataDir: string,
  now: () => number,
  snapshot: () => MirrorSnapshot
) {
  const file = path.join(dataDir, DRAFTS_FILE);
  const perAddress = limiter(PER_ADDRESS);
  const total = limiter(TOTAL);
  // shortcut: change counts live in memory and start over when serve restarts; persist them if abuse shows up.
  const changes = new Map<string, number>();
  let drafts = await loadDrafts(file);
  let writing: Promise<unknown> = Promise.resolve();

  return async (body: unknown, address: string): Promise<Outcome> => {
    const at = now();
    if (!perAddress(address, at) || !total('', at)) return fail(429, 'rate_limited');
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return fail(400, 'bad_request');
    }
    const s = snapshot();
    if (closed(s, at)) return fail(400, 'closed');
    const { competitor_id: id, guess } = body as Record<string, unknown>;
    const entrant = s.entrants?.find((e) => e.competitor_id === id);
    if (typeof id !== 'string' || entrant === undefined) {
      return fail(400, 'unknown_competitor');
    }
    const parse = entrant.fika ? parseFikaCount : parseGuess;
    const value = typeof guess === 'string' ? parse(guess) : null;
    if (value === null) return fail(400, 'bad_guess');
    // One save at a time, and a draft and its change count only once the
    // file holds it: a failed save changes nothing.
    const save = writing.then(async (): Promise<Outcome> => {
      const n = changes.get(id) ?? 0;
      if (n >= CHANGES_PER_ENTRANT) return fail(429, 'too_many_changes');
      const draft = entrant.fika ? { fika_count: value } : { guess_ms: value };
      const next = new Map(drafts).set(id, { ...draft, at_ms: at });
      await writeJsonAtomic(file, Object.fromEntries(next));
      drafts = next;
      changes.set(id, n + 1);
      return { status: 204 };
    });
    writing = save.catch(() => undefined);
    return save;
  };
}
