<!--
  Authored for lool. Not ported from upstream.

  On the screens that wait for cards: the readers belong to another
  competition. Names it, and lets the operator move them here. A computer
  that may not switch (ADR-0007) gets the words and no button.
-->
<script lang="ts">
  import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import { t } from '#lib/i18n/index.ts';
  import Button from '#lib/ui/Button.svelte';

  let { competitionId }: { competitionId: string } = $props();

  const elsewhere = $derived(
    activeCompetition.initialized &&
      !activeCompetition.claiming &&
      activeCompetition.readerId !== undefined &&
      activeCompetition.readerId !== competitionId
  );
  let busy = $state(false);
  let error: string | null = $state(null);

  async function switchHere(): Promise<void> {
    busy = true;
    error = null;
    try {
      await activeCompetition.set(competitionId);
    } catch (e) {
      error = userMessage(e);
    } finally {
      busy = false;
    }
  }
</script>

{#if elsewhere}
  <div class="notice" role="alert" data-testid="readers-elsewhere">
    <p>
      {activeCompetition.readerId === null
        ? t('readers.none')
        : t('readers.elsewhere', { name: activeCompetition.reader?.name ?? '…' })}
      {#if !activeCompetition.canSwitch}{t('readers.onOperator')}{/if}
    </p>
    {#if activeCompetition.canSwitch}
      <Button onclick={() => void switchHere()} disabled={busy} data-testid="readers-switch">
        {t('readers.switch')}
      </Button>
    {/if}
    {#if error}<p class="error">{error}</p>{/if}
  </div>
{/if}

<style>
  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    margin-bottom: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-strong);
    border-left: 4px solid var(--mp, var(--accent));
    border-radius: var(--radius);
    background: var(--bg-elev);
    font-weight: 600;
  }
  p {
    margin: 0;
    flex: 1 1 14rem;
    overflow-wrap: anywhere;
  }
  .error {
    flex-basis: 100%;
    color: var(--dnf);
  }
</style>
