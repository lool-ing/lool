<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/storskarm/oversikt — the "Gissa din tid" overview
  screen (ADR-0019). Thin shell: GuessOverviewView owns the REST and WS
  wiring; its settings live in this address, one link per TV.
-->
<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import GuessOverviewView from '#lib/screens/GuessOverviewView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');

  // A real navigation, so the address stays the one truth: reload, Back
  // and a copied link all show the same screen.
  function onQuery(next: string): void {
    void goto(`${page.url.pathname}${next}`, { replace: true, reset: false });
  }
</script>

{#if competitionId}
  {#key competitionId}
    <GuessOverviewView {competitionId} query={page.url.search} {onQuery} />
  {/key}
{/if}
