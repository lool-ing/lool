<!--
  Authored for lool. Not ported from upstream.

  StationClockView: set the clock of every control before a race. The
  organiser wakes a control with a card and lays it on the reader; "Ställ
  klockan" reads its code and clock, sets it to the competition clock
  (ADR-0009) and reads it back; "Läs klockan" only reads. Every check and
  set is an event on the edge (routes/stationClock.ts). A write the
  station never confirmed shows as unknown, never as set. The list shows
  each control done so far, by code, so the ones left are easy to see.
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
    type StationClockEntry,
  } from '#lib/api/client.ts';
  import { formatClockTime } from '@lool-ing/shared-types';
  import { clockRows, formatOffset, stateOf } from './station-clock.ts';

  interface Props {
    competitionId: string;
  }

  let { competitionId }: Props = $props();

  let entries = $state<StationClockEntry[]>([]);
  /** The competition clock's offset now; null until the list is loaded. */
  let clockOffsetMin = $state<number | null>(null);
  let last = $state<StationClockEntry | null>(null);
  // Busy while the list loads too: a late list must not replace a new entry.
  let busy = $state<'load' | 'check' | 'set' | null>('load');
  let error = $state<string | null>(null);
  let readerMode = $state(false);

  const rows = $derived(clockRows(entries, clockOffsetMin ?? last?.clock_offset_min ?? 0));
  const offset = (ms: number | null): string =>
    ms === null ? '—' : formatOffset(ms, currentLocale() === 'en' ? '.' : ',');

  async function run(action: 'check' | 'set'): Promise<void> {
    busy = action;
    error = null;
    try {
      const { reader_mode_unknown, ...entry } = await postStationClock(competitionId, action);
      readerMode = reader_mode_unknown;
      entries = [...entries, entry as StationClockEntry];
      last = entry as StationClockEntry;
    } catch (err) {
      const body = (err as { body?: { error?: string; reader_mode_unknown?: boolean } } | null)
        ?.body;
      // Only an answer that says how the reader is changes the warning.
      if (body?.reader_mode_unknown !== undefined) readerMode = body.reader_mode_unknown;
      last = null;
      const known: Record<string, string> = {
        station_asleep: t('clocks.asleep'),
        no_reader: t('clocks.noReader'),
        dst_gap: t('clocks.dstGap'),
      };
      error = known[body?.error ?? ''] ?? userMessage(err);
    } finally {
      busy = null;
    }
  }

  onMount(async () => {
    try {
      ({ entries, clock_offset_min: clockOffsetMin } = await listStationClocks(competitionId));
    } catch (err) {
      error = userMessage(err);
    } finally {
      busy = null;
    }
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
    <Button onclick={() => void run('set')} disabled={busy !== null} data-testid="clocks-set">
      {busy === 'set' ? t('clocks.setting') : t('clocks.set')}
    </Button>
    <Button
      variant="secondary"
      onclick={() => void run('check')}
      disabled={busy !== null}
      data-testid="clocks-check"
    >
      {busy === 'check' ? t('clocks.checking') : t('clocks.check')}
    </Button>
  </section>

  <div aria-live="polite">
    {#if error !== null}
      <div class="box err" data-testid="clocks-error">
        <Icon name="alert-triangle" size={18} />
        {error}
      </div>
    {:else if last !== null}
      {@const state = stateOf(last)}
      <div class="box {state === 'agrees' ? 'ok' : 'warn'}" data-testid="clocks-result">
        <strong>{t('clocks.control', { code: last.station_code })}</strong>
        {#if state === 'unknown'}
          {t('clocks.unknown')}
          {#if last.offset_ms !== null}{t('clocks.readBack', { offset: offset(last.offset_ms) })}{/if}
        {:else}
          {#if last.event_type === 'station_clock_set'}
            {t('clocks.wasSet', { before: offset(last.offset_before_ms) })}
          {/if}
          {t('clocks.now', { offset: offset(last.offset_ms) })}
          {state === 'agrees' ? t('clocks.agrees') : t('clocks.off')}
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
          {#each rows as row (row.code)}
            <tr data-testid="clocks-row">
              <td class="num">{row.code}</td>
              <td class="num">
                {row.set ? formatClockTime(row.set.at_ms, row.set.clock_offset_min) : '—'}
              </td>
              <td class="num">{row.set ? offset(row.set.offset_before_ms) : '—'}</td>
              <td class="num">
                {#if row.state === 'unknown'}
                  {t('clocks.state.unknown')}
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
  .box.ok {
    background: color-mix(in srgb, var(--ok) 12%, transparent);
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
</style>
