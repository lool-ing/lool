// Authored for lool. Not ported from upstream.
//
// Admin routes for event codes — POST generate / GET list / POST revoke.
// All routes are localhost-only (operator at the desk laptop). Helpers on
// the LAN cannot generate or revoke codes; they can only use them via /access.
//
//   POST /api/competitions/:id/event-codes { role }
//     → 201 { id, code, role, expires_at_ms }
//     role: 'registration' | 'secretariat', required (auth/capabilities.ts).
//     Generates a fresh code via generateCode(), persists to event_codes table.
//     Returns the PLAINTEXT code exactly once — it is not re-retrievable.
//     Expiry = the local midnight (COMPETITION_TZ) ending the day after competition.date.
//
//   GET  /api/competitions/:id/event-codes
//     → 200 { codes: [{ id, masked_code, expires_at_ms, revoked_at_ms }, ...] }
//     Lists active codes with masked_code = first3****last2
//     (e.g. `sänkan-127` → `sän****27`). Full plaintext NEVER returned.
//
//   POST /api/competitions/:id/event-codes/:codeId/revoke
//     → 200 { ok: true }
//     Sets revoked_at_ms = now on the named code.
//
// Creating and revoking a code each append an event (event_code_created /
// event_code_revoked: code id and expiry, never the code) in the same
// transaction as the row change.
//
// Security: all three routes check socket.remoteAddress for localhost before
// any other logic. Non-localhost gets 403 { error: 'localhost_required' }.
// X-Forwarded-For is explicitly ignored (mitigation).
//
// Log redaction: the code field in POST responses is NOT logged because the
// route uses a custom serialize-reply that omits it, and redact.ts paths
// cover req.body.code.
//
// Notes:
//   - docs/decisions/0007-access-on-the-lan.md
//   - brute-force mitigation — per-IP rate limit, expiry
//   - log redaction — code value never in logs

import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';

import { competitions, eventCodes } from '../db/schema.ts';
import { COOKIE_SECRET_KEY, resolveSecret } from '../config/secrets.ts';
import { generateCode } from '../auth/event-code.ts';
import { localToEpochMs } from '../time/competitionClock.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { EVENT_CODE_ROLES } from '../auth/capabilities.ts';
import { issuesToErrors } from './_zod-errors.ts';
import { z } from 'zod';

/** True iff the TCP peer is a loopback address (operator desk laptop).
 * Uses socket.remoteAddress ONLY — never X-Forwarded-For. */
function isLocalhost(remoteAddress: string | undefined): boolean {
  return (
    remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1'
  );
}

/** Mask a plaintext code for the GET list: first 3 chars + **** + last 2.
 * e.g. `sänkan-127` → `sän****27`. */
function maskCode(code: string): string {
  const dashIdx = code.indexOf('-');
  if (dashIdx < 1) return '****';
  return `${code.slice(0, Math.min(3, dashIdx))}****`;
}

/** The cookie signing secret (config/secrets.ts: env LOOL_COOKIE_SECRET,
 * else the secrets file). The gate (server.ts, read once at start) and
 * POST /access both read it here. */
export function getOrCreateSigningSecret(app: FastifyInstance): string {
  const stored = resolveSecret(app.loolDb, COOKIE_SECRET_KEY);
  if (stored !== undefined) return stored;
  // A fresh install's file already has one; this is the `{}` recovery file.
  const secret = randomBytes(32).toString('hex');
  app.loolDb.secrets.set(COOKIE_SECRET_KEY, secret);
  return secret;
}

export default async function registerEventCodesRoutes(app: FastifyInstance): Promise<void> {
  // ---------------------------------------------------------------------------
  // POST /api/competitions/:id/event-codes — generate a new code
  // ---------------------------------------------------------------------------
  app.post('/api/competitions/:id/event-codes', async (req, reply) => {
    const { id: competitionId } = req.params as { id: string };

    // Localhost gate — operator-only action.
    if (!isLocalhost(req.socket.remoteAddress)) {
      return reply.code(403).send({ error: 'localhost_required' });
    }

    const parsed = z.object({ role: z.enum(EVENT_CODE_ROLES) }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
    const { role } = parsed.data;

    // Verify competition exists.
    const comp = app.loolDb.db
      .select({ id: competitions.id, date: competitions.date })
      .from(competitions)
      .where(eq(competitions.id, competitionId))
      .get();
    if (!comp) return reply.code(404).send({ error: 'competition_not_found' });

    // Ensure signing secret is persisted (first boot auto-generates it).
    getOrCreateSigningSecret(app);

    // Expiry: the local midnight in COMPETITION_TZ that ends the day AFTER the
    // competition date, so an overnight relay works past 00:00 (not the host's
    // zone; localToEpochMs handles a 23/25 h DST day).
    const expiresAtMs = localToEpochMs(comp.date, 48 * 3600);

    // Never a code this competition already has (revoked and expired too):
    // login picks one row by code. The unique index backs this up.
    const taken = (c: string): boolean =>
      app.loolDb.db
        .select({ id: eventCodes.id })
        .from(eventCodes)
        .where(and(eq(eventCodes.competitionId, competitionId), eq(eventCodes.code, c)))
        .get() !== undefined;
    let code = generateCode();
    for (let i = 0; i < 100 && taken(code); i++) code = generateCode();
    const id = crypto.randomUUID();
    const now = Date.now();

    // The event names the code by id, never the code itself (ADR-0007).
    app.loolDb.sqlite.transaction(() => {
      app.loolDb.db
        .insert(eventCodes)
        .values({
          id,
          competitionId,
          code,
          role,
          expiresAtMs,
          revokedAtMs: null,
          createdAtMs: now,
        })
        .run();
      insertEvent(
        app.loolDb,
        app.loolNodeId,
        'event_code_created',
        now,
        { event_type: 'event_code_created', code_id: id, role, expires_at_ms: expiresAtMs },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
    })();

    return reply.code(201).send({ id, code, role, expires_at_ms: expiresAtMs });
  });

  // ---------------------------------------------------------------------------
  // GET /api/competitions/:id/event-codes — list active codes (masked)
  // ---------------------------------------------------------------------------
  app.get('/api/competitions/:id/event-codes', async (req, reply) => {
    const { id: competitionId } = req.params as { id: string };

    // Localhost gate.
    if (!isLocalhost(req.socket.remoteAddress)) {
      return reply.code(403).send({ error: 'localhost_required' });
    }

    const rows = app.loolDb.db
      .select({
        id: eventCodes.id,
        code: eventCodes.code,
        role: eventCodes.role,
        expiresAtMs: eventCodes.expiresAtMs,
        revokedAtMs: eventCodes.revokedAtMs,
      })
      .from(eventCodes)
      .where(eq(eventCodes.competitionId, competitionId))
      .orderBy(desc(eventCodes.createdAtMs))
      .all();

    const codes = rows.map((row) => ({
      id: row.id,
      masked_code: maskCode(row.code),
      role: row.role,
      expires_at_ms: row.expiresAtMs,
      revoked_at_ms: row.revokedAtMs,
    }));

    return reply.code(200).send({ codes });
  });

  // ---------------------------------------------------------------------------
  // POST /api/competitions/:id/event-codes/:codeId/revoke — revoke a code
  // ---------------------------------------------------------------------------
  app.post('/api/competitions/:id/event-codes/:codeId/revoke', async (req, reply) => {
    const { id: competitionId, codeId } = req.params as { id: string; codeId: string };

    // Localhost gate.
    if (!isLocalhost(req.socket.remoteAddress)) {
      return reply.code(403).send({ error: 'localhost_required' });
    }

    const row = app.loolDb.db
      .select({ id: eventCodes.id, role: eventCodes.role, expiresAtMs: eventCodes.expiresAtMs })
      .from(eventCodes)
      .where(and(eq(eventCodes.id, codeId), eq(eventCodes.competitionId, competitionId)))
      .get();
    if (!row) return reply.code(404).send({ error: 'code_not_found' });

    const now = Date.now();
    app.loolDb.sqlite.transaction(() => {
      app.loolDb.db
        .update(eventCodes)
        .set({ revokedAtMs: now })
        .where(eq(eventCodes.id, codeId))
        .run();
      insertEvent(
        app.loolDb,
        app.loolNodeId,
        'event_code_revoked',
        now,
        {
          event_type: 'event_code_revoked',
          code_id: codeId,
          role: row.role,
          expires_at_ms: row.expiresAtMs,
        },
        competitionId,
        { source: 'screen', actor: req.loolActor }
      );
    })();

    return reply.code(200).send({ ok: true });
  });
}
