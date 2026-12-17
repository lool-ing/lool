# Verifying UI changes

How to check a change to a screen before it is called done, CI first:
every check a script can make goes into the Playwright suite in
`tests/e2e`, CI runs it on every pull request, and a person (or an agent
with the verify-ui skill) then looks at CI's screenshots and judges only
what a script cannot. The design rules are
[ADR-0011](docs/decisions/0011-simple-clear-screens.md); who may do what is
[ADR-0007](docs/decisions/0007-access-on-the-lan.md).

## Roles

- **Organiser**, on the operator machine: the edge computer itself
  (loopback, or with `--allow-lan` this host's own addresses), no code.
  Everything, including what only this machine may do: API keys, MeOS
  settings, helper codes, the active competition, reader reconnect,
  creating and deleting competitions.
- **Helper with a `secretariat` code**, a phone or laptop on the LAN that
  entered the code on `/access`. A code is for one competition: every staff
  screen of it and every write to it, but nothing only the operator machine
  may do.
- **Helper with a `registration` code**: every staff screen (all reads),
  but writes only walk-ups and entries, card binds, hired cards and
  receipts (`apps/edge/src/auth/capabilities.ts`).
- **Public**, any device on the LAN without a code: the competition list,
  `/access`, results, speaker, the big screens (storskärm, översikt) and
  the fika desk (serving needs a code). Every other screen sends it to
  `/access` to enter a code.
- **MeOS** on `/mip` and `/mop` with its password: no screens.

There are no test accounts: codes are made per competition in Inställningar,
and the e2e suite needs none. The e2e browser is always on loopback, so it
is always the organiser. `tests/e2e/access-roles.spec.ts` plays the other
roles (no code, another competition's code, a registration code, a
secretariat code) by answering `/api` and the readout channel from the
gate's own lists in `apps/edge/src/auth`. It holds the table of screens ×
roles: a role that may not use a screen gets the code form, and an open
screen must show itself and meet no refusal it does not do without. A
registration code opens every staff screen, saves a walk-up on the desk at
phone width, and is told a secretariat write needs that code. A new screen
fails that spec until it has a row. The gate itself is tested in
`apps/edge` (`routes/access.test.ts`, `auth/roles.test.ts`,
`server.security.test.ts`). A registration code is refused writes, not
screens; `userMessage()` turns that refusal into "Det här kräver en
sekretariatskod."

## Widths

| Area                                                                             | Width              | Where                                       |
| -------------------------------------------------------------------------------- | ------------------ | ------------------------------------------- |
| Organiser's screens on the edge computer                                         | 1280 × 720         | Playwright project `desktop`: every test    |
| Used on a phone: helper login (`/access`), the registration desk and its walk-up | 375 × 667          | Project `phone`: only tests tagged `@phone` |
| Big screens: storskärm, översikt, prize-giving, speaker on a projector           | 1920 × 1080        | The spec sets it (`page.setViewportSize`)   |
| Laptop, and 200 % zoom on a laptop (drawer below 1025 px)                        | 1366 × 768, 683 px | The layout and floor specs set it           |

Tag a test `@phone` (end its title with ` @phone`) when it covers a flow
used on a phone and the change touches its layout. A test that sets
its own viewport is not tagged: it would override the phone width. Keep the
phone project small; it runs on every pull request.

## Test data

Synthetic only (no real competition data, names or card numbers; see
AGENTS.md). Helpers in `tests/e2e/helpers`:

- `seed.ts`: `seedCompetition` (a competition with a generated course and
  the IOF sample entry list, optionally started), `simulateRead` (a card
  read through the dev route, no reader), `useDrawnStarts`.
- `speaker-seed.ts`: six classes with radio punches for the speaker.
- One `prepare…` helper per screen state (`readout.ts`, `lottning.ts`,
  `export.ts`, …): each puts a screen into a state and asserts what it
  shows. The floor and a11y specs reuse them.
- `access.ts`: the competition list for `/access`, always mocked (the e2e
  database holds thousands of competitions).

Reader flows without a station:

- **Dev reads.** The e2e edge runs with `LOOL_DEV=1`, so
  `/api/__dev/simulate-read` feeds a read through the real path.
- **Demo.** `pnpm --filter @lool-ing/web build:demo` builds the speaker
  demo and the app demo (`docs/app`: the whole app on a recording of the
  real server, made from an invented day). `app-demo.spec.ts` plays it; it
  skips locally until the demo is built.
- **Replay.** `apps/edge/scripts/replay.ts` replays a real competition day
  ([ADR-0010](docs/decisions/0010-replay-real-competition-days.md)). The
  data is private: the maintainer runs it for changes to timing, statuses
  or results.

## Running locally

```bash
flock /tmp/lool-e2e.lock pnpm exec playwright test tests/e2e/<spec>.spec.ts
flock /tmp/lool-e2e.lock pnpm exec playwright test --project=phone
```

- **Always behind the lock.** Other agents run e2e on the same machine
  and the same ports.
- **Ports 3001 (edge) and 5174 (web)**, set in `playwright.config.ts`.
  Never the production ports or a lool that is running for real.
- **Never real hardware.** The config starts the edge with
  `--serial=/dev/lool-e2e-no-reader`, a path that never exists, and the
  printer on stdout; never point a test at a real station or printer. The
  database is `tests/e2e/.tmp.db`, never a competition's.
- **Only the specs you changed.** The full suite runs in CI; locally it
  ties up the machine (a full run is `--workers=2`, at most).
- The shared fixture (`tests/e2e/helpers/test.ts`) fails a test on a
  `console.error`, an uncaught page error, or a request to the app's own
  origin that fails or that the app answers with 4xx/5xx. Import `test`
  and `expect` from it, not from `@playwright/test`. A failure the test
  mocks itself (`route.fulfill`) does not count, nor does the console line
  a screen logs for an API error it handles; the request itself is judged.
  A spec that provokes a real refusal on purpose names it in one RegExp:
  `test.use({ expectedErrors: /^POST \S+\/api\/competitors → 409$/ })`.
  Noise every test may make is the commented list at the top of the
  fixture.

## Per pull request and per release

Every UI pull request:

1. Specs for the flows it changes, in the same PR: the happy path per
   role (act, reload, assert what was saved), the role that must not (a
   row in `access-roles.spec.ts` for a new screen), `@phone` when a phone
   flow's layout changes, odd data (empty, missing, long, unicode, half
   done), a stale tab when it writes.
2. CI green (ci, Playwright, Trivy).
3. Look at CI's screenshots of the changed pages at each width.
4. impeccable's detector on the changed pages.
5. The verify-ui checklist as a comment on the PR.

Before a release, and for a new screen or a reworked flow, also:

- The full suite green on `main`, both projects.
- `impeccable critique` on those pages (design review and detector as two
  separate reviewers), read against ADR-0011.
- Click through each new flow once against the local e2e stack: what a
  script cannot judge (does it read well, is the next step obvious, does
  it work by keyboard). Anything that could be a spec becomes one.
- The replay of two competition days when timing, statuses or results
  changed (ADR-0010).

## CI screenshots

With `CI=1` Playwright takes a screenshot at the end of every test
(`screenshot: 'on'`); locally it takes none. The Playwright
job uploads `test-results/` as the artifact `playwright-screens`, kept 14
days, also when the run passes:

```bash
gh run download <run-id> -n playwright-screens
```

Each test has a folder `<spec>-<title>-<project>` (`…-desktop`,
`…-phone`) with `test-finished-1.png`, the page as the test left it, and on
failure the error context and, on a retry, the trace.

## Pages for impeccable

- **Detector, every UI PR:** each page the PR changes, at the widths of its
  area above, against the local e2e stack (port 5174) in the state a
  `prepare…` helper leaves it.
- **Critique, new screens and before a release:** the helper path on a
  phone (`/access`, `/registration` with the walk-up open), the
  organiser's day at 1280 (`readout`, `runners`, `lottning`, `kontroll`,
  `results`, `export`), and the big screens at 1920 (`storskarm`,
  `storskarm/oversikt`, `prisutdelning`, `speaker`).

## Not covered by a script

- A real second device on the LAN: e2e plays the helper and public roles
  through mocked answers; the gate itself is unit-tested in `apps/edge`.
- Known gaps the access spec marks `fixme`: a helper with another
  competition's code gets load errors instead of the code form (#19),
  Eventor publish opens without a code (#20), and Inställningar shows a
  helper the raw `operator_only` (#22).
- A real SportIdent station and printer: e2e has no reader by design.
- Whether a screen reads well under race-day stress: that is the critique
  and the click-through above.
