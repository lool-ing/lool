<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/export — thin shell. Forwards $page.params.id to
  ExportView, which owns all REST + download wiring (IOF XML 3.0 ResultList).
-->
<script lang="ts">
  import { page } from '$app/state';
  import ExportView from '#lib/screens/ExportView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  <ExportView {competitionId} />
{:else}
  <p class="muted">…</p>
{/if}

<style>
  .muted {
    color: var(--fg-muted);
  }
</style>
