// Authored for lool. Not ported from upstream.
//
// GET /api/eventor/lookup + GET /api/eventor/status + POST /api/eventor/refresh.
//
// The lookup route is the walk-up autocomplete back-end:
//
//   - ?si_card=N → single hit lookup ({ hit: true | false }).
//   - ?prefix=S&limit=K → up to K name-prefix suggestions.
//   - Neither → 400 missing_query (operator must supply one).
//   - Both → 400 conflicting_query (the two paths are mutually exclusive;
//     the UI uses si_card after a bricka scan and prefix while the operator
//     types in the name field).
//
// The status route surfaces enough metadata for TweaksPanel to render its
// indicator and (on the operator machine) a "Uppdatera" button:
//
//   - `state`: fetching | failed (the last fetch, with `error`) | ready
//     (cache present + <7d old) | stale (>7d old) | not_fetched (key but no
//     cache) | no_key.
//   - `ageDays`: floor((now - marker) / 86400000), null when no marker.
//   - `competitorCount`: row count of eventor_competitors.
//   - `lool_dev`: process.env.LOOL_DEV === '1' evaluated at REQUEST
//     time so the web TweaksPanel can correctly gate the admin button in
//     production builds (import.meta.env.DEV would be bundler-time and
//     always false in production).
//
// Notes:
// - Fastify route shape from routes/clubs.ts + Querystring Zod parsing template

import type { FastifyInstance } from 'fastify';
import type { EventorStatusDTO } from '@lool-ing/shared-types';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  lookupBySiCard,
  lookupByNamePrefix,
  searchCompetitorsByName,
  searchClubsByName,
} from '../eventor/lookup.ts';
import { listEventorEvents } from '../eventor/events.ts';
import { fetchEventorEvent } from '../eventor/fetchEvent.ts';
import { eventorCompetitors, config as configTable } from '../db/schema.ts';
import { issuesToErrors } from './_zod-errors.ts';
import { resolveSecret, resolveSecretSource } from '../config/secrets.ts';

const LookupQuery = z.object({
  // z.coerce because query strings arrive as strings.
  si_card: z.coerce.number().int().positive().optional(),
  prefix: z.string().min(1).max(120).optional(),
  // `q` is the FTS5-backed fuzzy alternative to `prefix`. Diacritic-folded,
  // word-order-free, matches across family + given + club_name. Use this
  // for new code; `prefix` stays for back-compat with WalkupModal.
  q: z.string().min(1).max(120).optional(),
  // Optional club narrowing — only honored when `q` is supplied. The
  // Lägg-till sheet sends this once the operator has picked a club so
  // the name search returns matches scoped to that club (Per Karlsson
  // Norra Skogsby OK isn't drowned by ranked homonyms from other clubs).
  club_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(50).optional(),
  // Optional competition ID for context-aware SI card disambiguation
  // (reserved for future use when competitors.eventor_person_id
  // FK is available). Accepts any non-empty string (not UUID-only) because
  // competition IDs are arbitrary text PKs in the schema.
  competition_id: z.string().min(1).max(256).optional(),
});

const ClubsQuery = z.object({
  q: z.string().min(1).max(120),
  limit: z.coerce.number().int().positive().max(50).optional(),
});

const EventsQuery = z.object({
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  toDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  organisationIds: z.string().max(120).optional(),
});

const CACHE_MARKER_KEY = 'eventor_cache_refreshed_at_ms';
const STALE_THRESHOLD_MS = 7 * 86_400_000;

export default async function registerEventorRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: {
      si_card?: string;
      prefix?: string;
      q?: string;
      club_id?: string;
      limit?: string;
      competition_id?: string;
    };
  }>('/api/eventor/lookup', async (req, reply) => {
    const parsed = LookupQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send(issuesToErrors(parsed.error.issues));
    }
    const { si_card, prefix, q, club_id, limit, competition_id } = parsed.data;

    // Mutual-exclusion gate — exactly one of si_card / prefix / q must
    // be supplied. We keep the old `conflicting_query` / `missing_query`
    // error codes for back-compat with WalkupModal.
    const supplied = [si_card !== undefined, prefix !== undefined, q !== undefined].filter(
      Boolean
    ).length;
    if (supplied > 1) {
      return reply.code(400).send({ error: 'conflicting_query' });
    }
    if (supplied === 0) {
      return reply.code(400).send({ error: 'missing_query' });
    }

    if (si_card !== undefined) {
      return lookupBySiCard(app.loolDb, si_card, competition_id ?? null);
    }
    if (q !== undefined) {
      const suggestions = searchCompetitorsByName(app.loolDb, q, limit ?? 20, club_id);
      return { suggestions };
    }
    const suggestions = lookupByNamePrefix(app.loolDb, prefix as string, limit ?? 20);
    return { suggestions };
  });

  // GET /api/eventor/clubs?q=nsk&limit=20 — FTS5-backed federation club
  // search. Matches across name + short_name + media_name; diacritic-
  // folded and word-order-free. Used by SmartClubSearch in the Lägg-till
  // sheet so an operator typing "nsk" finds "Norra Skogsby OK" without
  // having to know the canonical full name.
  app.get<{ Querystring: { q?: string; limit?: string } }>(
    '/api/eventor/clubs',
    async (req, reply) => {
      const parsed = ClubsQuery.safeParse(req.query);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const suggestions = searchClubsByName(app.loolDb, parsed.data.q, parsed.data.limit ?? 20);
      return { suggestions };
    }
  );

  // GET /api/eventor/events?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD&organisationIds=637
  //
  // Proxies Eventor's public `events` REST endpoint — documented in the
  // SOFT "Guide Eventor — Hämta data via API" v2.1 (page 3 sample uses
  // exactly `events?fromDate=2014-04-01&toDate=2014-04-30`) and at
  // https://eventor.orientering.se/api/documentation. Returns parsed
  // JSON the web UI can render directly. Used by ImportRunnersView to
  // populate the event picker (operator types the competition date →
  // sees matching Eventor events → picks one → imports the entries via
  // the per-competition route below).
  app.get<{ Querystring: { fromDate?: string; toDate?: string; organisationIds?: string } }>(
    '/api/eventor/events',
    async (req, reply) => {
      const parsed = EventsQuery.safeParse(req.query);
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      const apiKey = resolveSecret(app.loolDb, 'EVENTOR_API_KEY');
      if (!apiKey || apiKey.length === 0) {
        return reply.code(503).send({ error: 'eventor_no_key' });
      }
      try {
        const events = await listEventorEvents({
          apiKey,
          fromDate: parsed.data.fromDate,
          ...(parsed.data.toDate !== undefined ? { toDate: parsed.data.toDate } : {}),
          ...(parsed.data.organisationIds !== undefined
            ? { organisationIds: parsed.data.organisationIds }
            : {}),
        });
        return { events };
      } catch (e) {
        const msg = (e as Error).message ?? 'fetch failed';
        app.log.warn({ err: msg }, 'eventor events fetch failed');
        return reply.code(502).send({ error: 'eventor_fetch_failed', detail: msg });
      }
    }
  );

  // GET /api/eventor/events/:id — fetch metadata for a single Eventor event.
  //
  // Used by the wizard Eventor quickstart to validate an event ID the
  // operator typed and to prefill name + date. Path param is validated
  // as a positive integer. Delegates to fetchEventorEvent() which calls
  // GET /api/event/:id on the Eventor API with the ApiKey header.
  //
  // Error mapping:
  //   404 → not_found (Eventor returned 404 or event ID doesn't exist)
  //   403 → forbidden (API key rejected by Eventor)
  //   key absent → no_key (503)
  //   network failure → eventor_down (502)
  //
  // wizard validates event ID via this call before persisting it
  // on the competition row — ensures the ID belongs to a real Eventor event.
  app.get<{ Params: { id: string } }>('/api/eventor/events/:id', async (req, reply) => {
    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(eventId) || eventId <= 0) {
      return reply.code(400).send({ error: 'invalid_event_id' });
    }
    const apiKey = resolveSecret(app.loolDb, 'EVENTOR_API_KEY');
    if (!apiKey || apiKey.length === 0) {
      return reply.code(503).send({ error: 'no_key' });
    }
    try {
      const event = await fetchEventorEvent({ apiKey, eventId });
      return event;
    } catch (e) {
      const msg = (e as Error).message ?? '';
      if (msg.includes('not_found') || msg.includes('404')) {
        return reply.code(404).send({ error: 'not_found' });
      }
      if (msg.includes('forbidden') || msg.includes('403')) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      app.log.warn({ err: msg, eventId }, 'eventor event fetch failed');
      return reply.code(502).send({ error: 'eventor_down', detail: msg });
    }
  });

  app.get('/api/eventor/status', async (req) => {
    // Request-time env eval — closure captures process.env which is mutable
    // at runtime. import.meta.env.DEV would be bundler-time and wrong in
    // production builds.
    const loolDev = process.env.LOOL_DEV === '1';
    // env→config→absent precedence. The UI write
    // path (PUT /api/settings/integrations) lands the key in the
    // config table; the next status refresh reflects source='config'
    // without a restart. process.env still wins so the headless
    // ~/.env.lool path stays the source of truth for CLI operators.
    const apiKey = resolveSecret(app.loolDb, 'EVENTOR_API_KEY');
    const source = resolveSecretSource(app.loolDb, 'EVENTOR_API_KEY');

    // Competitor count is cheap (SQLite COUNT over a 252k indexed table is
    // sub-ms). Tells a cache without a marker from no cache.
    const countRow = app.loolDb.db
      .select({ n: sql<number>`COUNT(*)` })
      .from(eventorCompetitors)
      .get();
    const competitorCount = countRow?.n ?? 0;

    const markerRow = app.loolDb.db
      .select({ value: configTable.value })
      .from(configTable)
      .where(eq(configTable.key, CACHE_MARKER_KEY))
      .get();

    const markerMs = markerRow ? Number.parseInt(markerRow.value, 10) : NaN;
    const ageMs = Number.isFinite(markerMs) ? Date.now() - markerMs : null;
    const ageDays = ageMs === null ? null : Math.floor(ageMs / 86_400_000);

    const fetched = app.loolEventor?.fetchState();
    let state: EventorStatusDTO['state'];
    if (apiKey && fetched?.fetching) state = 'fetching';
    else if (apiKey && fetched?.error) state = 'failed';
    else if (ageMs !== null) state = ageMs >= STALE_THRESHOLD_MS ? 'stale' : 'ready';
    // Rows without a marker: a prior cache survives, age unknown.
    else if (competitorCount > 0) state = 'ready';
    else state = apiKey ? 'not_fetched' : 'no_key';

    return {
      state,
      error: state === 'failed' ? fetched!.error : null,
      ageDays,
      competitorCount,
      source,
      can_refresh: !!apiKey && app.loolIsOperatorMachine(req.socket.remoteAddress),
      lool_dev: loolDev,
    };
  });

  // Fetch the register, also a fresh one: "Uppdatera" and a saved key.
  // Operator machine only (OPERATOR_ONLY_WRITES in auth/gate.ts). Replies at once;
  // the status line follows the fetch.
  app.post('/api/eventor/refresh', async (_req, reply) => {
    const eventor = app.loolEventor;
    if (!eventor) return reply.code(503).send({ error: 'no_eventor' });
    void eventor.runNow({ force: true }).catch((err: unknown) => {
      app.log.warn({ err }, 'eventor refresh failed');
    });
    return reply.code(202).send({ ok: true });
  });
}
