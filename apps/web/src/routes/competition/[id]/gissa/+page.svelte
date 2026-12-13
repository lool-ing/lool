<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/gissa — the "Gissa tid" desk (ADR-0019). Thin shell;
  GuessDeskView owns the REST and WS wiring.
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import GuessDeskView from '#lib/screens/GuessDeskView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
  // Read once: the desk opens that runner, and a reload does not open it
  // again after the operator has moved on.
  const runnerId = untrack(() => page.url.searchParams.get('runner'));
  onMount(() => {
    if (runnerId === null) return;
    const u = new URL(page.url.href);
    u.searchParams.delete('runner');
    replaceState(u, page.state);
  });
</script>

<!-- Keyed: another competition is a fresh desk (subscription, claim). -->
{#if competitionId}
  {#key competitionId}
    <GuessDeskView {competitionId} {runnerId} />
  {/key}
{/if}
