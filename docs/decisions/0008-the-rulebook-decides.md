---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# The rulebook decides, tracked in a rule matrix that is a lint gate

## Context and Problem Statement

Sanctioned competitions are judged by SOFT's _Regelverk för orientering_,
not by any program's default. Organisers also know how existing tools
behave, so every difference from that must be deliberate and
explainable. A claim that ⅃ooL follows a rule is worth nothing if it
can silently stop being true when the code changes. Which reference
wins, and how do compliance claims stay true?

## Considered Options

- Treat an existing program's behaviour as the specification
- The rulebook first, then established practice, then our own choice,
  with compliance tracked in a rule matrix that fails the build
- The rulebook first, with compliance tracked in prose or issues
- A global switch between "rulebook mode" and another program's mode

## Decision Outcome

Chosen option: **the rulebook first, tracked in a gated matrix**. The
order is: (1) the SOFT rulebook in force; (2) established practice,
which in Sweden is mostly how MeOS behaves, so names and calculations
stay familiar; (3) our own choice. Code, tests and commits cite rules as
"SOFT TR x.y.z (2026-07-01)". A global mode switch was rejected because
it doubles the test matrix; where a choice is needed, it is per class
(ADR-0012).

Decisions that follow from the rules:

| Topic          | Rule                                                                      | ⅃ooL                                                                                                     |
| -------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Start          | TR 4.18.9 keeps the drawn time for a late runner; TR 4.18.16 allows punch | The class's start choice says where time runs from (ADR-0012); a late or early punch raises a warning    |
| Running time   | TR 4.20.10: the whole course, never built from split times                | A voided leg waives only that control; time is finish − start                                            |
| Rounding       | TR 4.20.7: whole seconds                                                  | Rounded once, half up, where the time is computed; display, places, IOF and Liveresultat read that value |
| Status names   | TA till TR 7.8.2: Ej godkänd, Diskad, Ej start, Deltagit                  | Published lists use these names; secretariat views keep operational labels                               |
| Max time       | TR 4.21.1–4.21.2: one max time, fixed after the first start               | `competitions.max_time_sec`, locked once the race has started; a class override for unsanctioned use     |
| Unread runners | TA till TR 7.8.2: Ej start only for runners who did not start             | An unread runner is "Ej utläst" and stays out of the result list until the operator acts                 |

How compliance is tracked:

- The matrix, `docs/compliance/soft-regelverk-2026.md`, has one row
  per rule the software must support, each with one status: `UPPFYLLD`,
  `DELVIS`, `SAKNAS`, `PLANERAD (…)` or `EJ TILLÄMPLIG` (Swedish because
  the gate reads them).
- An `UPPFYLLD` row names at least one test as
  `` `file.test.ts` › `test name` ``, and that test fails if the
  behaviour breaks: it checks the whole population and asserts the
  obligation itself.
- A new rulebook edition is diffed against the current one and the
  matrix is updated rule by rule.

### Consequences

- Good, because differences from other tools are deliberate and
  documented, and the replay lists them apart from bugs (ADR-0010).
- Good, because a deleted or renamed test fails `pnpm lint` and CI.
- Bad, because the gate checks only that the named test exists; whether
  it asserts the rule depends on review.
- Bad, because results can differ from a MeOS run in parallel (late
  starters in drawn classes), and the matrix needs work for every
  rulebook edition.

### Confirmation

- `scripts/check-compliance.mjs` runs in `pnpm lint`. It rejects an
  unknown or missing status, an `UPPFYLLD` row without a test, a test
  file or name that does not exist, and summary counts that do not match
  the rows.
- `apps/edge/scripts/replay.test.ts` › `imports, replays the reads; the
start-punch runner is a SOFT difference, not a mismatch`.

## More Information

Rulebook: SOFT _Regelverk för orientering_, edition 20260701_2.
