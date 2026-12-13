// Authored for lool. Not ported from upstream.
//
// `lool-mirror poll`: runs on the operator machine and reads the edge
// over loopback, so the edge treats it as the operator and would answer
// any route. What keeps staff data off the internet is here: a fixed
// list of four public URLs, no redirects, and a snapshot built field by
// field, never by copying a response.

import { mkdirSync } from 'node:fs';
import path from 'node:path';

import {
  FIKA_ITEMS,
  type FikaBoardDTO,
  type FikaItem,
  type GuessEntrantDTO,
  type GuessResultsDTO,
  type GuessRunnerDTO,
  hideGuessResults,
  type MirrorSnapshot,
} from '@lool-ing/shared-types';
import { SNAPSHOT_FILE, writeJsonAtomic, type MirrorCompetition } from './snapshot.ts';

export const POLL_MS = 5_000;

export interface PollUrls {
  competition: string;
  entrants: string;
  results: string;
  fika: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The only URLs poll ever requests. Throws unless `loolUrl` is a bare
 * loopback http origin and `competitionId` a uuid. */
export function pollUrls(loolUrl: string, competitionId: string): PollUrls {
  const bad = new Error('--lool-url must be a loopback origin like http://127.0.0.1:3200');
  let u: URL;
  try {
    u = new URL(loolUrl);
  } catch {
    throw bad;
  }
  if (
    u.protocol !== 'http:' ||
    !LOOPBACK.has(u.hostname) ||
    u.username !== '' ||
    u.password !== '' ||
    u.pathname !== '/' ||
    u.search !== '' ||
    u.hash !== ''
  ) {
    throw bad;
  }
  if (!UUID.test(competitionId)) throw new Error('--competition-id must be a competition uuid');
  const base = `${u.origin}/api/competitions/${competitionId}`;
  return {
    competition: base,
    entrants: `${base}/guess-entrants`,
    results: `${base}/guess-results`,
    fika: `${base}/fika-board`,
  };
}

/** The parsed body, or null when the edge has no such route (404).
 * Anything else that is not 2xx, a redirect included, throws. */
async function getPart(url: string): Promise<unknown> {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(4_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const theme = (v: unknown) => (v === 'jul' ? 'jul' : 'none') as 'jul' | 'none';

function pickCompetition(body: unknown): MirrorCompetition | null {
  const c = obj(obj(body)?.['competition']);
  if (!c || typeof c['id'] !== 'string') return null;
  return {
    id: c['id'],
    name: str(c['name']),
    theme: theme(c['theme']),
    planned_start_ms: num(c['planned_start_ms']),
    race_started_at_ms: num(c['race_started_at_ms']),
    clock_offset_min: num(c['clock_offset_min']),
  };
}

const pickEntrants = (body: unknown): GuessEntrantDTO[] =>
  arr(body).map((v) => {
    const e = obj(v) ?? {};
    return {
      competitor_id: str(e['competitor_id']),
      name: str(e['name']),
      club: strOrNull(e['club']),
      class_id: str(e['class_id']),
      class_name: str(e['class_name']),
      ...(e['fika'] === true ? { fika: true as const } : {}),
    };
  });

function pickResults(body: unknown): GuessResultsDTO | null {
  const r = obj(body);
  if (!r) return null;
  // Before the start, public pages show neither guesses nor expected finishes.
  const started = num(r['race_started_at_ms']);
  const runner = (v: unknown): GuessRunnerDTO => {
    const x = obj(v) ?? {};
    return {
      competitor_id: str(x['competitor_id']),
      name: str(x['name']),
      club: strOrNull(x['club']),
      guess_ms: started === null ? null : num(x['guess_ms']),
      time_ms: num(x['time_ms']),
      deviation_s: num(x['deviation_s']),
      place: num(x['place']),
      winner: x['winner'] === true,
      worst: x['worst'] === true,
      expected_finish_ms: started === null ? null : num(x['expected_finish_ms']),
      status: str(x['status']),
    };
  };
  const latest = obj(r['latest_read']);
  // The one place the prize-giving rule is applied: nothing below can leak past it.
  return hideGuessResults({
    competition_id: str(r['competition_id']),
    name: str(r['name']),
    theme: theme(r['theme']),
    worst_label: str(r['worst_label']),
    planned_start_ms: num(r['planned_start_ms']),
    race_started_at_ms: started,
    server_time_ms: num(r['server_time_ms']) ?? 0,
    latest_read: latest
      ? { competitor_id: str(latest['competitor_id']), at_ms: num(latest['at_ms']) ?? 0 }
      : null,
    classes: arr(r['classes']).map((v) => {
      const c = obj(v) ?? {};
      return {
        id: str(c['id']),
        name: str(c['name']),
        guesses: c['guesses'] === true,
        counts_worst: c['counts_worst'] === true,
        finished: arr(c['finished']).map(runner),
        out: arr(c['out']).map(runner),
        other: arr(c['other']).map(runner),
      };
    }),
    // An older edge has no list: empty. It names guesses, so not before the start.
    organisers:
      started === null
        ? []
        : arr(r['organisers']).flatMap((v) => {
            const o = obj(v) ?? {};
            const [guess_ms, time_ms, deviation_s, place] = [
              num(o['guess_ms']),
              num(o['time_ms']),
              num(o['deviation_s']),
              num(o['place']),
            ];
            // A row without its numbers is left out, not shown as 0:00.
            if (guess_ms === null || time_ms === null || deviation_s === null || place === null)
              return [];
            return [
              {
                competitor_id: str(o['competitor_id']),
                name: str(o['name']),
                club: strOrNull(o['club']),
                class_id: str(o['class_id']),
                class_name: str(o['class_name']),
                guess_ms,
                time_ms,
                deviation_s,
                place,
                marked: o['marked'] === true,
              },
            ];
          }),
    results_revealed: r['results_revealed'] === true,
  });
}

function pickFika(body: unknown): FikaBoardDTO | null {
  const f = obj(body);
  if (!f) return null;
  return {
    items: FIKA_ITEMS,
    guests: arr(f['guests']).map((v) => {
      const g = obj(v) ?? {};
      const counts = obj(g['counts']) ?? {};
      return {
        competitor_id: str(g['competitor_id']),
        name: str(g['name']),
        counts: Object.fromEntries(FIKA_ITEMS.map((i) => [i, num(counts[i]) ?? 0])) as Record<
          FikaItem,
          number
        >,
        total: num(g['total']) ?? 0,
      };
    }),
  };
}

/** One round. Null when the competition could not be read or any part
 * failed other than by 404: nothing is written, so the snapshot ages
 * and the public pages show it as stale. */
export async function pollOnce(urls: PollUrls, now = Date.now): Promise<MirrorSnapshot | null> {
  try {
    const [c, e, r, f] = await Promise.all([
      getPart(urls.competition),
      getPart(urls.entrants),
      getPart(urls.results),
      getPart(urls.fika),
    ]);
    const competition = pickCompetition(c);
    if (!competition) return null;
    const results = r === null ? null : pickResults(r);
    // The requests can straddle the start. Once either says it has started,
    // the competition says so too, so pre-guesses close whenever guesses show.
    competition.race_started_at_ms ??= results?.race_started_at_ms ?? null;
    return {
      written_at_ms: now(),
      competition,
      entrants: e === null ? null : pickEntrants(e),
      results,
      fika: f === null ? null : pickFika(f),
    };
  } catch (err) {
    console.error(`poll: ${(err as Error).message}`);
    return null;
  }
}

export async function pollToFile(
  urls: PollUrls,
  dataDir: string,
  now = Date.now
): Promise<boolean> {
  const snap = await pollOnce(urls, now);
  if (snap) await writeJsonAtomic(path.join(dataDir, SNAPSHOT_FILE), snap);
  return snap !== null;
}

/** Polls every 5 s until the returned function is called. */
export function runPoll(opts: { loolUrl: string; competitionId: string; dataDir: string }) {
  const urls = pollUrls(opts.loolUrl, opts.competitionId);
  mkdirSync(opts.dataDir, { recursive: true });
  console.log(`poll: reading only ${Object.values(urls).join(', ')}`);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    await pollToFile(urls, opts.dataDir).catch((err: Error) =>
      console.error(`poll: ${err.message}`)
    );
    if (!stopped) timer = setTimeout(tick, POLL_MS);
  };
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
