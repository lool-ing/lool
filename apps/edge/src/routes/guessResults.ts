// Authored for lool. Not ported from upstream.
//
//   GET /api/competitions/:id/guess-results — public (PUBLIC_READS): the
//       results of a "Gissa din tid" competition (ADR-0019), ranked by the
//       deviation from each runner's guess, names through publicIdentity().
//       Until the prize-giving reveals them (results_revealed) every caller,
//       the operator machine too, gets a plain result list by time and who
//       is still out, nothing of the guess (hideGuessResults): a screen on
//       the operator machine is public. Clients refetch it on a message on the results:<id> channel.
//   GET /api/competitions/:id/guess-results/full — staff: the same, never
//       hidden, for the prize-giving presentation.

import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { hideGuessResults, type GuessResultsDTO } from '@lool-ing/shared-types';

import { classes, competitions, courses } from '../db/schema.ts';
import { loadFikaGuesses, loadGuesses } from '../projection/guesses.ts';
import { guessResults } from '../projection/guessResults.ts';

const NOT_FOUND = { error: 'competition not found' };

export default async function registerGuessResultsRoute(app: FastifyInstance): Promise<void> {
  /** The full results, or null for an unknown competition. */
  const results = (id: string): GuessResultsDTO | null => {
    const comp = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
    if (comp === undefined) return null;
    const state = app.projectionStore.get(id) ?? app.projectionStore.recomputeNow(id);
    if (state === null) return null;
    // Classes by course length, shortest first; those without one by name.
    const all = app.loolDb.db.select().from(courses).where(eq(courses.competitionId, id)).all();
    const length = (c: { id: string; courseId: string | null }) =>
      (all.find((k) => k.id === c.courseId) ?? all.find((k) => k.classId === c.id))?.lengthM ??
      Infinity;
    const ordered = app.loolDb.db
      .select()
      .from(classes)
      .where(eq(classes.competitionId, id))
      .all()
      .sort((a, b) => length(a) - length(b) || a.name.localeCompare(b.name, 'sv'));
    const full = guessResults({
      competition: comp,
      classes: ordered,
      competitors: state.competitors.values(),
      guesses: loadGuesses(app.loolDb, id),
      nowMs: Date.now(),
    });
    const fikaGuests = new Set(ordered.filter((c) => !c.guesses).map((c) => c.id));
    const guesses = loadFikaGuesses(app.loolDb, id);
    return {
      ...full,
      fika_guesses: [...state.competitors.values()].flatMap((v) => {
        const fika_count = guesses.get(v.id)?.at(-1)?.fika_count;
        return fika_count !== undefined && fikaGuests.has(v.class_id ?? '')
          ? [{ competitor_id: v.id, fika_count }]
          : [];
      }),
    };
  };

  app.get<{ Params: { id: string } }>('/api/competitions/:id/guess-results', async (req, reply) => {
    const r = results(req.params.id);
    return r === null ? reply.code(404).send(NOT_FOUND) : hideGuessResults(r);
  });

  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/guess-results/full',
    async (req, reply) => results(req.params.id) ?? reply.code(404).send(NOT_FOUND)
  );
}
