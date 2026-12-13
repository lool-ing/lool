---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Tech stack and version policy

## Context and Problem Statement

The edge server (ADR-0002) must run a whole competition day offline
with a USB SportIdent reader and a receipt printer, on a laptop today
and on a small board a club buys once later. Browsers on slow networks
are the UI. Which technologies, and how do they stay current?

## Considered Options

- Node.js + Fastify + SQLite on the edge, SvelteKit in the browser
- Bun or Deno instead of Node.js
- An Electron or Tauri desktop app
- React instead of Svelte

## Decision Outcome

Chosen option: **Node.js, Fastify, SQLite and SvelteKit**, because the
hardware modules (`serialport`, `sharp`, SQLite) are built and tested
against Node with arm64 prebuilds, Node has a long LTS, and one language
on both sides shares types. Bun and Deno were checked and rejected for
now: serial and SQLite support unproven, no long support policy. Bun's
single binary is the gain to re-check when that changes.

| Layer        | Choice                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Runtime      | Node.js, newest LTS line; pnpm workspace                                                                                      |
| Edge server  | Fastify, zod at the boundaries                                                                                                |
| Database     | SQLite through `better-sqlite3` and Drizzle ORM                                                                               |
| Browser UI   | SvelteKit built as a static SPA and served by the edge; a web manifest but no service worker                                  |
| UI language  | i18next with bundled `sv.json` and `en.json`, initialised synchronously; Swedish is the default                               |
| Printing     | `node-thermal-printer` behind our own ESC/POS driver, a CUPS sink, `sharp` for receipt bitmaps                                |
| Distribution | `tsup` bundles the edge, the workspace packages and `@lool-ing/sportident` (npm) into one package with systemd and udev units |
| Tests        | `node:test` (edge, packages), Vitest (web), Playwright (end to end)                                                           |
| Not chosen   | GraphQL, microservices, message brokers, CRDTs for punches: more than one offline server needs                                |

- **Version policy.** Run the newest Node.js LTS line; move once it has
  entered LTS and the gate, the end-to-end tests and the replays
  (ADR-0010) pass on it. `engines` and `.nvmrc` enforce it; CI runs the
  `.nvmrc` version. Dependencies are updated by Dependabot.
- **Migrations are hand-written.** Drizzle migrations in
  `apps/edge/drizzle/` are written by hand with a strictly increasing
  `when` in `meta/_journal.json`. A released migration's SQL is never
  edited.
- **Club install** is an installer or package (a `.deb` for the board
  first), not a single executable, until Node's single executable
  applications are stable.

### Consequences

- Good, because the hardware modules run on the runtime they are tested
  on, and types are shared between edge and browser.
- Bad, because a club install unpacks native addons; a single binary
  would be simpler.
- Bad, because there is no offline PWA: a phone needs the edge server
  reachable.

### Confirmation

CI runs on the `.nvmrc` version; `engines.node` in `package.json`
refuses older runtimes. `apps/edge/src/db/migrate.test.ts` › `test 1:
calling runMigrations twice on the same sqlite is a no-op`.
