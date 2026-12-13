---
status: accepted
date: 2026-12-10
decision-makers: [the maintainer]
consulted: []
informed: []
---

# "Gissa din tid": a competition form ranked by how close runners come to their own guess

## Context and Problem Statement

Clubs run fun trainings where every runner guesses their own running
time before the start, without a watch, and the closest guess wins the
class. Some also name who organises next year's, by rules that differ from
club to club: the furthest from their guess or the closest, one per class
or one in all. Some keep the results secret until the prize-giving.
SOFT's rules rank by running time (TR 4.20), so this ranking is a
deliberate difference, and ADR-0008 says such a difference is decided in
an ADR.
How does ⅃ooL support it without changing any other competition?

## Considered Options

- A "Gissa din tid" form in ⅃ooL that any competition can switch on
- A one-off mode on a side branch for a single event
- Run the race in ⅃ooL as usual and rank by guess on paper afterwards

## Decision Outcome

Chosen option: **a form any competition can switch on**, because the
guesses then live in the event log like every other fact (ADR-0003),
the results are recomputed from it, and nothing changes for a
competition that leaves the form off. A side branch would have to be
merged or thrown away after the event; paper loses the live results.

- **Settings.** `competitions.result_form` is `standard` (default) or
  `guess_time`, set on the competition's info screen and locked once the
  race has started (409 `race_started`). The theme and the label for the
  organisers (`worst_label`; unset it is "Längst ifrån", or "Arrangerar
  nästa år" when the closest organise) are looks and stay editable, and
  so does `results_revealed` (default false): an official turns it on at the prize-giving, and may turn it off again:
  on Tävlingsinfo after a confirm, or the presentation at
  `/prisutdelning` when it is clicked onto its last slide. The
  presentation only orders what `guess-results/full` says. The form is meant for a training (SOFT TR 3.3.1); it is not a
  sanctioned result.
- **Prize rules.** `organiser_rule` says who organises next year:
  `furthest` from their guess (default), `closest`, or `none`.
  `organiser_scope` and `winner_scope` are `class` (default) or `race`:
  named in each class, or once over every class that counts. They can
  change after the start, because some clubs keep the rule a secret until
  the prize-giving, but not while the results are revealed (409
  `results_revealed`). The public guess results and the mirror leave them
  out before that; the competition's own record, readable on the arena
  network, does not. A club with another rule (a draw, the second best,
  points, pairs) is asked to get in touch: those are other forms, not
  settings of this one.
- **Classes.** `classes.guesses` (default true): the runners guess. A
  class where nobody guesses is a fika class: its guests do not run and
  get no result. `classes.counts_worst` (default true): the class competes
  for winner and organiser; off, every child in it gets a prize. Both are
  locked once the race has started.
- **Guesses are events.** `guess_set { competitor_id, guess_ms }` records
  a guess; the latest one counts. `guess_undone` takes back the latest
  guess, so the one before counts again. Guesses lock when the race
  starts in the app; after that only the operator machine may change
  one, and only with a reason. A guess is 1:00 to 4:00:00.
- **The rule.** Deviation is running time minus guess, in whole seconds;
  the running time is the official one (TR 4.20.7, rounded once). Each
  class is ranked by the absolute deviation, lowest first. Equal
  deviations share a place and the next place is skipped (1, 1, 3). A
  runner without a guess, without status OK or not yet finished gets no
  place. With one winner over the whole race the places run through every
  class that counts; a class that does not keeps its own. The organisers
  are the placed runners with the largest absolute deviation, or the
  smallest, in each class that counts or over them all, all of a tie, not
  by sex. They are listed in `organisers`, in class order; the furthest
  also get `worst`, labelled `worst_label`. The furthest is never a
  winner, nor the closest of those compared (one finisher, or everyone
  equal), so a class can have none.
  Classes come by course length, shortest first, then by name. The
  public results are their own route, `guess-results`; the standard
  result list keeps the running time.
- **Common start.** In a `guess_time` competition one action sets the
  planned start (`competitions.planned_start_ms`), the start method
  `start_time` for every class and that start for every runner of a
  guessing class (fika guests do not run); a runner entered later gets it
  too, and again with a new time moves it.
  Once the race has started, setting it again (a late gun) moves the race
  and every runner together, after a confirm, never into the future or
  past the first finish. The race then starts in the
  app on its own at that time, stamped with the planned time, not with
  when the server got round to it. A server that comes up after the
  planned time starts it at once, before the reader opens, so a finish
  read after the start always scores. After a reset no start in the past
  is made on its own, since it would replay before the reset: the
  operator starts by hand or moves the start ahead. Starting by hand,
  before or after the planned time, moves the common start to that moment,
  after a confirm, so the race and the runners have one start time.
- **Fika board.** The guests of a fika class get a joke league table
  instead of results: a simulated count per item that depends only on
  the competition, the guest, the item and the clock (so every screen
  shows the same and it never goes down), plus portions the staff add by
  hand as `fika_item_added` events, undone by `fika_item_undone`. With
  auto-fika on, the open fika desk adds them the same way during the
  race, a guest with a faster Eventor pace more often. Nothing in it
  reaches the results.
- **Fika guesses.** A fika guest may guess how many portions they have
  time for (1 to 999): `fika_guess_set`, undone by `fika_guess_undone`,
  locked like a time guess, and pre-guessed the same way as a
  `fika_count` draft. It never reaches a result or a public route; the
  prize-giving names the guest closest to their number, ties shared.
- **Public data.** Who may guess is public, names through
  `publicIdentity()` (ADR-0006, ADR-0007). Public pages show neither
  guesses nor expected finish times before the race has started. Until
  `results_revealed`, `guess-results` gives every caller, the operator
  machine too (a big screen may hang on it), a plain result list: the
  finishers by running time with their place by time (`time_place`),
  and who is still out, by name. The organiser decided the time is
  public; what the race is about waits for the prize-giving: no guess,
  deviation, place by deviation, winner, worst, expected finish (start
  plus guess) or organiser (`hideGuessResults`, which the public mirror
  applies again). The count of runners without a guess is staff only,
  revealed or not: a web guess counts only once confirmed at the desk,
  and a public count told those runners theirs never arrived.
  The prize-giving reads the staff route `guess-results/full`.
- **Pre-guesses from outside are suggestions.** A guess sent from
  outside the arena network never reaches ⅃ooL directly. ⅃ooL reads such
  drafts from a file (`LOOL_PRE_GUESS_FILE`), checks each again and shows
  it at the desk only as a suggestion; the runner confirms it with their
  card, and only that writes a `guess_set` event. The desk's runner list
  (staff only) marks each runner whose web guess waits, with when it came
  in; an official who knows the runner at the desk opens them from the
  list and gets the same question, without the card. A card number typed
  by hand is no such proof and shows no draft.

### Consequences

- Good, because any club can run the form, and a mistaken guess is
  undone like every other decision (ADR-0011).
- Good, because a standard competition is untouched: the new columns
  default to the old behaviour and no projection reads them.
- Bad, because there is a second ranking rule to keep correct, apart
  from the rule matrix, which covers SOFT's rules only.
- Bad, because the settings are mutable rows (ADR-0003): changing the
  form before the start leaves no event.

### Confirmation

- `apps/edge/src/routes/guesses.test.ts` › `after the race start the form
and the class rules are locked; theme, label and reveal are not`,
  `guess-entrants: public, masked, only guessing classes, empty unless the
form is on`, `two guesses give the latest; undo goes back one guess at a
time`, `after the race start only the operator machine changes a guess,
with a reason` and `guess-desk: the runner, the guess and a checked draft
from the pre-guess file`.
- `apps/edge/src/race/commonStart.test.ts` › `after a restart past the
planned time the start is stamped with it; a finish read then scores; a
second boot does nothing`, `a moved start cancels the old timer` and `a
reset stands: no automatic start in the past after it, only a start
moved ahead`.
- `apps/edge/src/projection/fikaBoard.test.ts` › `the same inputs give
the same counts, and they never go down`.
- `apps/edge/src/projection/guessResults.test.ts` › `equal deviations
share a place and the next is skipped: 1, 1, 3`, `the organisers are the
furthest in each class that counts it, all of a tie, in class order`,
  `a class winner is never on the organisers list: one finisher, or
everyone equal` and `until the reveal the public route, from the
operator machine too, is a plain result list by time and nothing of the
guess`.
- `apps/edge/src/projection/guessResults.test.ts` › `the closest organise:
the winner of each class, and nobody is labelled furthest`, `nobody
organises: no list and no label on anyone`, `over the whole race one
organiser, the furthest or the closest of every class that counts` and
  `over the whole race one winner and one row of places; a class where
everyone gets a prize keeps its own`.
- `apps/edge/src/routes/guesses.test.ts` › `the prize rules default to the
old ones and change until the results are revealed, after the start too`.
- `packages/shared-types/src/guess.test.ts` › `not revealed: a plain
result list by time, the runners out by name, nothing of the guess`.
