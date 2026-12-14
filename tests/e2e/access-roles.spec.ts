// tests/e2e/access-roles.spec.ts
// Authored for lool. Not ported from upstream.
//
// Who may reach which screen (ADR-0007), as the person sees it: a role that
// may not use a screen is sent to the code form, never the error page, a
// raw error code or "Något gick fel". The e2e browser is on loopback, the
// operator machine, so the other roles are played by answering /api and the
// readout channel the way the edge's gate answers them; the gate itself is
// tested in apps/edge (routes/access.test.ts, auth/roles.test.ts). Every
// screen under apps/web/src/routes is a row, so a new screen fails here
// until it has one.

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from './helpers/test.ts';
import { BASE } from './helpers/seed.ts';

const ROUTES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../apps/web/src/routes'
);

/** A copy of PUBLIC_READS in apps/edge/src/server.ts: what a device without
 * a code may still read. */
const PUBLIC_READS = [
  '/api/health',
  '/api/bridge/status',
  '/api/sessions/active-competition',
  '/api/competitions',
  '/api/competitions/:id',
  '/api/competitions/:id/results',
  '/api/competitions/:id/speaker',
  '/api/competitions/:id/reset-race/undo',
  '/api/competitions/:id/guess-entrants',
  '/api/competitions/:id/guess-results',
  '/api/competitions/:id/fika-board',
  '/api/maskot',
].map((r) => new RegExp(`^${r.replaceAll(':id', '[^/]+')}$`));

/** A copy of OPERATOR_ONLY_WRITES in apps/edge/src/server.ts. */
const OPERATOR_ONLY_WRITES = [
  '/api/settings/integrations',
  '/api/settings/meos',
  '/api/sessions/active-competition',
  '/api/sessions/reconnect-bridge',
  '/api/competitions',
  '/api/competitions/from-wizard',
  '/api/eventor/refresh',
];

type Role = 'no code' | 'code for another competition' | 'helper code';

/** What the edge answers a role that may not make a request; undefined: it may. */
function refusal(role: Role, method: string, pathname: string): string | undefined {
  const read = method === 'GET' || method === 'HEAD';
  if (read && PUBLIC_READS.some((r) => r.test(pathname))) return undefined;
  // The operator machine only, whatever the code (server.ts, settings.ts,
  // event-codes.ts).
  if (!read && OPERATOR_ONLY_WRITES.includes(pathname)) return 'operator_only';
  if (pathname === '/api/settings/meos') return 'operator_only';
  if (/^\/api\/competitions\/[^/]+\/event-codes/.test(pathname)) return 'localhost_required';
  if (role === 'no code') return 'event_code_required';
  if (
    role === 'code for another competition' &&
    /^\/api\/competit(ions\/[^/]+|ors)\//.test(pathname)
  )
    return 'cookie_competition_mismatch';
  return undefined;
}

async function play(page: Page, role: Role): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const req = route.request();
      const error = refusal(role, req.method(), new URL(req.url()).pathname);
      return error ? route.fulfill({ status: 403, json: { error } }) : route.continue();
    }
  );
  // The readout channel needs a code for this competition (ws/index.ts).
  if (role === 'helper code') return;
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    const refuse = (c: string): boolean => {
      if (!c.startsWith('readout:')) return false;
      ws.send(
        JSON.stringify({ type: 'error', channel: c, payload: { error: 'event_code_required' } })
      );
      return true;
    };
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as {
        type: string;
        channels?: string[];
        channel?: string;
      };
      if (msg.type === 'hello')
        server.send(
          JSON.stringify({ ...msg, channels: (msg.channels ?? []).filter((c) => !refuse(c)) })
        );
      else if (!(msg.type === 'subscribe' && msg.channel && refuse(msg.channel))) server.send(raw);
    });
  });
}

/** 'login': sent to /access to enter a code. 'open': the screen works. */
type Outcome = 'login' | 'open';
const STAFF = { 'no code': 'login', 'code for another competition': 'login' } as const;
const PUBLIC = { 'no code': 'open' } as const;

/** Each screen by route id, and what a role refused something there gets.
 * A role left out is refused nothing on that screen. */
const SCREENS: Record<string, Partial<Record<Role, Outcome>>> = {
  '/': PUBLIC,
  '/access': PUBLIC,
  // A helper may open the settings; only the operator machine may change them.
  '/installningar': { 'no code': 'login', 'helper code': 'open' },
  '/competition/[id]': STAFF,
  '/competition/[id]/eventor-publish': STAFF,
  '/competition/[id]/export': STAFF,
  '/competition/[id]/fika': PUBLIC,
  '/competition/[id]/gissa': STAFF,
  '/competition/[id]/hyrbrickor': STAFF,
  '/competition/[id]/import': STAFF,
  '/competition/[id]/info': STAFF,
  '/competition/[id]/kontroll': STAFF,
  '/competition/[id]/kvar-i-skogen': STAFF,
  '/competition/[id]/lottning': STAFF,
  '/competition/[id]/prisutdelning': STAFF,
  '/competition/[id]/prognos': STAFF,
  '/competition/[id]/readout': STAFF,
  '/competition/[id]/registration': STAFF,
  '/competition/[id]/results': PUBLIC,
  '/competition/[id]/runners': STAFF,
  '/competition/[id]/speaker': PUBLIC,
  '/competition/[id]/storskarm': PUBLIC,
  '/competition/[id]/storskarm/oversikt': PUBLIC,
};

/** Cells that fail today, with the issue that fixes them. */
const KNOWN: Record<string, string> = {
  '/competition/[id]/eventor-publish no code': '#20',
  '/competition/[id]/eventor-publish code for another competition': '#20',
  ...Object.fromEntries(
    [
      'export',
      'hyrbrickor',
      'import',
      'info',
      'kontroll',
      'kvar-i-skogen',
      'lottning',
      'prisutdelning',
      'prognos',
      'runners',
    ].map((s) => [`/competition/[id]/${s} code for another competition`, '#19'])
  ),
};

/** Screens a helper uses on a phone, also run at phone width. */
const PHONE = ['/access', '/competition/[id]/registration'];

test('every screen is in the table', () => {
  const onDisk = readdirSync(ROUTES_DIR, { recursive: true, encoding: 'utf8' })
    .filter((f) => path.basename(f) === '+page.svelte')
    .map((f) => `/${path.dirname(f)}`.replace(/\/\.$/, '/'))
    .sort();
  expect(onDisk).toEqual(Object.keys(SCREENS).sort());
});

test.describe('a role that may not use a screen', () => {
  // The refusals played here, the console lines the screens log for them,
  // and the layout's unhandled active-competition sync (#18).
  test.use({
    expectedErrors:
      / → 403$|^console\.error: .*ApiError: \w+_(required|mismatch|only)\b|^pageerror: operator_only$/,
  });

  let id = '';
  test.beforeAll(async ({ request }) => {
    const res = await request.post(`${BASE}/api/competitions`, {
      data: { name: `Behörighet ${Date.now()}`, date: '2026-10-09' },
    });
    expect(res.status()).toBe(201);
    ({ id } = (await res.json()) as { id: string });
  });

  for (const [screen, roles] of Object.entries(SCREENS)) {
    for (const [role, outcome] of Object.entries(roles) as Array<[Role, Outcome]>) {
      const known = KNOWN[`${screen} ${role}`];
      const title = `${screen} with ${role}: ${outcome}${known ? ` (fails, ${known})` : ''}`;
      const tag = PHONE.includes(screen) ? ['@phone'] : [];
      (known ? test.fixme : test)(title, { tag }, async ({ page }) => {
        await play(page, role);
        const url = screen.replace('[id]', id);
        await page.goto(url);
        if (outcome === 'login') {
          await expect(page).toHaveURL(`${BASE}/access`);
          await expect(page.getByRole('heading', { name: 'Logga in som hjälpare' })).toBeVisible();
          await expect(page.getByText('Koden får du av sekretariatet')).toBeVisible();
        } else {
          await page.waitForLoadState('networkidle');
          expect(new URL(page.url()).pathname).toBe(new URL(url, BASE).pathname);
        }
        await expect(page.getByTestId('error-page')).toHaveCount(0);
        await expect(page.getByText(/Något gick fel|\w+_(required|mismatch|only)\b/)).toHaveCount(
          0
        );
      });
    }
  }
});
