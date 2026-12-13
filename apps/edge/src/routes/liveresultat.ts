// Authored for lool. Not ported from upstream.
//
// Liveresultat push trigger routes — two endpoints:
//
//   POST /api/competitions/:id/liveresultat/push
//     Fire-and-forget: enqueues a push via the debounced queue and returns
//     202 immediately (push never blocks local results). The route
//     NEVER awaits the actual push.
//
//   GET /api/competitions/:id/liveresultat/status
//     Returns the queue status snapshot { lastPushAt, lastSuccessAt,
//     lastError, queueSize, retryCount }, so a failing push is visible to
//     the operator instead of silent.
//
//   GET | PATCH | DELETE /api/competitions/:id/liveresultat/credentials
//     The liveresultat competition id and upload password (SOFT TR 7.7.1:
//     liveresultat ska/bör erbjudas). PATCH { liveresultat_id,
//     liveresultat_pwd } sets both and enqueues a push; DELETE clears them.
//     Every answer is { liveresultat_id, has_password } — the password is
//     kept in the secrets file (config/secrets.ts), never returned, and the body field name is one log/redact.ts scrubs
//     PATCH/DELETE are suffixed write routes, so the
//     event-code gate in server.ts applies.
//
//   POST  /api/competitions/:id/liveresultat/create { email, is_public }
//     Creates the competition on Liveresultat, keeps its id and password as
//     the credentials, and starts the push: the start list at once, then
//     every change, so nothing is left to switch on when the race starts.
//   GET   /api/competitions/:id/liveresultat/event  its name and visibility there
//   PATCH /api/competitions/:id/liveresultat/event  { is_public }
//   POST  /api/competitions/:id/liveresultat/admin-link
//     { url } to its settings page. The url holds the password, so it is a
//     write route: the secretariat alone gets it.
//
// The PushQueueHandle is mounted on the FastifyInstance by bin/lool.ts
// as app.liveresultatQueue. When the decoration is absent (tests that
// build the server without a queue) the route returns 503 with no_queue.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { COMPETITION_TZ } from '@lool-ing/shared-types';

import type { DbHandle } from '../db/index.ts';
import {
  createLiveresultatEvent,
  getLiveresultatEvent,
  liveresultatAdminUrl,
  setLiveresultatPublic,
} from '../integrations/liveresultat/api.ts';
import { classes, competitions } from '../db/schema.ts';
import type { PushQueueConfig, PushQueueHandle } from '../integrations/liveresultat/queue.ts';
import { issuesToErrors } from './_zod-errors.ts';
import { hiddenClassIds } from '../db/hiddenClasses.ts';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';
import { liveresultatPwdKey, resolveSecret } from '../config/secrets.ts';

const CredentialsInput = z
  .object({
    /** liveresultat.orientering.se's numeric competition id. */
    liveresultat_id: z.string().trim().regex(/^\d+$/),
    liveresultat_pwd: z.string().min(1).max(200),
  })
  .strict();

const CreateInput = z
  .object({
    /** The organizer's login on Liveresultat; sent there, not kept here. */
    email: z.string().trim().pipe(z.email()),
    is_public: z.boolean(),
  })
  .strict();
const VisibilityInput = z.object({ is_public: z.boolean() }).strict();

/** The push queue's config for a competition: null until both the id and
 * the password are set. bin/lool.ts reads it on every push attempt. */
export function liveresultatConfig(
  handle: DbHandle,
  competitionId: string
): PushQueueConfig | null {
  const row = handle.db
    .select({
      liveresultatId: competitions.liveresultatId,
      date: competitions.date,
      clockOffsetMin: competitions.clockOffsetMin,
    })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .get();
  const pwd = resolveSecret(handle, liveresultatPwdKey(competitionId));
  if (!row?.liveresultatId || pwd === undefined) return null;
  return {
    liveresultatId: row.liveresultatId,
    liveresultatPwd: pwd,
    competitionDate: row.date,
    clockOffsetMin: competitionClockOffsetMin(row.date, row.clockOffsetMin),
  };
}

/** The classes bin/lool.ts's queue sends: not the hidden ones. */
export function liveresultatClasses(
  handle: DbHandle,
  competitionId: string
): Array<{ id: string; name: string }> {
  const hidden = hiddenClassIds(handle, competitionId);
  return handle.db
    .select({ id: classes.id, name: classes.name })
    .from(classes)
    .where(eq(classes.competitionId, competitionId))
    .all()
    .filter((c) => !hidden.has(c.id));
}

export default async function registerLiveresultatRoutes(app: FastifyInstance): Promise<void> {
  // POST /api/competitions/:id/liveresultat/push
  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/push',
    async (req, reply) => {
      const queue = (app as FastifyInstance & { liveresultatQueue?: PushQueueHandle })
        .liveresultatQueue;
      if (!queue) {
        return reply.code(503).send({ ok: false, error: 'no_queue' });
      }
      // Fire and forget — enqueue NEVER awaits the actual HTTP push.
      queue.enqueue(req.params.id);
      return reply.code(202).send({ ok: true });
    }
  );

  // Credentials: never the password itself, only whether one is set.
  const credentials = (
    id: string
  ): { liveresultat_id: string | null; has_password: boolean } | null => {
    const row = app.loolDb.db
      .select({ id: competitions.liveresultatId })
      .from(competitions)
      .where(eq(competitions.id, id))
      .get();
    if (!row) return null;
    return {
      liveresultat_id: row.id,
      has_password: resolveSecret(app.loolDb, liveresultatPwdKey(id)) !== undefined,
    };
  };
  const setCredentials = (id: string, liveresultatId: string | null, pwd: string | null): void => {
    app.loolDb.db.update(competitions).set({ liveresultatId }).where(eq(competitions.id, id)).run();
    app.loolDb.secrets.set(liveresultatPwdKey(id), pwd);
  };

  // GET /api/competitions/:id/liveresultat/credentials
  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/credentials',
    async (req, reply) => {
      const out = credentials(req.params.id);
      if (out === null) return reply.code(404).send({ error: 'competition not found' });
      return reply.code(200).send(out);
    }
  );

  // PATCH /api/competitions/:id/liveresultat/credentials — set id + password,
  // then push (the queue reads them from the row on every attempt).
  app.patch<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/credentials',
    async (req, reply) => {
      const { id } = req.params;
      const parsed = CredentialsInput.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send(issuesToErrors(parsed.error.issues));
      }
      if (credentials(id) === null) return reply.code(404).send({ error: 'competition not found' });
      setCredentials(id, parsed.data.liveresultat_id, parsed.data.liveresultat_pwd);
      app.projectionStore.markDirty(id);
      app.liveresultatQueue?.enqueue(id);
      return reply.code(200).send(credentials(id));
    }
  );

  // DELETE /api/competitions/:id/liveresultat/credentials — stop pushing.
  app.delete<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/credentials',
    async (req, reply) => {
      const { id } = req.params;
      if (credentials(id) === null) return reply.code(404).send({ error: 'competition not found' });
      setCredentials(id, null, null);
      return reply.code(200).send(credentials(id));
    }
  );

  /** Answers with what Liveresultat says, or 502 when it cannot be asked. */
  const ask = async <T>(reply: FastifyReply, request: () => Promise<T>): Promise<FastifyReply> => {
    try {
      return await reply.code(200).send(await request());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      app.log.warn({ err: message }, 'liveresultat request failed');
      return reply.code(502).send({ error: 'liveresultat_failed' });
    }
  };

  // POST /api/competitions/:id/liveresultat/create
  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/create',
    async (req, reply) => {
      const { id } = req.params;
      const parsed = CreateInput.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
      const comp = app.loolDb.db.select().from(competitions).where(eq(competitions.id, id)).get();
      if (!comp) return reply.code(404).send({ error: 'competition not found' });
      // A second one would leave the first on Liveresultat with nobody sending to it.
      if (liveresultatConfig(app.loolDb, id) !== null)
        return reply.code(409).send({ error: 'already_linked' });
      return ask(reply, async () => {
        const made = await createLiveresultatEvent({
          email: parsed.data.email,
          name: comp.name,
          date: comp.date,
          timezone: COMPETITION_TZ,
          isPublic: parsed.data.is_public,
        });
        setCredentials(id, made.id, made.password);
        app.projectionStore.markDirty(id);
        app.liveresultatQueue?.enqueue(id);
        return credentials(id);
      });
    }
  );

  // GET | PATCH /api/competitions/:id/liveresultat/event
  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/event',
    async (req, reply) => {
      const config = liveresultatConfig(app.loolDb, req.params.id);
      if (config === null) return reply.code(404).send({ error: 'not_linked' });
      return ask(reply, () => getLiveresultatEvent(config.liveresultatId));
    }
  );
  app.patch<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/event',
    async (req, reply) => {
      const parsed = VisibilityInput.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
      const config = liveresultatConfig(app.loolDb, req.params.id);
      if (config === null) return reply.code(404).send({ error: 'not_linked' });
      const { liveresultatId, liveresultatPwd } = config;
      return ask(reply, () =>
        setLiveresultatPublic(liveresultatId, liveresultatPwd, parsed.data.is_public)
      );
    }
  );

  // POST /api/competitions/:id/liveresultat/admin-link
  app.post<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/admin-link',
    async (req, reply) => {
      const config = liveresultatConfig(app.loolDb, req.params.id);
      if (config === null) return reply.code(404).send({ error: 'not_linked' });
      return reply
        .code(200)
        .send({ url: liveresultatAdminUrl(config.liveresultatId, config.liveresultatPwd) });
    }
  );

  // GET /api/competitions/:id/liveresultat/status
  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/liveresultat/status',
    async (req, reply) => {
      const queue = (app as FastifyInstance & { liveresultatQueue?: PushQueueHandle })
        .liveresultatQueue;
      if (!queue) {
        return reply.code(503).send({ ok: false, error: 'no_queue' });
      }
      return reply.code(200).send(queue.status());
    }
  );
}

// ---------------------------------------------------------------------------
// Module augmentation
// ---------------------------------------------------------------------------

declare module 'fastify' {
  interface FastifyInstance {
    /** liveresultat push queue. Decorated by bin/lool.ts.
     * Absent in tests that build the server without a queue. */
    liveresultatQueue?: PushQueueHandle;
  }
}
