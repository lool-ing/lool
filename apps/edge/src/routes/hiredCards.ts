// Authored for lool. Not ported from upstream.
//
// REST surface for the Hyrbricka (hired card) return UX:
//
//   - GET   /api/competitions/:id/hired-cards
//   - PATCH /api/competitions/:id/hired-cards/:cardNumber (edit the contact)
//   - PATCH /api/competitions/:id/hired-cards/:cardNumber/return
//
// Reuses the hired_cards table landed in (compound PK
// [competition_id, card_number]). already writes
// hired_cards rows from the walk-up POST; this plan adds the read +
// return surface.
//
// GET semantics — partitioned by returned_at_ms:
//   - open[]:     returned_at_ms IS NULL, ORDER BY marked_at_ms DESC.
//   - returned[]: returned_at_ms IS NOT NULL, ORDER BY marked_at_ms DESC.
// The ReadoutView toast reads /readout (single source of truth); this
// surface backs the admin "Aktiva hyrbrickor" view + future
// reconciliation reports.
//
// PATCH semantics:
//   - Pre-flight SELECT scoped to (competition_id, card_number). Missing
//     row → 404 not_found. Composite PK isolation: a card belonging to a
//     different competition is also a 404.
//   - Row exists AND returned_at_ms already set → 200 with
//     `already_returned: true` AND the original timestamp preserved
//     (idempotent — a second tap from the operator should be harmless).
//     No WS broadcast in this branch.
//   - Row exists AND returned_at_ms NULL → sqlite.transaction UPDATEs
//     returned_at_ms = now; AFTER commit broadcast
//     `hired_card_returned` envelope on readoutChannel(competition_id)
//     Return 200 with the new timestamp.
//
// Was the "no auth, closed club LAN" posture. Those were
// revised on 2026-10-05 (MeOS password, integrations/meos/access.ts); the
// PATCH here goes through the server.ts event-code write gate like every
// competition write.

import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, isNotNull, isNull, sum } from 'drizzle-orm';
import { z } from 'zod';

import { competitors, hiredCards } from '../db/schema.ts';
import { readoutChannel, phoneValid, emailValid } from '@lool-ing/shared-types';
import { issuesToErrors } from './_zod-errors.ts';

const ListParams = z.object({
  id: z.string().min(1),
});

const PatchParams = z.object({
  id: z.string().min(1),
  cardNumber: z.coerce.number().int().positive(),
});

const ContactBody = z.object({
  /** The rental the form was opened on; a re-hire gives the card a new one. */
  marked_at_ms: z.number().int(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  note: z.string().nullable(),
});

interface HiredCardRow {
  competition_id: string;
  card_number: number;
  marked_at_ms: number;
  returned_at_ms: number | null;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  note: string | null;
  /** SOFT TR 4.12.4 — rental fee in kronor; null = none. */
  fee: number | null;
}

function rowToDTO(r: {
  competitionId: string;
  cardNumber: number;
  markedAtMs: number;
  returnedAtMs: number | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  note: string | null;
  fee: number | null;
}): HiredCardRow {
  return {
    competition_id: r.competitionId,
    card_number: r.cardNumber,
    marked_at_ms: r.markedAtMs,
    returned_at_ms: r.returnedAtMs,
    contact_name: r.contactName,
    contact_phone: r.contactPhone,
    contact_email: r.contactEmail,
    note: r.note,
    fee: r.fee,
  };
}

export default async function registerHiredCardsRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/competitions/:id/hired-cards
  app.get<{ Params: { id: string } }>('/api/competitions/:id/hired-cards', async (req, reply) => {
    const parsed = ListParams.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send(issuesToErrors(parsed.error.issues));
    }
    const { id } = parsed.data;

    // Two scoped SELECTs partitioned by returned_at_ms IS NULL. Cheaper
    // than one SELECT + an in-memory partition on a hot competition
    // (the row count is bounded by the rental fleet — tens of rows in
    // typical small-club scale).
    const openRows = app.loolDb.db
      .select()
      .from(hiredCards)
      .where(and(eq(hiredCards.competitionId, id), isNull(hiredCards.returnedAtMs)))
      .orderBy(desc(hiredCards.markedAtMs))
      .all();

    const returnedRows = app.loolDb.db
      .select()
      .from(hiredCards)
      .where(and(eq(hiredCards.competitionId, id), isNotNull(hiredCards.returnedAtMs)))
      .orderBy(desc(hiredCards.markedAtMs))
      .all();

    // What was paid at the desk today, per method (cash-up; the same
    // amounts the ResultList carries as PaidAmount).
    const paidRows = app.loolDb.db
      .select({ method: competitors.paidMethod, total: sum(competitors.paidAmount) })
      .from(competitors)
      .where(and(eq(competitors.competitionId, id), gt(competitors.paidAmount, 0)))
      .groupBy(competitors.paidMethod)
      .all();
    const paidBy = (m: string | null) => Number(paidRows.find((r) => r.method === m)?.total ?? 0);
    const cash = paidBy('cash');
    const swish = paidBy('swish');
    const other = paidBy(null);

    return {
      open: openRows.map(rowToDTO),
      returned: returnedRows.map(rowToDTO),
      paid_on_site: { cash, swish, other, total: cash + swish + other },
    };
  });

  // PATCH /api/competitions/:id/hired-cards/:cardNumber — edit the contact.
  // Same rules as the walk-up: phone or e-mail, each well formed if given.
  app.patch<{ Params: { id: string; cardNumber: string } }>(
    '/api/competitions/:id/hired-cards/:cardNumber',
    async (req, reply) => {
      const params = PatchParams.safeParse(req.params);
      if (!params.success) return reply.code(400).send(issuesToErrors(params.error.issues));
      const body = ContactBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send(issuesToErrors(body.error.issues));
      const { id, cardNumber } = params.data;
      const orNull = (v: string | null): string | null => (v && v.trim() !== '' ? v.trim() : null);
      const phone = orNull(body.data.phone);
      const email = orNull(body.data.email);
      if (phone === null && email === null) {
        return reply.code(400).send({ error: 'hyrbricka_contact_required' });
      }
      if (phone !== null && !phoneValid(phone)) {
        return reply.code(400).send({ error: 'hyrbricka_phone_invalid' });
      }
      if (email !== null && !emailValid(email)) {
        return reply.code(400).send({ error: 'hyrbricka_email_invalid' });
      }
      const result = app.loolDb.db
        .update(hiredCards)
        .set({
          contactName: orNull(body.data.name),
          contactPhone: phone,
          contactEmail: email,
          note: orNull(body.data.note),
        })
        .where(
          and(
            eq(hiredCards.competitionId, id),
            eq(hiredCards.cardNumber, cardNumber),
            eq(hiredCards.markedAtMs, body.data.marked_at_ms),
            isNull(hiredCards.returnedAtMs)
          )
        )
        .run();
      if (result.changes === 0) {
        const exists = app.loolDb.db
          .select()
          .from(hiredCards)
          .where(and(eq(hiredCards.competitionId, id), eq(hiredCards.cardNumber, cardNumber)))
          .get();
        return exists
          ? reply.code(409).send({ error: 'hyrbricka_changed' })
          : reply.code(404).send({ error: 'not_found' });
      }
      return reply.code(200).send({ ok: true });
    }
  );

  // PATCH /api/competitions/:id/hired-cards/:cardNumber/return
  app.patch<{ Params: { id: string; cardNumber: string } }>(
    '/api/competitions/:id/hired-cards/:cardNumber/return',
    async (req, reply) => {
      const parsed = PatchParams.safeParse(req.params);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const { id, cardNumber } = parsed.data;

      // Pre-flight SELECT. Scoped to (competition_id,
      // card_number) — a card from another competition is a 404 by
      // composite-PK design.
      const row = app.loolDb.db
        .select()
        .from(hiredCards)
        .where(and(eq(hiredCards.competitionId, id), eq(hiredCards.cardNumber, cardNumber)))
        .get();

      if (!row) {
        return reply.code(404).send({ error: 'not_found' });
      }

      // Idempotent: already-returned cards return 200 with the original
      // timestamp; the operator's second tap is harmless. No broadcast
      // (the prior PATCH already emitted one — re-emitting confuses the
      // UI's Set-based dismissal logic).
      if (row.returnedAtMs !== null) {
        return reply.code(200).send({
          ok: true,
          already_returned: true,
          returned_at_ms: row.returnedAtMs,
        });
      }

      // Race condition: two concurrent PATCH /return
      // requests for the same card can both pass the pre-flight SELECT
      // above (line 153), then both UPDATE, then both broadcast — leading
      // to duplicate hired_card_returned envelopes on the wire. Fix:
      //   (a) include isNull(returnedAtMs) in the UPDATE WHERE so only
      //       ONE of the racing writes flips the row,
      //   (b) capture the row-count from inside the transaction so the
      //       broadcast is gated on the actual UPDATE landing (the loser
      //       of the race sees changes=0 and stays silent).
      // Pattern lifted from entryImport.ts (transactional
      // capture-then-act).
      const now = Date.now();
      let changes = 0;
      app.loolDb.sqlite.transaction(() => {
        const result = app.loolDb.db
          .update(hiredCards)
          .set({ returnedAtMs: now })
          .where(
            and(
              eq(hiredCards.competitionId, id),
              eq(hiredCards.cardNumber, cardNumber),
              isNull(hiredCards.returnedAtMs)
            )
          )
          .run();
        changes = result.changes;
      })();

      if (changes > 0) {
        // Broadcast AFTER commit so subscribers only see
        // committed state. ReadoutView reads this envelope informationally —
        // it has its own dismissal Set covering the operator's own click,
        // but the WS receipt covers the cross-operator case (another
        // operator returned the same card from the admin view).
        app.wsBroadcast(readoutChannel(id), {
          type: 'hired_card_returned',
          payload: {
            card_number: cardNumber,
            returned_at_ms: now,
          },
        });
      }

      return reply.code(200).send({ ok: true, returned_at_ms: now });
    }
  );
}
