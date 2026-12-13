<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/fika — the fika buttons (ADR-0019). Thin shell over
  FikaDeskView.
-->
<script lang="ts">
  import { page } from '$app/state';
  import FikaDeskView from '#lib/screens/FikaDeskView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  {#key competitionId}
    <FikaDeskView {competitionId} />
  {/key}
{/if}
