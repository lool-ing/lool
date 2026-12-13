// Authored for lool. Not ported from upstream.
//
// Fastify bootstrap for the LooL edge bridge. Registers @fastify/cors,
// @fastify/sensible, the WS plugin (when a dbHandle is provided), the
// health route, and the dev routes (when both a dbHandle AND LOOL_DEV=1
// are set — registration itself is a no-op in production builds).
// Installs a setNotFoundHandler that returns { error: 'Not found' } for
// API/WS paths and falls through to 200.html for any other path so the
// SvelteKit SPA router can take over.
//
// production static-serve wiring: when `opts.staticRoot` resolves
// to an existing directory (the packaged tarball populates
// dist/web/ via scripts/build-tarball.sh; in dev the SvelteKit dev server
// at :5173 serves the SPA so this directory doesn't exist and the static
// block is skipped), @fastify/static is registered and the not-found
// handler sends `200.html`. The API/WS prefix check keeps JSON 404s
// returning for /api/* and /ws.
//
// extension: accepts opts.dbHandle + opts.nodeId so the factory
// can decorate the FastifyInstance for the WS plugin + dev routes.
// opts.printerSink defaults to createStdoutPrinterSink() when omitted
// (the "thermal" path that writes JSON lines to stdout).
//
// Binds 127.0.0.1 only by default — the bin's argv parser owns the
// LAN-exposure gate. Host and Origin checks: auth/host-origin.ts.
//
// Pattern S-7: this module exports `buildServer()` as a pure factory — it
// does NOT call .listen(). The bin (src/bin/lool.ts) is the only place
// that opens a listening socket, which lets unit tests inject fastify via
// app.inject() without consuming a port.

import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import sensible from '@fastify/sensible';
import fastifyStatic from '@fastify/static';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, gt, isNull } from 'drizzle-orm';

import { registerHealthRoute } from './routes/health.ts';
import { registerMaskotRoute } from './routes/maskot.ts';
import registerDevRoutes from './routes/dev.ts';
import registerCompetitions from './routes/competitions.ts';
import registerClasses from './routes/classes.ts';
import registerCourses from './routes/courses.ts';
import registerCompetitors from './routes/competitors.ts';
import registerCardBindsRoutes from './routes/cardBinds.ts';
import registerMissingStarts from './routes/missingStarts.ts';
import registerPreRaceCheck from './routes/preRaceCheck.ts';
import registerRunnerStatus from './routes/runnerStatus.ts';
import registerClubs from './routes/clubs.ts';
import registerImportRoutes from './routes/import.ts';
import registerCompetitionsFromWizard from './routes/competitionsFromWizard.ts';
import registerSessionsRoutes from './routes/sessions.ts';
import registerResultsRoute from './routes/results.ts';
import registerReadoutRoute from './routes/readout.ts';
import registerManualRoutes from './routes/manual.ts';
import registerPrintRoute from './routes/print.ts';
import registerExportRoutes from './routes/export.ts';
import registerAdminRoutes from './routes/admin.ts';
import registerEventorRoutes from './routes/eventor.ts';
import registerEventorImportRoutes from './routes/eventorImport.ts';
import registerHiredCardsRoutes from './routes/hiredCards.ts';
import registerFees from './routes/fees.ts';
import registerSettingsRoutes from './routes/settings.ts';
import registerMipRoute from './integrations/meos/mip.ts';
import registerMopRoute from './integrations/meos/mop.ts';
import registerLottningRoutes from './routes/lottning.ts';
import registerStartTimesRoutes from './routes/startTimes.ts';
import registerLiveresultatRoutes from './routes/liveresultat.ts';
import registerRadioRoutes from './routes/radio.ts';
import registerRetentionHoldRoutes from './routes/retentionHold.ts';
import registerSpeakerRoutes from './routes/speaker.ts';
import registerGuessRoutes from './routes/guesses.ts';
import registerGuessResultsRoute from './routes/guessResults.ts';
import registerFikaRoutes from './routes/fika.ts';
import registerPrognosRoutes from './routes/prognos.ts';
import { scheduleAutoStart } from './race/commonStart.ts';
import registerEventorPushRoutes from './routes/eventorPush.ts';
import registerCheckunitRoutes from './routes/checkunit.ts';
import registerStationClockRoutes from './routes/stationClock.ts';
import registerEventCodesRoutes from './routes/event-codes.ts';
import registerAccessRoute, { EVENT_CODE_COOKIE } from './routes/access.ts';
import { LOGGER_REDACT_OPTIONS, LOGGER_SERIALIZERS } from './log/redact.ts';
import { verifyCookie } from './auth/event-code.ts';
import { roleMay } from './auth/capabilities.ts';
import { createHostGuard, DEV_ORIGINS, type HostGuard } from './auth/host-origin.ts';
import { getOrCreateSigningSecret } from './routes/event-codes.ts';
import wsPlugin from './ws/index.ts';
import type { DbHandle } from './db/index.ts';
import { competitors, eventCodes } from './db/schema.ts';
import { resolveMeosAccess } from './config/secrets.ts';
import type { PrinterSink } from './print/sink.ts';
import { createStdoutPrinterSink } from './print/stdout-sink.ts';
import type { ChannelName } from '@lool-ing/shared-types';
import { nextLocalSeq as defaultNextLocalSeq } from './db/seq.ts';
import { createProjectionStore, type ProjectionStore } from './projection/store.ts';

/** Broadcast sink. Tests wire this as an OPTIONAL spy that
 * lets tests record wsBroadcast invocations without standing up a real WS
 * client. When omitted (production), wsBroadcast falls
 * through to the @fastify/websocket plugin's fan-out registered by wsPlugin. */
export interface BroadcastSink {
  record: (
    channel: ChannelName,
    envelope: { type: string; payload: unknown; seq?: number }
  ) => void;
}

/** local_seq generator injection. Defaults to the real
 * nextLocalSeq trailing-edge SELECT. Test 9 (transaction atomicity)
 * injects a throwing fn to verify the competitor + events insert rollback
 * is a single atomic unit. */
export type NextLocalSeqFn = (handle: DbHandle, nodeId: string) => number;

export interface BuildServerOpts {
  /** Pass `false` to silence the Fastify pino logger (tests). Defaults to true.
   * Pass an object (pino options shape) to inject a custom stream / level —
   * settings.test.ts uses this to capture pino chunks for the redaction
   * assertion. The redact path list is merged in automatically. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  logger?: boolean | Record<string, any>;
  /** Opened SQLite handle (openDatabase). When omitted, only the
   * basic routes are wired; the WS plugin + dev routes are
   * skipped. Tests that exercise WS / dev MUST pass a handle. */
  dbHandle?: DbHandle;
  /** Stable per-install node id (ensureNodeId). Required when
   * dbHandle is set. */
  nodeId?: string;
  /** The folder of the database, where the organiser's own pictures lie. */
  dataDir?: string;
  /** Printer sink injection. Defaults to the stdout sink
   * for tests; production swaps in the ESC/POS driver
   * */
  printerSink?: PrinterSink;
  /** Broadcast sink. When set, wsBroadcast ALSO calls
   * `record(channel, envelope)` after the real fan-out — tests use this to
   * assert which envelopes were emitted without standing up a WS client. */
  broadcastSink?: BroadcastSink;
  /** local_seq generator injection. Defaults to the real
   * trailing-edge SELECT (db/seq.ts). test 9 swaps in a throwing
   * fn to verify transactional atomicity. */
  nextLocalSeqFn?: NextLocalSeqFn;
  /** Projection-store debounce window. Tests inject 0 for
   * synchronous markDirty → recompute → broadcast assertions. */
  projectionDebounceMs?: number;
  /** Production static-serve root. When set and the directory
   * exists, @fastify/static serves files from this directory and the
   * setNotFoundHandler falls back to `200.html` for non-API/non-WS paths
   * In dev the SvelteKit dev server owns the SPA;
   * this option is undefined so the static block is skipped. The packaged
   * tarball populates dist/web/ via scripts/build-tarball.sh so the
   * installed binary auto-detects and serves the SPA. */
  staticRoot?: string;
  /** When true, this machine's interface addresses and name are allowed
   * Hosts (and so same-origin Origins) besides loopback, so phones and the
   * MeOS laptop can open `http://<lool-lan-ip>:3000/...`. Wired from
   * bin/lool.ts when `--allow-lan` is set. Default false (loopback only). */
  allowLan?: boolean;
}

/** Default static root resolution for the packaged binary. Mirrors the
 * dist/ layout produced by scripts/build-tarball.sh — but probes both
 * `<here>/web` AND `<here>/../web` so the SPA resolves whether server.ts
 * is bundled into `dist/server.{cjs,mjs}` (sibling `dist/web/`) or
 * bundled into `dist/bin/lool.cjs` (parent `dist/web/`). The package ships
 * the bin path as the operator entry point; the standalone server entry
 * is kept for programmatic embedding. Returns undefined in dev
 * (the source-tree `apps/edge/src/web/` doesn't exist) so SvelteKit's
 * Vite dev server on :5173 owns the SPA. */
function defaultStaticRoot(): string | undefined {
  try {
    // import.meta.url is the source-file URL under tsx and the bundled
    // CJS/ESM file URL in production. The CJS bundle path is determined
    // by tsup's shims:true which polyfills `import.meta.url` via
    // `__filename`.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(here, 'web'), // dist/server.cjs sibling
      path.resolve(here, '..', 'web'), // dist/bin/lool.cjs parent
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** CSP sources for the inline scripts (no src) of an HTML file. */
function inlineScriptHashes(file: string): string {
  const html = existsSync(file) ? readFileSync(file, 'utf8') : '';
  return [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(
      (m) =>
        ` 'sha256-${createHash('sha256')
          .update(m[1] ?? '')
          .digest('base64')}'`
    )
    .join('');
}

export async function buildServer(opts: BuildServerOpts = {}): Promise<FastifyInstance> {
  // Wire pino's redact paths into the logger options so PUT
  // /api/settings/integrations request bodies never leak the `value`
  // field to stdout. Path list lives in apps/edge/src/log/redact.ts
  // When the caller passes `logger: false`
  // (tests) we keep the silent path. When they pass an object (the
  // streaming test that captures pino chunks for assertion), we merge
  // redact on top of their config so the caller's stream still wins.
  // The req serializer masks secret query parameters (MeOS `?pwd=`) in
  // the URL every request is logged with.
  let loggerOpt: BuildServerOpts['logger'] | Record<string, unknown>;
  if (opts.logger === false) {
    loggerOpt = false;
  } else if (typeof opts.logger === 'object' && opts.logger !== null) {
    const callerOpts = opts.logger as Record<string, unknown>;
    loggerOpt = {
      ...callerOpts,
      redact: LOGGER_REDACT_OPTIONS,
      serializers: {
        ...(callerOpts['serializers'] as Record<string, unknown> | undefined),
        ...LOGGER_SERIALIZERS,
      },
    };
  } else {
    loggerOpt = { redact: LOGGER_REDACT_OPTIONS, serializers: LOGGER_SERIALIZERS };
  }
  const app = fastify({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logger: loggerOpt as any,
  });

  await app.register(sensible);

  // The operator machine: loopback, or (allowLan only) this host's own
  // interface addresses — the operator may open the UI via THIS laptop's
  // own LAN IP (the URL run-local.sh prints), in which case the socket
  // source is one of this host's addresses, not loopback. A real helper
  // machine always has a *different* source IP, so trusting our own
  // addresses doesn't widen LAN access. socket.remoteAddress only — never
  // X-Forwarded-For (header spoofing). Used by the write gate
  // below and the MeOS endpoints (integrations/meos/access.ts).
  // The addresses are read on every check: after a DHCP change the old
  // address may belong to another device.
  const isOperatorMachine = (remoteAddr: string | undefined): boolean => {
    if (remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1') {
      return true;
    }
    if (opts.allowLan !== true || remoteAddr === undefined) return false;
    const normalizedAddr = remoteAddr.startsWith('::ffff:')
      ? remoteAddr.slice('::ffff:'.length)
      : remoteAddr;
    return Object.values(networkInterfaces()).some((addrs) =>
      (addrs ?? []).some((a) => a.address === normalizedAddr)
    );
  };

  // Host and Origin (GAP R21, ADR-0007). A foreign Host (DNS rebinding)
  // gets nothing. A write must carry an allowed Origin: browsers send one on
  // every write, so a page on another site open in the operator's browser is
  // refused. A write without Origin is a native client: a tool on this
  // machine, or MeOS on /mop behind its password (integrations/meos/access.ts).
  const hostGuard = createHostGuard(opts.allowLan === true);
  app.decorate('loolHostGuard', hostGuard);
  app.addHook('onRequest', async (request, reply) => {
    if (hostGuard.allowedHost(request.headers.host) === null) {
      request.log.warn({ host: request.headers.host }, 'refused request for an unknown Host');
      // A refused WebSocket upgrade: no one else closes its socket.
      if (request.headers.upgrade !== undefined)
        reply.raw.once('finish', () => request.socket.destroy());
      return reply.code(403).send({
        error: 'forbidden_host',
        message:
          'Okänd adress. Öppna LooL via localhost på den här datorn, eller via datorns IP-adress eller namn.local från andra datorer (kräver --allow-lan).',
      });
    }
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) return;
    const origin = request.headers.origin;
    if (origin === undefined) {
      if (isOperatorMachine(request.socket.remoteAddress) || request.routeOptions.url === '/mop') {
        return;
      }
      return reply.code(403).send({ error: 'origin_required' });
    }
    if (!hostGuard.originAllowed(origin, request.headers.host)) {
      return reply.code(403).send({ error: 'forbidden_origin' });
    }
  });

  // Same-origin pages need no CORS; only the dev servers are cross-origin.
  await app.register(cors, { origin: DEV_ORIGINS });

  // Write bodies are JSON. /mop adds XML and the imports multipart, each in
  // its own plugin; a text/plain body (a CSRF form's) gets 415.
  app.removeContentTypeParser('text/plain');

  // Decorate the FastifyInstance BEFORE wsPlugin / dev routes register.
  // Both rely on app.loolDb / app.loolNodeId being present and the
  // dev routes additionally rely on app.printerSink + app.wsBroadcast.
  if (opts.dbHandle) {
    if (!opts.nodeId) {
      throw new Error('buildServer: nodeId is required when dbHandle is provided');
    }
    app.decorate('loolDb', opts.dbHandle);
    app.decorate('loolNodeId', opts.nodeId);
    app.decorate('printerSink', opts.printerSink ?? createStdoutPrinterSink());
    app.decorate('loolNextLocalSeq', opts.nextLocalSeqFn ?? defaultNextLocalSeq);
    // Who made a write, set by the write gate below: 'local' for the
    // operator machine, the event code's id for a helper, else null.
    app.decorateRequest('loolActor', null);
    // Surface the SI bridge connection state to routes (GET /api/bridge/status).
    // The bin's BridgeLifecycle mutates this; --no-bridge boots stay 'closed'.
    app.decorate('bridgeState', 'closed');
    app.decorate('loolIsOperatorMachine', isOperatorMachine);

    await app.register(wsPlugin);

    // Broadcast sink: wrap the decorated wsBroadcast so the
    // recording sink (when set) fires alongside the real fan-out. Tests
    // assert on the sink; production never sees the wrapper because
    // broadcastSink is undefined by default.
    if (opts.broadcastSink) {
      const realBroadcast = app.wsBroadcast.bind(app);
      const sink = opts.broadcastSink;
      const wrapped: typeof app.wsBroadcast = (channel, envelope) => {
        realBroadcast(channel, envelope);
        sink.record(channel, envelope);
      };
      // Re-decorate: Fastify forbids overwriting a decorator, so we mutate
      // the existing slot directly. `as unknown as ...` to satisfy TS.
      (app as unknown as { wsBroadcast: typeof wrapped }).wsBroadcast = wrapped;
    }

    // construct the projection store AFTER wsPlugin so the store
    // can route broadcasts through the (possibly sink-wrapped) wsBroadcast.
    // The store is the IO layer wrapping's pure reducer; it owns
    // the cache + debounced recompute and only re-reads SQLite on
    // markDirty. Dispose via Fastify's onClose so pending timers are
    // cleared when the app shuts down.
    const projectionStore = createProjectionStore({
      handle: opts.dbHandle,
      broadcast: (channel, envelope) => app.wsBroadcast(channel, envelope),
      ...(opts.projectionDebounceMs !== undefined ? { debounceMs: opts.projectionDebounceMs } : {}),
    });
    app.decorate('projectionStore', projectionStore);
    app.addHook('onClose', async () => {
      projectionStore.dispose();
    });

    await app.register(registerCompetitions);
    await app.register(registerClasses);
    await app.register(registerCourses);
    await app.register(registerCompetitors);
    await app.register(registerCardBindsRoutes);
    await app.register(registerMissingStarts);
    await app.register(registerPreRaceCheck);
    await app.register(registerRunnerStatus);
    await app.register(registerClubs);
    // Eventor lookup + status (walk-up autocomplete).
    // Mounted after registerClubs since the lookup parallels clubs autocomplete.
    await app.register(registerEventorRoutes);
    await app.register(registerEventorImportRoutes);
    await app.register(registerImportRoutes);
    await app.register(registerCompetitionsFromWizard);
    await app.register(registerSessionsRoutes);
    await app.register(registerResultsRoute);
    await app.register(registerReadoutRoute);
    await app.register(registerManualRoutes);
    await app.register(registerPrintRoute);
    await app.register(registerExportRoutes);
    await app.register(registerAdminRoutes);
    // Hyrbricka REST surface (GET list + PATCH
    // return). Mounted under /api/competitions/:id/hired-cards/* — same
    // namespace as the rest of the competition-scoped routes.
    await app.register(registerHiredCardsRoutes);
    // Class fees and card rental fee (SOFT TR 4.12.4, TR 4.12.6).
    await app.register(registerFees);
    // Settings REST surface (GET + PUT
    // /api/settings/integrations). Operator-facing API-key management
    // so Windows operators can paste keys via UI without touching
    // ~/.env.lool. Boot precedence (env > config > absent) is
    // enforced by apps/edge/src/config/secrets.ts.
    await app.register(registerSettingsRoutes);
    // MIP server (GET /mip). Mounted at the ROOT,
    // not /api/*, because MeOS uses a fixed poll URL and won't add a
    // prefix. MeOS password: see access.ts.
    await app.register(registerMipRoute);
    // MOP receiver (POST /mop). Same root-mount
    // posture as MIP — MeOS uses a fixed push URL. MeOS password: see access.ts.
    await app.register(registerMopRoute);
    await app.register(registerLottningRoutes);
    await app.register(registerStartTimesRoutes);
    await app.register(registerLiveresultatRoutes);
    await app.register(registerRadioRoutes);
    await app.register(registerRetentionHoldRoutes);
    await app.register(registerSpeakerRoutes);
    // ADR-0019: the "Gissa din tid" form.
    await app.register(registerGuessRoutes);
    await app.register(registerGuessResultsRoute);
    await app.register(registerFikaRoutes);
    await app.register(registerMaskotRoute, { dataDir: opts.dataDir });
    await app.register(registerPrognosRoutes);
    // ADR-0019: a race due to start on its own starts now, before the bin
    // opens the SI reader.
    scheduleAutoStart(app);
    // Eventor results + startlist push.
    // POST /api/competitions/:id/eventor/push-results|push-startlist.
    await app.register(registerEventorPushRoutes);
    // Kvar-i-skogen check-unit backup readout.
    // POST /api/competitions/:id/checkunit/snapshot.
    await app.register(registerCheckunitRoutes);
    // Control clocks before a race. /api/competitions/:id/station-clock[/check|/set].
    await app.register(registerStationClockRoutes);
    // Admin event-code routes (localhost-only).
    // POST/GET /api/competitions/:id/event-codes, POST revoke.
    await app.register(registerEventCodesRoutes);
    // POST /access (open to LAN — auth endpoint).
    // Rate-limited; sets signed HttpOnly cookie scoped to competitionId.
    await app.register(registerAccessRoute);

    // Cache the signing secret once at startup — avoids a DB hit on every
    // authenticated write request.
    const eventCodeSigningSecret = getOrCreateSigningSecret(app);

    // revised 2026-10-05: running MeOS without a password
    // is the operator's explicit choice — say so once at startup.
    const meosAccess = resolveMeosAccess(opts.dbHandle);
    if (meosAccess.password === undefined && meosAccess.allowWithoutPassword) {
      app.log.warn(
        'MeOS-koppling utan lösenord är tillåten: alla på nätverket kan läsa alla anmälda via /mip och lägga till löpare via /mop'
      );
    }

    // Blanket preHandler gate on every write
    // (POST/PATCH/PUT/DELETE) that changes a competition's data, for
    // non-localhost requests without a valid signed cookie.
    // Localhost bypass: uses socket.remoteAddress ONLY. X-Forwarded-For is
    // EXPLICITLY IGNORED to prevent header spoofing (mitigation).
    // When allowLan is set, requests from THIS host's own interface IPs also
    // bypass (operator opening the UI via the laptop's LAN IP) — see the gate.
    //
    // Cookie competitionId scope: the cookie payload's cid field must match
    // the competition the write targets. Mismatch → 403
    // cookie_competition_mismatch (mitigation — helper
    // authenticated for comp A cannot write to comp B).
    //
    // The target competition comes from the matched route (gatedCompetitionId):
    // the :id of /api/competitions/:id[/**], the competitor row's competition
    // for /api/competitors/:id[/**], and the validated body's competition_id
    // for POST /api/competitors. New routes under those prefixes are protected
    // without an inventory update. It runs as a preHandler (not onRequest) so
    // the body is parsed for the POST /api/competitors case.
    const gatedCompetitionId = (
      routeUrl: string | undefined,
      params: Record<string, string | undefined>,
      body: unknown
    ): string | undefined => {
      if (routeUrl === undefined) return undefined; // unmatched → 404, nothing to protect
      if (routeUrl === '/api/competitions/:id' || routeUrl.startsWith('/api/competitions/:id/')) {
        // /api/competitions/:id/event-codes routes are admin-only
        // (localhost-gated) routes with their own localhost check.
        if (routeUrl.startsWith('/api/competitions/:id/event-codes')) return undefined;
        return params['id'];
      }
      if (routeUrl === '/api/competitors/:id' || routeUrl.startsWith('/api/competitors/:id/')) {
        // Unknown competitor → the route itself answers 404 without writing.
        return app.loolDb.db
          .select({ competitionId: competitors.competitionId })
          .from(competitors)
          .where(eq(competitors.id, params['id'] ?? ''))
          .get()?.competitionId;
      }
      if (routeUrl === '/api/competitors') {
        const cid = (body as { competition_id?: unknown } | null | undefined)?.competition_id;
        // Missing/invalid competition_id → the route answers 400 without writing.
        return typeof cid === 'string' ? cid : undefined;
      }
      return undefined;
    };

    // Install- and session-level writes with no competition of their own:
    // API keys, fetching the Eventor register, which competition SI reads go
    // to, creating competitions. Only
    // the operator machine may make them; a helper's event code is scoped to
    // one competition and never reaches these. The LOOL_DEV tools under
    // /api/__dev/ and /api/__admin/ (simulated reads, backup, retention,
    // Eventor refresh) are operator-only too: run-local.sh enables them by
    // default on a LAN bind.
    const OPERATOR_ONLY_WRITES = new Set([
      '/api/settings/integrations',
      '/api/settings/meos',
      '/api/sessions/active-competition',
      '/api/sessions/reconnect-bridge',
      '/api/competitions',
      '/api/competitions/from-wizard',
      '/api/eventor/refresh',
    ]);

    /** The event-code cookie in a Cookie header, not yet verified. */
    const codeCookie = (header: string | undefined): string | undefined =>
      header
        ?.split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith(`${EVENT_CODE_COOKIE}=`))
        ?.slice(EVENT_CODE_COOKIE.length + 1);

    /** The code a verified cookie was issued for, if still active: revoking
     * (or deleting/expiring) a code cuts off its cookies immediately, not at
     * the cookie's own expiry. */
    const activeCode = (payload: { codeId: string; competitionId: string }) =>
      app.loolDb.db
        .select({ id: eventCodes.id, role: eventCodes.role })
        .from(eventCodes)
        .where(
          and(
            eq(eventCodes.id, payload.codeId),
            eq(eventCodes.competitionId, payload.competitionId),
            isNull(eventCodes.revokedAtMs),
            gt(eventCodes.expiresAtMs, Date.now())
          )
        )
        .get();

    // A staff read on the WebSocket (ws/index.ts): the same check as the gate.
    app.decorate('loolStaffMay', (remoteAddr, cookieHeader, competitionId) => {
      if (app.loolIsOperatorMachine(remoteAddr)) return true;
      const cookie = codeCookie(cookieHeader);
      const payload = cookie && verifyCookie(cookie, competitionId, eventCodeSigningSecret);
      return !!payload && activeCode(payload) !== undefined;
    });

    // Reads from the LAN (ADR-0007): every /api GET is a staff read and
    // needs a code (either role) or the operator machine, unless listed
    // here. A new route is therefore staff until someone decides it is
    // public. These are what the public screens (results, speaker) and every
    // screen's chrome load; their names go through publicIdentity(). /mip
    // (MeOS password) and /ws (ws/index.ts) check their own.
    const PUBLIC_READS = new Set([
      '/api/health',
      '/api/bridge/status',
      '/api/sessions/active-competition',
      '/api/competitions',
      '/api/competitions/:id',
      '/api/competitions/:id/results',
      '/api/competitions/:id/speaker',
      '/api/competitions/:id/reset-race/undo',
      // ADR-0019: who may guess, for the public pre-guess form.
      '/api/competitions/:id/guess-entrants',
      '/api/competitions/:id/guess-results',
      '/api/competitions/:id/fika-board',
      '/api/maskot',
    ]);

    app.addHook('preHandler', async (request, reply) => {
      const routeUrl = request.routeOptions.url ?? '';
      const method = request.method.toUpperCase();
      const read = method === 'GET' || method === 'HEAD';
      if (read && (!routeUrl.startsWith('/api/') || PUBLIC_READS.has(routeUrl))) return;
      if (!read && !['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) return;
      const operatorOnly =
        OPERATOR_ONLY_WRITES.has(routeUrl) ||
        // Only this method: a helper may still change the competition.
        (method === 'DELETE' && routeUrl === '/api/competitions/:id') ||
        routeUrl.startsWith('/api/__dev/') ||
        routeUrl.startsWith('/api/__admin/');
      // null: a read with no competition of its own; any active code will do.
      const routeCompetitionId: string | null | undefined =
        gatedCompetitionId(
          request.routeOptions.url,
          request.params as Record<string, string | undefined>,
          request.body
        ) ?? (read ? null : undefined);
      // Operator machine (loopback, or this host's own LAN IP with allowLan)
      // socket.remoteAddress only, never XFF. Helpers use the cookie below.
      const operator = app.loolIsOperatorMachine(request.socket.remoteAddress);
      if (operator) request.loolActor = 'local';
      if (routeCompetitionId === undefined && !operatorOnly) return;
      if (operator) return;

      if (operatorOnly) return reply.code(403).send({ error: 'operator_only' });
      if (routeCompetitionId === undefined) return; // operator-only handled above

      // Non-localhost: require a valid signed cookie.
      const cookieValue = codeCookie(request.headers.cookie);

      if (!cookieValue) {
        return reply.code(403).send({ error: 'event_code_required' });
      }

      const payload = verifyCookie(cookieValue, routeCompetitionId, eventCodeSigningSecret);

      if (!payload) {
        // Either signature invalid, expired, or competitionId mismatch.
        // Check if signature is valid for SOME competition to distinguish
        // mismatch from tampered/missing.
        // For simplicity: if cookie parses but cid doesn't match, return mismatch.
        // Otherwise, return event_code_required (don't leak why verification failed).
        //
        // To distinguish: try verifying without the cid check — not exposed by
        // verifyCookie API. Instead, check if cookie looks structurally valid
        // (two dot-separated base64url parts) and report mismatch, otherwise
        // report missing.
        const parts = cookieValue.split('.');
        if (parts.length === 2 && parts[0] && parts[1]) {
          // Structurally valid cookie but failed verification — likely cid mismatch
          // or signature tampered. Report competition_mismatch for UX clarity on
          // the most common case (helper navigating between competitions).
          return reply.code(403).send({ error: 'cookie_competition_mismatch' });
        }
        return reply.code(403).send({ error: 'event_code_required' });
      }

      // Verified. payload.competitionId already matches routeCompetitionId
      // (verifyCookie enforces this).
      const code = activeCode(payload);
      if (!code) return reply.code(403).send({ error: 'event_code_required' });
      // The role is read here on every request (ADR-0007).
      if (!roleMay(code.role, request.method, routeUrl, request.body))
        return reply.code(403).send({ error: 'secretariat_required' });
      request.loolActor = code.id;
    });

    await app.register(registerDevRoutes);
  }

  // per-reader lifecycle array. Decorated
  // unconditionally (even when no dbHandle is provided) so /api/health always
  // returns a valid readers array. The bin overwrites this after listen() with
  // real lifecycles; tests and --no-bridge boots stay at empty array.
  if (!app.hasDecorator('bridgeLifecycles')) {
    app.decorate('bridgeLifecycles', []);
  }

  await registerHealthRoute(app);

  // production static-serve. The factory accepts an explicit
  // staticRoot; otherwise defaultStaticRoot() probes `__dirname/web`
  // (`dist/web/` after the tarball build). When the directory exists the
  // SPA is served and 404s for non-API/non-WS paths fall back to 200.html
  // so SvelteKit's client-side router takes over.
  // When it doesn't exist (dev, unit tests), we keep the original JSON-404
  // behaviour so dev tools see a clean 404 instead of an HTML wall.
  const staticRoot = opts.staticRoot ?? defaultStaticRoot();
  const serveSpa = staticRoot !== undefined && existsSync(staticRoot);

  // Security headers on every response. The CSP allows the SPA's own
  // scripts plus the hash of each inline script in 200.html (SvelteKit's
  // bootstrap, which changes with every build), and the WebSocket on the
  // Host the page came from.
  const scriptHashes = serveSpa ? inlineScriptHashes(path.join(staticRoot, '200.html')) : '';
  app.addHook('onSend', async (request, reply, payload) => {
    const host = hostGuard.allowedHost(request.headers.host);
    void reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'same-origin')
      .header(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self'${scriptHashes}; ` +
          `style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; ` +
          `connect-src 'self'${host === null ? '' : ` ws://${host}`}; ` +
          `object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`
      );
    return payload;
  });

  if (serveSpa) {
    await app.register(fastifyStatic, {
      root: staticRoot,
      wildcard: false,
    });
    app.setNotFoundHandler((request, reply) => {
      const url = request.url;
      if (url.startsWith('/api/') || url === '/ws' || url.startsWith('/ws?')) {
        void reply.code(404).send({ error: 'Not found' });
        return;
      }
      // Drop the querystring before sendFile; @fastify/static treats the
      // filename as a path-relative request.
      void reply.sendFile('200.html');
    });
  } else {
    app.setNotFoundHandler((_request, reply) => {
      void reply.code(404).send({ error: 'Not found' });
    });
  }

  return app;
}

// Module augmentation for printerSink + loolNextLocalSeq. wsPlugin already
// augments loolDb / loolNodeId / wsBroadcast.
declare module 'fastify' {
  interface FastifyInstance {
    printerSink: PrinterSink;
    /** Local_seq generator injection point. Routes that
     * insert into events read this instead of importing nextLocalSeq
     * directly so tests can swap in a throwing fn for atomicity coverage. */
    loolNextLocalSeq: NextLocalSeqFn;
    /** Projection cache + debounced recompute + broadcast.
     * Bridge + dev simulate-read + walk-up POST all call markDirty after
     * mutations; hello handler reads `get/recomputeNow` for results_full. */
    projectionStore: ProjectionStore;
    /** Current SI bridge transport state. Mutated by the bin's
     * BridgeLifecycle as the SerialTransport opens/closes/errors. Read by
     * GET /api/bridge/status so a fresh page-load can prime its
     * StationCard before any connection_changed envelope arrives. */
    bridgeState: 'opening' | 'open' | 'closed' | 'error';
    /** True when a request's socket source is the operator machine: loopback,
     * or (allowLan) one of this host's own interface addresses. */
    loolIsOperatorMachine: (remoteAddr: string | undefined) => boolean;
    /** May this socket read the competition's staff data: the operator
     * machine, or a cookie with an active event code for it (ADR-0007). */
    loolStaffMay: (
      remoteAddr: string | undefined,
      cookieHeader: string | undefined,
      competitionId: string
    ) => boolean;
    /** Allowed Host and Origin headers (auth/host-origin.ts). */
    loolHostGuard: HostGuard;
  }
  interface FastifyRequest {
    /** Actor stored with the events this request writes (EventOrigin). */
    loolActor: string | null;
  }
}

// sessions.ts owns the declarations for activeCompetitionId, reconnectBridge,
// and bridgeLifecycles. No re-declaration here to avoid duplicate augmentation.
