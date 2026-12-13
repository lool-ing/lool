<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/klockor — mounts StationClockView (set the control
  clocks before a race). Thin shell, as /kontroll.
-->
<script lang="ts">
  import { page } from '$app/state';
  import StationClockView from '#lib/screens/StationClockView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  {#key competitionId}
    <StationClockView {competitionId} />
  {/key}
{/if}
