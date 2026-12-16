# Architecture Decision Records

Architecture Decision Records (ADRs) for ⅃ooL, in
[MADR 4.0.0](https://adr.github.io/madr/) format. An ADR records _why_ a
choice was made, not how it was implemented. Open work lives in GitHub
Issues and the roadmap; decisions live here (ADR-0018).

## How we write ADRs

- Copy [adr-template.md](adr-template.md) to `NNNN-kebab-case-title.md` with
  the next free number. Numbers are never reused. See
  [ADR-0000](0000-record-decisions-as-madr.md).
- Keep each ADR readable in two minutes: context in 2–5 sentences, the options
  considered (with the reason each rejected one was rejected), the outcome,
  good and bad consequences, and how the decision is confirmed (a test, a lint
  gate or a review).
- Status values: `proposed`, `accepted`, `deprecated`,
  `superseded by ADR-NNNN`.
- Facts changed but the decision still holds: add an `## Update YYYY-MM-DD`
  section under the title and bump `date`. The decision itself changed: write a
  new ADR, and mark the old one `superseded by ADR-NNNN`. Never delete an ADR.
- Links to code are relative from this directory (for example
  `../../apps/edge/src/server.ts`). Do not pin versions; point to
  `package.json`.
- Add a row to the index below in the same pull request.

## Index

| ADR                                                      | Title                                                                                                | Status   | Date       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------- | ---------- |
| [0000](0000-record-decisions-as-madr.md)                 | Record decisions as MADR in `docs/decisions/`                                                        | accepted | 2026-10-17 |
| [0001](0001-licences-and-code-from-others.md)            | Licences and code from others: AGPL app, MIT packages, attributed ports                              | accepted | 2026-10-17 |
| [0002](0002-local-first-edge-server.md)                  | Local-first: the edge server owns the reader and the log; browsers are the UI                        | accepted | 2026-10-17 |
| [0003](0003-event-log-is-the-source-of-truth.md)         | The event log is the source of truth                                                                 | accepted | 2026-10-17 |
| [0004](0004-tech-stack-and-version-policy.md)            | Tech stack and version policy                                                                        | accepted | 2026-10-17 |
| [0005](0005-open-formats-and-protocols.md)               | Exchange data through open formats and the protocols clubs use                                       | accepted | 2026-10-17 |
| [0006](0006-personal-data.md)                            | Personal data: scrub after the race, keep the Eventor list local, no card holder in events           | accepted | 2026-10-17 |
| [0007](0007-access-on-the-lan.md)                        | Access on the LAN: the operator machine, event codes and the MeOS password                           | accepted | 2026-10-17 |
| [0008](0008-the-rulebook-decides.md)                     | The rulebook decides, tracked in a rule matrix that is a lint gate                                   | accepted | 2026-10-17 |
| [0009](0009-fixed-offset-competition-clock.md)           | One fixed-offset competition clock per competition                                                   | accepted | 2026-10-17 |
| [0010](0010-replay-real-competition-days.md)             | Real competition days replayed as the acceptance test; their data stays private                      | accepted | 2026-10-17 |
| [0011](0011-simple-clear-screens.md)                     | Simple, clear screens: you always see what will happen and what did                                  | accepted | 2026-10-17 |
| [0012](0012-one-start-choice-per-class.md)               | One start choice per class, with three answers                                                       | accepted | 2026-10-17 |
| [0013](0013-which-start-and-finish-time-counts.md)       | Which start and finish time counts: the first valid punch, every candidate kept, decisions as events | proposed | 2026-10-17 |
| [0014](0014-assistant-access-over-mcp.md)                | Assistant access over MCP: read-only first, writes only as the events the screens make               | proposed | 2026-10-17 |
| [0015](0015-brand-lool-and-the-lool-ing-organisation.md) | Brand ⅃ooL and the lool-ing organisation                                                             | accepted | 2026-10-17 |
| [0016](0016-fresh-start-with-clean-history.md)           | Fresh start with a clean history                                                                     | accepted | 2026-10-17 |
| [0017](0017-one-app-monorepo.md)                         | Repositories: the app as one monorepo, the SportIdent library apart                                  | accepted | 2026-10-17 |
| [0018](0018-where-work-lives.md)                         | Where work lives: issues for the backlog, decisions and rules in the repository, private notes apart | accepted | 2026-10-17 |
| [0019](0019-guess-your-time.md)                          | "Gissa din tid": a competition form ranked by how close runners come to their own guess              | accepted | 2026-12-10 |
| [0020](0020-versions-and-releases.md)                    | Versions and releases: one app version, released from a tag                                          | accepted | 2026-12-13 |
