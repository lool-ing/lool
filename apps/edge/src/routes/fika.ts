// Authored for lool. Not ported from upstream.
//
// The fika board (ADR-0019).
//
//   GET  /api/competitions/:id/fika-board — public (PUBLIC_READS):
//        FikaBoardDTO for the guests of the fika classes, names through
//        publicIdentity(). Empty unless the form is 'guess_time'.
//   POST /api/competitions/:id/fika { competitor_id, item } — staff: one
//        more portion; 201 { node_id, local_seq }. 409 not_fika_guest.
//   POST /api/competitions/:id/fika/undo { node_id, local_seq } — takes
//        that portion back; 409 already_undone, 404 unknown.

import type { FastifyInstance } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { FIKA_ITEMS } from '@lool-ing/shared-types';

import { classes, competitions, competitors, events } from '../db/schema.ts';
import { publicIdentity } from '../privacy/protectedIdentity.ts';
import { comesToFika, fikaBoard, foldFika } from '../projection/fikaBoard.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { issuesToErrors } from './_zod-errors.ts';

const AddInput = z.object({ competitor_id: z.string().min(1), item: z.enum(FIKA_ITEMS) }).strict();
const UndoInput = z
  .object({ node_id: z.string().min(1), local_seq: z.number().int().positive() })
  .strict();

export default async function registerFikaRoutes(app: FastifyInstance): Promise<void> {
  const competition = (id: string) =>
    app.loolDb.db
      .select({ resultForm: competitions.resultForm, plannedStartMs: competitions.plannedStartMs })
      .from(competitions)
      .where(eq(competitions.id, id))
      .get();

  /** The guests of the fika classes (guesses = false), without those who
   * will not come (Återbud, Ej start). */
  const guests = (competitionId: string) => {
    const state =
      app.projectionStore.get(competitionId) ?? app.projectionStore.recomputeNow(competitionId);
    return app.loolDb.db
      .select({
        id: competitors.id,
        name: competitors.name,
        club: competitors.club,
        protected: competitors.protected,
      })
      .from(competitors)
      .innerJoin(classes, eq(classes.id, competitors.classId))
      .where(and(eq(competitors.competitionId, competitionId), eq(classes.guesses, false)))
      .all()
      .filter((g) => comesToFika(state?.competitors.get(g.id)));
  };

  const added = (competitionId: string) =>
    foldFika(
      app.loolDb.db
        .select()
        .from(events)
        .where(
          and(
            eq(events.competitionId, competitionId),
            inArray(events.eventType, ['fika_item_added', 'fika_item_undone'])
          )
        )
        .all(),
      competitionId
    );

  app.get<{ Params: { id: string } }>('/api/competitions/:id/fika-board', async (req, reply) => {
    const comp = competition(req.params.id);
    if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
    return fikaBoard({
      competitionId: req.params.id,
      plannedStartMs: comp.plannedStartMs,
      guests:
        comp.resultForm === 'guess_time'
          ? guests(req.params.id).map((g) => ({ id: g.id, name: publicIdentity(g).name }))
          : [],
      added: added(req.params.id),
      nowMs: Date.now(),
    });
  });

  app.post<{ Params: { id: string } }>('/api/competitions/:id/fika', async (req, reply) => {
    const competitionId = req.params.id;
    const parsed = AddInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const comp = competition(competitionId);
    if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
    if (
      comp.resultForm !== 'guess_time' ||
      !guests(competitionId).some((g) => g.id === parsed.data.competitor_id)
    )
      return reply.code(409).send({ error: 'not_fika_guest' });
    const r = insertEvent(
      app.loolDb,
      app.loolNodeId,
      'fika_item_added',
      Date.now(),
      { event_type: 'fika_item_added', ...parsed.data },
      competitionId,
      { source: 'screen', actor: req.loolActor }
    );
    return reply.code(201).send({ node_id: r.node_id, local_seq: r.local_seq });
  });

  app.post<{ Params: { id: string } }>('/api/competitions/:id/fika/undo', async (req, reply) => {
    const competitionId = req.params.id;
    const parsed = UndoInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const target = app.loolDb.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.competitionId, competitionId),
          eq(events.eventType, 'fika_item_added'),
          eq(events.nodeId, parsed.data.node_id),
          eq(events.localSeq, parsed.data.local_seq)
        )
      )
      .get();
    if (target === undefined) return reply.code(404).send({ error: 'fika_item_not_found' });
    const competitorId = (target.payload as { competitor_id: string }).competitor_id;
    const live = (added(competitionId).get(competitorId) ?? []).some(
      (a) => a.node_id === parsed.data.node_id && a.local_seq === parsed.data.local_seq
    );
    if (!live) return reply.code(409).send({ error: 'already_undone' });
    const r = insertEvent(
      app.loolDb,
      app.loolNodeId,
      'fika_item_undone',
      Date.now(),
      { event_type: 'fika_item_undone', competitor_id: competitorId, undoes: parsed.data },
      competitionId,
      { source: 'screen', actor: req.loolActor }
    );
    return reply.code(201).send({ node_id: r.node_id, local_seq: r.local_seq });
  });
}
