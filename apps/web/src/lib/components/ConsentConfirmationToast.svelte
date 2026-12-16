<!--
  Authored for lool. Not ported from upstream.

 consent-confirmation toast. Surfaces on the FIRST card_read for a
  competitor whose consent_status === 'pending_first_read' (the default
  for EntryList-imported rows). Operator confirms → PATCH
  /api/competitors/:id flips consent_status to 'confirmed_on_read' and
  stamps consent_at_ms. "Senare" hides the toast locally without a
  server flip; the parent view keeps a per-session
  dismissedConsentForCompetitorIds set so the SAME competitor doesn't
  re-trigger the toast on subsequent reads in this session.

  Notes:
  - consent-confirmation toast on first card_read
-->
<script lang="ts">
  import { confirmConsent } from '#lib/api/client.ts';
  import { t } from '#lib/i18n/index.ts';
  import Button from '#lib/ui/Button.svelte';

  interface Props {
    competitorId: string;
    competitorName: string;
    className: string;
    onResolved: (action: 'confirmed' | 'dismissed') => void;
    /** One line in the read-out's bottom bar: text left, answers right. */
    compact?: boolean;
  }

  let { competitorId, competitorName, className, onResolved, compact = false }: Props = $props();

  let pending = $state(false);
  let error = $state<string | null>(null);

  async function onConfirm(): Promise<void> {
    pending = true;
    error = null;
    const r = await confirmConsent(competitorId);
    pending = false;
    if (r.ok) {
      onResolved('confirmed');
      return;
    }
    // 422 'consent_not_pending' means another tab confirmed first — treat
    // as success from the operator's POV. The local state already reflects
    // 'confirmed_on_read' on the next refresh.
    if (r.status === 422 && r.data.error === 'consent_not_pending') {
      onResolved('confirmed');
      return;
    }
    console.error(r);
    error = t('common.unknownError');
  }

  function onDismiss(): void {
    onResolved('dismissed');
  }
</script>

<div
  class="consent-toast"
  class:compact
  role="alertdialog"
  aria-labelledby="consent-toast-title"
  data-testid="consent-confirmation-toast"
>
  <div class="text">
    <h3 id="consent-toast-title" class="title">{t('consent.title')}</h3>
    <p class="body">
      {t('consent.body', { name: competitorName, className })}
    </p>
  </div>
  {#if error}
    <p class="err" role="alert" data-testid="consent-toast-error">{error}</p>
  {/if}
  <div class="actions">
    <Button
      variant="ghost"
      size="sm"
      onclick={onDismiss}
      disabled={pending}
      data-testid="consent-toast-dismiss"
    >
      {t('consent.dismiss')}
    </Button>
    <Button
      variant="primary"
      size="sm"
      onclick={() => void onConfirm()}
      disabled={pending}
      data-testid="consent-toast-confirm"
    >
      {t('consent.confirm')}
    </Button>
  </div>
</div>

<style>
  .consent-toast {
    background: var(--bg-elev);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .title {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 600;
  }
  .body {
    margin: 0;
    font-size: var(--fs-label);
    color: var(--fg-muted);
    line-height: 1.4;
  }
  .err {
    margin: 0;
    font-size: var(--fs-label);
    color: var(--dnf);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .text {
    display: contents;
  }
  .compact {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 0 var(--space-md);
    min-height: 56px;
    padding: var(--space-xs) 0;
    border: 0;
    border-radius: 0;
    box-shadow: none;
    background: none;
  }
  .compact .text {
    display: block;
    line-height: 20px;
  }
  .compact :is(.title, .body) {
    display: inline;
    margin-right: var(--space-sm);
  }
  .compact .body {
    color: var(--fg);
  }
  /* A failed answer gets a line of its own, below the clamped text. */
  .compact .actions {
    grid-column: 2;
    grid-row: 1;
  }
  .compact .err {
    grid-column: 1 / -1;
  }
  /* Three lines at most, so the bar never reaches the read; a screen reader
     still reads the whole text. */
  .compact .text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  /* A short window (a laptop at 200 % zoom): tighter, so both lines fit under
     the read's meta line. */
  @media (max-height: 480px) {
    .compact {
      min-height: 0;
      padding: 2px 0;
    }
    .compact .text {
      line-height: 18px;
    }
  }
</style>
