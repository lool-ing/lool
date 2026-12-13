---
status: accepted
date: 2026-12-13
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Versions and releases: one app version, released from a tag

## Context and Problem Statement

LooL is about to be run by people who do not build it from a checkout, so they need releases they can download and a version number that tells them what changed. Today the packages carry different numbers (0.0.0 and 0.1.0), there are no tags and no changelog. The SportIdent library already has a release process. How does the app get versions and releases?

## Considered Options

- The library's process, with one version for the whole app and a GitHub release instead of npm
- A version per package (edge, web, mirror) with its own changelog
- No versions: users run whatever is on `main`

## Decision Outcome

Chosen option: **the library's process, one version for the app**, because users install LooL as one thing, and one process for both repositories is easier to follow than two.

- **One version** in the root `package.json`; every package in the repository carries the same number. The app shows it, and each stored card read records it next to the library version.
- **[Semantic Versioning](https://semver.org/spec/v2.0.0.html)**, read for an app: **major** when an older release can no longer open the database or read the event log, **minor** for new features, **patch** for fixes. LooL stays on 0.x until a club outside the maintainer's own runs it.
- **The version is set at release, not per commit.** It follows from the Conventional Commits since the last tag. `CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and is written for organisers, not developers.
- **A release** is a PR `chore(release): x.y.z` that sets the version and the dated changelog section. After it is merged, the maintainer tags the merge commit `vx.y.z`.
- **The tag builds the release in CI.** It stops unless the tag, `package.json` and the changelog agree, then publishes a GitHub release with that changelog section and the files to run LooL.

### Consequences

- Good, because a user, a bug report and a stored read all name the same version.
- Good, because "major" warns exactly when going back to an older release would break, which is what an organiser needs to know before a competition.
- Good, because the app and the library are released the same way.
- Bad, because a release takes a PR and a tag by hand, and someone has to rewrite the changelog for users.
- Bad, because a released migration can no longer be changed (ADR-0004), so a wrong one needs a new migration.

### Confirmation

Review: every `package.json` in the repository has the same version, and the release workflow refuses a tag that does not match it and the changelog.

## More Information

- The library's process: `AGENTS.md` and `CHANGELOG.md` in [lool-ing/sportident](https://github.com/lool-ing/sportident).
- Related: ADR-0004 (version policy for Node and migrations), ADR-0017 (app and library in separate repositories).
- What the release files are and how they start on Windows, macOS and Linux is a separate issue.
