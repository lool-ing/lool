<!--
  Authored for lool. Not ported from upstream.

  RunnersListView — the canonical "Anmälda" surface. Operators land here
  from the sidebar to verify imports, find/edit a specific runner, and
  launch the Importera sheet (Eventor / file upload). Replaces the
  former /import-as-only-page UX where the imported roster was invisible.

  Data:
    - listCompetitors(competitionId)   — pre-registered + walk-ups
    - listClasses(competitionId)        — filter chips + class label resolution
    - listHiredCards(competitionId)     — bricka-chip variant lookup
    - getRunnerStatus(competitionId)    — status filters (?status=) + pill

  Surface contract (consumed by /competition/:id/runners/+page.svelte):
    - URL param ?import=1 opens the Importera sheet on mount; closing
      the sheet rewrites the URL without ?import so back-navigation works.
    - Tap a row → EditCompetitorModal (existing operator correction surface).
    - Empty state CTA opens the same Importera sheet.
-->
<script lang="ts">
  import { matchesWords } from '#lib/components/runnerName.ts';
  import { onDestroy, onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { t } from '#lib/i18n/index.ts';
  import {
    getCompetition,
    listCompetitors,
    listClasses,
    listHiredCards,
    getRunnerStatus,
    type RunnerStatus,
  } from '#lib/api/client.ts';
  import type { CompetitorDTO, ClassDTO } from '@lool-ing/shared-types';
  import { formatClockTime } from '@lool-ing/shared-types';
  import Button from '#lib/ui/Button.svelte';
  import Input from '#lib/ui/Input.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Modal from '#lib/ui/Modal.svelte';
  import StatusPill from '#lib/ui/StatusPill.svelte';
  import EditCompetitorModal from '#lib/components/EditCompetitorModal.svelte';
  import AddRunnerSheet from '#lib/components/AddRunnerSheet.svelte';
  import ImportRunnersView from './ImportRunnersView.svelte';
  import {
    STATUS_FILTERS,
    isStatusFilter,
    matchesStatus,
    type StatusFilter,
  } from './runner-status.ts';

  interface Props {
    competitionId: string;
  }

  let { competitionId }: Props = $props();

  let competitors = $state<CompetitorDTO[]>([]);
  let classes = $state<ClassDTO[]>([]);
  /** Set of card_numbers currently rented out (open hyrbrickor). Lets us
   * render the "hyrbricka" chip variant without N+1 lookups. */
  let hiredCardSet = $state<Set<number>>(new Set());
  /** Projected status per competitor id (GET …/runner-status). */
  let statusById = $state<Map<string, RunnerStatus>>(new Map());

  let loading = $state(true);
  let loadError = $state<string | null>(null);

  // Search and class chip live in the URL (?q=, ?klass=), so back and
  // reload keep them. The URL is written on a change, not read back, so
  // typing is never overwritten by a navigation that lags behind.
  let query = $state(page.url.searchParams.get('q') ?? '');
  let selectedClassId = $state<string | null>(page.url.searchParams.get('klass')); // null = Alla
  /** Status filter from the URL (?status=mp), so back and reload keep it. */
  const initialStatus = page.url.searchParams.get('status');
  let statusFilter = $state<StatusFilter | null>(
    isStatusFilter(initialStatus) ? initialStatus : null
  );

  // Edit modal state
  let editTarget = $state<CompetitorDTO | null>(null);
  let editOpen = $derived(editTarget !== null);

  // Add-runner sheet (manual add — distinct from Importera which is the
  // bulk Eventor/file path).
  let addOpen = $state(false);

  // Import sheet — auto-opens when URL has ?import=1.
  const importParamOpen = $derived(page.url.searchParams.get('import') === '1');
  let importSheetOpen = $state(false);
  $effect(() => {
    importSheetOpen = importParamOpen;
  });

  /** The competition clock's UTC offset (ADR-0009): start times are shown on it. */
  let clockOffsetMin = $state<number | null>(null);

  async function loadAll(): Promise<void> {
    loading = true;
    loadError = null;
    try {
      const [compRes, classRes, hiredRes, competitionRes, statusRes] = await Promise.all([
        listCompetitors(competitionId),
        listClasses(competitionId),
        listHiredCards(competitionId),
        getCompetition(competitionId),
        getRunnerStatus(competitionId),
      ]);
      statusById = new Map(statusRes.runners.map((r) => [r.competitor_id, r]));
      clockOffsetMin = competitionRes.competition.clock_offset_min;
      competitors = compRes.competitors;
      classes = classRes.classes;
      hiredCardSet = new Set(hiredRes.open.map((c) => c.card_number));
      // A class in the URL that is not in this competition: show all.
      if (selectedClassId !== null && !classes.some((k) => k.id === selectedClassId)) {
        selectClass(null);
      }
      // Paint the first rows, then add the rest a chunk per frame; again
      // after an import (the sheet covered the list, so no scroll is lost).
      rowLimit = ROWS_PER_FRAME;
      requestAnimationFrame(growRows);
    } catch (e) {
      loadError = (e as Error).message || t('runners.loadError');
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void loadAll();
  });

  // Filter pipeline: class chip + free-text search across name/club/card.
  const classById = $derived.by(() => {
    const m = new Map<string, ClassDTO>();
    for (const c of classes) m.set(c.id, c);
    return m;
  });

  const visible = $derived.by(() => {
    const q = query.trim();
    return competitors.filter((c) => {
      if (selectedClassId !== null && c.class_id !== selectedClassId) return false;
      if (statusFilter !== null && !matchesStatus(statusFilter, c, statusById.get(c.id), classById))
        return false;
      return q.length === 0 || matchesWords(q, c.name, c.club, String(c.card_number ?? ''));
    });
  });

  /** Stable alphabetical sort for the visible slice — operators scan the
   * list by name when checking who's in or not. One collator: localeCompare
   * with a locale builds a new one per comparison. */
  const collator = new Intl.Collator('sv');
  const sortedVisible = $derived([...visible].sort((a, b) => collator.compare(a.name, b.name)));

  /** Rows drawn per frame. Drawing all of a 634-runner list at once took
   * 1-4 s after the data had arrived and blocked the page (a recorded
   * competition day); a chunk per frame shows the first rows at once and keeps the
   * page responsive while the rest are added. */
  const ROWS_PER_FRAME = 100;
  let rowLimit = $state(ROWS_PER_FRAME);
  const shownRows = $derived(sortedVisible.slice(0, rowLimit));
  function growRows(): void {
    if (rowLimit >= competitors.length) {
      rowLimit = Infinity; // a runner added later shows too
      return;
    }
    rowLimit += ROWS_PER_FRAME;
    requestAnimationFrame(growRows);
  }

  const statusCounts = $derived(
    new Map(
      STATUS_FILTERS.map((f) => [
        f,
        competitors.filter((c) => matchesStatus(f, c, statusById.get(c.id), classById)).length,
      ])
    )
  );

  function setStatusFilter(f: StatusFilter | null): void {
    statusFilter = f;
    syncUrl();
  }

  /** Put the search, the class and the status in the URL without a
   * navigation (shallow): same page, no reload, focus and scroll stay.
   * All three come from the state, not from page.url, which lags behind
   * a pending navigation (a quick second change would put the first one
   * back). */
  function syncUrl(): void {
    const u = new URL(page.url.href);
    if (query.trim() === '') u.searchParams.delete('q');
    else u.searchParams.set('q', query);
    if (selectedClassId === null) u.searchParams.delete('klass');
    else u.searchParams.set('klass', selectedClassId);
    if (statusFilter === null) u.searchParams.delete('status');
    else u.searchParams.set('status', statusFilter);
    void goto(u.pathname + u.search, { replace: true, shallow: true, state: page.state });
  }

  function selectClass(id: string | null): void {
    selectedClassId = id;
    syncUrl();
  }

  function clearSearch(): void {
    query = '';
    syncUrl();
  }

  const filtered = $derived(
    query.trim().length > 0 || selectedClassId !== null || statusFilter !== null
  );

  function openImportSheet(): void {
    importSheetOpen = true;
    if (!importParamOpen) {
      const u = new URL(page.url.href);
      u.searchParams.set('import', '1');
      void goto(u.pathname + u.search, { replace: true, reset: false });
    }
  }

  function closeImportSheet(): void {
    importSheetOpen = false;
    if (importParamOpen) {
      const u = new URL(page.url.href);
      u.searchParams.delete('import');
      void goto(u.pathname + (u.search.length > 1 ? u.search : ''), { replace: true, reset: false });
    }
    // After an import the operator expects the list to reflect new rows.
    void loadAll();
  }

  function openEdit(c: CompetitorDTO): void {
    editTarget = c;
  }
  function closeEdit(): void {
    editTarget = null;
  }
  function onEditSaved(updated: CompetitorDTO): void {
    competitors = competitors.map((c) => (c.id === updated.id ? updated : c));
    void refreshStatuses();
    toast(t('runners.toast.saved', { name: updated.name }));
    void showRow(updated.id);
  }
  function onWithdrawn(c: CompetitorDTO): void {
    void refreshStatuses();
    toast(t('runners.toast.withdrawn', { name: c.name }));
    void showRow(c.id);
  }

  let toastMessage = $state<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function toast(msg: string): void {
    toastMessage = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastMessage = null), 3000);
  }

  /** The row that just changed: scrolled into view and highlighted for 2 s. */
  let highlightId = $state<string | null>(null);
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  async function showRow(id: string): Promise<void> {
    rowLimit = Infinity; // the row may be below the chunk drawn so far
    highlightId = id;
    await tick();
    document
      .querySelector(`[data-competitor-id="${id}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'auto' });
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => (highlightId = null), 2000);
  }

  onDestroy(() => {
    if (toastTimer) clearTimeout(toastTimer);
    if (highlightTimer) clearTimeout(highlightTimer);
  });

  /** Re-read the projected statuses after a local write (add, edit,
   * Återbud), so the status filters, counts and pills follow it. */
  async function refreshStatuses(): Promise<void> {
    try {
      const res = await getRunnerStatus(competitionId);
      statusById = new Map(res.runners.map((r) => [r.competitor_id, r]));
    } catch {
      // Keep the last statuses; the next load corrects them.
    }
  }

  /** Format epoch ms as HH:MM:SS on the competition clock for start-time display. */
  function formatStartTime(ms: number): string {
    return clockOffsetMin === null ? '—' : formatClockTime(ms, clockOffsetMin);
  }

  function openAdd(): void {
    addOpen = true;
  }
  function closeAdd(): void {
    addOpen = false;
  }
  function onAddSaved(created: CompetitorDTO): void {
    competitors = [...competitors, created];
    addOpen = false;
    void refreshStatuses();
    toast(
      t('runners.toast.added', {
        name: created.name,
        class: classById.get(created.class_id)?.name ?? '',
      })
    );
    void showRow(created.id);
  }
</script>

<section class="runners" data-testid="runners-view">
  <header class="head">
    <div class="title-row">
      <h1 class="title">{t('runners.title')}</h1>
      {#if !loading && competitors.length > 0}
        <span class="count" data-testid="runners-count">
          {filtered
            ? t('runners.count.filtered', {
                shown: sortedVisible.length,
                total: competitors.length,
              })
            : t('runners.count', { count: competitors.length })}
        </span>
      {/if}
    </div>
    <div class="actions">
      <Button variant="primary" onclick={openImportSheet} data-testid="runners-import-btn">
        <span class="btn-row">
          <Icon name="download" size={16} />
          {t('runners.cta.import')}
        </span>
      </Button>
      <Button variant="secondary" onclick={openAdd} data-testid="runners-add-btn">
        <span class="btn-row">
          <Icon name="plus" size={16} />
          {t('runners.cta.addManual')}
        </span>
      </Button>
    </div>
  </header>

  {#if loading}
    <p class="muted" data-testid="runners-loading">{t('runners.loading')}</p>
  {:else if loadError}
    <p class="err" role="alert" data-testid="runners-load-error">{loadError}</p>
  {:else if competitors.length === 0}
    <!-- True empty state — no runners imported yet. Primary CTA opens the
         sheet so the operator never has to leave this screen. -->
    <div class="empty-state" data-testid="runners-empty">
      <div class="empty-icon" aria-hidden="true"><Icon name="users" size={48} /></div>
      <h2 class="empty-title">{t('runners.empty.title')}</h2>
      <p class="muted">{t('runners.empty.desc')}</p>
      <Button variant="primary" onclick={openImportSheet} data-testid="runners-empty-cta">
        <span class="btn-row">
          <Icon name="download" size={16} />
          {t('runners.empty.cta')}
        </span>
      </Button>
    </div>
  {:else}
    <!-- Search + class filter chips -->
    <div class="controls">
      <div class="search-wrap">
        <span class="search-icon" aria-hidden="true"><Icon name="search" size={18} /></span>
        <Input
          data-testid="runners-search"
          type="search"
          inputmode="search"
          bind:value={query}
          oninput={syncUrl}
          placeholder={t('runners.search.placeholder')}
          aria-label={t('runners.search.placeholder')}
        />
        {#if query.length > 0}
          <button
            class="search-clear"
            type="button"
            data-testid="runners-search-clear"
            onclick={clearSearch}
            aria-label={t('runners.search.clear')}
          >
            <Icon name="x" size={16} />
          </button>
        {/if}
      </div>
      <div
        class="chip-row"
        role="tablist"
        aria-label={t('runners.filter.allClasses')}
        data-testid="runners-class-filter"
      >
        <button
          type="button"
          role="tab"
          aria-selected={selectedClassId === null}
          class="chip"
          class:active={selectedClassId === null}
          onclick={() => selectClass(null)}
        >
          {t('runners.filter.allClasses')}
        </button>
        {#each classes as klass (klass.id)}
          <button
            type="button"
            role="tab"
            aria-selected={selectedClassId === klass.id}
            class="chip"
            class:active={selectedClassId === klass.id}
            onclick={() => selectClass(klass.id)}
            data-testid="runners-class-chip"
          >
            {klass.short_name ?? klass.name}
          </button>
        {/each}
      </div>
      <div
        class="chip-row"
        role="group"
        aria-label={t('runners.status.label')}
        data-testid="runners-status-filter"
      >
        <button
          type="button"
          class="chip"
          aria-pressed={statusFilter === null}
          class:active={statusFilter === null}
          onclick={() => setStatusFilter(null)}
        >
          {t('runners.status.all')}
        </button>
        {#each STATUS_FILTERS as f (f)}
          <button
            type="button"
            class="chip"
            aria-pressed={statusFilter === f}
            class:active={statusFilter === f}
            onclick={() => setStatusFilter(f)}
            data-testid={`runners-status-${f}`}
          >
            {t(`runners.status.${f}`)} <span class="mono">{statusCounts.get(f)}</span>
          </button>
        {/each}
      </div>
    </div>

    {#if sortedVisible.length === 0}
      <div class="empty-state subtle" data-testid="runners-noresults">
        <h2 class="empty-title">
          {query.trim() === ''
            ? t('runners.noResults.titleNoQuery')
            : t('runners.noResults.title', { q: query.trim() })}
        </h2>
        <p class="muted">{t('runners.noResults.desc')}</p>
      </div>
    {:else}
      <ul class="list" data-testid="runners-list">
        {#each shownRows as c (c.id)}
          {@const klass = c.class_id ? classById.get(c.class_id) : null}
          {@const isHire = c.card_number !== null && hiredCardSet.has(c.card_number)}
          {@const st = statusById.get(c.id)}
          {@const withdrawn = st?.status === 'CANCEL'}
          <li>
            <button
              type="button"
              class="row"
              class:withdrawn
              class:highlight={highlightId === c.id}
              onclick={() => openEdit(c)}
              data-testid="runners-row"
              data-competitor-id={c.id}
              data-withdrawn={withdrawn ? 'true' : undefined}
              data-highlight={highlightId === c.id ? 'true' : undefined}
              aria-label={`${t('runners.row.edit')}: ${c.name}`}
            >
              <div class="row-main">
                <span class="name">{c.name}</span>
                <span class="club" class:missing={!c.club}>
                  {c.club ?? t('runners.row.club.missing')}
                </span>
              </div>
              <div class="row-meta">
                {#if st && st.status !== 'PEND'}
                  <StatusPill status={st.status} label={t(`status.${st.status}`)} />
                {/if}
                <span class="chip-data class">
                  {klass ? (klass.short_name ?? klass.name) : t('runners.row.class.missing')}
                </span>
                {#if c.bib}
                  <span class="chip-data bib" data-testid="runners-bib">
                    {t('runners.row.bib', { bib: c.bib })}
                  </span>
                {/if}
                {#if c.start_time_ms !== null}
                  <span class="chip-data start-time mono" data-testid="runners-start-time">
                    {formatStartTime(c.start_time_ms)}
                  </span>
                {/if}
                {#if c.card_number === null}
                  <span class="chip-data card missing" data-testid="runners-card-missing">
                    {t('runners.row.card.missing')}
                  </span>
                {:else if isHire}
                  <span class="chip-data card hire" data-testid="runners-card-hire">
                    <Icon name="key" size={14} />
                    <span class="mono">{c.card_number}</span>
                    · {t('runners.row.card.hire')}
                  </span>
                {:else}
                  <span class="chip-data card owned" data-testid="runners-card-owned">
                    <span class="mono">{c.card_number}</span>
                  </span>
                {/if}
                <span class="chev" aria-hidden="true"><Icon name="chevron-right" size={16} /></span>
              </div>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

{#if toastMessage !== null}
  <div class="toast" role="status" data-testid="runners-toast">{toastMessage}</div>
{/if}

<!-- Edit modal — reuses the existing operator correction surface so this
     view doesn't duplicate the patch-name/club/class/card form. -->
<EditCompetitorModal
  open={editOpen}
  competitor={editTarget}
  {competitionId}
  {classes}
  onClose={closeEdit}
  onSaved={onEditSaved}
  {onWithdrawn}
/>

<!-- Manual add sheet — smart Eventor search + manual fields + Klubblös. -->
<AddRunnerSheet
  open={addOpen}
  {competitionId}
  {classes}
  onClose={closeAdd}
  onSaved={onAddSaved}
/>

<!-- Import sheet — wraps the existing ImportRunnersView so the operator
     never has to leave the roster screen to pull more entries. -->
<Modal open={importSheetOpen} onClose={closeImportSheet}>
  {#snippet head()}
    <h2 class="sheet-title">{t('runners.importSheet.title')}</h2>
    <button
      type="button"
      class="sheet-close"
      onclick={closeImportSheet}
      aria-label={t('runners.importSheet.close')}
    >
      <Icon name="x" size={18} />
    </button>
  {/snippet}
  {#snippet body()}
    <ImportRunnersView {competitionId} embedded onDone={closeImportSheet} />
  {/snippet}
</Modal>

<style>
  .runners {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-md);
    max-width: 880px;
    min-width: 0;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .title-row {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }
  .title {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 600;
  }
  .count {
    color: var(--fg-muted);
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
  .actions {
    display: flex;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }
  .btn-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .muted {
    color: var(--fg-muted);
    margin: 0;
  }
  .err {
    color: var(--dnf);
    margin: 0;
    font-size: 14px;
  }
  .controls {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    position: sticky;
    top: 0;
    z-index: 5;
    background: var(--bg);
    padding-bottom: var(--space-2xs);
  }
  .search-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .search-wrap :global(input) {
    padding-left: 36px;
    padding-right: var(--hit);
    width: 100%;
    min-height: 44px;
  }
  .search-icon {
    position: absolute;
    left: 10px;
    color: var(--fg-muted);
    pointer-events: none;
    display: inline-flex;
  }
  .search-clear {
    position: absolute;
    right: 0;
    width: var(--hit);
    height: var(--hit);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 0;
    border-radius: 999px;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .search-clear:hover {
    background: var(--bg-sunken);
    color: var(--fg);
  }
  .chip-row {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    -webkit-overflow-scrolling: touch;
    padding-bottom: 2px;
  }
  /* Hide scrollbar — class chip strip is finger-scrollable, doesn't need a bar */
  .chip-row::-webkit-scrollbar {
    display: none;
  }
  .chip {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    color: var(--fg);
    padding: 8px 14px;
    border-radius: 999px;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    min-height: var(--hit);
    transition:
      background 120ms,
      border-color 120ms,
      color 120ms;
  }
  .chip:hover {
    background: var(--bg-sunken);
  }
  .chip.active {
    background: var(--bg-sunken);
    border-color: var(--fg);
    box-shadow: inset 0 0 0 1px var(--fg);
    color: var(--fg);
    font-weight: 600;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  /* Rows off screen skip layout and paint until scrolled to. */
  .list > li {
    content-visibility: auto;
    contain-intrinsic-size: auto 64px;
  }
  .list > li + li {
    border-top: 1px solid var(--border);
  }
  .row {
    width: 100%;
    background: transparent;
    border: 0;
    padding: 12px 14px;
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    cursor: pointer;
    text-align: left;
    transition: background 120ms;
    min-height: var(--hit);
  }
  .row:hover,
  .row:focus-visible {
    background: var(--bg-sunken);
  }
  /* Återbud: the text goes muted; the pill carries the word. */
  .row.withdrawn .name,
  .row.withdrawn .club {
    color: var(--fg-muted);
  }
  /* The row that just changed: the neutral flash of the readout history. */
  .row.highlight {
    animation: flashRow 2s ease-out;
  }
  @keyframes flashRow {
    0% {
      background: var(--bg-sunken);
    }
    100% {
      background: transparent;
    }
  }
  .row-main {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .name {
    font-weight: 600;
    color: var(--fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .club {
    color: var(--fg-muted);
    font-size: var(--fs-label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .club.missing {
    font-style: italic;
  }
  .row-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: nowrap;
  }
  .chip-data {
    font-size: var(--fs-label);
    padding: 4px 8px;
    border-radius: 999px;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .chip-data.class {
    background: var(--bg-sunken);
    color: var(--fg);
    border: 1px solid var(--border);
    font-weight: 500;
  }
  .chip-data.bib {
    background: var(--bg-sunken);
    color: var(--fg);
    border: 1px solid var(--border);
    font-family: var(--font-mono);
  }
  /* Card chips carry no status colour: neutral, the hire card by its
     key icon and the word. */
  .chip-data.card.owned,
  .chip-data.card.hire {
    background: var(--bg-sunken);
    color: var(--fg);
    border: 1px solid var(--border);
  }
  .chip-data.card.missing {
    background: transparent;
    color: var(--fg-muted);
    border: 1px dashed var(--border);
    font-style: italic;
  }
  .chip-data.start-time {
    background: var(--mp-soft);
    color: var(--mp-fg);
    border: 1px solid var(--border-strong);
  }
  .mono {
    font-family: var(--font-mono);
    font-feature-settings:
      'tnum' 1,
      'zero' 1;
  }
  .chev {
    color: var(--fg-faint);
    display: inline-flex;
  }
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-xl) var(--space-md);
    text-align: center;
    border: 1px dashed var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-elev);
  }
  .empty-state.subtle {
    border-style: solid;
    background: transparent;
  }
  .empty-icon {
    color: var(--fg-faint);
  }
  .empty-title {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }
  .toast {
    position: fixed;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--fg);
    color: var(--bg-elev);
    padding: 10px 18px;
    border-radius: var(--radius);
    font-size: var(--fs-label);
    box-shadow: var(--shadow-lg);
    z-index: 100;
  }
  /* Modal renders the head wrapper with padding + border-bottom; we just
     drop title + close button into the head snippet so we don't get a
     double underline. flex:1 on the title pushes the close button right. */
  .sheet-title {
    flex: 1;
    margin: 0;
    font-size: 16px;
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
    border-radius: 8px;
    cursor: pointer;
    color: var(--fg-muted);
  }
  .sheet-close:hover {
    background: var(--bg-sunken);
    color: var(--fg);
  }
  /* Mobile: tighten paddings + stack action buttons full-width */
  @media (max-width: 480px) {
    .runners {
      padding: var(--space-sm);
    }
    .row {
      flex-direction: column;
      align-items: stretch;
    }
    .row-meta {
      justify-content: flex-start;
      flex-wrap: wrap;
    }
    .chev {
      display: none;
    }
  }
</style>
