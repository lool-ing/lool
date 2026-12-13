// Authored for lool. Not ported from upstream.
//
// Card binds for an entered runner who reads out with a card the entry
// does not have.
//
//   GET  /api/competitions/:id/cards/:cardNumber/entries — the entered
//        runners who have not read out, ranked for this card
//        (projection/enteredRunners.ts): { card_number, clock_offset_min,
//        runners }.
//        404 when the competition does not exist.
//   POST /api/competitions/:id/card-binds/undo { node_id, local_seq } —
//        undoes a card replacement (POST /api/competitors replace mode,
//        which logs previous_card_number) or a card cleared by hand
//        (card_unbound): the competitor gets the old card back, as a new
//        card_bound event (or card_unbound when there was no old card)
//        pointing at the one it undoes (ADR-0003: undo is a compensating
//        event; ADR-0011 rule 2). 404 no such bind;
//        409 not_undoable (a bind with no old card logged, or an undo);
//        409 already_undone; 409 card_changed_since when the competitor's
//        card was changed again (undo that first); 409 card_taken when
//        another competitor now holds the old card; 409 has_result when
//        something came since the change (a read of either card, a status,
//        finish or punch by hand) and the old card would take or replace
//        what the competitor has, unless the body's lose_result names it
//        (routes/_cardResult.ts).
//
// Reads attach by the competitors' current card numbers, so after the undo
// the read the change attached is an unknown card again.

import type { FastifyInstance } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { LoseResult, readoutChannel } from '@lool-ing/shared-types';
import { competitors, events, type EventPayload } from '../db/schema.ts';
import { loadCompetitionInputs } from '../projection/loader.ts';
import { rankEnteredRunners } from '../projection/enteredRunners.ts';
import { resultLost } from './_cardResult.ts';
import { issuesToErrors } from './_zod-errors.ts';

const UndoInput = z
  .object({
    node_id: z.string().min(1),
    local_seq: z.number().int().positive(),
    lose_result: LoseResult.optional(),
  })
  .strict();

type CardBind = Extract<EventPayload, { event_type: 'card_bound' | 'card_unbound' }>;

export default async function registerCardBindsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string; cardNumber: string } }>(
    '/api/competitions/:id/cards/:cardNumber/entries',
    async (req, reply) => {
      const { id } = req.params;
      const cardNumber = Number(req.params.cardNumber);
      if (!Number.isInteger(cardNumber) || cardNumber <= 0)
        return reply.code(400).send({ error: 'invalid_card_number' });
      const input = loadCompetitionInputs(app.loolDb, id);
      const state = app.projectionStore.get(id) ?? app.projectionStore.recomputeNow(id);
      if (input === null || state === null)
        return reply.code(404).send({ error: 'competition not found' });
      return {
        card_number: cardNumber,
        // The competition clock (ADR-0009), to show start times.
        clock_offset_min: input.clock_offset_min,
        runners: rankEnteredRunners(input, state, cardNumber),
      };
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/card-binds/undo',
    async (req, reply) => {
      const competitionId = req.params.id;
      const parsed = UndoInput.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
      const { node_id, local_seq } = parsed.data;

      const binds = app.loolDb.db
        .select()
        .from(events)
        .where(
          and(
            eq(events.competitionId, competitionId),
            inArray(events.eventType, ['card_bound', 'card_unbound'])
          )
        )
        .all();
      const target = binds.find((e) => e.nodeId === node_id && e.localSeq === local_seq);
      if (!target) return reply.code(404).send({ error: 'card_bind_not_found' });
      const bind = target.payload as CardBind;
      if (
        bind.undoes !== undefined ||
        (bind.event_type === 'card_bound' && bind.previous_card_number === undefined)
      )
        return reply.code(409).send({ error: 'not_undoable' });
      // The card the change left the competitor with, and the one it took away.
      const [given, previous] =
        bind.event_type === 'card_bound'
          ? [bind.card_number, bind.previous_card_number ?? null]
          : [null, bind.card_number];
      const undoneBefore = binds.some((e) => {
        const u = (e.payload as { undoes?: { node_id: string; local_seq: number } }).undoes;
        return u?.node_id === node_id && u.local_seq === local_seq;
      });
      if (undoneBefore) return reply.code(409).send({ error: 'already_undone' });

      const row = app.loolDb.db
        .select()
        .from(competitors)
        .where(
          and(eq(competitors.id, bind.competitor_id), eq(competitors.competitionId, competitionId))
        )
        .get();
      if (!row) return reply.code(404).send({ error: 'competitor_not_found' });
      if (row.cardNumber !== given) return reply.code(409).send({ error: 'card_changed_since' });

      if (previous !== null) {
        const holder = app.loolDb.db
          .select({ id: competitors.id })
          .from(competitors)
          .where(
            and(eq(competitors.competitionId, competitionId), eq(competitors.cardNumber, previous))
          )
          .get();
        if (holder && holder.id !== row.id)
          return reply.code(409).send({ error: 'card_taken', existing_competitor_id: holder.id });
      }
      const lost = resultLost(
        app.loolDb,
        row,
        { newCard: previous, undoOf: target.localSeq },
        parsed.data.lose_result
      );
      if (lost !== null) return reply.code(409).send(lost);

      const now = Date.now();
      const undoes = { node_id, local_seq };
      let seq = 0;
      app.loolDb.sqlite.transaction(() => {
        app.loolDb.db
          .update(competitors)
          .set({ cardNumber: previous })
          .where(eq(competitors.id, row.id))
          .run();
        seq = app.loolNextLocalSeq(app.loolDb, app.loolNodeId);
        const payload: EventPayload =
          previous === null
            ? {
                event_type: 'card_unbound',
                competitor_id: row.id,
                card_number: bind.card_number,
                undoes,
              }
            : {
                event_type: 'card_bound',
                competitor_id: row.id,
                card_number: previous,
                walkup: false,
                consent_at_ms: row.consentAtMs ?? now,
                previous_card_number: given,
                undoes,
              };
        app.loolDb.db
          .insert(events)
          .values({
            nodeId: app.loolNodeId,
            localSeq: seq,
            competitionId,
            eventType: payload.event_type,
            eventTimeMs: now,
            recordedAtMs: now,
            source: 'screen',
            actor: req.loolActor,
            payload,
          })
          .run();
      })();

      // The readout refetches competitors and reads on card_bound.
      app.wsBroadcast(readoutChannel(competitionId), {
        type: 'card_bound',
        payload: {
          competitor_id: row.id,
          card_number: previous,
          competition_id: competitionId,
          class_id: row.classId,
          name: row.name,
          club: row.club,
        },
        seq,
      });
      app.projectionStore.markDirty(competitionId);
      return reply.code(201).send({ competitor_id: row.id, card_number: previous, local_seq: seq });
    }
  );
}
