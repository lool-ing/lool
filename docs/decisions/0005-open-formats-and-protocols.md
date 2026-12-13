---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Exchange data through open formats and the protocols clubs use

## Context and Problem Statement

Clubs change software one competition at a time. Entries come from
Eventor, results go to Eventor and liveresultat, and many secretariats
run MeOS. Software that cannot exchange data with these is not usable,
however good it is inside. How is interop designed in rather than added
later?

## Considered Options

- Build the core first; add formats later as plugins
- Design the data model around the open formats and the protocols in
  use from the start
- Support one or two formats and leave the rest to others

## Decision Outcome

Chosen option: **open formats and the protocols in use, from the
start**, so a club can run ⅃ooL beside another system and move over
gradually.

- **IOF XML 3.0** for courses, entries, start lists and results,
  validated against the bundled XSD.
- **Eventor API** for the runner database (ADR-0006), entries, and
  start and result lists.
- **MeOS MIP/MOP** over HTTP: MeOS polls ⅃ooL's entries (`GET /mip`)
  and pushes its results (`POST /mop`), so MeOS can run in parallel as a
  backup. Password-protected (ADR-0007).
- **liveresultat**: the whole competition as its documented JSON upload.
  It also takes MOP, but keeps runners that are no longer in it.
- **Radio punches** from ROC and serial radio units; SIRAP and Livelox
  when they are built.
- Where a format and the rulebook meet (status names, whole-second
  times), the rulebook wins (ADR-0008).

What is built and what is next lives in the roadmap, not here.

### Consequences

- Good, because a club can try ⅃ooL on one competition without giving
  up its current tools.
- Bad, because every protocol is code to maintain, and some (MOP) are
  documented only by their reference implementation.

### Confirmation

`apps/edge/src/xml/validate.test.ts` › `test 2: valid EntryList sample →
valid: true`; `apps/edge/src/xml/iofImport.test.ts` › `a StartTime
without an offset is on the competition clock, whatever the host time
zone`; `apps/edge/src/integrations/meos/access.test.ts`.

## More Information

- IOF data standard: <https://github.com/international-orienteering-federation/datastandard-v3>
- Code: [integrations/](../../apps/edge/src/integrations/),
  [xml/](../../apps/edge/src/xml/).
