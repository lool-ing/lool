// tests/e2e/access-roles.spec.ts
// Authored for lool. Not ported from upstream.
//
// Who may reach which screen (ADR-0007), as the person sees it: a role that
// may not use a screen is sent to the code form, never the error page, a
// raw error code or "Något gick fel". The e2e browser is on loopback, the
// operator machine, so the other roles are played by answering /api and the
// readout channel the way the edge's gate answers them, from the gate's own
// lists (apps/edge/src/auth); the gate itself is tested in apps/edge
// (routes/access.test.ts, auth/roles.test.ts). Every
// screen under apps/web/src/routes is a row, so a new screen fails here
// until it has one.

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from './helpers/test.ts';
import { BASE, seedCompetition } from './helpers/seed.ts';
// The gate's own lists and rules (ADR-0007), so the played gate follows it.
import {
  PUBLIC_READS,
  OPERATOR_ONLY_WRITES,
  isOperatorOnly,
} from '../../apps/edge/src/auth/gate.ts';
import { REGISTRATION_MAY, roleMay } from '../../apps/edge/src/auth/capabilities.ts';

const ROUTES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../apps/web/src/routes'
);

/** A route pattern (`/api/competitions/:id`) as a RegExp for a concrete path. */
const pattern = (route: string): RegExp => new RegExp(`^${route.replace(/:\w+/g, '[^/]+')}$`);

/** Every route pattern the gate names, static ones first, as Fastify matches. */
const ROUTES = [
  ...new Set([
    ...PUBLIC_READS,
    ...OPERATOR_ONLY_WRITES,
    ...[...REGISTRATION_MAY].map((r) => r.split(' ')[1]!),
  ]),
].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));

/** The pattern the gate sees for a path, or the path when it names none. */
const routeOf = (pathname: string): string =>
  ROUTES.find((r) => pattern(r).test(pathname)) ?? pathname;

type Role = 'no code' | 'code for another competition' | 'registration code' | 'secretariat code';

/** What the edge's gate answers a role, in its order; undefined: it may.
 * `target` is the competition the request is for, as gatedCompetitionId in
 * server.ts finds it; a code is for `codeFor`, and only a secretariat code
 * is not a registration code. */
function refusal(
  role: Role,
  codeFor: string,
  method: string,
  pathname: string,
  target: string | undefined,
  body: object | null
): string | undefined {
  const read = method === 'GET' || method === 'HEAD';
  const route = routeOf(pathname);
  if (read && PUBLIC_READS.has(route)) return undefined;
  if (isOperatorOnly(method, route)) return 'operator_only';
  // Helper codes are made on the operator machine only (event-codes.ts).
  if (/^\/api\/competitions\/[^/]+\/event-codes/.test(pathname))
    return role === 'no code' && read ? 'event_code_required' : 'localhost_required';
  // A write for no competition goes on to its route, which answers it.
  if (!read && target === undefined) return undefined;
  if (role === 'no code') return 'event_code_required';
  if (target !== undefined && target !== codeFor) return 'cookie_competition_mismatch';
  const codeRole = role === 'secretariat code' ? 'secretariat' : 'registration';
  return roleMay(codeRole, method, route, body) ? undefined : 'secretariat_required';
}

/** The competition a request is for: its path, a new entry's body, or the
 * competitor's row. A test touches only its own competition `id`, so any
 * other competitor fails the test instead of getting a played answer. */
async function targetOf(
  page: Page,
  id: string,
  pathname: string,
  body: { competition_id?: unknown } | null
): Promise<string | undefined> {
  const inPath = /^\/api\/competitions\/([^/]+)/.exec(pathname)?.[1];
  if (inPath !== undefined) return inPath;
  if (pathname === '/api/competitors')
    return typeof body?.competition_id === 'string' ? body.competition_id : undefined;
  const competitor = /^\/api\/competitors\/([^/]+)/.exec(pathname)?.[1];
  if (competitor === undefined) return undefined;
  const res = await page.request.get(`${BASE}/api/competitions/${id}/competitors`);
  if (!res.ok()) throw new Error(`competitors of ${id} → ${res.status()}`);
  const { competitors } = (await res.json()) as { competitors: Array<{ id: string }> };
  if (!competitors.some((c) => c.id === competitor))
    throw new Error(`${pathname}: not a competitor of the test's competition`);
  return id;
}

/** Answer /api and the readout channel as the edge answers `role`; what it
 * refused is in the returned list, as `METHOD path → error`. */
async function play(page: Page, role: Role, id: string): Promise<string[]> {
  const refused: string[] = [];
  // The code's competition: another one's code reads none of `id`.
  const codeFor = role === 'code for another competition' ? `not ${id}` : id;
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const req = route.request();
      const { pathname } = new URL(req.url());
      // Imports send multipart; only a JSON body has fields the gate reads.
      const json = req.headers()['content-type']?.includes('application/json');
      const body = json ? (req.postDataJSON() as object | null) : null;
      const target = await targetOf(page, id, pathname, body);
      const error = refusal(role, codeFor, req.method(), pathname, target, body);
      if (error) {
        refused.push(`${req.method()} ${pathname} → ${error}`);
        return route.fulfill({ status: 403, json: { error } });
      }
      // The home screen offers a delete to the operator machine alone.
      if (req.method() !== 'GET' || pathname !== '/api/competitions') return route.continue();
      if (new URL(req.frame().url()).pathname !== '/') return route.continue();
      const res = await route.fetch();
      if (!res.ok()) throw new Error(`GET /api/competitions → ${res.status()}`);
      const { competitions } = (await res.json()) as { competitions: object[] };
      return route.fulfill({
        json: { competitions: competitions.map((c) => ({ ...c, deletable: false })) },
      });
    }
  );
  // The readout channel needs a code for that competition (ws/index.ts).
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    const refuse = (c: string): boolean => {
      if (!c.startsWith('readout:') || (role !== 'no code' && c === `readout:${codeFor}`))
        return false;
      refused.push(`WS ${c} → event_code_required`);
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
  return refused;
}

/** 'login': sent to /access to enter a code. 'open': the screen works. */
type Outcome = 'login' | 'open';
// A registration code reads what a secretariat code reads: it opens every
// staff screen, and a screen that writes on opening shows here.
const STAFF = {
  'no code': 'login',
  'code for another competition': 'login',
  'registration code': 'open',
} as const;
const PUBLIC = { 'no code': 'open' } as const;

/** A screen: the test id it shows when it works, the route it goes on to
 * if not its own, what a role refused something there gets (a role left out
 * is refused nothing there), the refusals it may meet while it works, as the
 * screen does without them, and an alert it may show whoever opens it. */
interface Screen {
  shows: string;
  goesTo?: string;
  roles: Partial<Record<Role, Outcome>>;
  doesWithout?: RegExp;
  mayAlert?: RegExp;
}

const SCREENS: Record<string, Screen> = {
  '/': { shows: 'comp-grid', roles: PUBLIC },
  '/access': { shows: 'access-view', roles: PUBLIC },
  // A helper may open the settings; only the operator machine may change them.
  '/installningar': {
    shows: 'settings-view',
    roles: { 'no code': 'login', 'registration code': 'open' },
  },
  '/competition/[id]': {
    shows: 'readout-view',
    goesTo: '/competition/[id]/readout',
    roles: STAFF,
  },
  '/competition/[id]/eventor-publish': { shows: 'eventor-publish-view', roles: STAFF },
  '/competition/[id]/export': { shows: 'export-view', roles: STAFF },
  // The paces are staff; the board says where to enter a code.
  '/competition/[id]/fika': {
    shows: 'fika-desk',
    roles: PUBLIC,
    doesWithout: /^GET \S+\/prognos\/fika → event_code_required$/,
  },
  // Says so when the reader sends reads to another competition, which the
  // other specs choose.
  '/competition/[id]/gissa': {
    shows: 'guess-desk',
    roles: STAFF,
    mayAlert: /^Läsaren skickar inte hit\./,
  },
  '/competition/[id]/hyrbrickor': { shows: 'hyrbrickor-view', roles: STAFF },
  // The runners, with the import sheet open over them.
  '/competition/[id]/import': {
    shows: 'import-runners-view',
    goesTo: '/competition/[id]/runners',
    roles: STAFF,
  },
  '/competition/[id]/info': { shows: 'competition-info', roles: STAFF },
  '/competition/[id]/klockor': { shows: 'clocks-view', roles: STAFF },
  '/competition/[id]/kontroll': { shows: 'prerace-view', roles: STAFF },
  '/competition/[id]/kvar-i-skogen': { shows: 'kvariskov-view', roles: STAFF },
  '/competition/[id]/lottning': { shows: 'lottning-view', roles: STAFF },
  '/competition/[id]/prisutdelning': { shows: 'prize-giving', roles: STAFF },
  '/competition/[id]/prognos': { shows: 'prognos', roles: STAFF },
  '/competition/[id]/readout': { shows: 'readout-view', roles: STAFF },
  '/competition/[id]/registration': { shows: 'registration-view', roles: STAFF },
  // The missing starts are staff; the public screen shows the results alone.
  '/competition/[id]/results': {
    shows: 'results-view',
    roles: PUBLIC,
    doesWithout: /^GET \S+\/missing-starts → event_code_required$/,
  },
  '/competition/[id]/runners': { shows: 'runners-view', roles: STAFF },
  '/competition/[id]/speaker': { shows: 'speaker-view', roles: PUBLIC },
  '/competition/[id]/storskarm': { shows: 'guess-big-screen', roles: PUBLIC },
  '/competition/[id]/storskarm/oversikt': { shows: 'ov-screen', roles: PUBLIC },
};

/** A helper device's layout posts the active competition, which only the
 * operator machine may (#18). */
const HELPER_SYNC = /^POST \/api\/sessions\/active-competition → operator_only$/;

/** Cells that fail today, with the issue that fixes them. */
const KNOWN: Record<string, string> = {
  '/installningar registration code': '#22',
  '/competition/[id]/eventor-publish no code': '#20',
  '/competition/[id]/eventor-publish code for another competition': '#20',
  ...Object.fromEntries(
    [
      'export',
      'hyrbrickor',
      'import',
      'info',
      'klockor',
      'kontroll',
      'kvar-i-skogen',
      'lottning',
      'prisutdelning',
      'prognos',
      'runners',
    ].map((s) => [`/competition/[id]/${s} code for another competition`, '#19'])
  ),
};

/** Screens used on a phone, also run at phone width. */
const PHONE = [
  '/access',
  '/competition/[id]/registration',
  // Public: a runner or a guest looks them up on their own phone.
  '/competition/[id]/results',
  '/competition/[id]/fika',
];

test('the played gate binds a code to its competition and role', () => {
  const reg = (method: string, path: string, target: string | undefined, body: object | null) =>
    refusal('registration code', 'A', method, path, target, body);
  expect(reg('POST', '/api/competitors', 'B', {})).toBe('cookie_competition_mismatch');
  expect(reg('PATCH', '/api/competitors/x/profile', 'B', {})).toBe('cookie_competition_mismatch');
  expect(reg('POST', '/api/competitors', 'A', {})).toBeUndefined();
  expect(reg('POST', '/api/competitors', 'A', { lose_result: true })).toBe('secretariat_required');
  expect(reg('POST', '/api/competitions/A/import', 'A', null)).toBe('secretariat_required');
  expect(reg('GET', '/api/settings/integrations', undefined, null)).toBe('operator_only');
  expect(reg('POST', '/api/competitors', undefined, {})).toBeUndefined();
  expect(refusal('no code', 'A', 'GET', '/api/competitions/A/results', 'A', null)).toBeUndefined();
  expect(refusal('no code', 'A', 'GET', '/api/competitions/A/runners', 'A', null)).toBe(
    'event_code_required'
  );
});

test('every screen is in the table', () => {
  const onDisk = readdirSync(ROUTES_DIR, { recursive: true, encoding: 'utf8' })
    .filter((f) => path.basename(f) === '+page.svelte')
    .map((f) => `/${path.dirname(f)}`.replace(/\/\.$/, '/'))
    .sort();
  expect(onDisk).toEqual(Object.keys(SCREENS).sort());
});

test.describe('a role that may not use a screen', () => {
  // A helper device's layout posts the active competition, which only the
  // operator machine may, and the refusal goes unhandled (#18).
  test.use({ expectedErrors: /^pageerror: operator_only$/ });
  // Let a rewrite of the competition list finish, and fail if it threw.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

  let id = '';
  test.beforeAll(async ({ request }) => {
    const res = await request.post(`${BASE}/api/competitions`, {
      data: { name: `Behörighet ${Date.now()}`, date: '2026-10-09' },
    });
    expect(res.status()).toBe(201);
    ({ id } = (await res.json()) as { id: string });
  });

  for (const [screen, { shows, goesTo, roles, doesWithout, mayAlert }] of Object.entries(SCREENS)) {
    for (const [role, outcome] of Object.entries(roles) as Array<[Role, Outcome]>) {
      const known = KNOWN[`${screen} ${role}`];
      const title = `${screen} with ${role}: ${outcome}${known ? ` (fails, ${known})` : ''}`;
      const tag = PHONE.includes(screen) ? ['@phone'] : [];
      (known ? test.fixme : test)(title, { tag }, async ({ page }) => {
        const refused = await play(page, role, id);
        const url = screen.replace('[id]', id);
        await page.goto(url);
        if (outcome === 'login') {
          await expect(page).toHaveURL(`${BASE}/access`);
          await expect(page.getByRole('heading', { name: 'Logga in som hjälpare' })).toBeVisible();
          await expect(page.getByText('Koden får du av sekretariatet')).toBeVisible();
          // The code form offers the competition the screen was for.
          await expect(page.locator(`#access-comp option[value="${id}"]`)).toHaveCount(1);
        } else {
          await expect(page.getByTestId(shows)).toBeVisible();
          await page.waitForLoadState('networkidle');
          // Still there once its requests are answered, for this competition.
          await expect(page.getByTestId(shows)).toBeVisible();
          expect(new URL(page.url()).pathname).toBe((goesTo ?? screen).replace('[id]', id));
          const alerts = page.getByRole('alert');
          await expect(mayAlert ? alerts.filter({ hasNotText: mayAlert }) : alerts).toHaveCount(0);
          // Mocked refusals are not the fixture's to judge: each must be one
          // the screen does without.
          const unexpected = refused.filter((r) => !HELPER_SYNC.test(r) && !doesWithout?.test(r));
          expect(unexpected, 'refusals the screen should not meet').toEqual([]);
          // The home screen offers a delete to the operator machine alone.
          if (screen === '/')
            await expect(page.getByRole('button', { name: 'Ta bort' })).toHaveCount(0);
        }
        await expect(page.getByTestId('error-page')).toHaveCount(0);
        await expect(page.getByText(/Något gick fel|\w+_(required|mismatch|only)\b/)).toHaveCount(
          0
        );
      });
    }
  }

  for (const [role, says] of [
    ['registration code', 'Det här kräver en sekretariatskod.'],
    ['secretariat code', /löpare satta till Ej start/],
  ] as const) {
    test(`a ${role} sets the unread to Ej start: ${says}`, async ({ page, request }) => {
      const { competitionId: cid } = await seedCompetition(request, { controls: 3 });
      const refused = await play(page, role, cid);
      await page.goto(`/competition/${cid}/export`);
      await page.getByTestId('export-unread-dns').click();
      await expect(page.getByTestId('export-unread-message')).toHaveText(says);
      const writes = refused.filter((r) => !HELPER_SYNC.test(r));
      expect(writes).toEqual(
        role === 'registration code'
          ? [`POST /api/competitions/${cid}/unread-dns → secretariat_required`]
          : []
      );
    });
  }

  test('a registration code registers a walk-up on the desk @phone', async ({ page, request }) => {
    const { competitionId: cid } = await seedCompetition(request, { controls: 3 });
    const refused = await play(page, 'registration code', cid);
    await page.goto(`/competition/${cid}/registration`);
    await page.getByTestId('reg-manual-input').fill('7500322');
    await page.getByTestId('reg-manual-form').getByRole('button', { name: 'Lägg till' }).click();
    await page.getByRole('button', { name: /direktanmälan/ }).click();
    await page.getByTestId('walkup-name').fill('Provlöpare Fyra');
    await page.getByTestId('walkup-class').selectOption({ index: 1 });
    await page.getByTestId('walkup-consent').check();
    await page.getByTestId('walkup-save').click();
    await expect(page.getByTestId('reg-toast')).toContainText('Provlöpare Fyra anmäld i');
    const res = await request.get(`${BASE}/api/competitions/${cid}/competitors`);
    expect(JSON.stringify(await res.json())).toContain('Provlöpare Fyra');
    expect(refused.filter((r) => !HELPER_SYNC.test(r))).toEqual([]);
  });
});
