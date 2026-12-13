<img src="apps/web/static/brand/lool-wordmark-forest.svg" alt="LooL" height="64" />

**Orienteering competition software, open source.** One computer at the
finish reads the SI cards and works without internet. The secretariat,
the speaker and the start work in the browser, on any computer, tablet or
phone on the network.

[På svenska](README.md)

> **Status:** not yet used as the main system at a competition. Two real
> competition days replay through LooL with the same results as the
> official lists for all runners but one per day. LooL can run next to the
> club's current system during a transition.

**Try it:** [Get started](#get-started) with simulated cards, no reader
needed. **What works and what is missing:**
[project site](https://lool-ing.github.io/lool) and
[the issues on GitHub](https://github.com/lool-ing/lool/issues). **Only need SI readout?**
[@lool-ing/sportident](https://github.com/lool-ing/sportident)

## Why a new foundation?

- **Everything that happens is kept; nothing is overwritten.** Every punch,
  card read, correction and decision is an event in a log that never
  changes, and the result list is computed from the log. You can see who
  changed what, when and why. A correction is undone with a new event, not
  by deleting anything.
- **A mistake can be fixed afterwards.** If we find a bug in how results
  are computed, we fix the code and recompute the whole competition from
  the log. There is no broken results table to patch by hand in the middle
  of a race.
- **The rules are tested code.** The Swedish Orienteering Federation's
  (SOFT) rulebook is followed rule by rule in a
  [rule matrix](docs/compliance/soft-regelverk-2026.md), and every rule
  that is built has tests. Decided competitions are replayed and should
  match the official list.
- **One computer is enough, and every screen is a browser.** The server
  runs on one computer at the finish. Nothing has to be installed on the
  tablets, phones or other computers.
- **Open and built to last.** All the code is open (AGPL), anyone may use
  the SI library (MIT), and thousands of automated tests run on every
  change.
- **Switch at your own pace.** LooL can run next to the club's current
  system, so nobody has to bet everything at once.

## Get started

You need Node.js (version in `.nvmrc`) and pnpm.

```bash
pnpm install
pnpm dev          # edge + web in watch mode
```

No SI reader? Start the edge with `LOOL_DEV=1` (as `pnpm dev:tabs` does;
`LOOL_DEV=1 bash scripts/run-local.sh` for the built stack) and the
readout screen can simulate cards. With a BSM7/8-USB reader and a receipt
printer, see [apps/edge/README.md](apps/edge/README.md) for hardware setup
and running the built `lool` binary.

## What is in the repo

| Path                    | What                                             |
| ----------------------- | ------------------------------------------------ |
| `apps/edge`             | The server: Fastify, SQLite, the event log, SI   |
| `apps/web`              | The web app: SvelteKit, a static SPA on the edge |
| `packages/shared-types` | The API contract shared by edge and web (MIT)    |
| `docs/decisions`        | Architecture decision records (ADRs)             |
| `docs/compliance`       | The SOFT rule matrix                             |
| `docs/index.html`       | The project site                                 |

## Checks

```bash
pnpm lint         # eslint, MIT attribution, the rule matrix
pnpm typecheck
pnpm test
pnpm e2e          # Playwright
```

Prettier runs in the pre-commit hook.

## Contributing

Read [AGENTS.md](AGENTS.md) first: it is the guide for people and AI
coding agents alike (commits, checks, what not to commit). Ideas and bug
reports are welcome as
[GitHub issues](https://github.com/lool-ing/lool/issues).

## License

The application is [AGPL-3.0-or-later](LICENSE). `packages/shared-types`
is MIT. The SportIdent protocol and card decoding is a separate MIT
library, [lool-ing/sportident](https://github.com/lool-ing/sportident)
(`@lool-ing/sportident` on npm). Third-party notices are in
[apps/edge/NOTICE.md](apps/edge/NOTICE.md).

The pictures are CC BY 4.0, see [NOTICE.md](NOTICE.md). The LooL name
and logos are excluded.

SPORTident is a trademark of SPORTident GmbH. LooL is an independent
project and is not affiliated with or endorsed by SPORTident.

## About the name

⅃ooL is named after the forest's quietest runner: Lo, the lynx, Sweden's only wild cat. With lynx eyes it sees every punch, first to last, and nothing gets past it at the finish. Read it backwards and it is still ⅃ooL. The ⅃ and the L both have the dot at the foot, as in IOF control description 12.11: the control is at the foot. Two feet on the ground, two eyes in the forest. And yes, it's a LoL with eyes. Orienteering should be fun, also behind the finish desk. Engineered calm for the finish line: lool.ing.
