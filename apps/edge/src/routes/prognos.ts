// Authored for lool. Not ported from upstream.
//
//   POST /api/competitions/:id/prognos/fetch — starts fetching the results
//       for the last year from Eventor of each guessing runner and fika guest
//       not fetched yet, one call a second, in the background; 202 at once, 503
//       eventor_no_key without a key, 409 not_guess_form. A second press
//       while it runs is a no-op.
//   GET  /api/competitions/:id/prognos — the prognosis page
//       (projection/prognos.ts). Staff only: it is not in PUBLIC_READS
//       and nothing broadcasts it, so it never reaches the mirror. A runner
//       without a saved guess gets their unconfirmed web guess from the
//       pre-guess file, marked, and it counts like a guess.
//   GET  /api/competitions/:id/prognos/fika — staff: FikaPacesDTO, what
//       the fika desk's auto-fika needs.
//
// Only the derived pace and length per race are kept: in memory, and
// when a fetch ends in the config table of the database in the data
// directory (personal data: never in git or a public route), so a
// restart keeps them. Protected runners (ADR-0006) are never looked up.

import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { FikaPacesDTO } from '@lool-ing/shared-types';

import { classes, competitions, competitors, config } from '../db/schema.ts';
import { resolveSecret } from '../config/secrets.ts';
import { fetchPersonResults, type PastRun } from '../eventor/personResults.ts';
import { loadGuesses } from '../projection/guesses.ts';
import { loadDrafts } from './guesses.ts';
import { guessResults } from '../projection/guessResults.ts';
import { medianPace, prognosReport } from '../projection/prognos.ts';
import { classCourseLength } from './_courses.ts';

interface Job {
  running: boolean;
  done: number;
  total: number;
  failed: number;
  finishedAtMs: number | null;
  /** The competition date the runs were fetched for. */
  date: string;
  runs: Map<string, PastRun[] | 'failed'>;
}

const jobs = new Map<string, Job>();
const SAVED_KEY = 'prognos_runs:';
let fetchImpl: typeof fetch = (...args) => fetch(...args);
let pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let clock = () => performance.now();
let lastCallAtMs = -Infinity;
let queue: Promise<void> = Promise.resolve();

/** Eventor: at most one call a second, across every job, measured from
 * when the previous call went out. */
function slot(): Promise<void> {
  const turn = queue.then(async () => {
    const wait = lastCallAtMs + 1000 - clock();
    if (wait > 0) await pause(wait);
    lastCallAtMs = clock();
  });
  queue = turn.catch(() => {});
  return turn;
}

/** Tests stub Eventor, the clock and the pause; never real ids. */
export function setPrognosFetchForTest(
  f: typeof fetch,
  p: (ms: number) => Promise<void>,
  c: () => number
): void {
  fetchImpl = f;
  pause = p;
  clock = c;
  lastCallAtMs = -Infinity;
  queue = Promise.resolve();
  jobs.clear();
}

/** 'YYYY-MM-DD' a year before; throws on a date that is not in the
 * calendar ('2099-02-31' would silently become March). */
function yearBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date)
    throw new Error('invalid date');
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

export default async function registerPrognosRoutes(app: FastifyInstance): Promise<void> {
  const competition = (id: string) =>
    app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();

  /** The job in memory, else the one an earlier run of lool saved. */
  const jobOf = (id: string): Job | undefined => {
    const inMemory = jobs.get(id);
    if (inMemory !== undefined) return inMemory;
    const row = app.loolDb.db
      .select({ value: config.value })
      .from(config)
      .where(eq(config.key, SAVED_KEY + id))
      .get();
    if (row === undefined) return undefined;
    const saved = JSON.parse(row.value) as Omit<Job, 'running' | 'runs'> & {
      runs: Record<string, PastRun[] | 'failed'>;
    };
    const job: Job = { ...saved, running: false, runs: new Map(Object.entries(saved.runs)) };
    jobs.set(id, job);
    return job;
  };
  const save = (id: string, job: Job): void => {
    const { date, done, total, failed, finishedAtMs, runs } = job;
    const value = JSON.stringify({
      date,
      done,
      total,
      failed,
      finishedAtMs,
      runs: Object.fromEntries(runs),
    });
    app.loolDb.db
      .insert(config)
      .values({ key: SAVED_KEY + id, value })
      .onConflictDoUpdate({ target: config.key, set: { value } })
      .run();
  };

  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/prognos/fetch',
    async (req, reply) => {
      const { id } = req.params;
      const comp = competition(id);
      if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
      if (comp.resultForm !== 'guess_time')
        return reply.code(409).send({ error: 'not_guess_form' });
      const apiKey = resolveSecret(app.loolDb, 'EVENTOR_API_KEY');
      if (!apiKey) return reply.code(503).send({ error: 'eventor_no_key' });
      const prev = jobOf(id);
      if (prev?.running) return reply.code(202).send({ started: false });
      let fromDate: string;
      try {
        fromDate = yearBefore(comp.date);
      } catch {
        return reply.code(409).send({ error: 'invalid_date' });
      }

      // Fika guests too: their pace sets how fast auto-fika serves them.
      const people = app.loolDb.db
        .select({ id: competitors.id, personId: competitors.eventorPersonId })
        .from(competitors)
        .where(
          and(
            eq(competitors.competitionId, id),
            isNotNull(competitors.classId),
            eq(competitors.protected, false),
            isNotNull(competitors.eventorPersonId)
          )
        )
        .all();
      // Results already fetched for the same date stay and are not fetched
      // again; only runners without them, or whose fetch failed, are asked.
      const runs = prev?.date === comp.date ? prev.runs : new Map<string, PastRun[] | 'failed'>();
      const missing = people.filter((p) => !Array.isArray(runs.get(p.id)));
      const job: Job = {
        running: true,
        done: people.length - missing.length,
        total: people.length,
        failed: 0,
        finishedAtMs: null,
        date: comp.date,
        runs,
      };
      jobs.set(id, job);
      void (async () => {
        try {
          for (const p of missing) {
            await slot();
            // Protected, unlinked or the form switched off since the press:
            // never looked up.
            const now = app.loolDb.db
              .select({
                personId: competitors.eventorPersonId,
                protected: competitors.protected,
              })
              .from(competitors)
              .where(eq(competitors.id, p.id))
              .get();
            const form = competition(id)?.resultForm;
            if (
              now !== undefined &&
              !now.protected &&
              now.personId !== null &&
              form === 'guess_time'
            ) {
              try {
                job.runs.set(
                  p.id,
                  await fetchPersonResults({
                    apiKey,
                    personId: now.personId,
                    fromDate,
                    toDate: comp.date,
                    fetchImpl,
                  })
                );
              } catch (e) {
                if (!Array.isArray(job.runs.get(p.id))) job.runs.set(p.id, 'failed');
                job.failed++;
                app.log.warn({ err: (e as Error).message }, 'prognos: eventor fetch failed');
              }
            }
            job.done++;
          }
        } catch (e) {
          // Never let a forecast take the server (and the timing) down.
          app.log.error({ err: (e as Error).message }, 'prognos: fetch stopped');
        } finally {
          job.running = false;
          job.finishedAtMs = Date.now();
          try {
            save(id, job);
          } catch (e) {
            app.log.error({ err: (e as Error).message }, 'prognos: could not save the runs');
          }
        }
      })();
      return reply.code(202).send({ started: true });
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/prognos/fika',
    async (req, reply): Promise<FikaPacesDTO> => {
      const { id } = req.params;
      const comp = competition(id);
      if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
      const job = jobs.get(id);
      const runs = job?.date === comp.date ? job.runs : undefined;
      const guests = app.loolDb.db
        .select({
          id: competitors.id,
          personId: competitors.eventorPersonId,
          protected: competitors.protected,
        })
        .from(competitors)
        .innerJoin(classes, eq(classes.id, competitors.classId))
        .where(and(eq(competitors.competitionId, id), eq(classes.guesses, false)))
        .all();
      if (comp.resultForm !== 'guess_time') guests.length = 0;
      return {
        now_ms: Date.now(),
        race_started_at_ms: comp.raceStartedAtMs,
        guests: guests.map((g) => {
          const r = runs?.get(g.id);
          // Protected or unlinked since the fetch: its races no longer count.
          const usable = !g.protected && g.personId !== null && Array.isArray(r);
          return { competitor_id: g.id, pace_s_per_km: usable ? medianPace(r) : null };
        }),
      };
    }
  );

  app.get<{ Params: { id: string } }>('/api/competitions/:id/prognos', async (req, reply) => {
    const { id } = req.params;
    const comp = competition(id);
    if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
    const state = app.projectionStore.get(id) ?? app.projectionStore.recomputeNow(id);
    if (state === null) return reply.code(404).send({ error: 'competition not found' });
    const classRows = app.loolDb.db
      .select({
        id: classes.id,
        name: classes.name,
        guesses: classes.guesses,
        countsWorst: classes.countsWorst,
        courseId: classes.courseId,
      })
      .from(classes)
      .where(eq(classes.competitionId, id))
      .orderBy(asc(classes.name))
      .all();
    const guesses = new Map(loadGuesses(app.loolDb, id));
    const drafts = new Set<string>();
    for (const [competitorId, ms] of await loadDrafts())
      if (!guesses.get(competitorId)?.length) {
        guesses.set(competitorId, [{ guess_ms: ms, node_id: '', local_seq: 0 }]);
        drafts.add(competitorId);
      }
    const job = jobOf(id);
    // A fetch for another date is another year: neither its runs nor its
    // counts are this competition's.
    const current = job?.date === comp.date ? job : undefined;
    return prognosReport({
      raceStartedAtMs: comp.raceStartedAtMs,
      results: guessResults({
        // A staff page: the guesses show before the start too (ADR-0019
        // hides them on public pages only).
        competition: { ...comp, raceStartedAtMs: comp.raceStartedAtMs ?? 0 },
        classes: classRows,
        competitors: state.competitors.values(),
        guesses,
        nowMs: Date.now(),
      }),
      drafts,
      classLengthM: new Map(classRows.map((c) => [c.id, classCourseLength(app.loolDb, id, c)])),
      people: new Map(
        app.loolDb.db
          .select({
            id: competitors.id,
            eventorPersonId: competitors.eventorPersonId,
            protected: competitors.protected,
          })
          .from(competitors)
          .where(eq(competitors.competitionId, id))
          .all()
          .map((c) => [c.id, { eventorPersonId: c.eventorPersonId, protected: c.protected }])
      ),
      noTiming: new Set(
        [...state.competitors.values()].filter((v) => v.no_timing).map((v) => v.id)
      ),
      runs: current?.runs ?? new Map(),
      fetch: {
        running: job?.running ?? false,
        done: current?.done ?? 0,
        total: current?.total ?? 0,
        failed: current?.failed ?? 0,
        finished_at_ms: current?.finishedAtMs ?? null,
      },
    });
  });
}
