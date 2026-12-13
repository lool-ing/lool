---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Licences and code from others: AGPL app, MIT packages, attributed ports

## Context and Problem Statement

⅃ooL does work that other open projects already do: MeOS for
competition rules and calculations, `sportident.js` and others for the
SPORTident protocol. Reusing what they got right saves effort, but
their licences differ (GPL-3.0-or-later, MIT, Apache 2.0), and the
SportIdent code should be usable by projects that are not AGPL. Under
which licences does ⅃ooL ship, and what may be taken from others?

## Considered Options

- Fork MeOS and build on top of it
- Reimplement; mimic behaviour freely; port selected code with
  attribution into the AGPL parts only; keep the SportIdent code in an
  MIT package
- Reimplement without taking any code
- One licence for everything

## Decision Outcome

Chosen option: **reimplement, mimic freely, port with attribution**.
A fork does not fit for technical reasons: MeOS is a C++/Win32 desktop
program with mutable tables owned by one master, while ⅃ooL is
TypeScript on Node and the web with an event log (ADR-0002, ADR-0003).

- **Licences.** The app (`apps/edge`, `apps/web`, root `LICENSE`) is
  AGPL-3.0-or-later. `@lool-ing/shared-types` and the SportIdent
  library `@lool-ing/sportident` are MIT.
- **Behaviour and names may be mimicked.** Rules, calculations and the
  names of concepts (draw methods, list names, statuses) may work as in
  MeOS, so a secretariat recognises them. Cite the source as `file:line`
  in comments and tests. Screens and click flows are our own (ADR-0011).
- **MeOS code may be ported** (translated to TypeScript) where it gets a
  tricky algorithm right. A ported file lives only in `apps/`, never in
  `packages/`; starts with a header naming the source and keeping its
  notice (`Ported from MeOS code/<file> (melinsoftware/meos,
GPL-3.0-or-later). Copyright (C) Melin Software HB and contributors.
Modified for ⅃ooL <date>.`); and is listed in `apps/edge/NOTICE.md`.
  Ported code still follows the rulebook where it differs (ADR-0008) and
  gets its own tests.
- **SportIdent code** lives in its own repository,
  [lool-ing/sportident](https://github.com/lool-ing/sportident) (MIT,
  ADR-0017). Most of it is ported from `allestuetsmerweh/sportident.js`
  (MIT) with a header per file. Other implementations
  (`sportident-python`, `GecoSI`) are read for cross-checking only,
  never copied (its `NOTICE.md`). SPORTident's own documentation
  (provided on request) is used for facts and never copied into the
  repository.
- **Files written from scratch** start with
  `// Authored for lool. Not ported from upstream.`

### Consequences

- Good, because proven algorithms are reused instead of re-derived, and
  familiar names lower the threshold for organisers.
- Good, because the SportIdent package can be used by projects under any
  licence.
- Bad, because ported files carry Melin Software's copyright: the app
  can only be relicensed after they are rewritten or with the copyright
  holders' permission.

### Confirmation

`pnpm lint` runs `scripts/check-meos-attribution.sh` (a MeOS header
under `packages/` fails; a ported file missing from `apps/edge/NOTICE.md`
fails) and `scripts/check-authored-header.sh` (any other "Authored
for" header fails). In lool-ing/sportident, `pnpm lint` runs
`scripts/check-mit-attribution.sh` (a ported SportIdent file without
its MIT header fails). The first is tested in
`apps/edge/scripts/checkMeosAttribution.test.ts` › `a ported header
under packages/ fails`.

## More Information

- MeOS source: <https://github.com/melinsoftware/meos>. Current ports:
  `apps/edge/src/draw/pursuit.ts`, `remaining.ts`, `seeded.ts`.
- [NOTICE.md (edge)](../../apps/edge/NOTICE.md),
  [NOTICE.md (sportident)](https://github.com/lool-ing/sportident/blob/main/NOTICE.md).
