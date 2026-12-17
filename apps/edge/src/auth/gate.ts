// Authored for lool. Not ported from upstream.
//
// The lists the access gate in server.ts reads (ADR-0007), kept apart so
// tests/e2e/access-roles.spec.ts plays a LAN device by the same rules.

/** Reads from the LAN: every /api GET is a staff read and needs a code
 * (either role) or the operator machine, unless listed here. A new route is
 * therefore staff until someone decides it is public. These are what the
 * public screens (results, speaker) and every screen's chrome load; their
 * names go through publicIdentity(). /mip (MeOS password) and /ws
 * (ws/index.ts) check their own. */
export const PUBLIC_READS: ReadonlySet<string> = new Set([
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

/** Install- and session-level writes with no competition of their own: API
 * keys, fetching the Eventor register, which competition SI reads go to,
 * creating competitions. Only the operator machine may make them; a
 * helper's event code is scoped to one competition and never reaches
 * these. */
export const OPERATOR_ONLY_WRITES: ReadonlySet<string> = new Set([
  '/api/settings/integrations',
  '/api/settings/meos',
  '/api/sessions/active-competition',
  '/api/sessions/reconnect-bridge',
  '/api/competitions',
  '/api/competitions/from-wizard',
  '/api/eventor/refresh',
]);

/** Only the operator machine may make this request, whatever its code. The
 * LOOL_DEV tools under /api/__dev/ and /api/__admin/ (simulated reads,
 * backup, retention, Eventor refresh) are operator-only too: run-local.sh
 * enables them by default on a LAN bind. */
export function isOperatorOnly(method: string, routeUrl: string): boolean {
  return (
    OPERATOR_ONLY_WRITES.has(routeUrl) ||
    // Only this method: a helper may still change the competition.
    (method === 'DELETE' && routeUrl === '/api/competitions/:id') ||
    routeUrl.startsWith('/api/__dev/') ||
    routeUrl.startsWith('/api/__admin/')
  );
}
