---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# One start choice per class, with three answers

## Context and Problem Statement

A class needs two answers: does it get a start list (drawn start times),
and does the running time count from the start time or from the start
punch. Lottning (the draw), Kontroll (the check before the race) and
the results all depend on them. Guessing from how many runners happen to
have a start time misleads Kontroll, and a per-runner fallback hides
which start a result runs from. How does the operator say how a class
starts?

## Decision Drivers

- The operator always sees what will happen; a setting must not guess
  (ADR-0011).
- The rules decide (ADR-0008): TR 4.18.16 allows the start punch as
  start method; TR 7.4.3 gives an open class free start time; TR 7.4.2
  forbids free start time in age classes at nivå 1–3.
- A stored competition keeps its results.
- More start forms will come, such as booked free interval start.

## Considered Options

- **A. Two settings per class** (how the class gets start times; where
  time counts from): one of four combinations is invalid and must be
  blocked.
- **B. One choice with three answers**, each saying both.
- **C. No setting**: guess from the start times present; the guess is
  what misleads Kontroll.
- **D. Ask in Kontroll only**: Lottning and the results need the answer
  too.
- **E. A column in the class table**: the same model in another place.

## Decision Outcome

Chosen option: **B, with D as a shortcut**. Free start with time from
the start time has nothing to count from, so only three combinations
are valid, and one choice offers exactly those.

The choice is called "Så startar klassen" and is stored in
`classes.start_method`:

| Answer                             | Stored        | Time counts from               | Kontroll lists runners without a start time |
| ---------------------------------- | ------------- | ------------------------------ | ------------------------------------------- |
| Lottad starttid                    | `start_time`  | the start time                 | yes                                         |
| Lottad starttid och startstämpling | `start_punch` | the start punch, else the time | yes                                         |
| Fri start med startstämpling       | `free_start`  | the start punch, else the time | no                                          |
| (older competitions)               | `auto`        | the start time, else the punch | once one runner has a time                  |

- **Refusals** apply at nivå 1–3 and to a confirmed class kind (a kind
  only suggested from the name refuses nothing): an age class cannot
  take free start (TR 7.4.2); an open class, inskolning included
  (TR 3.4.9), takes only free start; a free-start class cannot be drawn.
  At nivå 4 and at a training race every answer is allowed (TR 3.3.1).
- **Conflicts.** An answer that became wrong when the level or kind was
  set later is not rewritten, because that would change times. Kontroll
  lists the class as a conflict until the operator picks an allowed
  answer.
- **Defaults for a new class**, from the kind and the level when the
  class is created: at nivå 1–3 an age class gets "Lottad starttid", an
  unknown kind "Lottad starttid och startstämpling", an open class free
  start. At nivå 4, at a training race or with no level, every class
  gets free start. "Ny tävling" asks for the level before it imports
  courses.
- **Changing the answer** rescores the whole class; Lottning says so once
  the race has started.
- **The Kontroll shortcut.** A class with runners without a start time
  offers "Lotta klassen" (to Lottning) and, where the rules allow and
  nothing in the class can be rescored, "Fri start". The server decides
  both when it builds the list and when it takes the click.
- **Existing competitions** are not migrated. `auto` keeps its per-runner
  meaning; no new class gets it, and the screen shows it as not chosen.

### Consequences

- Good, because Kontroll lists a class only when its answer says it has
  a start list, or the rules demand one.
- Good, because a drawn start list timed from the start punch is a named
  choice, and a new start form is one more answer.
- Bad, because an existing "Startstämpling" class is listed by
  Kontroll when a runner lacks a start time. Intended.
- Bad, because a new age class at nivå 1–3 no longer falls back to the
  start punch: the result shows "saknar start" until the runner gets a
  start time. Kontroll shows it before the race, and the punches are
  kept.
- Bad, because at nivå 4 drawing a class takes one more choice first.

### Confirmation

- `apps/edge/src/draw/classKind.test.ts` (`defaultStartMethod`),
  `apps/edge/src/routes/preRaceCheck.test.ts` (`classNeedsStartTimes`,
  the conflict list and the shortcut), `apps/edge/src/routes/lottning.test.ts`
  (a free-start class, or an open one at nivå 1–3, is not drawn: 409),
  `apps/edge/src/routes/competitionsFromWizard.test.ts` (the level is
  stored before the import).
- The rule matrix rows for TR 4.18.16 and TR 7.4.2/7.4.3.
- The replays of two recorded competition days (ADR-0010).

## More Information

In MeOS, `FreeStart` skips the draw (`oEventDraw.cpp:1123`) and the
report of missing start times (`oReport.cpp:396`); `IgnoreStart` turns
the start punch off (`oRunner.cpp:1226`).
