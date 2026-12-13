---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Record decisions as MADR in `docs/decisions/`

## Context and Problem Statement

Later readers, contributors and reviewers need to see why the code has
its current shape, and an agent changing the code needs the rules it
must not break. Where and in what format are decisions recorded?

## Considered Options

- [MADR](https://adr.github.io/madr/) 4.0, Markdown with YAML frontmatter,
  in `docs/decisions/`
- Michael Nygard's original ADR template
- Decisions only in issues and pull requests
- No convention

## Decision Outcome

Chosen option: **MADR 4.0 in `docs/decisions/`**, because it is plain
Markdown next to the code, shows up in pull request diffs, and its
frontmatter can be searched for status.

- Files are `NNNN-kebab-case-title.md`, numbered in sequence. A number is
  never reused.
- A new ADR starts from [adr-template.md](adr-template.md) and is added
  to the index in [README.md](README.md) in the same pull request.
- An ADR states the current decision. When facts change but the decision
  holds, add an `## Update YYYY-MM-DD` section under the title and bump
  `date`. When the decision changes, write a new ADR and set the old
  one's status to `superseded by ADR-NNNN`; the two link to each other.
  An ADR is never deleted.
- ADRs name technologies, not versions; versions live in `package.json`
  and `.nvmrc`.
- Each ADR states the decision in force, not the history of how it
  got there.

### Consequences

- Good, because the decision sits next to the code it governs.
- Bad, because `docs/` is also the website root, so ADRs are published
  as raw files and an ADR edit redeploys the site.

### Confirmation

Review: a pull request that changes a rule an ADR states also changes
the ADR.
