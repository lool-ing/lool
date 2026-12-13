---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Repositories: the app as one monorepo, the SportIdent library apart

## Context and Problem Statement

The app consists of the edge server, the web UI and shared types. The
SportIdent library (ADR-0001) reads cards for the app, but is MIT and
useful to any orienteering project that reads SPORTident cards. Radio
and hardware projects may come later. How is the code split into
repositories?

## Considered Options

- One monorepo for the app, with the SportIdent library inside it
- One monorepo for the app; the SportIdent library in its own
  repository, published to npm
- One repository per package
- One repository for everything, including future hardware projects

## Decision Outcome

Chosen option: **one monorepo for the app, the SportIdent library in
its own repository**, because a library that lives in its own
repository and on npm is easy for others to find, use and contribute
to, while a change across edge, web and shared types still lands as one
pull request with one CI run.

- `lool-ing/lool` holds `apps/edge`, `apps/web` and
  `packages/shared-types` as a pnpm workspace.
- `lool-ing/sportident` holds `@lool-ing/sportident` (MIT), published
  to npm from a version tag. The app depends on it by version and
  bundles it into the `lool` tarball.
- Radio and hardware projects get their own repositories when they
  exist.

### Consequences

- Good, because the library has its own README, issues and releases,
  and the MIT boundary is a repository wall instead of a lint check.
- Good, because a change inside the app is still one change, one
  review, one gate.
- Bad, because a change that needs both needs a library release first:
  change and release `@lool-ing/sportident`, then bump it in the app.

### Confirmation

`pnpm-workspace.yaml` covers `apps/*` and `packages/*`, and no
`packages/sportident` exists; `apps/edge/package.json` and
`packages/shared-types/package.json` depend on `@lool-ing/sportident`
by version.
