<!--
  Authored for lool. Not ported from upstream.

  Scrim + dialog primitive. Closes on Esc
  to dismiss; we wire the keydown listener at the document level so a
  modal that gains focus on a non-button element still picks it up.

  Three optional snippets: `head` (title + close affordance), `body`
  (content), `foot` (button row). The new-competition wizard, walk-up
  modal, and the future results-fullscreen overlay all compose on this.

  `dirty`: the content holds an edit not yet saved. Esc and a click
  outside then ask instead of closing (ADR-0011 rule 3): the button row
  becomes "Du har ändringar som inte är sparade" with Spara (`onSave`)
  and Släng ändringarna (`onClose`), both disabled while `busy`.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Button from './Button.svelte';
  import { t } from '../i18n/index.ts';

  interface Props {
    open: boolean;
    onClose?: (() => void) | undefined;
    dirty?: boolean;
    onSave?: (() => void) | undefined;
    busy?: boolean;
    /** The id of the dialog's heading, for its accessible name. */
    labelledBy?: string;
    head?: Snippet;
    body?: Snippet;
    foot?: Snippet;
    children?: Snippet;
  }

  let {
    open,
    onClose,
    dirty = false,
    onSave,
    busy = false,
    labelledBy,
    head,
    body,
    foot,
    children,
  }: Props = $props();

  let asking = $state(false);
  $effect(() => {
    if (!open || !dirty) asking = false;
  });

  function dismiss(): void {
    if (dirty) asking = true;
    else onClose?.();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && open) dismiss();
  }
</script>

<svelte:window on:keydown={onKey} />

{#if open}
  <div class="modal-scrim" role="presentation" onclick={dismiss}>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      tabindex={-1}
      onclick={(e) => e.stopPropagation()}
    >
      {#if head}
        <header class="modal-head">{@render head()}</header>
      {/if}
      <div class="modal-body">
        {#if body}{@render body()}{:else if children}{@render children()}{/if}
      </div>
      {#if asking}
        <footer class="modal-foot asking">
          <p class="unsaved" role="alert" data-testid="modal-unsaved">{t('modal.unsaved')}</p>
          <Button
            variant="ghost"
            onclick={() => onClose?.()}
            disabled={busy}
            data-testid="modal-unsaved-discard"
          >
            {t('modal.unsavedDiscard')}
          </Button>
          {#if onSave}
            <Button
              variant="primary"
              onclick={onSave}
              disabled={busy}
              data-testid="modal-unsaved-save"
            >
              {t('modal.unsavedSave')}
            </Button>
          {/if}
        </footer>
      {:else if foot}
        <footer class="modal-foot">{@render foot()}</footer>
      {/if}
    </div>
  </div>
{/if}

<style>
  .modal-scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-lg);
    z-index: 50;
    backdrop-filter: blur(2px);
  }
  .modal {
    background: var(--bg-elev);
    border-radius: var(--radius-lg);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-lg);
    width: min(680px, 100%);
    max-height: calc(100vh - 48px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .modal-head {
    padding: 18px 22px;
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    border-bottom: 1px solid var(--border);
  }
  .modal-body {
    padding: 22px;
    overflow: auto;
  }
  .modal-foot {
    padding: var(--space-md) 22px;
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    border-top: 1px solid var(--border);
    background: var(--bg-sunken);
  }
  /* On a phone the question takes its own line above the buttons. */
  .asking {
    flex-wrap: wrap;
  }
  .unsaved {
    flex: 1 1 14rem;
    margin: 0;
    align-self: center;
    font-weight: 600;
  }
</style>
