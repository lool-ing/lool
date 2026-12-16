<!--
  Authored for lool. Not ported from upstream.

  Hyrbricka finish-readout toast. Surfaces on a card_read
  when the matched competitor's card has an open hired_cards row (the
  /readout response's `hired_card_open` field is non-null). Shows the
  contact info AND a one-tap "Markera återlämnad" button — operator
  hands the card back, clicks, sets returned_at_ms = now().

  The "Ignorera" button dismisses the toast WITHOUT a server PATCH; the
  parent view's per-session returnedHiredCardNumbers Set suppresses a
  re-pop for the SAME card_number for the rest of this session.

  Structural analog: ConsentConfirmationToast.svelte.
  We use a `--urgent` class with a red border + bold header instead of
  the consent toast's accent color — operator must see the rental flag
  on a busy readout screen.

  Notes:
  - Returnerad button at finish-readout
-->
<script lang="ts">
  import { t } from '#lib/i18n/index.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { canTapToCall } from '#lib/ui/canTapToCall.ts';

  interface Props {
    cardNumber: number;
    contactName: string | null;
    contactPhone: string | null;
    contactEmail: string | null;
    note: string | null;
    onReturn: (cardNumber: number) => void | Promise<void>;
    onDismiss: (cardNumber: number) => void;
    /** One line in the read-out's bottom bar: text left, answers right. */
    compact?: boolean;
  }

  let {
    cardNumber,
    contactName,
    contactPhone,
    contactEmail,
    note,
    onReturn,
    onDismiss,
    compact = false,
  }: Props = $props();

  let pending = $state(false);

  async function handleReturn(): Promise<void> {
    pending = true;
    try {
      await onReturn(cardNumber);
    } finally {
      pending = false;
    }
  }

  function handleDismiss(): void {
    onDismiss(cardNumber);
  }
</script>

<div
  class="hyrbricka-toast urgent"
  class:compact
  role="alertdialog"
  aria-labelledby="hyrbricka-toast-title"
  data-testid="hyrbricka-toast"
>
  <div class="text">
    <h3 id="hyrbricka-toast-title" class="title"><Icon name="alert-triangle" size={20} /> {t('readout.hyrbricka.title')}</h3>
    <p class="card-line" data-testid="hyrbricka-card">
      <span class="lbl">{t('ro.card')}:</span>
      <span class="mono">{cardNumber}</span>
    </p>
    <div class="contact">
      {#if contactName}
        <p class="row">
          <span class="lbl">{t('readout.hyrbricka.contact.name')}</span>
          <span data-testid="hyrbricka-contact-name">{contactName}</span>
        </p>
      {/if}
      {#if contactPhone}
        <p class="row">
          <span class="lbl">{t('readout.hyrbricka.contact.phone')}</span>
          {#if canTapToCall() && !compact}
            <a href={`tel:${contactPhone}`} data-testid="hyrbricka-contact-phone">{contactPhone}</a>
          {:else}
            <span data-testid="hyrbricka-contact-phone">{contactPhone}</span>
          {/if}
        </p>
      {/if}
      <!-- In the bar, contact details are text, and with a phone number the
           e-mail is left out: the links, 44 px targets, are in Hyrbrickor. -->
      {#if contactEmail && !(compact && contactPhone)}
        <p class="row">
          <span class="lbl">{t('readout.hyrbricka.contact.email')}</span>
          {#if compact}
            <span data-testid="hyrbricka-contact-email">{contactEmail}</span>
          {:else}
            <a href={`mailto:${contactEmail}`} data-testid="hyrbricka-contact-email"
              >{contactEmail}</a
            >
          {/if}
        </p>
      {/if}
      {#if note}
        <p class="row">
          <span class="lbl">{t('readout.hyrbricka.contact.note')}</span>
          <span data-testid="hyrbricka-contact-note">{note}</span>
        </p>
      {/if}
    </div>
  </div>
  <div class="actions">
    <Button
      variant="ghost"
      size="sm"
      onclick={handleDismiss}
      disabled={pending}
      data-testid="hyrbricka-dismiss"
    >
      {t('readout.hyrbricka.dismiss')}
    </Button>
    <Button
      variant="primary"
      size="sm"
      onclick={() => void handleReturn()}
      disabled={pending}
      data-testid="hyrbricka-return"
    >
      {t('readout.hyrbricka.returned')}
    </Button>
  </div>
</div>

<style>
  .hyrbricka-toast {
    background: var(--bg-elev);
    border: 1px solid var(--border-strong);
    border-left: 4px solid var(--dnf);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .hyrbricka-toast.urgent {
    border-left-color: var(--dnf);
  }
  .title {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 700;
    color: var(--dnf);
  }
  .card-line {
    margin: 0;
    font-size: var(--fs-label);
    color: var(--fg);
  }
  .contact {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .contact .row {
    margin: 0;
    font-size: var(--fs-label);
    color: var(--fg);
    display: flex;
    gap: 8px;
  }
  .lbl {
    color: var(--fg-muted);
    font-weight: 500;
  }
  .mono {
    font-family: var(--font-mono);
    font-feature-settings:
      'tnum' 1,
      'zero' 1;
  }
  a {
    color: var(--fg);
    text-decoration: underline;
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 4px 6px;
    margin: -4px -6px;
    border-radius: 6px;
  }
  a:hover,
  a:focus-visible {
    background: var(--bg-sunken);
    text-decoration: underline;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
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
  /* Inline, so a three-line clamp below counts the title as a line. */
  .compact .title {
    display: inline;
    margin-right: var(--space-sm);
  }
  .compact .title :global(svg) {
    width: 18px;
    height: 18px;
    margin-right: var(--space-2xs);
    vertical-align: -3px;
  }
  .compact :is(.card-line, .contact, .contact .row) {
    display: inline;
    margin-right: var(--space-sm);
  }
  .compact .card-line {
    white-space: nowrap;
  }
  .compact .actions {
    margin: 0;
  }
  /* Three lines at most, so the bar never reaches the read; a screen reader
     still reads the whole text, and Hyrbrickor shows all of it. */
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
