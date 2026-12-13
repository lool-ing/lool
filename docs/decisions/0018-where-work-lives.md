---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Where work lives: issues and a project for the backlog and roadmap, decisions and rules in the repository, private notes apart

## Context and Problem Statement

lool has backlog items, decisions, a roadmap, a rule matrix and lab
notes, and some of those notes hold competition data or contacts that
must not be public. Contributors need to find open work and the rules
without reading private material. Where does each kind of information
live?

## Considered Options

- Everything as files in the repository
- Backlog in GitHub Issues and a roadmap file in the repository;
  decisions and rule matrix in the repository; private notes in a
  private repository
- Backlog in GitHub Issues and the roadmap as a GitHub project over
  them; decisions and rule matrix in the repository; private notes in a
  private repository

## Decision Outcome

Chosen option: **issues and a project for the backlog and roadmap, the
repository for what the code must follow, a private repository for the
rest**, because issues are where contributors look for work, a roadmap
built from the issues cannot drift from them, and decisions and rules
belong next to the code they govern.

- **Backlog:** GitHub Issues in `lool-ing/lool` and
  `lool-ing/sportident`, with `area:*` labels for the part of the
  system.
- **Roadmap:** one project in the `lool-ing` organisation spans both
  repositories. Its Now, Next and Later columns are the roadmap; there
  is no roadmap file.
- **Decisions:** ADRs in `docs/decisions/` (ADR-0000).
- **The SOFT rule matrix** stays in the repository, because
  `pnpm lint` reads it as a gate (ADR-0008).
- **Private:** lab notes, competition data and contacts stay in a
  private repository. Nothing in the public repository depends on it
  except the replay fixture format (ADR-0010).

### Consequences

- Good, because open work is searchable and linkable from pull requests.
- Good, because one project shows the work in both repositories in one
  place, and the roadmap is the same issues sorted, not a copy.
- Good, because the public repository holds no personal data.
- Bad, because the backlog and the roadmap are outside git: they do not
  move with a branch and need the GitHub CLI or web to edit.

### Confirmation

Review: `AGENTS.md` points to issues for open work, and no private path
or competition data appears in the public repository.
