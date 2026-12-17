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
import { BASE, seedCompetition } from './helpers/seed.ts';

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

/** What only the operator machine may do, whatever the method or code: a
 * copy of OPERATOR_ONLY_WRITES and the rules beside it in server.ts. */
const OPERATOR_ONLY = [
  '/api/settings/integrations',
  '/api/settings/meos',
  '/api/sessions/active-competition',
  '/api/sessions/reconnect-bridge',
  '/api/competitions',
  '/api/competitions/from-wizard',
  '/api/eventor/refresh',
].map((r) => new RegExp(`^[A-Z]+ ${r}$`));
OPERATOR_ONLY.push(/^DELETE \/api\/competitions\/[^/]+$/, /^[A-Z]+ \/api\/__(dev|admin)\//);

/** What a registration code may write, and the fields of those bodies that
 * still need the secretariat: a copy of apps/edge/src/auth/capabilities.ts. */
const REGISTRATION_MAY: Array<[RegExp, string[]]> = [
  ['POST /api/competitors', ['lose_result']],
  ['PATCH /api/competitors/:id', []],
  ['PATCH /api/competitors/:id/profile', ['protected', 'class_id', 'lose_result']],
  ['POST /api/competitions/:id/card-binds/undo', ['lose_result']],
  ['PATCH /api/competitions/:id/hired-cards/:id', []],
  ['PATCH /api/competitions/:id/hired-cards/:id/return', []],
  ['POST /api/competitions/:id/print-receipt', []],
].map(([r, f]) => [new RegExp(`^${(r as string).replaceAll(':id', '[^/]+')}$`), f as string[]]);

type Role = 'no code' | 'code for another competition' | 'registration code';

/** What the edge's gate answers a role, in its order; undefined: it may.
 * `target` is the competition the request is for, as gatedCompetitionId in
 * server.ts finds it; a code is a registration code for `codeFor`. */
function refusal(
  role: Role,
  codeFor: string,
  method: string,
  pathname: string,
  target: string | undefined,
  body: object | null
): string | undefined {
  const read = method === 'GET' || method === 'HEAD';
  if (read && PUBLIC_READS.some((r) => r.test(pathname))) return undefined;
  if (OPERATOR_ONLY.some((r) => r.test(`${method} ${pathname}`))) return 'operator_only';
  // Helper codes are made on the operator machine only (event-codes.ts).
  if (/^\/api\/competitions\/[^/]+\/event-codes/.test(pathname))
    return role === 'no code' && read ? 'event_code_required' : 'localhost_required';
  // A write for no competition goes on to its route, which answers it.
  if (!read && target === undefined) return undefined;
  if (role === 'no code') return 'event_code_required';
  if (target !== undefined && target !== codeFor) return 'cookie_competition_mismatch';
  if (read) return undefined;
  const may = REGISTRATION_MAY.find(([r]) => r.test(`${method} ${pathname}`));
  const fields = Object.keys(body ?? {});
  return may && !may[1].some((f) => fields.includes(f)) ? undefined : 'secretariat_required';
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

/** Answer /api and the readout channel as the edge answers `role`. */
async function play(page: Page, role: Role, id: string): Promise<void> {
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
      if (error) return route.fulfill({ status: 403, json: { error } });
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
  '/installningar': { 'no code': 'login', 'registration code': 'open' },
  '/competition/[id]': STAFF,
  '/competition/[id]/eventor-publish': STAFF,
  '/competition/[id]/export': STAFF,
  '/competition/[id]/fika': PUBLIC,
  '/competition/[id]/gissa': STAFF,
  '/competition/[id]/hyrbrickor': STAFF,
  '/competition/[id]/import': STAFF,
  '/competition/[id]/info': STAFF,
  '/competition/[id]/klockor': STAFF,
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

/** Screens a helper uses on a phone, also run at phone width. */
const PHONE = ['/access', '/competition/[id]/registration'];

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

  for (const [screen, roles] of Object.entries(SCREENS)) {
    for (const [role, outcome] of Object.entries(roles) as Array<[Role, Outcome]>) {
      const known = KNOWN[`${screen} ${role}`];
      const title = `${screen} with ${role}: ${outcome}${known ? ` (fails, ${known})` : ''}`;
      const tag = PHONE.includes(screen) ? ['@phone'] : [];
      (known ? test.fixme : test)(title, { tag }, async ({ page }) => {
        await play(page, role, id);
        const url = screen.replace('[id]', id);
        await page.goto(url);
        if (outcome === 'login') {
          await expect(page).toHaveURL(`${BASE}/access`);
          await expect(page.getByRole('heading', { name: 'Logga in som hjälpare' })).toBeVisible();
          await expect(page.getByText('Koden får du av sekretariatet')).toBeVisible();
          // The code form offers the competition the screen was for.
          await expect(page.locator(`#access-comp option[value="${id}"]`)).toHaveCount(1);
        } else {
          await page.waitForLoadState('networkidle');
          expect(new URL(page.url()).pathname).toBe(new URL(url, BASE).pathname);
          await expect(page.getByRole('alert')).toHaveCount(0);
        }
        await expect(page.getByTestId('error-page')).toHaveCount(0);
        await expect(page.getByText(/Något gick fel|\w+_(required|mismatch|only)\b/)).toHaveCount(
          0
        );
      });
    }
  }

  test('a registration code registers a walk-up on the desk @phone', async ({ page, request }) => {
    const { competitionId: cid } = await seedCompetition(request, { controls: 3 });
    await play(page, 'registration code', cid);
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
  });
});
