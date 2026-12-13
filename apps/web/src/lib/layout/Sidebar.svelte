<!--
  Authored for lool. Not ported from upstream.

  Left sidebar — brand + nav + station card. Follows the original design sketch.

  The active route prop is opaque (string) so we don't bake the route
  list into layout. The route files own the routes; this component just
  emits onNavigate(route) and renders an active indicator.
-->
<script lang="ts">
  import NavItem from './NavItem.svelte';
  import StationCard from './StationCard.svelte';
  import ActiveCompetitionPill from './ActiveCompetitionPill.svelte';
  import RacePhaseControl from './RacePhaseControl.svelte';
  import Icon from '../ui/Icon.svelte';
  import { activeCompetition } from '../stores/activeCompetition.svelte.ts';
  import { t } from '../i18n/index.ts';
  import { raceName } from './raceName.ts';

  type StationStatus = 'online' | 'offline' | 'connecting';

  interface Props {
    route?: string;
    onNavigate?: (route: string) => void;
    stationStatus?: StationStatus;
    stationSerial?: string;
    readoutBadge?: number | null;
    /** Whether ANY competition is currently active (URL match OR
     * sticky session pointer from the activeCompetition store). Used
     * solely to disable comp-scoped nav items when no competition has
     * been picked yet — once one is, the pill shows it and the nav
     * routes the operator there from any page. */
    activeCompId?: string | null;
  }

  let {
    route = 'home',
    onNavigate,
    stationStatus = 'offline',
    stationSerial = '—',
    readoutBadge = null,
    activeCompId = null,
  }: Props = $props();

  // Comp-scoped items are disabled ONLY when no competition exists in
  // the system yet (first-boot). Once the operator has picked any
  // competition, the activeCompetition store keeps a sticky pointer so
  // navigating to "Tävlingar" (route '/') no longer destroys context.
  const compScopedDisabled = $derived(activeCompId === null);
  // ADR-0019: a guess competition's own screens, under the race's own name.
  const guessRace = $derived(
    activeCompetition.value?.result_form === 'guess_time'
      ? raceName(activeCompetition.value.name)
      : null
  );
  const GUESS_ITEMS = [
    ['gissa', 'edit'],
    ['storskarm', 'maximize'],
    ['oversikt', 'list'],
    ['fika', 'plus'],
    ['prisutdelning', 'gift'],
  ] as const;
</script>

<aside class="sidebar">
  <div class="brand">
    <!-- A mask, so the wordmark takes the theme colour. "LooL": ⅃ is for the drawing only (brand README). -->
    <span class="brand-wordmark" role="img" aria-label="LooL" data-testid="brand-wordmark"></span>
  </div>

  <ActiveCompetitionPill />
  <RacePhaseControl />

  <NavItem active={route === 'home'} onclick={() => onNavigate?.('home')}>
    {#snippet icon()}<Icon name="home" />{/snippet}
    {t('nav.competitions')}
  </NavItem>

  {#if guessRace !== null}
    <div role="group" aria-labelledby="nav-guess" data-testid="nav-group-guess">
      <p class="nav-heading" id="nav-guess">{guessRace}</p>
      {#each GUESS_ITEMS as [item, icon_] (item)}
        <NavItem
          active={route === item}
          disabled={compScopedDisabled}
          onclick={() => onNavigate?.(item)}
        >
          {#snippet icon()}<Icon name={icon_} />{/snippet}
          {t(`nav.${item}`)}
        </NavItem>
      {/each}
    </div>
  {/if}

  <div role="group" aria-labelledby="nav-before" data-testid="nav-group-before">
    <p class="nav-heading" id="nav-before">{t('nav.group.before')}</p>
    <NavItem
      active={route === 'info'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('info')}
    >
      {#snippet icon()}<Icon name="info" />{/snippet}
      {t('nav.info')}
    </NavItem>

    <NavItem
      active={route === 'runners'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('runners')}
    >
      {#snippet icon()}<Icon name="users" />{/snippet}
      {t('nav.runners')}
    </NavItem>

    <NavItem
      active={route === 'lottning'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('lottning')}
    >
      {#snippet icon()}<Icon name="shuffle" />{/snippet}
      {t('nav.lottning')}
    </NavItem>

    <NavItem
      active={route === 'prerace'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('prerace')}
    >
      {#snippet icon()}<Icon name="check" />{/snippet}
      {t('nav.prerace')}
    </NavItem>

    <NavItem
      active={route === 'klockor'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('klockor')}
    >
      {#snippet icon()}<Icon name="clock" />{/snippet}
      {t('nav.klockor')}
    </NavItem>
  </div>

  <div role="group" aria-labelledby="nav-during" data-testid="nav-group-during">
    <p class="nav-heading" id="nav-during">{t('nav.group.during')}</p>
    <NavItem
      active={route === 'readout'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('readout')}
    >
      {#snippet icon()}<Icon name="radio" />{/snippet}
      {t('nav.readout')}
      {#snippet badge()}
        {#if readoutBadge != null}{readoutBadge}{/if}
      {/snippet}
    </NavItem>

    <NavItem
      active={route === 'registration'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('registration')}
    >
      {#snippet icon()}<Icon name="user-plus" />{/snippet}
      {t('nav.registration')}
    </NavItem>

    <NavItem
      active={route === 'results'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('results')}
    >
      {#snippet icon()}<Icon name="list" />{/snippet}
      {t('nav.results')}
    </NavItem>

    <NavItem
      active={route === 'speaker'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('speaker')}
    >
      {#snippet icon()}<Icon name="mic" />{/snippet}
      {t('nav.speaker')}
    </NavItem>

    <NavItem
      active={route === 'kvariskov'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('kvariskov')}
    >
      {#snippet icon()}<Icon name="alert-triangle" />{/snippet}
      {t('nav.kvariskov')}
    </NavItem>

    <NavItem
      active={route === 'hyrbrickor'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('hyrbrickor')}
    >
      {#snippet icon()}<Icon name="key" />{/snippet}
      {t('nav.hyrbrickor')}
    </NavItem>
  </div>

  <div role="group" aria-labelledby="nav-after" data-testid="nav-group-after">
    <p class="nav-heading" id="nav-after">{t('nav.group.after')}</p>
    <NavItem
      active={route === 'export'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('export')}
    >
      {#snippet icon()}<Icon name="arrow-up-right" />{/snippet}
      {t('nav.export')}
    </NavItem>

    <NavItem
      active={route === 'eventor-publish'}
      disabled={compScopedDisabled}
      onclick={() => onNavigate?.('eventor-publish')}
    >
      {#snippet icon()}<Icon name="arrow-up-right" />{/snippet}
      {t('nav.eventor')}
    </NavItem>
  </div>

  <NavItem active={route === 'settings'} onclick={() => onNavigate?.('settings')}>
    {#snippet icon()}<Icon name="settings" />{/snippet}
    {t('nav.settings')}
  </NavItem>

  <div class="sidebar-footer">
    <StationCard status={stationStatus} serial={stationSerial} />
  </div>
</aside>

<style>
  .sidebar {
    background: var(--bg-elev);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    padding: var(--space-md) var(--space-sm);
    gap: var(--space-xs);
    height: 100%;
    min-height: 0;
    overflow-y: auto;
  }
  .brand {
    padding: var(--space-xs) var(--space-sm) var(--space-lg);
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .brand-wordmark {
    display: block;
    width: 80px;
    aspect-ratio: 359 / 152;
    background-color: var(--brand-forest);
    mask: url('/brand/lool-wordmark.svg') center / contain no-repeat;
  }
  :global(.contrast-high) .brand-wordmark {
    background-color: #000;
  }
  [role='group'] {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
  }
  .nav-heading {
    margin: var(--space-xs) 0 0;
    padding: 0 var(--space-sm);
    font-size: var(--fs-caption);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--fg-faint);
  }
  .sidebar-footer {
    margin-top: auto;
    padding: var(--space-xs) var(--space-sm);
    font-size: var(--fs-caption);
    color: var(--fg-faint);
    border-top: 1px solid var(--border);
  }
</style>
