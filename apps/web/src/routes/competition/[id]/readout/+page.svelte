<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/readout — mounts the ReadoutView screen. The route
  itself is a thin shell: it reads `id` from `$page.params` and forwards
  it to ReadoutView, which owns all WS + REST wiring.

  When the URL carries `?walkup=<cardNumber>`, ReadoutView
  mounts <WalkupModal /> AS AN OVERLAY on this same route. There is no
  separate /walkup route file anywhere in the codebase. The overlay is rendered by this page
  (or ReadoutView); the URL contract is the only commitment — the auto-redirect from
  ReadoutView is the producer side of that contract.

  Notes:
  - ?walkup= variant, no /walkup route
-->
<script lang="ts">
  import { page } from '$app/state';
  import ReadoutView from '#lib/screens/ReadoutView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
</script>

<!-- Keyed: another competition is a fresh view (reads, subscription). -->
{#if competitionId}
  {#key competitionId}
    <ReadoutView {competitionId} />
  {/key}
{:else}
  <p class="muted">…</p>
{/if}

<style>
  .muted {
    color: var(--fg-muted);
  }
</style>
