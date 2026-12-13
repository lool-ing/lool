<!--
  Authored for lool. Not ported from upstream.

  Per-class results table. The .new accent-soft flash lives here (4s fade). The parent ResultsView tracks
  which competitor_ids should flash + when, and passes the Set through.

  Sort + status logic lives server-side (apps/edge/src/projection/*) so the
  Svelte side just renders. Empty state matches the sketch copy.
-->
<script lang="ts">
  import { t } from '#lib/i18n/index.ts';
  import StatusPill from '#lib/ui/StatusPill.svelte';
  import { resultRowCells } from '#lib/screens/readout-types.ts';
  import type { SoftStatus } from '@lool-ing/shared-types';

  interface ResultRow {
    competitor_id: string;
    name: string;
    club: string | null;
    status: 'PEND' | 'OK' | 'MP' | 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX';
    elapsed_time_ms: number | null;
    place: number | null;
    behind_leader_ms: number | null;
    /** SOFT's name for the status (TA till TR 7.8.2), set by the edge. */
    soft_status: SoftStatus;
  }

  interface Props {
    rows: ResultRow[];
    /** competitor_ids whose row should flash with .new for ~4s. */
    flashIds: Set<string>;
  }

  let { rows, flashIds }: Props = $props();
</script>

<table class="res-table" data-testid="results-table">
  <thead>
    <tr>
      <th>{t('res.place')}</th>
      <th>{t('res.name')}</th>
      <th>{t('res.club')}</th>
      <th style="text-align: right;">{t('res.time')}</th>
      <th>{t('res.status')}</th>
    </tr>
  </thead>
  <tbody>
    {#each rows as r (r.competitor_id)}
      {@const cells = resultRowCells(r)}
      <tr
        class:pend={r.status === 'PEND'}
        class:new={flashIds.has(r.competitor_id)}
        data-testid="results-row"
      >
        <td class="plc">{cells.place}</td>
        <td class="name" data-testid="results-row-name">{r.name}</td>
        <td class="club">{r.club ?? ''}</td>
        <td class="tm">{cells.time}</td>
        <td>
          <StatusPill
            status={r.status}
            label={cells.label}
            tooltip={false}
            small
          />
        </td>
      </tr>
    {/each}
    {#if rows.length === 0}
      <tr>
        <td colspan="5" class="empty">{t('res.empty')}</td>
      </tr>
    {/if}
  </tbody>
</table>

<style>
  .res-table {
    width: 100%;
    border-collapse: collapse;
    background: var(--bg-elev);
    border-radius: var(--radius-lg);
    overflow: hidden;
    box-shadow: var(--shadow-sm);
  }
  .res-table th,
  .res-table td {
    padding: 14px 18px;
    text-align: left;
    border-bottom: 1px solid var(--border);
  }
  .res-table th {
    font-size: var(--fs-label);
    color: var(--fg-muted);
    font-weight: 600;
    background: var(--bg-sunken);
  }
  .res-table td.plc {
    font-family: var(--font-mono);
    font-weight: 600;
    font-size: 16px;
    width: 60px;
  }
  .res-table td.name {
    font-weight: 500;
  }
  .res-table td.tm {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 15px;
    text-align: right;
    width: 120px;
  }
  .res-table td.club {
    color: var(--fg-muted);
    font-size: 14px;
  }
  .res-table tr.pend td {
    color: var(--fg-muted);
  }
  /* A new row: the neutral flash of the readout history, not green. */
  .res-table tr.new td {
    animation: flashRow 4s ease-out;
  }
  @keyframes flashRow {
    0% {
      background: var(--bg-sunken);
    }
    100% {
      background: var(--bg-elev);
    }
  }
  /* The bar sits on the first cell only. */
  .res-table tr.new td:first-child {
    animation-name: flashRowFirst;
  }
  @keyframes flashRowFirst {
    0% {
      background: var(--bg-sunken);
      box-shadow: inset 3px 0 0 var(--fg);
    }
    100% {
      background: var(--bg-elev);
      box-shadow: inset 0 0 0 var(--fg);
    }
  }
  .empty {
    text-align: center;
    padding: 40px;
    color: var(--fg-muted);
  }
  @media (max-width: 1024px) {
    .res-table th,
    .res-table td {
      padding: 10px 12px;
    }
    .res-table td.name,
    .res-table td.club {
      overflow-wrap: anywhere;
    }
    .res-table td.tm,
    .res-table td.plc {
      white-space: nowrap;
    }
  }
</style>
