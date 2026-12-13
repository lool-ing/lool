<!--
  Authored for lool. Not ported from upstream.

  EditCompetitorModal — operator-driven edits to an existing competitor
  row (name, club, class, card number). Composes on the shared Modal
  primitive so Esc-to-dismiss + scrim click-out both work, and the
  earlier space-in-input bug stays fixed.

  Backed by PATCH /api/competitors/:id/profile. Save → onSaved(updated)
  so the parent can refetch competitors and update its derived shapes.
  Errors surface inline; the modal stays open on 4xx.

  A new card number for a runner who has a result is refused by the server
  (409 has_result): the result would no longer count. The warning says so
  under the card field and has its own button, "Byt bricknummer ändå", which
  sends the change again with what the warning named. "Spara" never sends
  that confirmation (a double click must not confirm), and the warning
  belongs to one runner and one typed card number: it is gone when either
  changes.

  This is the operator's correction surface — distinct from:
  - The walk-up modal (creates new competitors).
  - The consent toast (flips consent_status only).

  Not locked by any plan; landed this session (2026-05-15) to close a
  gap noticed during live training-event testing.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Modal from '#lib/ui/Modal.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Field from '#lib/ui/Field.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Input from '#lib/ui/Input.svelte';
  import Select from '#lib/ui/Select.svelte';
  import CorrectionsPanel from '#lib/components/CorrectionsPanel.svelte';
  import EditRunnerRead from '#lib/components/EditRunnerRead.svelte';
  import { t } from '#lib/i18n/index.ts';
  import {
    ApiError,
    editCompetitorProfile,
    getGuesses,
    hasResultOf,
    setManualStatus,
    type CompetitorProfilePatch,
  } from '#lib/api/client.ts';
  import type { CompetitorDTO, ClassDTO, LoseResult } from '@lool-ing/shared-types';
  import { formatGuess } from '@lool-ing/shared-types';

  interface Props {
    open: boolean;
    competitor: CompetitorDTO | null;
    competitionId: string;
    classes: ClassDTO[];
    onClose: () => void;
    onSaved: (updated: CompetitorDTO) => void;
    /** After Återbud; without it the parent gets onSaved, as before. */
    onWithdrawn?: (competitor: CompetitorDTO) => void;
    /** The runner's latest read on the readout: a new one reloads the
     * corrections. */
    readKey?: string;
  }

  let { open, competitor, competitionId, classes, onClose, onSaved, onWithdrawn, readKey }: Props =
    $props();

  type FieldName = 'name' | 'class' | 'card' | 'paid';


  let name = $state('');
  let club = $state('');
  let classId = $state('');
  let cardNumber = $state('');
  let paid = $state('');
  let isProtected = $state(false);
  let saving = $state(false);
  /** One message per field, under the field; cleared when the field changes. */
  let fieldErrors: Partial<Record<FieldName, string>> = $state({});
  /** A failure that belongs to no field (the save itself). */
  let error: string | null = $state(null);
  /** The server's warning that the card change takes a result away, and
   * the runner and typed card number it was given for. Cleared when the
   * card field is typed in and when another runner is shown. */
  let lose = $state<{ runnerId: string; card: string; name: string; result: LoseResult } | null>(
    null
  );
  const loseShown = $derived(
    lose !== null && lose.runnerId === competitor?.id && lose.card === cardNumber.trim()
      ? lose
      : null
  );
  let confirmingWithdraw = $state(false);
  let withdrawing = $state(false);
  /** Bumped when a correction changes the result: the read block fetches again. */
  let readVersion = $state(0);

  // What the form held when it was seeded: an edit differs from it.
  const formNow = (): string =>
    JSON.stringify([name, club, classId, cardNumber, paid, isProtected]);
  let seeded = $state('');
  const profileDirty = $derived(seeded !== '' && formNow() !== seeded);
  /** A typed correction: the profile save would not keep it. */
  let correctionDraft = $state(false);
  let correctionSaving = $state(false);
  /** The runner's guess in "Gissa din tid"; null when the runner does not
   * guess (GET guesses lists only runners of guessing classes). */
  let guess = $state<{ ms: number | null } | 'failed' | null>(null);
  const guessFor = $derived(open ? competitor?.id : undefined);
  $effect(() => {
    const id = guessFor;
    guess = null;
    if (id === undefined) return;
    void getGuesses(competitionId)
      .then((r) => {
        const g = r.runners.find((x) => x.competitor_id === id);
        if (g && !g.fika && guessFor === id) guess = { ms: g.guess_ms };
      })
      .catch((e: unknown) => {
        console.error('guess lookup failed:', e);
        if (guessFor === id) guess = 'failed';
      });
  });

  // Re-seed the form whenever the parent passes a different competitor
  // (or the modal toggles open). Track `competitor?.id` so the effect
  // doesn't fire on unrelated field mutations.
  const competitorId = $derived(competitor?.id);
  $effect(() => {
    if (!open) return;
    void competitorId;
    // Only the id (and open) re-seed: a card read on /readout hands in a
    // new competitor object, which must not wipe a half-typed edit.
    untrack(() => {
      name = competitor?.name ?? '';
      club = competitor?.club ?? '';
      classId = competitor?.class_id ?? '';
      cardNumber = competitor?.card_number == null ? '' : String(competitor.card_number);
      paid = String(competitor?.paid_amount ?? 0);
      isProtected = competitor?.protected === true;
      fieldErrors = {};
      error = null;
      lose = null;
      confirmingWithdraw = false;
      seeded = formNow();
    });
  });

  function clearError(field: FieldName): void {
    if (fieldErrors[field] === undefined) return;
    const { [field]: _gone, ...rest } = fieldErrors;
    fieldErrors = rest;
  }

  function close(): void {
    if (saving) return;
    onClose();
  }

  /** `confirmed`: what the warning named, from its own button only. */
  async function save(confirmed?: LoseResult): Promise<void> {
    if (!competitor || saving) return;
    error = null;
    const errors: Partial<Record<FieldName, string>> = {};
    const patch: CompetitorProfilePatch = {};
    const trimmedName = name.trim();
    const trimmedClub = club.trim();
    // A stored short name (an import) must not block other edits: the
    // length is checked only when the name changes.
    if (trimmedName.length === 0 || (trimmedName !== competitor.name && trimmedName.length < 2))
      errors.name = t('edit.err.name');
    else if (trimmedName !== competitor.name) patch.name = trimmedName;
    if (trimmedClub !== (competitor.club ?? '')) {
      patch.club = trimmedClub.length === 0 ? null : trimmedClub;
    }
    if (!classId) errors.class = t('edit.err.class');
    else if (classId !== competitor.class_id) patch.class_id = classId;
    const parsedCard = cardNumber.trim().length === 0 ? null : Number(cardNumber.trim());
    if (parsedCard !== null && (!Number.isInteger(parsedCard) || parsedCard <= 0)) {
      errors.card = t('edit.err.card');
    } else if (parsedCard !== competitor.card_number) {
      patch.card_number = parsedCard;
      if (confirmed !== undefined) patch.lose_result = confirmed;
    }
    const parsedPaid = paid.trim() === '' ? 0 : Number(paid.trim());
    if (!Number.isInteger(parsedPaid) || parsedPaid < 0) errors.paid = t('edit.err.paid');
    else if (parsedPaid !== (competitor.paid_amount ?? 0)) patch.paid_amount = parsedPaid;
    if (isProtected !== (competitor.protected === true)) patch.protected = isProtected;
    fieldErrors = errors;
    if (Object.keys(errors).length > 0) return;
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    saving = true;
    const runnerId = competitor.id;
    const card = cardNumber.trim();
    try {
      const res = await editCompetitorProfile(runnerId, patch);
      onSaved(res.competitor);
      onClose();
    } catch (e) {
      const code = e instanceof ApiError ? (e.body as { error?: string } | undefined)?.error : null;
      const warned = hasResultOf(e);
      if (warned !== null) {
        lose = { runnerId, card, name: warned.name, result: warned.lose_result };
      } else if (code === 'card_already_bound') {
        fieldErrors = { card: t('walk.err.cardTaken', { card: String(parsedCard ?? '') }) };
      } else if (code === 'class_not_in_competition') {
        fieldErrors = { class: t('edit.err.class') };
      } else {
        console.error('save failed:', e);
        error = e instanceof ApiError ? t('common.unknownError') : t('err.network');
      }
    } finally {
      saving = false;
    }
  }

  /** Withdraw the competitor from this competition. Sets manual_status=
   * CANCEL ("Återbud") via the existing manual-status route. Event-
   * sourced: we don't hard-delete the competitors row (the audit trail
   * needs it); CANCEL hides them from results sorts but keeps history.
   * Two-step confirm because the action is operator-visible (broadcasts
   * a manual_status_set envelope) and not free to reverse mid-race. */
  async function withdraw(): Promise<void> {
    if (!competitor || withdrawing) return;
    withdrawing = true;
    error = null;
    try {
      await setManualStatus(competitionId, competitor.id, 'CANCEL', 'Återbud');
      // Surface the change to the parent by re-emitting the same row;
      // the manual_status lives on the projection, not the competitors
      // table, so the row data itself is unchanged. The parent's
      // refetch keeps it in sync.
      (onWithdrawn ?? onSaved)(competitor);
      onClose();
    } catch (e) {
      console.error('withdraw failed:', e);
      error = e instanceof ApiError ? t('common.unknownError') : t('err.network');
    } finally {
      withdrawing = false;
      confirmingWithdraw = false;
    }
  }
</script>

<Modal
  {open}
  onClose={close}
  dirty={profileDirty || correctionDraft}
  onSave={correctionDraft ? undefined : () => void save()}
  busy={saving || withdrawing || correctionSaving}
>
  {#snippet head()}
    <h2 class="sheet-title">{t('ro.editTitle')}</h2>
    <button
      type="button"
      class="sheet-close"
      onclick={close}
      aria-label={t('edit.close')}
      disabled={saving || withdrawing}
      data-testid="edit-close"
    >
      <Icon name="x" size={18} />
    </button>
  {/snippet}
  {#snippet body()}
    {#if competitor}
      <EditRunnerRead
        {competitionId}
        competitorId={competitor.id}
        classId={competitor.class_id}
        cardNumber={competitor.card_number}
        reloadKey={readVersion}
        readKey={readKey ?? ''}
      />
    {/if}
    <form
      class="edit-form"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label={t('walk.name')} htmlFor="edit-name">
        <Input
          id="edit-name"
          type="text"
          bind:value={name}
          data-testid="edit-name"
          autocomplete="off"
          maxlength={200}
          oninput={() => clearError('name')}
          aria-invalid={fieldErrors.name ? 'true' : undefined}
          aria-describedby={fieldErrors.name ? 'edit-name-error' : undefined}
        />
        {#if fieldErrors.name}
          <p class="err" role="alert" id="edit-name-error" data-testid="edit-name-error">
            {fieldErrors.name}
          </p>
        {/if}
      </Field>
      <Field label={t('walk.club')} htmlFor="edit-club">
        <Input
          id="edit-club"
          type="text"
          bind:value={club}
          data-testid="edit-club"
          autocomplete="off"
          maxlength={120}
        />
      </Field>
      <Field label={t('walk.class')} htmlFor="edit-class">
        <Select
          id="edit-class"
          bind:value={classId}
          data-testid="edit-class"
          onchange={() => clearError('class')}
          aria-invalid={fieldErrors.class ? 'true' : undefined}
          aria-describedby={fieldErrors.class ? 'edit-class-error' : undefined}
        >
          {#if !classId}
            <option value="" disabled>{t('walk.classPlaceholder')}</option>
          {/if}
          {#each classes as cls (cls.id)}
            <option value={cls.id}>{cls.name}</option>
          {/each}
        </Select>
        {#if fieldErrors.class}
          <p class="err" role="alert" id="edit-class-error" data-testid="edit-class-error">
            {fieldErrors.class}
          </p>
        {/if}
      </Field>
      <Field label={t('walk.card')} hint={t('hint.cardNumber')} htmlFor="edit-card">
        <Input
          id="edit-card"
          type="text"
          inputmode="numeric"
          bind:value={cardNumber}
          data-testid="edit-card"
          autocomplete="off"
          oninput={() => {
            clearError('card');
            lose = null;
          }}
          aria-invalid={fieldErrors.card ? 'true' : undefined}
          aria-describedby={fieldErrors.card ? 'edit-card-error' : undefined}
        />
        {#if fieldErrors.card}
          <p class="err" role="alert" id="edit-card-error" data-testid="edit-card-error">
            {fieldErrors.card}
          </p>
        {/if}
        {#if loseShown}
          <div class="lose" role="alert" data-testid="edit-lose-result">
            <p>
              <Icon name="alert-triangle" size={18} />
              {t('edit.loseResult.body', { name: loseShown.name })}
            </p>
            <Button
              variant="danger"
              onclick={() => void save(loseShown.result)}
              disabled={saving || withdrawing}
              data-testid="edit-lose-confirm"
            >
              {t('edit.loseResult.confirm')}
            </Button>
          </div>
        {/if}
      </Field>
      {#if guess !== null && competitor}
        <p class="guess" data-testid="edit-guess">
          <span>
            {guess === 'failed'
              ? t('edit.guessFailed')
              : guess.ms === null
                ? t('edit.noGuess')
                : t('edit.guess', { time: formatGuess(guess.ms) })}
          </span>
          {#if profileDirty || saving}
            <span class="muted">{t('edit.guessSaveFirst')}</span>
          {:else}
            <a class="guess-link" href="/competition/{competitionId}/gissa?runner={competitor.id}">
              {t('edit.changeGuess')}
            </a>
          {/if}
        </p>
      {/if}
      <Field label={t('edit.paid')} htmlFor="edit-paid">
        <Input
          id="edit-paid"
          type="text"
          inputmode="numeric"
          bind:value={paid}
          data-testid="edit-paid"
          autocomplete="off"
          oninput={() => clearError('paid')}
          aria-invalid={fieldErrors.paid ? 'true' : undefined}
          aria-describedby={fieldErrors.paid ? 'edit-paid-error' : undefined}
        />
        {#if fieldErrors.paid}
          <p class="err" role="alert" id="edit-paid-error" data-testid="edit-paid-error">
            {fieldErrors.paid}
          </p>
        {/if}
      </Field>
      <label class="toggle">
        <input type="checkbox" bind:checked={isProtected} data-testid="edit-protected" />
        <span class="toggle-label">{t('edit.protected')}</span>
        <span class="toggle-hint">{t('edit.protected.hint')}</span>
      </label>
      {#if error}
        <p class="err" role="alert" data-testid="edit-error">{error}</p>
      {/if}
      <hr class="divider" />
      <div class="danger-zone">
        {#if !confirmingWithdraw}
          <Button
            variant="danger"
            data-testid="edit-withdraw-btn"
            onclick={() => (confirmingWithdraw = true)}
            disabled={saving || withdrawing}
          >
            {t('edit.withdraw.cta')}
          </Button>
          <p class="danger-hint">{t('edit.withdraw.hint')}</p>
        {:else}
          <p class="danger-confirm">{t('edit.withdraw.confirmBody')}</p>
          <div class="danger-actions">
            <Button
              variant="ghost"
              onclick={() => (confirmingWithdraw = false)}
              disabled={withdrawing}
              data-testid="edit-withdraw-cancel"
            >
              {t('walk.cancel')}
            </Button>
            <Button
              variant="danger"
              onclick={() => void withdraw()}
              disabled={withdrawing}
              data-testid="edit-withdraw-confirm"
            >
              {withdrawing ? t('edit.withdraw.busy') : t('edit.withdraw.confirm')}
            </Button>
          </div>
        {/if}
      </div>
    </form>
    {#if competitor}
      <hr class="divider" />
      <CorrectionsPanel
        {competitionId}
        competitorId={competitor.id}
        reloadKey={readKey ?? ''}
        onChanged={() => readVersion++}
        bind:hasDraft={correctionDraft}
        bind:saving={correctionSaving}
      />
    {/if}
  {/snippet}
  {#snippet foot()}
    <Button variant="ghost" onclick={close} disabled={saving || withdrawing}>
      {t('walk.cancel')}
    </Button>
    <Button
      variant="primary"
      data-testid="edit-save-btn"
      disabled={saving || withdrawing}
      onclick={() => void save()}
    >
      {saving ? t('ro.editSaving') : t('ro.editSave')}
    </Button>
  {/snippet}
</Modal>

<style>
  .guess {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    margin: 0;
    font-size: var(--fs-body);
  }
  .guess .muted {
    color: var(--fg-muted);
  }
  .guess-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--fg);
    font-weight: 600;
  }
  .sheet-title {
    flex: 1;
    margin: 0;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .sheet-close {
    background: transparent;
    border: 0;
    width: var(--hit);
    height: var(--hit);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius);
    cursor: pointer;
    color: var(--fg-muted);
  }
  .sheet-close:hover:not(:disabled) {
    background: var(--bg-sunken);
    color: var(--fg);
  }
  .edit-form {
    margin-top: var(--space-sm);
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .err {
    color: var(--dnf);
    font-size: var(--fs-label);
    margin: 0;
  }
  .lose {
    display: grid;
    gap: var(--space-xs);
    justify-items: start;
    padding: var(--space-sm);
    border: 1px solid var(--dnf);
    border-radius: var(--radius);
    font-size: var(--fs-body);
  }
  .lose p {
    margin: 0;
  }
  .toggle {
    display: grid;
    grid-template-columns: 24px 1fr;
    column-gap: 12px;
    align-items: start;
    cursor: pointer;
    min-height: var(--hit);
  }
  .toggle input {
    grid-row: 1 / span 2;
    width: 24px;
    height: 24px;
    margin: 0;
  }
  .toggle-label {
    grid-column: 2;
    font-weight: 500;
  }
  .toggle-hint {
    grid-column: 2;
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
  .divider {
    margin: var(--space-sm) 0 0;
    border: 0;
    border-top: 1px solid var(--border);
  }
  .danger-zone {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    align-items: flex-start;
  }
  .danger-hint {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-label);
  }
  .danger-confirm {
    margin: 0;
    color: var(--fg);
    font-size: var(--fs-label);
    font-weight: 500;
  }
  .danger-actions {
    display: flex;
    gap: var(--space-xs);
    width: 100%;
  }
</style>
