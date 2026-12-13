---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# The event log is the source of truth

## Context and Problem Statement

Under race pressure the secretariat makes mistakes, a reducer has bugs,
and several machines may one day record the same competition. Results
must be recomputable from what happened, and a wrong decision must be
undoable without editing history. Which data is an immutable event, and
which is a row that may change?

## Considered Options

- Mutable tables only
- An append-only event log for what happened, with results derived by
  reducers; registration and configuration as mutable rows
- CRDTs for every entity

## Decision Outcome

Chosen option: **an append-only event log with derived results**,
because a punch is naturally an immutable fact keyed by
`(node_id, local_seq)`, and a reducer bug is fixed by recomputing, not
by repairing stored state. CRDTs add nothing for a log that is
conflict-free by construction.

- **Events** (`events`, primary key `(node_id, local_seq)`, made
  append-only by triggers in
  `apps/edge/drizzle/0000_baseline.sql`) hold hardware facts
  and operator decisions about a run: `card_read`, `card_bound`,
  `race_started`/`race_reset`, `manual_status_set`, `control_voided`,
  `leg_voided` and others.
- **Every event says where it came from and who made it.** `source`
  (`screen`, `readout`, `radio`, `import`, `system`; `assistant`
  reserved for MCP, ADR-0014) and `actor` (`local` for the operator
  machine, the event code's id for a helper, null when no person acted;
  ADR-0007). Not to be confused with a radio punch's payload `source`
  (`roc` or `serial`).
- **Start times are events.** Every change is one `start_times_set`
  event with the new and previous start of each runner it touches, a
  cause (`draw`, `late_entrants`, `manual`, `missing_starts`,
  `start_list_import`, `clock_shift`, `undo`) and, for a draw, the class
  grid before and after. `projection/startTimes.ts` derives the starts.
- **One cache, one writer.** `competitors.start_time_ms` is a cache that
  only `writeStartTimes` (`apps/edge/src/db/startTimes.ts`) writes, in
  the same transaction as the event; it is rebuilt from the events at
  startup. Exports, print, Eventor and Liveresultat read the cache.
- **Undo is a compensating event**, refused when a runner's start has
  changed again since.
- **Registration and configuration are mutable rows**: competitions,
  classes, courses, controls, competitors. Recomputing derives results
  against the current configuration.
- Event `ts_ms` is epoch; elapsed time uses the competition clock
  (ADR-0009).

### Consequences

- Good, because a fixed reducer recomputes every result from the log.
- Good, because start-time changes are undoable and visible
  (ADR-0011).
- Bad, because personal data in an event payload cannot be scrubbed
  (ADR-0006).
- Bad, because a configuration change (a course, a class setting)
  leaves no event, so its history is not in the log.

### Confirmation

- `apps/edge/src/si/bridge.test.ts`: an `UPDATE` on an events row throws
  via the append-only trigger.
- `apps/edge/src/db/startTimesGuard.test.ts`: any write to
  `competitors.start_time_ms` outside `db/startTimes.ts` fails the build.
- `apps/edge/src/routes/startTimes.test.ts` › `undo after a later change
to the same runner → 409 start_changed_since, nothing written`.
