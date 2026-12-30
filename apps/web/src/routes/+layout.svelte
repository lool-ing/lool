<!--
  Authored for lool. Not ported from upstream.

  Root SvelteKit layout. Provides the visual baseline:
    - imports the design tokens + font stack so every route sees the same
      CSS variable surface
    - bootstraps i18next synchronously (avoids the
      flash-of-English on first paint) by importing the i18n bootstrap
      module for its side effect
    - wraps the route slot in <AppShell> so the 240px sidebar + 56px topbar
      + content grid is the default visual chrome
    - reacts to tweaks-store mutations via $effect — applyTweaksToRoot
      writes data-accent / data-density / data-font-pair attributes on
      <html> so tokens.css attribute selectors pick the right overrides
-->
<script lang="ts">
  import { resolve } from '$app/paths';
  import '../lib/styles/fonts.css';
  import '../lib/tokens.css';
  // Side-effect import — runs i18next.init() at module-load before any child
  // component calls t().
  import '../lib/i18n/index.ts';
  import AppShell from '../lib/layout/AppShell.svelte';
  import { tweaks, applyTweaksToRoot } from '../lib/stores/tweaks.svelte.ts';
  import {
    bridgeStatus,
    toStationStatus,
    toWsStatus,
  } from '../lib/stores/bridgeStatus.svelte.ts';
  import { activeCompetition } from '../lib/stores/activeCompetition.svelte.ts';
  import { getBridgeStatus } from '../lib/api/client.ts';
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';

  let { children } = $props();

  // Active competition id: prefer the URL when we're inside
  // /competition/[id]/... so deep-links and bookmarks stay authoritative.
  // Fall back to the activeCompetition store (which mirrors the backend
  // session pointer) so navigating to "Tävlingar" (path '/') no longer
  // unsets scope and silently disables every comp-scoped nav item. The
  // store is initialised in the $effect below; until it resolves the
  // URL value is the only source.
  // `_new` is the wizard's address, not a competition.
  const urlCompId = $derived(page.params['id'] === '_new' ? null : (page.params['id'] ?? null));
  const activeCompId = $derived(urlCompId ?? activeCompetition.id);

  // Map URL → sidebar route prop so the active item highlights correctly.
  // /import is a deep-link redirect that lands on /runners with the import
  // sheet open — highlight the same sidebar item the redirect lands on.
  const navRoute = $derived.by(() => {
    const p = page.route.id ?? '';
    if (p === '/') return 'home';
    if (p === '/installningar') return 'settings';
    if (p === '/access') return 'access';
    if (p.endsWith('/readout')) return 'readout';
    if (p.endsWith('/runners') || p.endsWith('/import')) return 'runners';
    if (p.endsWith('/registration')) return 'registration';
    if (p.endsWith('/lottning')) return 'lottning';
    if (p.endsWith('/kontroll')) return 'prerace';
    if (p.endsWith('/klockor')) return 'klockor';
    if (p.endsWith('/gissa')) return 'gissa';
    if (p.endsWith('/fika')) return 'fika';
    if (p.endsWith('/results')) return 'results';
    if (p.endsWith('/speaker')) return 'speaker';
    if (p.endsWith('/export')) return 'export';
    if (p.endsWith('/hyrbrickor')) return 'hyrbrickor';
    if (p.endsWith('/eventor-publish')) return 'eventor-publish';
    if (p.endsWith('/kvar-i-skogen')) return 'kvariskov';
    if (p.endsWith('/info')) return 'info';
    return 'home';
  });

  function handleNavigate(route: string): void {
    if (route === 'settings') {
      void goto(resolve('/installningar'));
      return;
    }
    if (route === 'home') {
      void goto(resolve('/'));
      return;
    }
    if (activeCompId === null) {
      // No competition selected — fall back to the home picker.
      void goto(resolve('/'));
      return;
    }
    if (route === 'readout') void goto(resolve('/competition/[id]/readout', { id: activeCompId }));
    else if (route === 'runners') void goto(resolve('/competition/[id]/runners', { id: activeCompId }));
    else if (route === 'registration')
      void goto(resolve('/competition/[id]/registration', { id: activeCompId }));
    else if (route === 'lottning') void goto(resolve('/competition/[id]/lottning', { id: activeCompId }));
    else if (route === 'prerace') void goto(resolve('/competition/[id]/kontroll', { id: activeCompId }));
    else if (route === 'klockor') void goto(resolve('/competition/[id]/klockor', { id: activeCompId }));
    else if (route === 'gissa') void goto(resolve('/competition/[id]/gissa', { id: activeCompId }));
    else if (route === 'fika') void goto(resolve('/competition/[id]/fika', { id: activeCompId }));
    // These cover the whole window, menu too, and are dragged to the projector.
    else if (route === 'storskarm') window.open(resolve('/competition/[id]/storskarm', { id: activeCompId }));
    else if (route === 'oversikt') window.open(resolve('/competition/[id]/storskarm/oversikt', { id: activeCompId }));
    else if (route === 'prisutdelning') window.open(resolve('/competition/[id]/prisutdelning', { id: activeCompId }));
    else if (route === 'results') void goto(resolve('/competition/[id]/results', { id: activeCompId }));
    else if (route === 'speaker') void goto(resolve('/competition/[id]/speaker', { id: activeCompId }));
    else if (route === 'export') void goto(resolve('/competition/[id]/export', { id: activeCompId }));
    else if (route === 'hyrbrickor') void goto(resolve('/competition/[id]/hyrbrickor', { id: activeCompId }));
    else if (route === 'eventor-publish')
      void goto(resolve('/competition/[id]/eventor-publish', { id: activeCompId }));
    else if (route === 'kvariskov')
      void goto(resolve('/competition/[id]/kvar-i-skogen', { id: activeCompId }));
    else if (route === 'info') void goto(resolve('/competition/[id]/info', { id: activeCompId }));
  }

  // Mirror the tweaks store onto <html> attributes whenever any preference
  // changes. The accessor patterns (`tweaks.accent` etc.) make Svelte 5's
  // signal tracker subscribe; the effect re-runs on any mutation.
  $effect(() => {
    if (typeof document === 'undefined') return;
    // Read every field so $effect tracks them all.
    void tweaks.accent;
    void tweaks.density;
    void tweaks.font_pair;
    void tweaks.contrast_high;
    applyTweaksToRoot(document.documentElement);
  });

  // Hydrate the activeCompetition store on first paint. Subsequent
  // navigation to /competition/X/... tells the store what is on screen, so
  // the sidebar pill always mirrors the current workspace.
  $effect(() => {
    if (typeof document === 'undefined') return;
    void activeCompetition.init();
  });
  $effect(() => {
    const id = urlCompId;
    if (activeCompetition.initialized) {
      // Only the URL re-runs this, not the store that view() reads.
      untrack(() => void activeCompetition.view(id));
    }
  });

  // Global SI-bridge connection poll. ReadoutView gets sub-second updates
  // via its WS connection_changed handler; every OTHER page (e.g. /import,
  // /settings, /) used to sit at the initial 'closed' value because nothing
  // wrote to the store. Polling /api/bridge/status every 2s closes that gap
  // so the sidebar StationCard + topbar PulseDot mirror real hardware state
  // regardless of route. Pause when the tab is hidden to avoid background
  // chatter; resume on visibilitychange.
  $effect(() => {
    if (typeof document === 'undefined') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function tick(): Promise<void> {
      if (cancelled) return;
      try {
        const bs = await getBridgeStatus();
        bridgeStatus.set(bs.state);
      } catch {
        // Edge unreachable → treat as closed so the StationCard shows the
        // right visual state and the Reconnect button is offered.
        bridgeStatus.set('closed');
      }
      // The readers may have been moved to another competition.
      if (activeCompetition.initialized) await activeCompetition.refreshReader();
      if (cancelled) return;
      timer = setTimeout(tick, 2000);
    }
    function onVisibility(): void {
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else if (timer === null && !cancelled) {
        void tick();
      }
    }
    document.addEventListener('visibilitychange', onVisibility);
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
</script>

<AppShell
  onNavigate={handleNavigate}
  route={navRoute}
  {activeCompId}
  stationStatus={toStationStatus(bridgeStatus.value)}
  wsStatus={toWsStatus(bridgeStatus.value)}
>
  {@render children()}
</AppShell>
