<!--
  Authored for lool. Not ported from upstream.

  StationClockView: set the clock of every control before a race. "Starta"
  runs the automatic mode (station-clock.ts autoSet): each control laid on
  the reader is set to the competition clock (ADR-0009), read back, and
  once it agrees the computer beeps and the row turns green; then it waits
  until the control is taken away. Anything unsure stops it, with no more
  writes and no beep. "Läs klockan" only reads. Every check
  and set is an event on the edge (routes/stationClock.ts). A write the
  station never confirmed shows as unknown, never as set. The list starts
  with the controls on the courses, so the ones left are easy to see.
  "Ny omgång" starts a new round: what came before shows as earlier, and a
  set more than a day old as due, so this round's progress is plain.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { t, currentLocale } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import {
    listStationClocks,
    postStationClock,
    probeStationClock,
    startStationClockRound,
    type StationClockEntry,
    type StationClockRound,
  } from '#lib/api/client.ts';
  import { formatClockTime } from '@lool-ing/shared-types';
  import {
    NOTHING_WRITTEN,
    autoSet,
    clockRows,
    codesDone,
    formatOffset,
    roleOf,
    stateOf,
    type AutoNote,
  } from './station-clock.ts';

  interface Props {
    competitionId: string;
  }

  let { competitionId }: Props = $props();

  let entries = $state<(StationClockEntry | StationClockRound)[]>([]);
  /** The competition clock's offset now; null until the list is loaded. */
  let clockOffsetMin = $state<number | null>(null);
  let courseCodes = $state<number[]>([]);
  let last = $state<StationClockEntry | null>(null);
  // Busy while the list loads too: a late list must not replace a new entry.
  let busy = $state<'load' | 'check' | 'round' | null>('load');
  /** Now on the edge's clock, each minute: a reading turns due as it ages.
   * The edge times every entry; this browser's clock may be wrong. */
  let edgeSkewMs = 0;
  let now = $state(Date.now());
  const edgeNow = (): number => Date.now() + edgeSkewMs;
  /** An edge time just given (a list, a new entry): measure the skew again. */
  function edgeSaid(ms: number): void {
    edgeSkewMs = ms - Date.now();
    now = ms;
  }
  let error = $state<string | null>(null);
  let readerMode = $state(false);
  /** Automatic mode asked to run, and its loop still running. */
  let auto = $state(false);
  let looping = $state(false);
  let note = $state<AutoNote | null>(null);
  /** Why the automatic mode stopped by itself. */
  let ended = $state<string | null>(null);
  let audio: AudioContext | null = null;

  const rows = $derived(
    clockRows(entries, clockOffsetMin ?? last?.clock_offset_min ?? 0, courseCodes, now)
  );
  const roundAt = $derived(
    entries.findLast((e) => e.event_type === 'station_clock_round_started')?.at_ms ?? null
  );
  /** 'i dag 16:17', 'i går 16:17', '2026-12-12 16:17' on the competition clock. */
  function dayTime(ms: number): string {
    const offsetMs = (clockOffsetMin ?? 0) * 60_000;
    const day = (x: number): number => Math.floor((x + offsetMs) / 86_400_000);
    const time = formatClockTime(ms, clockOffsetMin ?? 0).slice(0, 5);
    const ago = day(now) - day(ms);
    if (ago === 0) return t('clocks.today', { time });
    if (ago === 1) return t('clocks.yesterday', { time });
    const date = new Date(ms + offsetMs).toISOString().slice(0, 10);
    return t('clocks.onDay', { date, time });
  }
  const courseDone = $derived(codesDone(rows, courseCodes));
  /** 'Start 1', 'Kontroll 31'; a unit whose code was lost: 'Okänd enhet'. */
  const unitName = (code: number | null, mode: number | null | undefined): string =>
    code === null ? t('clocks.unitUnknown') : `${t(`clocks.role.${roleOf(mode)}`)} ${code}`;
  /** 'Kontroll 31, serienr 7' */
  const unitLabel = (e: StationClockEntry): string =>
    unitName(e.station_code, e.mode) +
    (e.serial_number == null ? '' : `, ${t('clocks.serial', { serial: e.serial_number })}`);
  const decimal = (): string => (currentLocale() === 'en' ? '.' : ',');
  const offset = (ms: number | null): string => (ms === null ? '—' : formatOffset(ms, decimal()));
  const seconds = (ms: number | null): string =>
    `${((ms ?? 0) / 1000).toFixed(1).replace('.', decimal())} s`;

  type ErrorBody = {
    error?: string;
    reader_mode_unknown?: boolean;
    entry?: StationClockEntry;
  };
  /** The edge's error code, 'failed' with no answer, or 'reader_mode' when
   * the reader's direct mode is unconfirmed: the warning changes only when
   * the answer says. */
  function errorCode(err: unknown): string {
    const body = (err as { body?: ErrorBody } | null)?.body;
    if (body?.reader_mode_unknown !== undefined) readerMode = body.reader_mode_unknown;
    return readerMode ? 'reader_mode' : body?.error || 'failed';
  }

  const known = (code: string): string | undefined =>
    ({
      station_asleep: t('clocks.asleep'),
      station_changed: t('clocks.changed'),
      not_written: t('clocks.notWritten'),
      no_reader: t('clocks.noReader'),
      several_readers: t('clocks.severalReaders'),
      clock_failed: t('clocks.readFailed'),
      no_serial: t('clocks.noSerial'),
    })[code];

  /** A check or set: its entry, or an error code (see AutoDeps). */
  async function send(
    action: 'check' | 'set',
    expect?: { serial: number; clockOffsetMin: number }
  ): Promise<StationClockEntry | string> {
    try {
      const { reader_mode_unknown, clock_offset_min_now, ...answer } = await postStationClock(
        competitionId,
        action,
        expect
      );
      const entry = answer as StationClockEntry;
      readerMode = reader_mode_unknown;
      entries = [...entries, entry];
      edgeSaid(entry.at_ms);
      last = entry;
      error = null;
      const now = clock_offset_min_now ?? entry.clock_offset_min;
      if (now !== entry.clock_offset_min || (clockOffsetMin !== null && now !== clockOffsetMin)) {
        // This one, or those set before, were set to another competition clock.
        clockOffsetMin = now;
        error = t('clocks.offsetChanged');
        return 'offset_changed';
      }
      return reader_mode_unknown ? 'reader_mode' : entry;
    } catch (err) {
      const code = errorCode(err);
      const body = (err as { body?: ErrorBody } | null)?.body;
      last = null;
      if (NOTHING_WRITTEN.has(code) && auto) error = null; // the note says what to do
      else if (body?.error === 'offset_changed') {
        clockOffsetMin = (body as { clock_offset_min?: number }).clock_offset_min ?? clockOffsetMin;
        error = t('clocks.offsetChanged');
      } else if (body?.error === 'log_failed' && body.entry) {
        error = t('clocks.logFailed', { unit: unitName(body.entry.station_code, body.entry.mode) });
      } else error = known(body?.error ?? '') ?? userMessage(err);
      return code;
    }
  }

  async function check(): Promise<void> {
    busy = 'check';
    await send('check');
    busy = null;
  }

  async function newRound(): Promise<void> {
    busy = 'round';
    try {
      const round = await startStationClockRound(competitionId);
      entries = [...entries, round];
      edgeSaid(round.at_ms);
      last = ended = error = null;
    } catch (err) {
      error = userMessage(err);
    } finally {
      busy = null;
    }
  }

  function beep(): void {
    if (!audio) return;
    const tone = audio.createOscillator();
    tone.frequency.value = 1760;
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.15);
  }

  async function start(): Promise<void> {
    // A browser starts sound only from a click, so the beep is made ready here.
    try {
      audio ??= new AudioContext();
      void audio.resume();
    } catch {
      audio = null; // no sound: the green row and the text say it
    }
    // The run's competition clock, fresh: every set is checked against it.
    // `auto` first, so leaving the screen during the load stops the run.
    auto = true;
    busy = 'load';
    ended = error = note = last = null;
    const runOffset = (await load()) ? clockOffsetMin : null;
    if (runOffset === null || !auto) {
      auto = false;
      return;
    }
    looping = true;
    const end = await autoSet({
      set: (serial) => send('set', { serial, clockOffsetMin: runOffset }),
      probe: async (done) => {
        try {
          const { reader_mode_unknown, ...probe } = await probeStationClock(competitionId, done);
          if (probe.event_type) {
            // A unit set this run no longer agrees: the edge recorded it.
            entries = [...entries, probe as StationClockEntry];
            edgeSaid(probe.at_ms!);
            last = probe as StationClockEntry;
          }
          readerMode = reader_mode_unknown;
          if (readerMode) return 'reader_mode';
          // A recorded read also says the competition clock after it.
          const now = probe.clock_offset_min_now ?? probe.clock_offset_min;
          if (clockOffsetMin !== null && now !== clockOffsetMin) {
            // The units set this run were set to another competition clock.
            clockOffsetMin = now;
            error = t('clocks.offsetChanged');
            return 'offset_changed';
          }
          if (probe.serial_number == null) return 'no_serial';
          const { serial_number: serial, offset_ms, uncertainty_ms } = probe;
          return { serial, offset_ms, uncertainty_ms };
        } catch (err) {
          const body = (err as { body?: ErrorBody } | null)?.body;
          if (body?.error === 'log_failed' && body.entry) {
            error = t('clocks.logFailed', { unit: unitName(body.entry.station_code, body.entry.mode) });
          }
          return errorCode(err);
        }
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      running: () => auto,
      note: (n) => (note = n),
      done: beep,
    });
    auto = looping = false;
    note = null;
    if (end === 'idle') ended = t('clocks.autoIdle');
    else if (end !== 'stopped') {
      ended = t('clocks.autoStopped');
      if ('error' in end && end.error === 'done_changed' && end.entry) {
        const unit = unitName(end.entry.station_code, end.entry.mode);
        error = t('clocks.doneChanged', { unit });
      } else if ('error' in end) error ??= known(end.error) ?? null;
    }
  }

  /** Whether the list loaded. */
  async function load(): Promise<boolean> {
    try {
      let nowMs: number | undefined;
      ({
        entries,
        clock_offset_min: clockOffsetMin,
        course_controls: courseCodes,
        now_ms: nowMs,
      } = await listStationClocks(competitionId));
      edgeSaid(nowMs ?? Date.now());
      return true;
    } catch (err) {
      error = userMessage(err);
      return false;
    } finally {
      busy = null;
    }
  }

  onMount(() => {
    // Hidden or left: stop, so the reader goes back to reading cards.
    const hidden = (): void => {
      if (document.hidden) auto = false;
    };
    document.addEventListener('visibilitychange', hidden);
    void load();
    const tick = setInterval(() => (now = edgeNow()), 60_000);
    return () => {
      clearInterval(tick);
      auto = false;
      document.removeEventListener('visibilitychange', hidden);
      void audio?.close();
    };
  });
</script>

<div class="clocks" data-testid="clocks-view">
  <header>
    <h1 class="h0">{t('clocks.title')}</h1>
    <p class="muted">{t('clocks.hint')}</p>
  </header>

  <section class="box info">
    <ol class="steps">
      <li>{t('clocks.step1')}</li>
      <li>{t('clocks.step2')}</li>
      <li>{t('clocks.step3')}</li>
    </ol>
  </section>

  <section class="actions">
    {#if looping}
      <Button onclick={() => (auto = false)} disabled={!auto} data-testid="clocks-stop">
        {auto ? t('clocks.stop') : t('clocks.stopping')}
      </Button>
    {:else}
      <Button onclick={() => void start()} disabled={busy !== null} data-testid="clocks-start">
        {t('clocks.start')}
      </Button>
    {/if}
    <Button
      variant="secondary"
      onclick={() => void check()}
      disabled={busy !== null || looping}
      data-testid="clocks-check"
    >
      {busy === 'check' ? t('clocks.checking') : t('clocks.check')}
    </Button>
    <Button
      variant="secondary"
      onclick={() => void newRound()}
      disabled={busy !== null || looping}
      data-testid="clocks-round"
    >
      {t('clocks.newRound')}
    </Button>
  </section>

  <div aria-live="polite">
    {#if looping}
      <div class="box info" data-testid="clocks-auto">
        <strong>{t('clocks.autoOn')}</strong>
        {#if note?.kind === 'swap'}
          {t('clocks.autoSwap', { unit: unitName(note.entry.station_code, note.entry.mode) })}
        {:else if note?.kind === 'adjust'}
          {t('clocks.autoAdjust')}
        {:else}
          {t('clocks.autoPlace')}
        {/if}
      </div>
    {:else if ended !== null}
      <div class="box warn" data-testid="clocks-ended">
        <Icon name="alert-triangle" size={18} />
        {ended}
      </div>
    {/if}
    {#if error !== null}
      <div class="box err" data-testid="clocks-error">
        <Icon name="alert-triangle" size={18} />
        {error}
      </div>
    {:else if last !== null}
      {@const state = stateOf(last)}
      <div class="box {state === 'agrees' ? 'ok' : 'warn'}" data-testid="clocks-result">
        <strong>{unitLabel(last)}:</strong>
        {#if last.event_type === 'station_clock_set' && last.outcome !== 'set'}
          {#if last.outcome === 'unverified'}
            {t('clocks.unverified')}
          {:else if last.found_serial_number !== undefined}
            {t('clocks.swapped', { serial: last.found_serial_number })}
          {:else}
            {t('clocks.unknown')}
            {#if last.offset_ms !== null}{t('clocks.readBack', {
                offset: offset(last.offset_ms),
              })}{/if}
          {/if}
        {:else}
          {#if last.event_type === 'station_clock_set'}
            {t('clocks.wasSet', { before: offset(last.offset_before_ms) })}
          {/if}
          {#if last.offset_ms === null}
            {t('clocks.unreadable')}
          {:else}
            {t('clocks.now', {
              offset: offset(last.offset_ms),
              within: seconds(last.uncertainty_ms),
            })}
            {#if state === 'agrees'}
              {last.event_type === 'station_clock_set' ? t('clocks.confirmed') : t('clocks.agrees')}
            {:else}
              {state === 'off' ? t('clocks.off') : t('clocks.unsure')}
            {/if}
          {/if}
        {/if}
      </div>
    {/if}
    {#if readerMode}
      <div class="box warn" data-testid="clocks-reader-mode">
        <Icon name="alert-triangle" size={18} />
        {t('clocks.readerMode')}
      </div>
    {/if}
  </div>

  <section>
    <h2 class="h1">{t('clocks.done', { count: rows.length })}</h2>
    {#if courseCodes.length > 0}
      <p data-testid="clocks-progress">
        {t('clocks.progress', { done: courseDone, total: courseCodes.length })}
        {#if roundAt !== null}
          <span class="muted">{t('clocks.roundSince', { when: dayTime(roundAt) })}</span>
        {/if}
      </p>
    {/if}
    {#if rows.length === 0}
      <p class="muted">{t('clocks.none')}</p>
    {:else}
      <table class="tbl" data-testid="clocks-list">
        <thead>
          <tr>
            <th>{t('clocks.col.code')}</th>
            <th>{t('clocks.col.setAt')}</th>
            <th>{t('clocks.col.before')}</th>
            <th>{t('clocks.col.now')}</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as row (row.key)}
            <tr data-testid="clocks-row" class:ok={row.state === 'agrees'} class:due={row.state === 'due'}>
              <td class="num">
                {row.code !== null && roleOf(row.mode) === 'control'
                  ? row.code
                  : unitName(row.code, row.mode)}
                {#if row.serial !== null}
                  <span class="unit">{t('clocks.serial', { serial: row.serial })}</span>
                {/if}
              </td>
              <td class="num">
                {row.set ? dayTime(row.set.at_ms) : '—'}
              </td>
              <td class="num">{row.set ? offset(row.set.offset_before_ms) : '—'}</td>
              <td class="num">
                {#if row.state === 'earlier'}
                  {t('clocks.state.earlier', { when: dayTime(row.at_ms) })}
                {:else if row.state === 'unknown' || row.state === 'todo'}
                  {t(`clocks.state.${row.state}`)}
                {:else}
                  {offset(row.offset_ms)}, {t(`clocks.state.${row.state}`)}
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      <p class="muted">{t('clocks.legend')}</p>
    {/if}
  </section>
</div>

<style>
  .clocks {
    display: flex;
    flex-direction: column;
    gap: 24px;
    max-width: 800px;
  }
  .muted {
    color: var(--fg-muted);
  }
  .h0 {
    margin: 0;
    font-size: var(--fs-display);
    font-weight: 600;
  }
  .h1 {
    margin: 0 0 8px;
    font-size: var(--fs-heading);
    font-weight: 600;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .box {
    border-radius: var(--radius);
    padding: 12px 16px;
  }
  .box.info {
    background: var(--bg-elev);
    border: 1px solid var(--border);
  }
  tr.due {
    background: var(--mp-soft);
    color: var(--mp-fg);
  }
  .box.ok,
  tr.ok {
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .box.ok {
    border: 1px solid var(--ok);
  }
  .box.warn {
    border: 1px solid var(--mp);
    background: var(--mp-soft);
    color: var(--mp-fg);
  }
  .box.err {
    border: 1px solid var(--dnf);
    background: var(--dnf-soft);
    color: var(--fg);
  }
  .box + .box {
    margin-top: 8px;
  }
  .steps {
    margin: 0;
    padding-left: 24px;
  }
  .tbl {
    width: 100%;
    border-collapse: collapse;
  }
  .tbl th {
    text-align: left;
    padding: 6px 8px;
    border-bottom: 2px solid var(--border);
    font-weight: 600;
    color: var(--fg-muted);
  }
  .tbl td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .unit {
    display: block;
    color: var(--fg-muted);
  }
</style>
