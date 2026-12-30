<!--
  Authored for lool. Not ported from upstream.

  On the screens that wait for cards: the readers belong to another
  competition. Names it, and lets the operator move them here. A computer
  that may not switch (ADR-0007) gets the words and no button.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import { t } from '#lib/i18n/index.ts';
  import Button from '#lib/ui/Button.svelte';

  let { competitionId }: { competitionId: string } = $props();

  const readerId = $derived(activeCompetition.readerId);
  const elsewhere = $derived(readerId !== undefined && readerId !== competitionId);
  /** Not known where they are: only a known mismatch is still said. */
  const lost = $derived(activeCompetition.readerLost && !elsewhere);
  let box: HTMLElement | null = null;
  let busy = $state(false);
  let moved = $state(false);
  const here = $derived(moved && readerId === competitionId && !lost);
  let error: string | null = $state(null);

  // An old error is not about a later notice.
  $effect(() => {
    if (!elsewhere) error = null;
  });

  async function switchHere(): Promise<void> {
    if (busy) return;
    busy = true;
    error = null;
    try {
      await activeCompetition.set(competitionId);
      moved = true;
    } catch (e) {
      error = userMessage(e);
    } finally {
      busy = false;
    }
    await tick();
    // The button that had the focus is gone. So is the box, when the page was left.
    if (document.activeElement === document.body) box?.focus();
  }
</script>

<div class="box" class:quiet={!elsewhere && !lost && !here} tabindex="-1" bind:this={box}>
  <!-- Always there: a status is announced when its text changes. -->
  <p class:here role="status" data-testid="readers-here">
    {#if here}{t('readers.here')}{/if}
  </p>
  {#if elsewhere}
    <div class="notice" role="alert" data-testid="readers-elsewhere">
      <p>
        {readerId === null
          ? t('readers.none')
          : t('readers.elsewhere', { name: activeCompetition.reader?.name ?? '…' })}
        {#if activeCompetition.canSwitch === false}{t('readers.onOperator')}{/if}
      </p>
      {#if activeCompetition.canSwitch}
        <!-- Not `disabled` while busy: that would drop the focus. -->
        <Button
          onclick={() => void switchHere()}
          aria-disabled={busy}
          data-testid="readers-switch"
        >
          {t(busy ? 'readers.switching' : 'readers.switch')}
        </Button>
      {/if}
      {#if error}<p class="error">{error}</p>{/if}
    </div>
  {:else if lost}
    <div class="notice" role="alert" data-testid="readers-unknown">
      <p>{t('readers.unknown')}</p>
    </div>
  {/if}
</div>

<style>
  .box:focus {
    outline: none;
  }
  /* Nothing to say: no gap in the column it stands in. */
  .quiet {
    position: absolute;
  }
  .here {
    margin-bottom: var(--space-sm);
    font-weight: 600;
  }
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
  }
  .notice p {
    flex: 1 1 14rem;
    overflow-wrap: anywhere;
  }
  .notice .error {
    flex-basis: 100%;
    color: var(--dnf);
  }
</style>
