<!--
  Authored for lool. Not ported from upstream.

  HomeView (`/`) — hero + competition cards grid.

  Layout per 01-
   - Flat hero box holds the page H1 and the primary `Ny tävling` CTA
     (hidden while the empty state shows its own).
   - Auto-fill grid below: `repeat(auto-fill, minmax(280px, 1fr))`.
   - Empty state replaces the grid with a centered prompt + same CTA.

  Data flow:
   - `$effect(() => { void load(); })` fires once on mount and re-runs
     when `loadKey` mutates (hook for results-projection-driven
     refresh; today the wizard `goto` away from `/` so there is no live
     reload to wire).
   - api.listCompetitions() returns `{ competitions: CompetitionDTO[] }`
     which we sort by date desc, then created_at_ms desc.
   - A failed load shows LoadError with a retry; load() clears it first.
   - A competition with no events can be deleted. It cannot be taken
     back, so a dialog asks first (ADR-0011 rule 2).
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { resolve } from '$app/paths';
  import { goto } from '$app/navigation';
  import { ApiError, deleteCompetition, listCompetitions } from '#lib/api/client.ts';
  import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';
  import { t } from '#lib/i18n/index.ts';
  import type { CompetitionDTO } from '@lool-ing/shared-types';
  import CompetitionCard from '#lib/components/CompetitionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import LoadError from '#lib/ui/LoadError.svelte';
  import Modal from '#lib/ui/Modal.svelte';

  let competitions: CompetitionDTO[] = $state([]);
  let loaded = $state(false);
  let loadError: string | null = $state(null);

  async function load(): Promise<void> {
    // A retry shows the placeholder, never "no competitions", until it answers.
    loaded = false;
    loadError = null;
    try {
      const res = await listCompetitions();
      competitions = [...res.competitions].sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return b.created_at_ms - a.created_at_ms;
      });
      loaded = true;
    } catch (e) {
      loadError = (e as Error).message;
      loaded = true;
    }
  }

  $effect(() => {
    void load();
  });

  /** The competition the dialog asks about. */
  let asking: CompetitionDTO | null = $state(null);
  let deleting = $state(false);
  let deleteError: string | null = $state(null);

  /** The edge said no for good: nothing to try again. */
  let refused = $state(false);
  let opener: HTMLElement | null = null;

  function ask(c: CompetitionDTO, button: HTMLElement): void {
    opener = button;
    asking = c;
    deleteError = null;
    refused = false;
  }

  async function cancel(): Promise<void> {
    if (deleting || asking === null) return;
    asking = null;
    // The screen behind is inert until the dialog is gone.
    await tick();
    opener?.focus();
  }

  async function confirmDelete(id: string): Promise<void> {
    deleting = true;
    deleteError = null;
    try {
      await deleteCompetition(id).catch((e: unknown) => {
        // Already gone is what was asked for.
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      });
      competitions = competitions.filter((c) => c.id !== id);
      activeCompetition.forget(id);
      asking = null;
    } catch (e) {
      console.error('delete failed:', e);
      const code = e instanceof ApiError ? e.message : '';
      refused = code === 'competition_has_events' || code === 'retention_hold';
      if (refused)
        competitions = competitions.map((c) => (c.id === id ? { ...c, deletable: false } : c));
      deleteError = t(
        code === 'competition_has_events'
          ? 'home.delete.hasEvents'
          : code === 'retention_hold'
            ? 'home.delete.held'
            : 'home.delete.failed'
      );
    } finally {
      deleting = false;
    }
  }

  function openWizard(): void {
    void goto(resolve('/competition/[id]', { id: '_new' }) + '?wizard=1');
  }
</script>

<section inert={asking !== null}>
  <header class="hero">
    <h1>{t('home.title')}</h1>
    {#if !(loaded && !loadError && competitions.length === 0)}
      <Button size="lg" onclick={openWizard} data-testid="open-wizard">
        <Icon name="plus" />{t('home.new')}
      </Button>
    {/if}
  </header>

  {#if !loaded}
    <p class="muted">…</p>
  {:else if loadError}
    <LoadError message={t('home.loadError')} onretry={load} />
  {:else if competitions.length === 0}
    <div class="empty" data-testid="home-empty">
      <h2>{t('home.empty.title')}</h2>
      <p>{t('home.empty.desc')}</p>
      <Button size="lg" onclick={openWizard} data-testid="open-wizard-empty">
        <Icon name="plus" />{t('home.new')}
      </Button>
    </div>
  {:else}
    <div class="comp-grid" data-testid="comp-grid">
      {#each competitions as c (c.id)}
        <div class="cell">
          <CompetitionCard competition={c} />
          {#if c.deletable}
            <Button
              variant="secondary"
              size="sm"
              aria-label={t('home.delete.label', { name: c.name })}
              onclick={(e: MouseEvent) => ask(c, e.currentTarget as HTMLElement)}
            >
              {t('home.delete.cta')}
            </Button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</section>

<Modal open={asking !== null} onClose={cancel} labelledBy="delete-title">
  {#snippet head()}
    <h2 class="ask" id="delete-title">{t('home.delete.title')}</h2>
  {/snippet}
  {#snippet body()}
    <p class="ask"><strong>{asking?.name}</strong>, {asking?.date}</p>
    <p class="ask">{t('home.delete.body')}</p>
    {#if deleteError}
      <p class="ask err" role="alert">{deleteError}</p>
    {/if}
  {/snippet}
  {#snippet foot()}
    <!-- Focus on Avbryt: Enter must not delete. -->
    <Button variant="secondary" onclick={cancel} {@attach (el: HTMLElement) => el.focus()}>
      {t('home.delete.cancel')}
    </Button>
    <Button variant="danger" disabled={deleting || refused} onclick={() => void confirmDelete(asking!.id)}>
      {t('home.delete.confirm')}
    </Button>
  {/snippet}
</Modal>

<style>
  .hero {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 32px 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    margin-bottom: 24px;
  }
  .hero h1 {
    margin: 0;
    font-size: 26px;
    letter-spacing: -0.01em;
  }
  .comp-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 14px;
  }
  .cell {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-xs);
  }
  .ask {
    margin: 0 0 var(--space-sm);
    font-size: var(--fs-body);
  }
  h2.ask {
    margin: 0;
    font-size: 20px;
  }
  .err {
    color: var(--dnf);
  }
  .empty {
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-lg);
    padding: 56px 24px;
    text-align: center;
    background: var(--bg-elev);
    display: grid;
    place-items: center;
    gap: 8px;
  }
  .empty h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
  }
  .empty p {
    margin: 0 0 12px;
    color: var(--fg-muted);
  }
  .muted {
    color: var(--fg-muted);
  }
</style>
