---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Fresh start with a clean history

## Context and Problem Statement

The history before the first public commit carries planning notes,
private references and decisions recorded as layers of updates. What
does the public history start from, and what happens to the earlier
history?

## Considered Options

- A new repository, `lool-ing/lool`, with one import commit; the earlier
  history kept in a private repository
- Rewrite the earlier history with `git filter-repo` in the same
  repository
- Publish the full history as it is

## Decision Outcome

Chosen option: **a new repository with one import commit**, because a
filter-repo rewrite changes every commit hash while pull request refs
on the host keep the old commits reachable, and publishing the history
as it is would publish everything the clean start is meant to leave out.

- Public history starts with one commit in `lool-ing/lool` holding the
  tree at that point.
- The history before the import is kept in the private repository
  `lool-ing/lool-history`, with its pull requests and review threads,
  for anyone who needs to trace a change.
- Commit hashes, pull request numbers and issue numbers from before the
  import are not cited in the public repository.

### Consequences

- Good, because the public history is clean and every reference in it
  resolves.
- Bad, because `git blame` and `git log` stop at the import commit; the
  reasons behind older code are in the ADRs, comments and the private
  history.

### Confirmation

Review of the import tree before the first push: no commit hashes, pull
request numbers, issue numbers or private paths from before the import
in the text.
