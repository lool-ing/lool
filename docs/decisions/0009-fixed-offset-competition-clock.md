---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# One fixed-offset competition clock per competition

## Context and Problem Statement

An SI card stores a 12-hour clock (SI6 and later add a PM bit, SI5 has
none), with no date and no time zone, and SI stations do not switch to
daylight saving time. Start lists, IOF files and exports need real
instants. Converting each card clock with the civil offset in force at
that punch gives wrong running times on DST nights (a station run from
01:50 to 03:10 on 2026-03-29 took 80 min but comes out as 20) and leaves
spring-hour starts with no instant. How do start times and card clocks relate?

## Considered Options

- Epoch everywhere, converting each card clock with the civil offset at
  that punch
- Card clocks on a naive wall-clock timeline, with a second stored copy
  of starts for the skipped spring hour
- Store every start as time after midnight of the competition date
- Epoch everywhere, with one fixed UTC offset per competition for every
  timing conversion

## Decision Outcome

Chosen option: **epoch everywhere, one fixed offset per competition**,
because that is what a station is: a clock set once to a fixed offset.
It keeps epoch as the only stored type, gives each start one
representation, and makes every exported instant unique, also in the
repeated autumn hour. Storing starts after midnight would still need the
same offset at every edge (export, Liveresultat, offset-free import).

- **The offset.** `competitionClockOffsetMin(date,
competitions.clock_offset_min)`: the operator's override when set, else
  the zone's offset at local noon of the competition date.
  `COMPETITION_TZ` is defined once, in
  `packages/shared-types/src/time.ts`.
- **Card clocks** are placed on the competition clock at the latest time
  not after the read plus 1 h of skew (SI5 within 12 h, other cards
  within 24 h) and returned as epoch. Running time = finish − start.
- **Every timing conversion uses the offset**: drawn and edited starts,
  missing-start suggestions, the read-out card and receipt, start lists,
  Liveresultat starts (hundredths since midnight of the competition date,
  not wrapped at 24 h), IOF export with the offset written out
  (`2026-03-29T02:00:54+01:00`), and IOF times without an offset on
  import.
- **Changing the offset** shifts every stored start and class first start
  by the difference, so clock times and results stay the same.
- **The server sends the offset** with the data it formats. The web never
  uses `Intl` for timing and shows the server's running times.
- **Civil, DST-aware time** is used only for the calendar: event-code
  expiry and picking the default offset.

### Consequences

- Good, because the last writer of a start (draw, import, hand edit) is
  what scoring, lists, print, Liveresultat and export use.
- Good, because a spring-hour station time is an ordinary instant.
- Bad, because the noon anchor can be wrong for a night race dated the
  day it ends, or stations set to the other offset. Running times stay
  right, but exported instants are an hour off until the operator sets
  `clock_offset_min`.
- Bad, because the skew tolerance equals the DST step (1 h), so a station
  on the other offset that also runs fast has no margin.
- Bad, because stations must show local time on race day and are assumed
  not to be re-synced during a multi-day event, and one time zone per
  installation is supported.

### Confirmation

- `packages/shared-types/src/time.test.ts` › `the DST days take the
offset in force at noon`, `02:00:54 on 2026-03-29 is a real instant at
either offset`, `the autumn repeated hour: distinct instants stay
distinct`.
- `apps/edge/src/projection/halfDayClockMath.test.ts` › `2026-03-29:
station clock 01:50 → 03:10, read 03:20 CEST → 80 min`, `2026-03-29 on
SI5 (no PM bit): same run → 80 min`, `2026-10-25: station clock 02:50 →
03:10, read 03:15 CET → 20 min`.
- `apps/edge/src/routes/missingStarts.test.ts` › `the listed suggestion,
applied as start_time_ms, times the runner`.
- `apps/edge/src/routes/export.test.ts` › `override +60: exported
instants shift, the running time does not`.
- `apps/edge/src/db/migrate.test.ts` › `0018 keeps every running time:
starts move onto the fixed clock`.
- The replays of two recorded competition days are unchanged (ADR-0010).

## More Information

- Code: [time.ts](../../packages/shared-types/src/time.ts),
  [halfDayClockMath.ts](../../apps/edge/src/projection/halfDayClockMath.ts).
- MeOS keeps times as seconds from a zero time on one fixed clock
  (`oEvent::convertTimes`).
