---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Access on the LAN: the operator machine, event codes and the MeOS password

## Context and Problem Statement

Helpers register walk-up runners from their phones on the club's event
network, and a parallel MeOS reads entries and sends results over HTTP.
Nobody else on that network may change a competition or read every
entry. Accounts with passwords are too heavy for a four-hour event run
by club volunteers, and MeOS cannot hold a cookie. Who may write, and
how does each kind of client prove it?

## Considered Options

- No authentication on a closed club LAN
- Accounts per helper (username and password, OAuth)
- A short spoken code per competition that sets a signed cookie; the
  operator machine needs none; MeOS uses its own password header
- A long random token or a QR code

## Decision Outcome

Chosen option: **spoken event codes, the operator machine, and a MeOS
password**, because a code can be shouted across a car park and a
helper needs no account or app.

- **Operator machine.** Loopback, or under `--allow-lan` this host's current
  interface addresses. The check reads the socket address only, never
  `X-Forwarded-For`. The operator machine needs no code.
- **Host and Origin.** Every request must name this machine in `Host`:
  `localhost`, `127.0.0.1`, `[::1]`, and under `--allow-lan` this
  machine's interface addresses, its hostname and `<hostname>.local`
  (read at start; a new address is picked up on the next request that
  uses it). Any other name, a DNS-rebinding one too, gets 403. A write
  must carry the page's own origin or a loopback Vite dev server's
  (5173, 5174, 4173); without `Origin` only the operator machine (tools,
  scripts) and MeOS on `/mop` get through. Write bodies are JSON, MeOS
  XML or multipart imports; `text/plain` gets 415.
- **Event codes.** The operator generates `<word>-<NNN>`: a word from a
  list of 35 control-description words and a number 100–999 (three
  syllables when spoken, no zero padding), about 31 500 combinations. A
  helper enters it on `/access` and gets an HttpOnly, SameSite=Lax
  cookie `lool_event_code`, HMAC-SHA256-signed with a secret kept in
  `secrets.json` next to the database (`config/secrets.ts`, mode 0600,
  with the API keys and passwords; never in the database), carrying the
  competition and the code's id. The cookie is not
  `Secure`, because the LAN is plain HTTP.
- **Roles.** A code is made for `registration` or `secretariat`, chosen
  each time (no default). Either role may make every staff read (below).
  Registration may register runners, edit entries, bind cards and handle
  hired cards; everything else that writes to a competition (results, statuses,
  times, starts, the draw, the race phase, voided controls and legs,
  Eventor, liveresultat, classes, courses, max time, the evidence hold,
  protected identity, a runner's class, confirming that a card change
  takes a result away) needs secretariat or the operator machine. The map
  is `auth/capabilities.ts`, an allow-list, so a new route is
  secretariat-only until listed. The gate reads the role from the
  database on every request. Making and revoking a code are events
  (`event_code_created`, `event_code_revoked`: id, role, expiry, never
  the code); a failed attempt is only logged, without code or address.
- **The write gate.** A `preHandler` covers every POST, PATCH, PUT and
  DELETE that targets a competition. It requires a valid cookie for that
  competition whose code still exists, is not revoked and has not
  expired. A code expires at the local midnight that ends the
  day after the competition date (an overnight relay). The gate also names the writer: the events a
  request appends carry `actor` `local` (operator machine) or the code's
  id, never the code itself (ADR-0003).
- **Brute force.** `/access` allows 10 attempts per 60 s per address,
  with backoff after repeated failures; at that rate the code space
  outlasts the code's lifetime. Codes never appear in logs, and the
  list shows them masked.
- **Operator-only routes.** Writes with no competition of their own (API
  keys, fetching the Eventor register, MeOS settings, the active
  competition, reader reconnect,
  creating a competition, dev and admin routes) answer 403 to every
  other machine, cookie or not.
- **MeOS (`/mip`, `/mop`).** With a password set in the settings (or
  `MEOS_PASSWORD`, which wins), MeOS's `pwd` header must match,
  compared in constant time, from every machine. The password is in
  `secrets.json`. Without a password,
  only the operator machine gets through, unless the operator ticks
  "Tillåt MeOS utan lösenord"; the server then logs a warning at
  startup.
- **Reads: staff unless public.** Every `/api` GET from another
  machine needs a code for that competition, of either role, or any
  active code when the route has no competition (the Eventor runner
  lookup, clubs, the Eventor lists); the operator machine needs none.
  `PUBLIC_READS` in `server.ts` is an allow-list, so a new read is staff
  until listed. Public are only what the results and speaker screens and
  every screen's sidebar load, and their names go through
  `publicIdentity()`:
  - `/api/health`, `/api/bridge/status`, `/api/sessions/active-competition`
  - `/api/competitions`, `/api/competitions/:id` (no runners)
  - `/api/competitions/:id/results`, `/api/competitions/:id/speaker`
  - `/api/competitions/:id/reset-race/undo` (a count, for the sidebar)
  - `/api/competitions/:id/guess-entrants`, `…/guess-results` and
    `…/fika-board`, for the "Gissa din tid" form (ADR-0019)

  On the WebSocket, `results:<id>` is public (the same rows as
  `/results`); `readout:<id>` (card reads, card binds with name and club)
  needs the same code or the operator machine, checked when the channel
  is asked for and again on every message, so a revoked code stops it.
  `/mip` keeps the MeOS password.

- **No internet exposure** without real authentication: the code space
  is sized for a closed LAN.

### Consequences

- Good, because helpers start in seconds and the operator's own machine
  needs no setup.
- Good, because a code for one competition cannot write to another, and
  revoking it cuts off its cookies on the next request.
- Bad, because about 15 bits is weak outside a closed LAN, and the
  cookie and MeOS password travel in plain HTTP.
- Bad, because a MeOS on another laptop needs the same password on both
  sides.

### Confirmation

- `apps/edge/src/routes/access.test.ts` › `revoked code: its cookie no
longer authorises writes`, `Test 5: 11th POST from same IP within 60s →
429 + Retry-After`, `Test 14: foreign LAN IP still needs a cookie even
with allowLan → 403`, `localhost still reaches operator-only routes`,
  `a LAN machine without a code → 403 event_code_required on every staff
read`, `public reads answer a LAN machine without a code`.
- `apps/edge/src/ws/index.test.ts` › `a LAN device without a code:
readout refused (no replay), results still served`, `a LAN device with
a code gets the readout until the code is revoked`.
- `apps/edge/src/server.security.test.ts` › `cross-origin bodyless POST
to /start-race → 403`, `a foreign Host header (DNS rebinding) → 403,
also on GET`.
- `apps/edge/src/routes/event-codes.test.ts` › `on 2026-10-25 (25 h day)
it still ends at midnight a day later`.
- `apps/edge/src/auth/roles.test.ts` › `a registration code is refused
every result or timing change` and `the role is read on every request`.
- `apps/edge/src/config/secrets.test.ts` › `an existing database without
the file: a clear error with a recovery hint, nothing created`.
- `apps/edge/src/integrations/meos/access.test.ts` › `LAN: /mip and /mop
→ 403 telling the operator to set a password` and `MEOS_PASSWORD env
wins, like the other secrets`.

## More Information

Code: [server.ts](../../apps/edge/src/server.ts) (operator machine,
write gate), [access.ts](../../apps/edge/src/routes/access.ts),
[event-code.ts](../../apps/edge/src/auth/event-code.ts),
[meos/access.ts](../../apps/edge/src/integrations/meos/access.ts).
