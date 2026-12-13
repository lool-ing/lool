<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/prognos — the nerdy prognosis (staff only). Thin shell;
  PrognosView owns the REST wiring.
-->
<script lang="ts">
  import { page } from '$app/state';
  import PrognosView from '#lib/screens/PrognosView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  {#key competitionId}
    <PrognosView {competitionId} />
  {/key}
{/if}
