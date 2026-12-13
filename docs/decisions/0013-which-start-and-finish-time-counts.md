---
status: proposed
date: 2026-10-17
decision-makers: [the maintainer]
consulted: [SPORTident, SOFT]
informed: []
---

# Which start and finish time counts: the first valid punch, every candidate kept, decisions as events

## Context and Problem Statement

A SIAC keeps two records each for start and finish: a reserve record,
written by the first punch after a clear and never overwritten, and the
main record, which holds the last punch (SPORTident, provided on
request). The card-read event reports both, but the result is still
timed from the main records, so a runner who punches the finish twice
is timed to the later punch and nothing shows it. TR 4.20.6 times the
runner when they end the race by punching the finish, and TR 4.18.9
keeps the drawn start for a runner who is late by their own fault.
Which punch counts, who may change it, and how is that kept?

## Decision Drivers

- The rulebook over any program's default (ADR-0008).
- A result must be explainable afterwards: which punch, why, and who
  changed it.
- The event log is append-only (ADR-0003); a new read-out must not
  silently undo a person's decision.
- No personal data we do not need (ADR-0006).
- The class's start choice (ADR-0012) decides where time runs from.

## Considered Options

1. **The first valid punch counts; every available candidate is kept and
   shown; a change is a new event with a reason.**
2. The last punch counts (the main record).
3. Follow another program's default.
4. No default: every difference waits for the secretariat.

## Decision Outcome

Chosen option: 1, because it is the plain reading of TR 4.20.6 (the race
ends at the first finish punch), it leaves the start source to the
class's start choice, and every decision stays visible and reversible.
Option 2 times runners past the end of their race; option 4 stops the
read-out queue for every double punch, most of which have an obvious
answer.

### Start

Only which punch is "the start punch" changes (the first valid one, not
the last); where time runs from stays as ADR-0012 decides:

| Start choice  | Start, before any manual decision                                 |
| ------------- | ----------------------------------------------------------------- |
| `start_time`  | the stored start time; without one, no start. Punches are ignored |
| `start_punch` | the first valid start punch; without one, the stored start time   |
| `free_start`  | as `start_punch`; no draw required                                |
| `auto` (old)  | the stored start time if there is one, else the first valid punch |

A punch more than 60 s after the start time is flagged as a late start
where time runs from the start time (a review threshold, not a rule).
TR 4.18.9 is applied by a recorded decision, never by "the latest punch
wins". Whether a late punch in a `start_punch` class keeps the drawn
time is asked of SOFT; another answer supersedes that row of ADR-0012.

### Finish

- **Time:** the first valid finish punch. A time taken at the line
  (TR 4.20.4, 4.20.6) goes before the punch.
- **Order:** at a mass or chasing start the finish judge's order decides
  places (TR 4.20.8), dead heats included. It is stored as its own
  decision; times are never altered to make a sort come out right.

### Candidates

- **Available, not historical:** a candidate is a record the card still
  holds (main or reserve). A middle punch is gone and never invented.
- **Own metadata:** each candidate keeps its own time, fraction, station
  code and record, as read. What was not read or is not known is stored
  as unknown, never copied from the main record.
- **Missing is not equal:** an empty reserve or an unread block means
  "first punch unknown"; the main record is then used and marked so.
- **Valid is evidence, not a hard rule:** the same race (day and half-day
  resolved for the whole sequence), clear and check, and the class's
  start window are signals. A contradiction (a finish before the last
  control, a start far outside the window) is marked for review.
- **Compared before rounding**, and by code and origin as well as time.

### Kept, shown, changed

- **Kept:** the card-read event carries the candidates as read, and never
  the card holder data (ADR-0006).
- **Shown:** where candidates differ, read-out and "Ändra" show every
  candidate, the one used and why.
- **Changed:** the secretariat picks another candidate (naming the read
  and record, with a reason) or enters a time (with its source and a
  reason). Either is a new event that records the node and event code
  (ADR-0007) and is undone by a further event.
- **One result:** results, lists and every export use the decided time
  and, where set, the decided finish order.
- **Re-reads and rebuilds** add data and never remove earlier data or a
  manual decision; a decision stands until withdrawn, also after a
  projection rebuild or a race reset. The active read is the latest read
  of the runner's card for this race; when a re-read changes the result,
  it is marked for review.

### Consequences

- Good, because a double finish punch no longer gives a later time
  unseen, and each result traces to a record or a decision.
- Bad, because results change for runners who punched twice. The default
  changes only after the replay of two recorded competition days
  (ADR-0010) and the maintainer's decision; until then candidates are
  reported and shown and the result is unchanged.
- Bad, because reads stored before reserve records were kept have no
  first punch; the main record counts while such a read is active.
- Neutral: "first after a clear" is not always "first of this race" (a
  test punch, a lap without a clear); that is why the choice is shown and
  changeable.

### Confirmation

- Built so far: `apps/edge/src/projection/halfDayClockMath.test.ts`
  (`firstAndLastPunches`: `another second: both, with their codes`) and
  `apps/edge/src/si/cardReadPayload.test.ts` (no card holder in the
  event).
- Before the default changes: behaviour tests for each rule above, named
  in the rule matrix rows for TR 4.18.9, 4.18.16, 4.20.6 and 4.20.8; a
  test that read, correct the finish, read again keeps the decision; the
  replays and the maintainer's decision. Accepting this ADR does not
  change the default.
- SOFT's answer on TR 4.20.6: if they read it as the last punch, this ADR
  is superseded.

## More Information

Current start rule: `apps/edge/src/projection/dnfMp.ts` (`startSource`).
