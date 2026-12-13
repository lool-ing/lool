<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/results — thin shell. Forwards $page.params.id to
  ResultsView, which owns all WS + REST wiring (results
  auto-update").

  Notes:
  - live results page on localhost
-->
<script lang="ts">
  import { page } from '$app/state';
  import ResultsView from '#lib/screens/ResultsView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  <ResultsView {competitionId} />
{:else}
  <p class="muted">…</p>
{/if}

<style>
  .muted {
    color: var(--fg-muted);
  }
</style>
