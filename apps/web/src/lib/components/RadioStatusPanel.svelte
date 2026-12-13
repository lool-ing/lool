<!--
  Authored for lool. Not ported from upstream.

  Radio-control status where the readout operator works: one line per radio
  control with OK / Få stämplingar / Tyst as text plus an icon, a date
  warning when ROC rows carry another date, and "senast hörd". Shown while
  ROC input is on or a radio gateway's serial port is listened to (one line
  per port). Polls the edge every 10 s; the watchdog itself lives
  server-side (integrations/roc/watchdog.ts). A speaker view is a later task.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { getRadioStatus } from '#lib/api/client.ts';
  import type { RadioControlStatus, RadioStatus } from '@lool-ing/shared-types';
  import {
    baselineKey,
    latestOnly,
    radioPanelShown,
    radioSerialViews,
    rocLinkProblem,
    sortedRadioViews,
  } from '#lib/screens/radio-status.ts';

  interface Props {
    competitionId: string;
  }

  let { competitionId }: Props = $props();

  const STATE_ICON: Record<RadioControlStatus['state'], IconName> = {
    ok: 'check',
    few: 'alert-triangle',
    silent: 'x',
  };

  const POLL_MS = 10_000;
  let status = $state<RadioStatus | null>(null);
  let failed = $state(false);

  /** Only the latest request may set the status: a late answer for the
   * competition the operator left (or an older poll) is ignored. */
  const request = latestOnly();

  async function load(): Promise<void> {
    const isCurrent = request();
    try {
      const next = await getRadioStatus(competitionId);
      if (!isCurrent()) return;
      status = next;
      failed = false;
    } catch {
      if (isCurrent()) failed = true;
    }
  }

  $effect(() => {
    void competitionId;
    status = null; // never show the previous competition's controls
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  });

  onDestroy(() => {
    status = null;
  });

  const views = $derived(status ? sortedRadioViews(status) : []);
  const rocOn = $derived(status?.settings.enabled === true);
  const baseline = $derived(status && rocOn ? baselineKey(status) : null);
  const ports = $derived(status ? radioSerialViews(status) : []);
  const linkProblem = $derived(status ? rocLinkProblem(status) : null);
</script>

{#if status && radioPanelShown(status)}
  <section class="radio" data-testid="radio-panel" aria-label={t('radio.title')}>
    <header class="head">
      <h3>{t('radio.title')}</h3>
      <span class="muted">
        {#if linkProblem}
          <span data-testid="radio-link-problem"><Icon name="x" size={16} /> {t('radio.linkProblem')}</span>
        {:else if failed}
          <span><Icon name="x" size={16} /> {t('radio.loadError')}</span>
        {:else if rocOn}
          <span><Icon name="check" size={16} /> {t('radio.linkOk')}</span>
        {/if}
      </span>
    </header>
    {#if ports.length > 0}
      <ul>
        {#each ports as p (p.path)}
          <li data-testid="radio-serial" data-state={p.connected ? 'ok' : 'silent'}>
            <span class="code">{t('radio.serial.name', { port: p.path })}</span>
            <span class="state">
              <Icon name={p.connected ? 'check' : 'x'} size={16} />
              {t(p.connected ? 'radio.serial.connected' : 'radio.serial.notConnected')}
            </span>
            {#each p.warnings as w (w.key)}
              <span class="state" data-testid="radio-serial-warning">
                <Icon name="alert-triangle" size={16} />
                {t(w.key, { n: w.n })}
              </span>
            {/each}
            <span class="when muted">
              {p.lastPunch === null
                ? t('radio.serial.noPunch')
                : t('radio.serial.lastPunch', { time: p.lastPunch })}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if baseline}
      <p class="baseline muted" data-testid="radio-baseline">
        {t(baseline.key, { id: baseline.id })}
      </p>
    {/if}
    {#if views.length === 0}
      <p class="empty">{t('radio.none')}</p>
    {:else}
      <ul>
        {#each views as v (v.key)}
          <li data-testid="radio-control" data-state={v.state} data-code={v.code}>
            <span class="code">{t(v.nameKey, { code: v.code })}</span>
            <span class="state">
              <Icon name={STATE_ICON[v.state]} size={16} />
              {t(v.labelKey)}
            </span>
            {#if v.dateWarnings > 0}
              <span class="state" data-testid="radio-date-warning">
                <Icon name="alert-triangle" size={16} />
                {t('radio.dateWarning', { n: v.dateWarnings })}
              </span>
            {/if}
            {#if v.siacProblem}
              <span class="state" data-testid="radio-siac-problem">
                <Icon name="alert-triangle" size={16} />
                {t('radio.siacProblem', { what: t(v.nameKey, { code: v.code }), other: v.otherPct, siac: v.siacPct })}
              </span>
            {/if}
            <span class="when muted">
              {#if v.lastHeard === null}
                {t('radio.neverHeard')}
              {:else}
                {t('radio.lastHeard', { time: v.lastHeard, min: v.agoMin })}
              {/if}
              {#if v.delayText}
                · {t('radio.delay', { text: v.delayText })}
              {/if}
              {#if v.coverageText}
                · {t('radio.coverage', { text: v.coverageText })}
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  .radio {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
    font-size: 16px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 600;
  }
  .muted {
    color: var(--fg-muted);
  }
  .baseline {
    margin: 0;
    padding: 8px 16px;
    font-size: 14px;
    border-bottom: 1px solid var(--border);
  }
  .empty {
    margin: 0;
    padding: 12px 16px;
    color: var(--fg-muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    padding: 10px 16px;
    min-height: 44px;
    border-bottom: 1px solid var(--border);
    border-left: 4px solid var(--ok);
  }
  li[data-state='few'] {
    border-left-color: var(--mp);
  }
  li[data-state='silent'] {
    border-left-color: var(--dnf);
  }
  .code {
    font-weight: 700;
  }
  .state {
    font-weight: 600;
  }
  .when {
    flex-basis: 100%;
    font-size: 14px;
  }
</style>
