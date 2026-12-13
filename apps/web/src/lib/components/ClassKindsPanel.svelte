<!--
  Authored for lool. Not ported from upstream.

  Class kind per class (SOFT TR 3.4.2): the proposed kind (Eventor's
  ClassTypeId, else the SOFT class name) and whether the operator has
  confirmed it. Choosing a kind or an age saves at once (no unsaved edit
  mode, ADR-0011 rule 3); "Bekräfta" confirms the proposal as it stands.
  Rules that refuse something (pursuit, seeding, vacant places) need a
  confirmed kind, so unconfirmed classes are counted and marked in text.
  The class name is edited in place and saves on change the same way.
  A row's saves go one at a time (ui/saveQueue.ts) and say "Sparat" or
  the error at the row; a failed save shows the saved kind again.
  With onlyClassId it shows one class (LottningView's confirm path).
  Logic lives in screens/class-kinds.ts.
-->
<script lang="ts">
  import type { ClassKind } from '@lool-ing/shared-types';
  import { t } from '#lib/i18n/index.ts';
  import {
    ApiError,
    getClassKinds,
    patchClass,
    putClassKinds,
    type ClassKindsResponse,
  } from '#lib/api/client.ts';
  import Button from '#lib/ui/Button.svelte';
  import LoadError from '#lib/ui/LoadError.svelte';
  import SavedNote from '#lib/ui/SavedNote.svelte';
  import { createSaveState } from '#lib/ui/saveState.svelte.ts';
  import { createSaveQueue, type SaveQueue } from '#lib/ui/saveQueue.ts';
  import {
    CLASS_KINDS,
    confirmItem,
    isConfirmed,
    kindNeedsAge,
    kindStatus,
    kindsErrorKey,
    parseAge,
    proposed,
    type ClassKindItem,
  } from '#lib/screens/class-kinds.ts';

  interface Props {
    competitionId: string;
    /** Show only this class, without the class column and the summary. */
    onlyClassId?: string | null;
    /** Text after the class name, per class id (e.g. "12 anm."). */
    details?: Record<string, string>;
    /** Called after a kind was saved. */
    onSaved?: () => void;
    /** Called after a class was renamed. */
    onRenamed?: (classId: string, name: string) => void;
  }

  let { competitionId, onlyClassId = null, details = {}, onSaved, onRenamed }: Props = $props();

  let data = $state<ClassKindsResponse | null>(null);
  let loadError = $state<string | null>(null);
  /** The kind chosen in a row's select, until it is saved. */
  let chosen = $state<Record<string, ClassKind>>({});
  /** The age field's text per row, until it is saved. */
  let ageText = $state<Record<string, string>>({});
  let rowError = $state<Record<string, string>>({});
  let busy = $state(false);

  type Kind = { class_kind: ClassKind; age_class: number | null };
  /** One save at a time per row; an edit made meanwhile waits for it. */
  const queues = new Map<string, SaveQueue<Kind>>();
  let notes = $state.raw<Record<string, ReturnType<typeof createSaveState>>>({});
  /** The plain message of a row's failed save. */
  let saveError = $state<Record<string, string>>({});
  /** Only a row's newest edit may drop it after its save; an edit that is
   * not complete (no age) counts too, so an older save never drops it. */
  const rowGen: Record<string, number> = {};

  /** Saves reload concurrently: only the newest load sets the data, and
   * every load resolves once the newest has landed. */
  let loadGen = 0;
  let newest: Promise<void> = Promise.resolve();

  async function fetchKinds(gen: number): Promise<void> {
    try {
      const next = await getClassKinds(competitionId);
      if (gen !== loadGen) return;
      data = next;
      loadError = null;
    } catch (e) {
      console.error('class kinds load failed:', e);
      if (gen === loadGen) loadError = t('classKinds.err.loadFailed');
    }
  }

  /** Resolves true when the newest load brought the data. */
  async function load(): Promise<boolean> {
    let waited = fetchKinds(++loadGen);
    newest = waited;
    await waited;
    while (waited !== newest) {
      waited = newest;
      await waited;
    }
    return loadError === null;
  }

  $effect(() => {
    void competitionId;
    void load();
  });

  const items = $derived(
    (data?.items ?? []).filter((i) => onlyClassId === null || i.class_id === onlyClassId)
  );
  const unconfirmed = $derived(items.filter((i) => !isConfirmed(i)).length);
  /** A row whose kind or age the operator changed but that is not saved
   * (the save failed or waits for an age). Confirming its suggestion
   * would overwrite the edit, so the bulk confirm leaves it out. */
  const pending = (item: ClassKindItem): boolean =>
    chosen[item.class_id] !== undefined ||
    ageText[item.class_id] !== undefined ||
    // The suggestion shown is still the old name's.
    notes[`name:${item.class_id}`]?.state === 'saving';
  const confirmable = $derived(
    items
      .filter((i) => !pending(i))
      .map(confirmItem)
      .filter((i): i is NonNullable<typeof i> => i !== null)
  );
  const pendingCount = $derived(items.filter((i) => !isConfirmed(i) && pending(i)).length);

  const kindOf = (item: ClassKindItem): ClassKind | null =>
    chosen[item.class_id] ?? proposed(item).kind;
  const ageOf = (item: ClassKindItem): string =>
    ageText[item.class_id] ?? String(proposed(item).age ?? '');

  function setRowError(classId: string, message: string | null): void {
    const next = { ...rowError };
    if (message === null) delete next[classId];
    else next[classId] = message;
    rowError = next;
  }

  async function put(
    list: Array<{ class_id: string; class_kind: ClassKind; age_class: number | null }>
  ): Promise<void> {
    busy = true;
    try {
      await putClassKinds(competitionId, list);
      const done = new Set(list.map((i) => i.class_id));
      chosen = Object.fromEntries(Object.entries(chosen).filter(([id]) => !done.has(id)));
      ageText = Object.fromEntries(Object.entries(ageText).filter(([id]) => !done.has(id)));
      for (const id of done) setRowError(id, null);
      await load();
      onSaved?.();
    } catch (e) {
      const { key, classId } = kindsErrorKey(e);
      setRowError(classId ?? list[0]!.class_id, t(key));
    } finally {
      busy = false;
    }
  }

  function noteFor(id: string): ReturnType<typeof createSaveState> {
    let note = notes[id];
    if (note === undefined) {
      note = createSaveState();
      notes = { ...notes, [id]: note };
    }
    return note;
  }

  /** Forget a row's edit: it shows the stored values again. */
  function dropEdit(id: string): void {
    const { [id]: _k, ...restChosen } = chosen;
    const { [id]: _a, ...restAge } = ageText;
    chosen = restChosen;
    ageText = restAge;
  }

  /** Save one row as it now stands (select + age). An incomplete row waits
   * with its message; a failed save drops the edit and says so at the row. */
  function saveRow(item: ClassKindItem): void {
    const kind = kindOf(item);
    if (kind === null) return;
    const id = item.class_id;
    const mine = (rowGen[id] = (rowGen[id] ?? 0) + 1);
    const age = parseAge(ageOf(item));
    if (kindNeedsAge(kind) && (age === undefined || age === null)) {
      // Not sent; an older save in flight no longer speaks for the row.
      noteFor(id).reset();
      return setRowError(
        id,
        t(age === undefined ? 'classKinds.err.ageInvalid' : 'classKinds.err.ageRequired')
      );
    }
    setRowError(id, null);
    let queue = queues.get(id);
    if (queue === undefined) {
      queue = createSaveQueue<Kind>(
        { class_kind: item.class_kind ?? kind, age_class: item.age_class },
        (change, saved) => putClassKinds(competitionId, [{ class_id: id, ...saved, ...change }])
      );
      queues.set(id, queue);
    }
    void noteFor(id).run(
      queue.save({ class_kind: kind, age_class: kindNeedsAge(kind) ? age! : null }).then(
        async () => {
          // Keep the edit until the reload shows it: the row stays pending
          // (out of Bekräfta alla) and never flashes the old kind, also
          // when the reload fails.
          if ((await load()) && mine === rowGen[id]) dropEdit(id);
          onSaved?.();
        },
        (e: unknown) => {
          if (mine === rowGen[id]) {
            dropEdit(id);
            saveError = { ...saveError, [id]: t(kindsErrorKey(e).key) };
          }
          throw e;
        }
      )
    );
  }

  /** A name field's text per row, until that text is saved: a reload must
   * not overwrite what is being typed. */
  let nameText = $state<Record<string, string>>({});

  const nameQueues = new Map<string, SaveQueue<{ name: string }>>();

  /** Save the name as typed; a refused one says why and the old one is back. */
  function rename(item: ClassKindItem, input: HTMLInputElement): void {
    const id = item.class_id;
    const key = `name:${id}`;
    const name = input.value.trim();
    nameText[id] = input.value;
    let queue = nameQueues.get(id);
    if (queue === undefined) {
      queue = createSaveQueue({ name: item.name }, (change) =>
        patchClass(competitionId, id, change)
      );
      nameQueues.set(id, queue);
    }
    /** Forget the draft, unless something else was typed meanwhile. */
    const settle = (): boolean => {
      if ((nameText[id] ?? '').trim() !== name) return false;
      delete nameText[id];
      return true;
    };
    const fail = (message: string): void => {
      if (settle()) input.value = queue.saved.name;
      saveError = { ...saveError, [key]: t(message) };
    };
    if (name === '') {
      fail('classKinds.err.nameEmpty');
      void noteFor(key).run(Promise.reject(new Error('empty class name')));
      return;
    }
    // Sent also when equal to the saved name: an earlier rename may be in flight.
    input.value = name;
    void noteFor(key).run(
      queue.save({ name }).then(
        async () => {
          await load();
          settle();
          onRenamed?.(id, name);
          onSaved?.();
        },
        (e: unknown) => {
          const taken = e instanceof ApiError && e.message === 'class_name_taken';
          fail(taken ? 'classKinds.err.nameTaken' : 'classKinds.err.nameFailed');
          throw e;
        }
      )
    );
  }

  function onKindChange(item: ClassKindItem, value: string): void {
    chosen = { ...chosen, [item.class_id]: value as ClassKind };
    saveRow(item);
  }

  function onAgeChange(item: ClassKindItem, value: string): void {
    ageText = { ...ageText, [item.class_id]: value };
    saveRow(item);
  }
</script>

<div class="kinds" data-testid="class-kinds">
  {#if loadError}
    <LoadError message={loadError} onretry={() => void load()} />
  {:else if data !== null}
    {#if onlyClassId === null}
      <div class="summary" aria-live="polite">
        {#if unconfirmed > 0}
          <p data-testid="class-kinds-unconfirmed">
            <strong>{t('classKinds.unconfirmed', { count: unconfirmed })}</strong>
            {t('classKinds.whyConfirm')}
          </p>
          {#if confirmable.length > 0}
            <Button
              variant="primary"
              disabled={busy}
              onclick={() => void put(confirmable)}
              data-testid="class-kinds-confirm-all"
            >
              {t('classKinds.confirmAll', { count: confirmable.length })}
            </Button>
          {/if}
          {#if pendingCount > 0}
            <p data-testid="class-kinds-pending">
              {t('classKinds.pendingExcluded', { count: pendingCount })}
            </p>
          {/if}
        {:else if items.length > 0}
          <p data-testid="class-kinds-all-confirmed">{t('classKinds.allConfirmed')}</p>
        {/if}
        {#if data.eventor === 'no_key' || data.eventor === 'failed'}
          <p class="muted">{t(`classKinds.eventor.${data.eventor}`)}</p>
        {/if}
      </div>
    {/if}

    {#if items.length > 0}
      <div class="table-wrap">
        <table class="kinds-table">
          <thead>
            <tr>
              {#if onlyClassId === null}
                <th scope="col">{t('common.class')}</th>
              {/if}
              <th scope="col">{t('classKinds.kind')}</th>
              <th scope="col">{t('classKinds.age')}</th>
              <th scope="col">{t('classKinds.status')}</th>
            </tr>
          </thead>
          <tbody>
            {#each items as item (item.class_id)}
              {@const kind = kindOf(item)}
              {@const status = kindStatus(item)}
              <tr data-testid="class-kind-row" data-class-id={item.class_id}>
                {#if onlyClassId === null}
                  <th scope="row" class="name">
                    <input
                      class="ctl name-input"
                      type="text"
                      maxlength="120"
                      aria-label={t('classKinds.nameFor', { class: item.name })}
                      value={nameText[item.class_id] ?? item.name}
                      oninput={(e) => (nameText[item.class_id] = e.currentTarget.value)}
                      onchange={(e) => rename(item, e.currentTarget)}
                      onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                      data-testid="class-name"
                    />
                    {#if details[item.class_id]}<span class="muted detail">{details[item.class_id]}</span>{/if}
                    <span class="row-note" data-testid="class-name-note">
                      <SavedNote
                        state={notes[`name:${item.class_id}`]?.state ?? 'idle'}
                        error={saveError[`name:${item.class_id}`] ?? ''}
                      />
                    </span>
                  </th>
                {/if}
                <td>
                  <select
                    class="ctl"
                    aria-label={t('classKinds.kindFor', { class: item.name })}
                    value={kind ?? ''}
                    disabled={busy}
                    onchange={(e) => onKindChange(item, e.currentTarget.value)}
                    data-testid="class-kind-select"
                  >
                    {#if kind === null}
                      <option value="" disabled>{t('classKinds.choose')}</option>
                    {/if}
                    {#each CLASS_KINDS as k (k)}
                      <option value={k}>{t(`classKinds.kind.${k}`)}</option>
                    {/each}
                  </select>
                </td>
                <td>
                  {#if kind !== null && kindNeedsAge(kind)}
                    <input
                      class="ctl age"
                      type="text"
                      inputmode="numeric"
                      aria-label={t('classKinds.ageFor', { class: item.name })}
                      value={ageOf(item)}
                      disabled={busy}
                      onchange={(e) => onAgeChange(item, e.currentTarget.value)}
                      data-testid="class-kind-age"
                    />
                  {/if}
                </td>
                <td>
                  <div class="status-cell">
                    <span
                      class="status"
                      class:warn={!isConfirmed(item)}
                      data-testid="class-kind-status"
                      data-status={status}>{t(`classKinds.status.${status}`)}</span
                    >
                    {#if confirmItem(item) !== null && !pending(item)}
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onclick={() => void put([confirmItem(item)!])}
                        data-testid="class-kind-confirm"
                      >
                        {t('classKinds.confirm')}
                      </Button>
                    {/if}
                  </div>
                  <span class="row-note" data-testid="class-kind-note">
                    <SavedNote
                      state={notes[item.class_id]?.state ?? 'idle'}
                      error={saveError[item.class_id] ?? ''}
                    />
                  </span>
                  {#if rowError[item.class_id]}
                    <p class="err" role="alert" data-testid="class-kind-error">
                      {rowError[item.class_id]}
                    </p>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</div>

<style>
  .kinds {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-sm);
  }
  .table-wrap {
    overflow-x: auto;
  }
  .summary {
    display: grid;
    gap: var(--space-xs);
    justify-items: start;
    padding: var(--space-sm) var(--space-md) 0;
  }
  .summary p {
    margin: 0;
    font-size: var(--fs-body);
  }
  .muted {
    color: var(--fg-muted);
  }
  .err {
    margin: 4px 0 0;
    color: var(--dnf);
    font-size: var(--fs-body);
  }
  .kinds-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-body);
  }
  .kinds-table th,
  .kinds-table td {
    padding: 6px var(--space-md);
    text-align: left;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  .kinds-table thead th {
    font-size: var(--fs-caption);
    font-weight: 600;
    color: var(--fg-muted);
  }
  .kinds-table tr:last-child th,
  .kinds-table tr:last-child td {
    border-bottom: none;
  }
  .name {
    font-weight: 500;
  }
  .name-input {
    width: 100%;
    min-width: 9rem;
  }
  .detail {
    white-space: nowrap;
    margin-left: var(--space-xs);
    font-weight: 400;
    font-size: var(--fs-caption);
  }
  .ctl {
    min-height: var(--hit);
    padding: 0 var(--space-sm);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  select.ctl {
    width: 100%;
    min-width: 9rem;
  }
  .age {
    width: 4.5rem;
  }
  .status-cell {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }
  .status.warn {
    font-weight: 600;
  }
</style>
