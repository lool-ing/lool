// Authored for lool. Not ported from upstream.
//
// Admin-only routes — registered ONLY when process.env.LOOL_DEV === '1'.
// Mirrors the gate pattern from routes/dev.ts:
// the plugin still mounts in production, but every route registration
// short-circuits at the env check and the @fastify/sensible 404 handler
// returns `{ error: 'Not found' }` for any /api/__admin/* path.
//
// Endpoints:
//
//   - POST /api/__admin/run-backup-now
//     → 200 { ok: true, dest: '<path>' } when the daily-backup scheduler is
//       wired (bin/lool.ts decorates app.loolBackup) and the backup
//       completes successfully.
//     → 200 { ok: false, error: 'no_backup' } when the scheduler is not
//       attached (tests that build the server without a bin wiring it up).
//     → 500 surfaces any underlying db.backup() failure.
//
//   - POST /api/__admin/run-retention-now
//     → 200 { ok: true, scrubbed_count, cutoff_date } when wired.
//     → 200 { ok: false, error: 'no_retention' } when not attached.
//     → 500 surfaces underlying scrub-query failures.
//
// A later release will replace the LOOL_DEV gate with admin-token auth.
// For v1 the dev gate is the same operator/owner trust boundary the
// /api/__dev/* routes use — single-laptop deployments mean dev-mode = owner.
//
// Notes:
// - run-backup-now is the operator-driven trigger for the same path the daily cron uses
// - run-retention-now is the operator-driven trigger for the 30-day PII scrub

import type { FastifyInstance } from 'fastify';

import type { BackupHandle } from '../backup/daily.ts';
import type { EventorHandle } from '../eventor/boot.ts';

// Forward declaration: the full implementation lives in
// apps/edge/src/privacy/retention.ts (created separately). The
// admin route only needs the runNow() shape — we re-declare it locally to
// avoid a forward import from a file that may not exist during partial
// builds. privacy/retention.ts exports a `RetentionHandle` whose shape
// matches this local definition (the typecheck enforces structural
// compatibility through the FastifyInstance decoration).
interface RetentionHandle {
  runNow: () => Promise<{ scrubbed_count: number; cutoff_date: string }>;
  stop: () => void;
}

export default async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  // Refuse to register routes
  // outside of dev. The plugin mounts but adds no handlers, so /api/__admin/*
  // paths return the standard 404.
  if (process.env.LOOL_DEV !== '1') return;

  app.post('/api/__admin/run-backup-now', async (_req, reply) => {
    const backup = app.loolBackup;
    if (!backup) {
      return reply.code(200).send({ ok: false, error: 'no_backup' });
    }
    try {
      const r = await backup.runNow();
      return reply.code(200).send({ ok: true, dest: r.dest });
    } catch (err) {
      app.log.error({ err }, 'run-backup-now failed');
      return reply.code(500).send({ ok: false, error: 'backup_failed' });
    }
  });

  app.post('/api/__admin/run-retention-now', async (_req, reply) => {
    const retention = app.loolRetention;
    if (!retention) {
      return reply.code(200).send({ ok: false, error: 'no_retention' });
    }
    try {
      const r = await retention.runNow();
      return reply.code(200).send({
        ok: true,
        scrubbed_count: r.scrubbed_count,
        cutoff_date: r.cutoff_date,
      });
    } catch (err) {
      app.log.error({ err }, 'run-retention-now failed');
      return reply.code(500).send({ ok: false, error: 'retention_failed' });
    }
  });

  // admin trigger for the Eventor cache
  // refresh ("operator can force a refresh"). The runNow handle
  // is responsible for its own warn-and-run degradation; the
  // route just surfaces whatever it returns.
  app.post('/api/__admin/eventor/refresh', async (_req, reply) => {
    const eventor = app.loolEventor;
    if (!eventor) {
      return reply.code(200).send({ ok: false, error: 'no_eventor' });
    }
    try {
      const r = await eventor.runNow({ force: true });
      // Spread the EventorBootResult into the body — `skipped`,
      // `reason`/`error` for the skip paths; `competitors`/`clubs` for
      // the success path. ok=true means the call completed without
      // throwing (which boot.ts guarantees).
      return reply.code(200).send({ ok: true, ...r });
    } catch (err) {
      // boot.ts.runNow is supposed to never throw; if it does, surface
      // a 500 so the operator notices something is wrong.
      app.log.error({ err }, 'eventor refresh failed');
      return reply.code(500).send({ ok: false, error: 'eventor_failed' });
    }
  });
}

// FastifyInstance decoration: bin/lool.ts wires these from the
// real scheduleDailyBackup + scheduleDailyRetention. Tests that exercise the
// admin endpoints decorate them directly with recording stubs. Default
// is undefined — the route detects that and returns no_backup/no_retention.
//
// adds loolEventor (wired in bin/lool.ts).
declare module 'fastify' {
  interface FastifyInstance {
    loolBackup?: BackupHandle | undefined;
    loolRetention?: RetentionHandle | undefined;
    loolEventor?: EventorHandle | undefined;
  }
}
