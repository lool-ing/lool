<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/storskarm — the "Gissa din tid" big screen (ADR-0019).
  Thin shell; GuessBigScreenView owns the REST and WS wiring.
-->
<script lang="ts">
  import { page } from '$app/state';
  import GuessBigScreenView from '#lib/screens/GuessBigScreenView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  {#key competitionId}
    <GuessBigScreenView {competitionId} />
  {/key}
{/if}
