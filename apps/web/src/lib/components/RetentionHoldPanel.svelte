<!--
  Authored for lool. Not ported from upstream.

  Evidence hold (ADR-0006): during a protest or an appeal the secretariat
  keeps the competition's personal data past the 30-day scrub. Holding
  needs a reason; releasing is done by hand, with an optional reason. Both
  are events (PUT /api/competitions/:id/retention-hold).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { setRetentionHold } from '#lib/api/client.ts';
  import Button from '#lib/ui/Button.svelte';
  import Field from '#lib/ui/Field.svelte';
  import Input from '#lib/ui/Input.svelte';

  interface Props {
    competitionId: string;
    /** Held since (epoch ms); null = no hold. */
    since: number | null;
  }

  let { competitionId, since }: Props = $props();

  let held = $state(untrack(() => since));
  let reason = $state('');
  let reasonMissing = $state(false);
  let saving = $state(false);
  let failed = $state(false);

  async function send(hold: boolean): Promise<void> {
    if (saving) return;
    const text = reason.trim();
    reasonMissing = hold && text === '';
    if (reasonMissing) return;
    saving = true;
    failed = false;
    try {
      const r = await setRetentionHold(competitionId, hold, text === '' ? undefined : text);
      held = r.retention_hold_since_ms;
      reason = '';
    } catch {
      failed = true;
    } finally {
      saving = false;
    }
  }
</script>

<div class="hold">
  <p class="hint">{t('hold.hint')}</p>
  {#if held !== null}
    <p data-testid="hold-since">
      {t('hold.since', { date: new Date(held).toLocaleDateString('sv-SE') })}
    </p>
  {/if}
  <Field label={held === null ? t('hold.reason') : t('hold.releaseReason')} htmlFor="hold-reason">
    <Input
      id="hold-reason"
      bind:value={reason}
      data-testid="hold-reason"
      autocomplete="off"
      oninput={() => (reasonMissing = false)}
      aria-invalid={reasonMissing ? 'true' : undefined}
      aria-describedby={reasonMissing ? 'hold-reason-error' : undefined}
    />
    {#if reasonMissing}
      <p class="err" role="alert" id="hold-reason-error" data-testid="hold-reason-error">
        {t('hold.err.reason')}
      </p>
    {/if}
  </Field>
  {#if held === null}
    <Button variant="secondary" onclick={() => void send(true)} disabled={saving} data-testid="hold-set">
      {t('hold.set')}
    </Button>
  {:else}
    <Button
      variant="secondary"
      onclick={() => void send(false)}
      disabled={saving}
      data-testid="hold-release"
    >
      {t('hold.release')}
    </Button>
  {/if}
  {#if failed}
    <p class="err" role="alert">{t('common.unknownError')}</p>
  {/if}
</div>

<style>
  .hold {
    display: grid;
    gap: var(--space-sm);
    justify-items: start;
  }
  .hold :global(.input) {
    max-width: 480px;
  }
  .hint {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-label);
  }
  .hold p {
    margin: 0;
  }
  .err {
    color: var(--dnf);
    font-size: var(--fs-label);
  }
</style>
