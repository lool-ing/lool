---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Personal data: scrub after the race, keep the Eventor list local, no card holder in events

## Context and Problem Statement

A competition handles names, clubs, birth years, card numbers and the
contact details of people who hire a card. Names and contacts must go
30 days after the competition, unless a protest or an appeal still needs
them, but the event log is append-only (ADR-0003) and cannot be edited. Walk-up registration
should also fill in a runner's name and club from the national runner
database, without internet at the arena (ADR-0002). What is stored, for
how long, and where?

## Considered Options

- Allow a targeted `UPDATE` of event payloads for redaction
- Keep personal data out of events; scrub the mutable rows after the
  retention window; cache the Eventor runner list locally
- Look each runner up in Eventor at registration time

## Decision Outcome

Chosen option: **personal data in rows, not events; scrub the rows;
cache the Eventor list locally**, because it keeps the log append-only
and works offline.

- **Legal basis: legitimate interest** (GDPR art. 6.1 f) for entries,
  results and their publication under the rulebook, and for keeping
  evidence through a protest or an appeal. Not consent: the walk-up tick
  and the start-list prompt record that the runner was told name, club
  and result are published (a publication notice; the fields keep the
  name `consent_*`).
- **Card number and chip are personal data** once linked to a race and a
  time. The chip UID is not stored in `card_read` events.
- **Scrub after 30 days.** A daily job (`privacy/retention.ts`) sets
  `competitors.name` to `Anonymiserad` and clears `club` and
  `birth_year`, and clears `hired_cards` contact name, phone, e-mail and
  note, for competitions older than the retention window. Card numbers,
  results, the notice record and events stay, so this is
  pseudonymisation, not anonymisation.
- **Evidence hold.** A protest or an appeal can outlast 30 days (SOFT TR
  10.3: 14 days per instance, organiser → SOFT → Riksidrottsnämnden).
  The secretariat holds a competition with a reason
  (`competitions.retention_hold_since_ms`, a `retention_hold_set` event);
  the scrub skips it and the daily backup pins one snapshot per hold,
  taken after the hold began, which as a whole-database copy also keeps
  the other competitions. Release is
  manual (`retention_hold_released`).
- **Protected identity.** `competitors.protected`, set by the
  secretariat: results, liveresultat, speaker, IOF XML and the Eventor
  push, MeOS MIP, the WebSocket results feed and slips that list other
  runners show `Skyddad identitet`, no club and no Eventor person id
  (`privacy/protectedIdentity.ts`). The secretariat's screens show the
  name. The Eventor import does not set it yet (waits for SOFT).
- **No card holder in events.** A `card_read` event never carries the
  owner data stored on the card. Read-out may still suggest that name
  for a walk-up entry; the server keeps it in memory only. Events
  written before this rule keep their `card_holder` field.
- **Raw card pages are stored with the holder and UID ranges zeroed**
  ([format](../raw-card-pages.md)), so anyone can check our decoding
  with other software and a read can be decoded again after a bug. They
  show the decoding; they do not by themselves prove the bytes are what
  the card held (the card, the stations' backup memory or a future hash
  chain do). Each event names the library release (`decoder`) and the
  zeroed ranges (`sanitizer`); evidence captures need an npm release of
  the library, not a git-linked build.
- **The Eventor runner list is a local cache.** The national list
  (`cachedcompetitors`: names, birth years, clubs, card numbers, no
  contact details) is downloaded at startup when the cache is more
  than 7 days old, and whenever the operator saves a key or asks for a
  refresh, in the background; a missing key or network never blocks
  startup. It never leaves the machine except as single lookups, is not
  scrubbed because it can be fetched again any time, and is replaced
  whole on each refresh. It is a file of its own beside the database
  (`lool.db-eventor`, readable by its user only), which the backups
  leave out.
- **Reads on the LAN** under `--allow-lan`: any device on the event
  network can read results and the speaker board, with protected names
  hidden; entries, read-outs, hired-card contacts, the draw and every
  other staff read need an event code (ADR-0007). Without `--allow-lan`
  the server answers loopback only.
- **Logs.** IP addresses are logged, each request with its source
  address, for security and traceability (security logging in the manner
  of MSBFS 2020:7), under legitimate interest. The log is kept 90 days
  (journald `MaxRetentionSec`, set as the edge README says); the days of
  a competition on evidence hold are exported next to the pinned snapshot
  and kept until the hold is released. It is readable only on the
  operator machine.
- **Disk encryption** of the operator's machine is the control for a
  lost laptop; the edge README says so.
- **Open:** `meos_competitors` (names, cards and times received from
  MeOS over MOP) is not in the scrub; it is replaced when MeOS sends a
  new full set.

### Consequences

- Good, because the event log stays a literal record and the scrub is a
  plain row update.
- Good, because walk-up registration works offline, by card number or
  name.
- Bad, because older events keep the card holder and the national
  runner list sits on the laptop; both depend on disk encryption.
- Bad, because a pinned backup keeps every competition's data for as long
  as the hold lasts.

### Confirmation

- `apps/edge/src/privacy/retention.test.ts`: a 35-day-old competition is
  scrubbed (competitors and hired-card contacts), a 25-day-old one is
  not, and the events table is untouched.
- `apps/edge/src/si/cardReadPayload.test.ts`: the payload has no
  `card_holder` and no chip UID, and its raw pages have the holder and
  UID ranges zeroed (› `a card with holder data programmed: the raw
pages hold none of it (ADR-0006)`).
- `apps/edge/src/privacy/retention.test.ts` › `a competition on evidence
hold is not scrubbed: competitors and hired-card contacts stay`;
  `apps/edge/src/backup/daily.test.ts` › `a competition on evidence hold
pins one snapshot: never overwritten, never pruned`.
- `apps/edge/src/privacy/protectedIdentity.test.ts`: every public output
  hides a protected runner; the secretariat screens keep the name.
- `apps/edge/src/eventor/boot.test.ts` › `stale cache (8 days old) →
downloadFn + ingestFn run once` and `downloadFn rejects →
result.skipped=true reason=network_error, NO throw`.

## More Information

Code: [retention.ts](../../apps/edge/src/privacy/retention.ts),
[eventor/](../../apps/edge/src/eventor/). The endpoint is the one MeOS
uses (`TabCompetition.cpp:3107`).
