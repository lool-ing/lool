// Authored for lool. Not ported from upstream.
//
// The "Gissa din tid" form (ADR-0019).
//
//   GET  /api/competitions/:id/guess-entrants — public (PUBLIC_READS): the
//        runners and the fika guests (`fika: true`), names through
//        publicIdentity(), for the public pre-guess form. Empty unless the
//        form is 'guess_time'.
//   POST /api/competitions/:id/guesses { competitor_id, guess_ms, reason? } —
//        a guess_set event; 201 { node_id, local_seq }. 409 not_guessing
//        outside a guessing class, 409 guess_locked once the race has
//        started, unless the operator machine gives a reason. A fika guest
//        gives { competitor_id, fika_count } instead (1–999), which is a
//        fika_guess_set event under the same lock; never on a public route.
//   POST /api/competitions/:id/guesses/undo { node_id, local_seq, reason? } —
//        takes back the runner's latest guess; 201 { node_id, local_seq,
//        guess_ms } with the guess now in force. 409 stale_undo when it is not
//        the latest, and the same lock.
//   GET  /api/competitions/:id/guesses — staff: every runner of a guessing
//        class with the guess in force, or null, and until there is one
//        the web draft from the pre-guess file with when it came in.
//   GET  /api/competitions/:id/guess-desk?card=<n> — staff: the card's
//        runner, the guess and, until there is one, the pre-guess draft from
//        the file LOOL_PRE_GUESS_FILE names, checked again here.
//   POST /api/competitions/:id/guess-slip { competitor_id, again? } — staff:
//        prints the slip with the guess (or the draft) alone, nothing that
//        names the runner (templates/guessSlip.ts). 201 { printed: true };
//        200 { printed: false } for the same guess within a minute unless
//        `again`; 409 no_guess, race_started, printing_off (auto_print off);
//        503 printer errors as print-receipt.

import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  OptionalReason,
  formatGuess,
  parseGuess,
  validFikaCount,
  type GuessEntrantDTO,
} from '@lool-ing/shared-types';

import { classes, competitions, competitors, events } from '../db/schema.ts';
import { publicIdentity } from '../privacy/protectedIdentity.ts';
import { loadFikaGuesses, loadGuesses } from '../projection/guesses.ts';
import { comesToFika } from '../projection/fikaBoard.ts';
import { insertEvent, withReason } from '../si/eventInserter.ts';
import { issuesToErrors } from './_zod-errors.ts';
import { MOTIFS } from '../print/guessArt.ts';
import { guessLayout } from '../print/guessReceipt.ts';

/** A guess parseGuess accepts: whole seconds, 1:00 to 4:00:00. */
const validGuess = (ms: number) => parseGuess(formatGuess(ms)) === ms;

const GuessInput = z
  .object({
    competitor_id: z.string().min(1),
    guess_ms: z.number().int().refine(validGuess, 'guess must be whole seconds, 1:00–4:00:00'),
    reason: OptionalReason,
  })
  .strict();

const FikaGuessInput = z
  .object({
    competitor_id: z.string().min(1),
    fika_count: z.number().refine(validFikaCount, 'a whole number, 1–999'),
    reason: OptionalReason,
  })
  .strict();

const SlipInput = z
  .object({ competitor_id: z.string().min(1), again: z.boolean().optional() })
  .strict();

/** The same slip again within this long is the same card put in twice. */
const SLIP_REPEAT_MS = 60_000;

const UndoInput = z
  .object({
    node_id: z.string().min(1),
    local_seq: z.number().int().positive(),
    reason: OptionalReason,
  })
  .strict();

type Draft = { guess_ms?: number; fika_count?: number; at_ms: number | null };

/** The checked drafts in the pre-guess file, by runner. The file comes
 * from the public mirror: anything odd in it is no draft. Staff routes
 * only: a draft is never shown on a public page. */
async function readDrafts(): Promise<Map<string, Draft>> {
  const drafts = new Map<string, Draft>();
  const file = process.env['LOOL_PRE_GUESS_FILE'];
  if (!file) return drafts;
  try {
    const all: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (typeof all !== 'object' || all === null) return drafts;
    for (const [id, v] of Object.entries(all as Record<string, unknown>)) {
      const d = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
      const ms = d['guess_ms'];
      const at = d['at_ms'];
      const at_ms = typeof at === 'number' && Number.isFinite(at) ? at : null;
      if (typeof ms === 'number' && Number.isInteger(ms) && validGuess(ms))
        drafts.set(id, { guess_ms: ms, at_ms });
      else if (validFikaCount(d['fika_count']))
        drafts.set(id, { fika_count: d['fika_count'], at_ms });
    }
  } catch {
    /* no file, or not JSON: no drafts */
  }
  return drafts;
}

/** The checked time guesses in the pre-guess file, by competitor id. */
export async function loadDrafts(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [id, d] of await readDrafts()) if (d.guess_ms !== undefined) out.set(id, d.guess_ms);
  return out;
}

export default async function registerGuessRoutes(app: FastifyInstance): Promise<void> {
  const competition = (competitionId: string) =>
    app.loolDb.db
      .select({
        resultForm: competitions.resultForm,
        raceStartedAtMs: competitions.raceStartedAtMs,
        autoPrint: competitions.autoPrint,
      })
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();

  /** Everyone who may guess: the runners of the guessing classes and the
   * fika guests, real names. Null for an unknown competition; empty unless
   * the form is 'guess_time'. */
  const guessers = (competitionId: string) => {
    const comp = competition(competitionId);
    if (comp === undefined) return null;
    if (comp.resultForm !== 'guess_time') return [];
    const state =
      app.projectionStore.get(competitionId) ?? app.projectionStore.recomputeNow(competitionId);
    return (
      app.loolDb.db
        .select({
          id: competitors.id,
          name: competitors.name,
          club: competitors.club,
          protected: competitors.protected,
          cardNumber: competitors.cardNumber,
          classId: classes.id,
          className: classes.name,
          runs: classes.guesses,
        })
        .from(competitors)
        .innerJoin(classes, eq(classes.id, competitors.classId))
        .where(eq(competitors.competitionId, competitionId))
        .all()
        // A fika guest who will not come (as the fika board) guesses nothing.
        .filter((r) => r.runs || comesToFika(state?.competitors.get(r.id)))
        .sort(
          (a, b) =>
            a.className.localeCompare(b.className, 'sv') || a.name.localeCompare(b.name, 'sv')
        )
    );
  };

  const guessesOf = (competitionId: string) => loadGuesses(app.loolDb, competitionId);

  /** Guesses lock when the race starts; then only the operator machine,
   * with a reason (ADR-0019). */
  const locked = (raceStartedAtMs: number | null, actor: string | null, reason?: string) =>
    raceStartedAtMs !== null && (actor !== 'local' || !reason);

  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/guess-entrants',
    async (req, reply) => {
      const runners = guessers(req.params.id);
      if (runners === null) return reply.code(404).send({ error: 'competition not found' });
      const entrants: GuessEntrantDTO[] = runners.map((r) => ({
        competitor_id: r.id,
        ...publicIdentity(r),
        class_id: r.classId,
        class_name: r.className,
        ...(r.runs ? {} : { fika: true as const }),
      }));
      // Sorted by the public name, ties by id: the list must not hint at
      // the real name of a protected runner.
      return entrants.sort(
        (a, b) =>
          a.class_name.localeCompare(b.class_name, 'sv') ||
          a.name.localeCompare(b.name, 'sv') ||
          a.competitor_id.localeCompare(b.competitor_id)
      );
    }
  );

  app.post<{ Params: { id: string } }>('/api/competitions/:id/guesses', async (req, reply) => {
    const competitionId = req.params.id;
    const body: unknown = req.body ?? {};
    const isFika = typeof body === 'object' && body !== null && 'fika_count' in body;
    const parsed = (isFika ? FikaGuessInput : GuessInput).safeParse(body);
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const comp = competition(competitionId);
    if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
    const runner = app.loolDb.db
      .select({ guesses: classes.guesses })
      .from(competitors)
      .innerJoin(classes, eq(classes.id, competitors.classId))
      .where(
        and(
          eq(competitors.id, parsed.data.competitor_id),
          eq(competitors.competitionId, competitionId)
        )
      )
      .get();
    if (runner === undefined) return reply.code(404).send({ error: 'competitor_not_found' });
    const data = parsed.data;
    // A runner guesses a time, a fika guest a count: never the other.
    if (comp.resultForm !== 'guess_time' || runner.guesses !== 'guess_ms' in data)
      return reply.code(409).send({ error: 'not_guessing' });
    if (locked(comp.raceStartedAtMs, req.loolActor, parsed.data.reason))
      return reply.code(409).send({ error: 'guess_locked' });
    const common = { competitor_id: data.competitor_id, ...withReason(data.reason) };
    const payload =
      'guess_ms' in data
        ? { event_type: 'guess_set' as const, guess_ms: data.guess_ms, ...common }
        : { event_type: 'fika_guess_set' as const, fika_count: data.fika_count, ...common };
    const r = insertEvent(
      app.loolDb,
      app.loolNodeId,
      payload.event_type,
      Date.now(),
      payload,
      competitionId,
      { source: 'screen', actor: req.loolActor }
    );
    app.projectionStore.markDirty(competitionId);
    return reply.code(201).send({ node_id: r.node_id, local_seq: r.local_seq });
  });

  app.post<{ Params: { id: string } }>('/api/competitions/:id/guesses/undo', async (req, reply) => {
    const competitionId = req.params.id;
    const parsed = UndoInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const comp = competition(competitionId);
    if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
    const { node_id, local_seq } = parsed.data;
    const target = app.loolDb.db
      .select({ type: events.eventType, payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.competitionId, competitionId),
          inArray(events.eventType, ['guess_set', 'fika_guess_set']),
          eq(events.nodeId, node_id),
          eq(events.localSeq, local_seq)
        )
      )
      .get();
    if (target === undefined) return reply.code(404).send({ error: 'guess_not_found' });
    const competitorId = (target.payload as { competitor_id: string }).competitor_id;
    const fika = target.type === 'fika_guess_set';
    const list =
      (fika ? loadFikaGuesses(app.loolDb, competitionId) : guessesOf(competitionId)).get(
        competitorId
      ) ?? [];
    const latest = list.at(-1);
    if (latest?.node_id !== node_id || latest.local_seq !== local_seq)
      return reply.code(409).send({ error: 'stale_undo' });
    if (locked(comp.raceStartedAtMs, req.loolActor, parsed.data.reason))
      return reply.code(409).send({ error: 'guess_locked' });
    const undoType = fika ? 'fika_guess_undone' : 'guess_undone';
    const r = insertEvent(
      app.loolDb,
      app.loolNodeId,
      undoType,
      Date.now(),
      {
        event_type: undoType,
        competitor_id: competitorId,
        undoes: { node_id, local_seq },
        ...withReason(parsed.data.reason),
      },
      competitionId,
      { source: 'screen', actor: req.loolActor }
    );
    app.projectionStore.markDirty(competitionId);
    return reply.code(201).send({
      node_id: r.node_id,
      local_seq: r.local_seq,
      ...(fika
        ? { fika_count: (list.at(-2) as { fika_count: number } | undefined)?.fika_count ?? null }
        : { guess_ms: (list.at(-2) as { guess_ms: number } | undefined)?.guess_ms ?? null }),
    });
  });

  app.get<{ Params: { id: string } }>('/api/competitions/:id/guesses', async (req, reply) => {
    const runners = guessers(req.params.id);
    if (runners === null) return reply.code(404).send({ error: 'competition not found' });
    const guesses = guessesOf(req.params.id);
    const fikaGuesses = loadFikaGuesses(app.loolDb, req.params.id);
    const drafts = await readDrafts();
    return {
      runners: runners.map((r) => {
        const guess_ms = guesses.get(r.id)?.at(-1)?.guess_ms ?? null;
        const row = {
          competitor_id: r.id,
          name: r.name,
          club: r.club,
          class_id: r.classId,
          class_name: r.className,
          card_number: r.cardNumber,
          guess_ms: r.runs ? guess_ms : null,
        };
        // A desk guess settles it; until then, the web draft waits.
        const d = drafts.get(r.id);
        if (r.runs)
          return {
            ...row,
            draft:
              guess_ms === null && d?.guess_ms !== undefined
                ? { guess_ms: d.guess_ms, at_ms: d.at_ms }
                : null,
          };
        const fika_count = fikaGuesses.get(r.id)?.at(-1)?.fika_count ?? null;
        return {
          ...row,
          fika: true,
          fika_count,
          draft:
            fika_count === null && d?.fika_count !== undefined
              ? { fika_count: d.fika_count, at_ms: d.at_ms }
              : null,
        };
      }),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { card?: string } }>(
    '/api/competitions/:id/guess-desk',
    async (req, reply) => {
      const competitionId = req.params.id;
      const card = Number(req.query.card);
      if (!Number.isInteger(card) || card <= 0)
        return reply.code(400).send({ error: 'card required' });
      const comp = competition(competitionId);
      if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
      const row = app.loolDb.db
        .select({
          id: competitors.id,
          name: competitors.name,
          club: competitors.club,
          className: classes.name,
          classGuesses: classes.guesses,
        })
        .from(competitors)
        .innerJoin(classes, eq(classes.id, competitors.classId))
        .where(and(eq(competitors.competitionId, competitionId), eq(competitors.cardNumber, card)))
        .get();
      if (row === undefined) return { competitor: null, guess_ms: null, draft_ms: null };
      const guesses = comp.resultForm === 'guess_time' && row.classGuesses;
      const fika = comp.resultForm === 'guess_time' && !row.classGuesses;
      // A guess saved before the runner left a guessing class does not count.
      const guessMs = guesses
        ? (guessesOf(competitionId).get(row.id)?.at(-1)?.guess_ms ?? null)
        : null;
      const competitor = {
        id: row.id,
        name: row.name,
        club: row.club,
        class_name: row.className,
        guesses: guesses || fika,
        ...(fika ? { fika: true } : {}),
      };
      if (fika) {
        const count = loadFikaGuesses(app.loolDb, competitionId).get(row.id)?.at(-1)?.fika_count;
        return {
          competitor,
          guess_ms: null,
          draft_ms: null,
          fika_count: count ?? null,
          draft_count:
            count === undefined ? ((await readDrafts()).get(row.id)?.fika_count ?? null) : null,
        };
      }
      return {
        competitor,
        guess_ms: guessMs,
        draft_ms:
          guesses && guessMs === null ? ((await readDrafts()).get(row.id)?.guess_ms ?? null) : null,
      };
    }
  );

  /** When each slip last printed, by competition, runner and guess. */
  const slipsAt = new Map<string, number>();

  app.post<{ Params: { id: string } }>('/api/competitions/:id/guess-slip', async (req, reply) => {
    const competitionId = req.params.id;
    const parsed = SlipInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const comp = competition(competitionId);
    if (comp === undefined) return reply.code(404).send({ error: 'competition not found' });
    const row = app.loolDb.db
      .select({ id: competitors.id, classGuesses: classes.guesses })
      .from(competitors)
      .innerJoin(classes, eq(classes.id, competitors.classId))
      .where(
        and(
          eq(competitors.competitionId, competitionId),
          eq(competitors.id, parsed.data.competitor_id)
        )
      )
      .get();
    if (row === undefined) return reply.code(404).send({ error: 'competitor not found' });
    if (comp.resultForm !== 'guess_time') return reply.code(409).send({ error: 'no_guess' });
    if (comp.raceStartedAtMs !== null) return reply.code(409).send({ error: 'race_started' });
    if (!comp.autoPrint) return reply.code(409).send({ error: 'printing_off' });
    // The guess the desk shows: the saved one, else the web draft.
    let value: string | null;
    if (row.classGuesses) {
      const ms =
        guessesOf(competitionId).get(row.id)?.at(-1)?.guess_ms ??
        (await readDrafts()).get(row.id)?.guess_ms;
      value = ms === undefined ? null : formatGuess(ms);
    } else {
      const count =
        loadFikaGuesses(app.loolDb, competitionId).get(row.id)?.at(-1)?.fika_count ??
        (await readDrafts()).get(row.id)?.fika_count;
      value = count === undefined ? null : `${count} fika`;
    }
    if (value === null) return reply.code(409).send({ error: 'no_guess' });

    const key = `${competitionId}|${row.id}|${value}`;
    const now = Date.now();
    if (!parsed.data.again && now - (slipsAt.get(key) ?? -Infinity) < SLIP_REPEAT_MS)
      return reply.code(200).send({ printed: false });
    slipsAt.set(key, now);
    try {
      await app.printerSink.print({
        template: 'guess_slip',
        competition_id: competitionId,
        card_number: 0,
        data: {
          slip: {
            value,
            motif: MOTIFS[Math.floor(Math.random() * MOTIFS.length)]!,
            layout: guessLayout(),
          },
        },
      });
      return reply.code(201).send({ printed: true });
    } catch (err) {
      // Not printed: the next try prints.
      slipsAt.delete(key);
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'queue_full') return reply.code(429).send({ error: 'queue_full' });
      if (msg === 'printer_offline' || msg === 'paper_out')
        return reply.code(503).send({ error: msg, detail: msg });
      return reply.code(503).send({ error: 'print_failed', detail: msg });
    }
  });
}
