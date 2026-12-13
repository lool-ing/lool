---
status: accepted
date: 2026-10-17
decision-makers: [the maintainer]
consulted: []
informed: []
---

# Local-first: the edge server owns the reader and the log; browsers are the UI

## Context and Problem Statement

A competition runs in a forest, often without internet. The software
must talk to SportIdent hardware, run on the laptops and phones a club
has (Linux, macOS, Windows, Android), and must not lose a punch when a
browser tab closes. What runs where?

## Considered Options

- The browser talks to the reader directly over Web Serial
- A local edge server owns the hardware and the event log; browsers are
  the UI over HTTP and WebSocket; a central server is optional, later
- A native desktop app (Electron, Tauri) that bundles everything

## Decision Outcome

Chosen option: **a local edge server**, because Web Serial is missing in
Safari and Firefox, and a closed tab must not lose punches. One Node
process on the operator's machine owns the reader, the printer and the
event log; every browser, on that machine or on the club's LAN, works
the same way over HTTP and WebSocket.

- **No internet on race day.** A whole competition runs on one edge
  server. Internet is used when it is there (Eventor, liveresultat) and
  never needed for read-out, results or printing (ADR-0006 on the local
  Eventor cache).
- **Loopback by default.** The server listens on `127.0.0.1`; the LAN is
  opened only with `--allow-lan` (ADR-0007).
- **A central server later.** Several edge servers at one arena, or a
  public results service, would sync through our own append-only
  protocol, idempotent on `(node_id, local_seq)` (ADR-0003). How the
  public read path works is decided when it is designed.

### Consequences

- Good, because every platform with a browser can be a client, with no
  install.
- Good, because the event log survives a crashed or closed browser.
- Bad, because the operator's machine is a single point of failure until
  edge-to-edge sync exists.

### Confirmation

`apps/edge/src/server.test.ts` › `default bind-host is 127.0.0.1` and
`--bind-host 0.0.0.0 without --allow-lan is rejected`. Review: no
`navigator.serial` in `apps/` or `packages/`.
