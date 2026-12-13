---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Brand ⅃ooL and the lool-ing organisation

## Context and Problem Statement

The project lives in an organisation of its own and needs one name
that works as a brand, a GitHub organisation, an npm scope, domains and
identifiers in code. `lool` is taken on GitHub and npm. Which names are
used where?

## Considered Options

- A name tied to a personal account
- ⅃ooL, with the organisation `lool-ing`
- Another organisation name around `lool`

## Decision Outcome

Chosen option: **⅃ooL and `lool-ing`**, because the name is short and
the organisation name is free on both GitHub and npm and matches the
domain.

| Where                                | Name                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| Logo and big website headings        | ⅃ooL: the drawn wordmark, or the heading's own L mirrored with CSS (text stays LooL) |
| Text, UI, tab titles, alt text, docs | LooL with a plain L; the character ⅃ (U+2143) is never typed                         |
| Identifiers, paths, binaries         | `lool` (`lool`, `lool-readout`, `lool-trainer`)                                      |
| GitHub                               | organisation `lool-ing`, app repository `lool-ing/lool`                              |
| npm                                  | scope `@lool-ing` (`@lool-ing/sportident`, `@lool-ing/shared-types`, …)              |
| Domains                              | `lool.ing` (international), `lool.nu` (Swedish)                                      |
| File header for new files            | `// Authored for lool. Not ported from upstream.`                                    |

- **Only `lool` names.** The app reads `LOOL_*` variables,
  `~/.env.lool`, the `lool` data directory and database, and the
  `lool_event_code` cookie. The database starts from one baseline
  migration.

### Consequences

- Good, because one slug serves the repository, packages, binaries and
  domains.
- Good, because screen readers, search and copying always get LooL.
- Bad, because the mirrored L shows only in the logo and big headings.

### Confirmation

A search of the repository finds no other project name.
Review: new files carry the `lool` header, which the attribution check
accepts.
