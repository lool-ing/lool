---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Real competition days replayed as the acceptance test; their data stays private

## Context and Problem Statement

Unit tests with hand-written fixtures passed while real data broke
things: punches after noon came out 12 h off, classes shared courses,
start times changed during the day, some runners had no start. The only
trustworthy oracle is the official result of a real competition. That
data is personal (names, cards, birth dates), and this repository is
public. How do we test against reality without publishing anyone's
data?

## Considered Options

- Synthetic fixtures only
- Real fixtures committed to the public repository
- Anonymised fixtures kept in a private repository, replayed by a script
  in this one

## Decision Outcome

Chosen option: **anonymised fixtures in a private repository, replayed
by a public script**, because it tests real days and publishes nothing.

- **The fixtures** come from a recording of a competition day plus the
  official IOF 3.0 ResultList (the oracle): `CourseData.xml`,
  `EntryList.xml`, `StartList.xml`, `readouts.ndjson` (each `card_read`
  with the time it arrived), `manual.ndjson`, `expected.json` and
  `manifest.json`.
- **Anonymisation:** names are invented; card numbers are remapped per
  card type into a series that skips every real number, with a key that
  is never stored; birth dates, Eventor ids and contact details are
  dropped. The generator refuses to write if a real name or card number
  would leak.
- **The replay**, `apps/edge/scripts/replay.ts`, builds a real server,
  imports through the HTTP routes, inserts every read with its original
  time, runs the loader and reducer, and diffs each runner against
  `expected.json`. Differences the rulebook intends (ADR-0008) are
  listed apart from mismatches. `--meos-start` replays with the start
  punch in every class.
- **Tools that touch real data** (recording, fixture generation) live in
  the private repository. This repository depends on nothing there; the
  fixture format is the only contract between them.
- **When:** before every release and after any change to timing,
  statuses, results or import, on two recorded competition days. The
  maintainer runs it and records the equal count in the pull request.

### Consequences

- Good, because real-world failures become reproducible tests.
- Good, because no personal data enters the public repository.
- Bad, because outside contributors cannot run the real replay; only the
  synthetic fixture is public.
- Bad, because the fixture format is a contract across two repositories
  without shared CI.

### Confirmation

- `apps/edge/scripts/replay.test.ts` runs in `pnpm test` on a synthetic
  fixture: `imports, replays the reads; the start-punch runner is a SOFT
difference, not a mismatch` and `--meos-start (start punch everywhere)
matches the official result 4/4`.
- The real replay is manual and not a CI gate:
  `LOOL_REPLAY_DIR=… pnpm --filter @lool-ing/edge exec tsx scripts/replay.ts`.
