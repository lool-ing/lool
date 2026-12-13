# ⅃ooL edge server

Self-contained Node.js binary that runs an orienteering competition on a
Linux laptop and serves the web app to the secretariat over the LAN. It
reads SPORTident cards (SI5, SI6, SI8, SI9, SI10, SI11, SIAC) through a
BSM7/8-USB station, prints receipts on thermal printers, imports and
exports IOF XML 3.0, looks runners up in Eventor and talks to MeOS over
MIP/MOP.

## Install

**Prerequisites:** Node.js 26 or later, Linux (Debian/Ubuntu/Fedora/Arch all work).
The binary uses `better-sqlite3` (prebuilt native binding) and `serialport`
(also prebuilt) so there's no toolchain requirement.

```bash
npm install -g <path-to-lool-tarball>.tgz
```

Verify:

```bash
lool --help
```

## Run

```bash
lool --port 3000 \
       --db-path ~/.local/share/lool/lool.db \
       --backup-dir ~/.local/share/lool/backups
```

Then open <http://localhost:3000/> in Chrome or Edge. The SvelteKit SPA is
served by the same Fastify process that handles REST + WebSocket; no
separate dev server is needed in production.

The bin loads `~/.env.lool` (API keys, `LOOL_*` settings) at start;
variables already set in the environment win.

## CLI flags

| Flag                  | Default        | Purpose                                                             |
| --------------------- | -------------- | ------------------------------------------------------------------- |
| `--port <int>`        | `3000`         | HTTP server port.                                                   |
| `--bind-host <host>`  | `127.0.0.1`    | Listen host. Use `0.0.0.0` + `--allow-lan` to expose to LAN.        |
| `--db-path <path>`    | `./lool.db`    | SQLite database file (auto-created with WAL + migrations).          |
| `--backup-dir <path>` | `./backups`    | Daily SQLite snapshot directory (last 7 kept).                      |
| `--retention-days N`  | `30`           | PII scrub age in days.                                              |
| `--serial <p>`        | `/dev/ttyUSB0` | SerialPort device path for the SI reader. Ignored if `--no-bridge`. |
| `--no-bridge`         | (off)          | Skip the SI bridge attach. Useful for UI dev + smoke tests.         |
| `--competition-id ID` | (config table) | Boot with this competition as active.                               |
| `--allow-lan`         | (off)          | Permit non-loopback `--bind-host` values.                           |
| `--help`, `-h`        |                | Show usage.                                                         |

Environment variables:

| Variable                    | Effect                                                          |
| --------------------------- | --------------------------------------------------------------- |
| `LOOL_DEV=1`                | Enables `/api/__dev/*` + `/api/__admin/*` operator endpoints.   |
| `LOOL_PRINTER`              | `cups` (default), `stdout` (dev), `direct` (ESC/POS via USB).   |
| `LOOL_CUPS_QUEUE`           | CUPS queue name when `LOOL_PRINTER=cups` (default Star TSP143). |
| `LOOL_PRINTER_TYPE`         | `star` (default), `epson`, `brother` — direct ESC/POS dialect.  |
| `LOOL_PRINTER_DEVICE`       | Direct: `/dev/usb/lp0` or `tcp://<ip>:9100`; unset probes USB.  |
| `LOOL_GUESS_RECEIPT_LAYOUT` | `scoreboard`: guess receipt times as a picture (direct only).   |
| `LOOL_NODE_ID`              | Override the auto-generated node id.                            |

## Hardware setup

### SPORTident BSM7/8-USB reader

1. Install the bundled udev rule (grants the `dialout` group access to
   the reader without root):

   ```bash
   sudo cp "$(npm prefix -g)/lib/node_modules/@lool-ing/edge/udev/99-lool-sportident.rules" \
           /etc/udev/rules.d/
   sudo udevadm control --reload-rules
   ```

2. Add your operator user to the `dialout` group, then log out + back in:

   ```bash
   sudo usermod -aG dialout $USER
   ```

3. Plug in the reader. Verify enumeration:

   ```bash
   ls /dev/ttyUSB*
   ```

   You should see `/dev/ttyUSB0` (or `1`, `2`, ... if multiple readers are
   plugged in). Pass `--serial /dev/ttyUSBn` to pick a specific one.

### Thermal printer (Star TSP143 / Epson TM-T20 / Brother PJ-7)

The default printer pipeline is CUPS. Install your printer in the
system's CUPS dialog (`localhost:631` → Add Printer) and the receipt
templates flow through `lp` like any other CUPS device.

For direct ESC/POS over `/dev/usb/lp*` (no CUPS):

1. Add your user to the `lp` group, then log out + back in:

   ```bash
   sudo usermod -aG lp $USER
   ```

2. Plug in the printer. Verify:

   ```bash
   ls /dev/usb/lp*
   ```

3. Launch with `LOOL_PRINTER=direct lool ...`.

## Restart-safe deployment via systemd

The tarball ships a user-scope systemd unit example. Install:

```bash
mkdir -p ~/.config/systemd/user
cp "$(npm prefix -g)/lib/node_modules/@lool-ing/edge/systemd/lool.service" \
   ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now lool
systemctl --user status lool
```

The unit restarts on crash (`Restart=on-failure`, `RestartSec=5s`), so a
SQLite WAL hiccup or a stuck SI bridge doesn't take down the event.
Journal output is available via `journalctl --user -u lool -f`.

### Logs

The server logs to stdout; under the unit that is the journal. Each
request's line has the client's IP address, kept for security and
traceability (ADR-0006) for 90 days. journald sets retention for the
whole machine, so set it once:

```bash
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nMaxRetentionSec=90day\n' |
  sudo tee /etc/systemd/journald.conf.d/lool.conf
sudo systemctl restart systemd-journald
```

journald removes whole journal files, so a line can outlive 90 days by
the length of one file. When a competition goes on evidence hold, export
the log of its days next to the pinned snapshot, private, and delete it
when the hold is released:

```bash
journalctl --user -u lool --since 2026-10-17 --until 2026-10-19 \
  > ~/.local/share/lool/backups/lool-log-2026-10-17.txt
chmod 600 ~/.local/share/lool/backups/lool-log-2026-10-17.txt
```

Run from a terminal, the log goes to the terminal and is not kept.

## Secrets

The Eventor API key, the MeOS password, the cookie secret that signs
event-code cookies and each competition's liveresultat password are kept
in `secrets.json` next to the database (`--db-path`'s directory), mode
0600, never in the database. An environment variable of the same name
(`EVENTOR_API_KEY`, `MEOS_PASSWORD`, `LOOL_COOKIE_SECRET`) wins over the
file.

- A first start with no database creates the file.
- A database without its `secrets.json` (or with one that cannot be
  read) does not start: the error names both paths. Restore the file from
  the backup you took with the database. If it is lost, create an empty
  one (`echo '{}' > secrets.json && chmod 600 secrets.json`): a new cookie
  secret is made, helpers enter their event codes again, and the keys and
  passwords must be entered again in the settings.
- A `secrets.json` other users can read does not start either; the error
  gives the `chmod 600` that fixes it.
- MeOS (`/mip`, `/mop`) answers only the operator machine until a MeOS
  password is set. "Tillåt MeOS utan lösenord" (or
  `MEOS_ALLOW_WITHOUT_PASSWORD=true`) opens it to the whole LAN without
  one; the server warns about it at start. That choice is a setting in
  the database, not a secret.

## Backups

`scheduleDailyBackup` runs the SQLite online-backup API (`better-sqlite3`'s
`db.backup()`) at local midnight, writing one snapshot per day to
`--backup-dir`. The last 7 snapshots are retained; older ones are pruned.

Run a one-off backup via the operator endpoint
(`LOOL_DEV=1` required):

```bash
curl -X POST http://127.0.0.1:3000/api/__admin/run-backup-now
```

The snapshots hold no credentials: back up `secrets.json` yourself, or
enter the keys and passwords again after a restore.

## Privacy

Competitor names, clubs and birth years, and hired-card contacts, are
scrubbed 30 days after a competition's date. A protest and an appeal
normally fit in that time: SOFT TR 10.3 gives 14 days per instance
(organiser → SOFT → Riksidrottsnämnden), and a deadline can be extended.
For a longer case the secretariat puts the competition on evidence hold
(Tävlingsinfo → Bevara personuppgifter, with a reason): the scrub skips
it until the hold is released by hand, and the daily backup pins one
snapshot per hold, `lool.db.held-YYYY-MM-DD-<competition id>-<hold time>`,
that is never overwritten or pruned. A snapshot is the whole database, so
it also keeps every other competition's personal data as of that day;
delete it once the case is closed.

The scrub is pseudonymisation, not anonymisation: card numbers, results
and the event log stay, and a card number can be looked up again in the
national runner list. A runner with protected identity (skyddad
identitet) is flagged in the runner edit screen; every public output then
shows "Skyddad identitet" without club or Eventor id.

Run a one-off scrub:

```bash
curl -X POST http://127.0.0.1:3000/api/__admin/run-retention-now
```

**Recommended: encrypt the laptop disk.** New `card_read` events no
longer carry the card holder data (ADR-0006), but events stored before
that keep the `card_holder` record (the name and details the card owner
programmed onto the card), even after the 30-day scrub anonymises the
competitor row.
This residual exposure is documented in
[ADR-0006](../../docs/decisions/0006-personal-data.md).
Full-disk encryption (LUKS on Linux, FileVault on macOS, BitLocker on
Windows) is the correct mitigation for the "laptop lost / stolen /
borrowed" threat model.

## Troubleshooting

| Symptom                                      | Likely cause + fix                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `lool` not on PATH after install             | Confirm `$(npm prefix -g)/bin` is on PATH; some systems use `~/.npm-global/bin`.                                 |
| `/dev/ttyUSB0` permission denied             | User not in `dialout` group, or udev rule not loaded. Re-run the udev setup + log out/in.                        |
| `Cannot lock port` on bridge startup         | Another process (or a stale `lool`) is holding the SerialPort. `lsof /dev/ttyUSB0`; kill the holder.             |
| Reader plugged in but `card_inserted` silent | Wrong reader path. Check `journalctl --user -u lool -f` for `SI bridge open failed` and pass `--serial`.         |
| Thermal printer prints garbage               | Wrong CUPS driver. Re-install the printer with the Star/Epson/Brother CUPS driver, or set `LOOL_PRINTER=direct`. |
| `EACCES /dev/usb/lp0` on direct print        | User not in `lp` group. Re-run the printer setup + log out/in.                                                   |
| Database locked / WAL warning                | Another `lool` is running against the same DB. Stop the other process first.                                     |

## Source + license

AGPL-3.0-or-later application code. The `@lool-ing/sportident` package
([lool-ing/sportident](https://github.com/lool-ing/sportident), bundled
into this binary via tsup `noExternal`) is MIT-licensed; the
upstream port from allestuetsmerweh/sportident.js carries its original
attribution headers. See `NOTICE.md` in this directory for the cumulative
third-party attribution.
