<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/hyrbrickor — mounts the ActiveHyrbrickorView screen.
  Thin shell: reads `id` from $page.params and forwards it to the view,
  which owns the REST + render logic.
-->
<script lang="ts">
  import { page } from '$app/state';
  import ActiveHyrbrickorView from '#lib/screens/ActiveHyrbrickorView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

{#if competitionId}
  <ActiveHyrbrickorView {competitionId} />
{:else}
  <p class="muted">…</p>
{/if}

<style>
  .muted {
    color: var(--fg-muted);
  }
</style>
