---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Simple, clear screens: you always see what will happen and what did

## Context and Problem Statement

The users are mostly secretariat volunteers, often 40–70, able but not
developers, working under time pressure at a read-out table, sometimes
in sunlight. They must never wonder whether something happened, and a
mistake must be cheap to undo. People coming from other tools should
still recognise the concepts. What rules does every screen follow?

## Considered Options

- Copy the screens and flows of an existing program for familiarity
- Our own screens, keeping the names people already use, under stated
  rules
- No stated rules; decide screen by screen

## Decision Outcome

Chosen option: **our own screens under stated rules**, because
familiarity comes from the words (lottning, vakanser, Ej start,
startstämpling), not from the dialogs. Every screen follows these rules:

1. **Show before, confirm after.** An action that changes results, start
   times or statuses shows what it will do ("12 löpare i H21 får ny
   starttid") and says what it did.
2. **Undo rather than "are you sure?".** Actions inside ⅃ooL are events
   (ADR-0003) and can be undone; recent changes stay in a list they can
   be undone from. Confirmation dialogs are kept for what leaves the
   system and cannot be taken back: pushing to Eventor or liveresultat,
   deleting a competition.
3. **Switching view never loses or half-applies anything.** No hidden
   edit mode. A change is saved when the screen says so, and an unsaved
   edit is never dropped silently. The address shows where you are, so
   back and reload return to the same place and filter.
4. **One task, one screen.** Read-out, walk-up entry, missing starts and
   results take few clicks and no visit to settings. One main button per
   screen. Defaults suit a club training.
5. **State is always visible.** Whether the reader is connected, whether
   pushes to Eventor, MeOS and liveresultat work, and how many reads are
   unsent are shown where the work happens.
6. **Plain language, Swedish first.** SOFT's terms for statuses and
   rules (ADR-0008), the common word where one exists, no developer
   words. Every string goes through i18n so it can be translated. An
   error says what went wrong and what to do next.
7. **Readable for everyone, also in sunlight.** Text contrast at least
   4.5:1 (aim for 7:1 at read-out), body text at least 16 px, touch
   targets at least 44 px, and a bright-sun mode. A status is never
   shown by colour alone.

### Consequences

- Good, because a new secretary can run read-out without training, and
  an experienced one works fast without fear of breaking something.
- Good, because previews and undo build on the event log that exists.
- Bad, because people used to other tools find features in new places;
  the same names for the same things are the mitigation.
- Bad, because each screen needs its own design work.

### Confirmation

- Review of every new screen against rules 1–7.
- `tests/e2e/a11y.spec.ts` (axe: contrast, labels, focus) ›
  `no new contrast or target-size violations: ${label}`.
- `tests/e2e/screen-floors.spec.ts` (text size and 44 px targets per
  screen and viewport) and `tests/e2e/targets.spec.ts` › `frame and
readout targets are at least 44 px`.
- `apps/edge/src/routes/startTimes.test.ts` › `undo after a later grid
change → 409 grid_changed_since, nothing written`.
