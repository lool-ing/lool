<!--
  Authored for lool. Not ported from upstream.

  One line telling whether Eventor works: key missing, cache fresh or
  stale, not fetched, fetching or failed with the reason. Icon plus words,
  never colour alone (ADR-0011 rules 5 and 7). The refresh button shows on
  the operator machine once a key is set, and always fetches.
-->
<script lang="ts">
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import { t } from '../i18n/index.ts';
  import {
    getEventorStatus,
    refreshEventorStatus,
    triggerEventorRefresh,
  } from '../stores/eventorStatus.svelte.ts';

  const status = $derived(getEventorStatus());

  $effect(() => {
    void refreshEventorStatus();
  });

  const fetching = $derived(status.state === 'fetching');
  $effect(() => {
    if (!fetching) return;
    const timer = setInterval(() => void refreshEventorStatus(), 2000);
    return () => clearInterval(timer);
  });

  const label = $derived.by(() => {
    const s = status;
    if (s.state === 'ready' && s.ageDays !== null)
      return t('settings.eventor.ready', { days: s.ageDays });
    if (s.state === 'stale') return t('settings.eventor.stale');
    if (s.state === 'not_fetched') return t('settings.eventor.not_fetched');
    if (s.state === 'failed')
      return t('settings.eventor.failed', { reason: t(`settings.eventor.error.${s.error}`) });
    if (s.state === 'no_key') return t('settings.eventor.no_key');
    if (s.state === 'fetching') return t('settings.eventor.fetching');
    return t('settings.eventor.unknown');
  });
  const ok = $derived(status.state === 'ready');
  const bad = $derived(status.state === 'failed' || status.state === 'no_key');
</script>

<div class="status" data-testid="eventor-status-row">
  <span class="ico" class:ok class:bad aria-hidden="true">
    <Icon name={ok ? 'check' : bad ? 'alert-triangle' : 'info'} size={18} />
  </span>
  <span class="label" data-testid="eventor-status-label">{label}</span>
  {#if status.can_refresh}
    <Button
      variant="ghost"
      disabled={fetching}
      onclick={() => void triggerEventorRefresh()}
      data-testid="eventor-refresh-btn"
    >
      {t('settings.eventor.refreshButton')}
    </Button>
  {/if}
</div>

<style>
  .status {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    flex-wrap: wrap;
    min-height: var(--hit);
  }
  .label {
    font-size: var(--fs-label);
    color: var(--fg);
    flex: 1;
    min-width: 0;
  }
  .ico {
    display: inline-flex;
    color: var(--fg-muted);
  }
  .ico.ok {
    color: var(--ok);
  }
  .ico.bad {
    color: var(--dnf);
  }
</style>
