<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/registration — the registration-desk operator surface.
  Thin shell mounting RegistrationView. Mirrors the readout/+page.svelte
  pattern verbatim.
-->
<script lang="ts">
  import { page } from '$app/state';
  import RegistrationView from '#lib/screens/RegistrationView.svelte';

  interface Props {
    data?: { competitionId?: string };
  }
  let { data }: Props = $props();
  const competitionId = $derived(data?.competitionId ?? page.params['id'] ?? '');
</script>

<!-- Keyed: another competition is a fresh desk (subscription, queue). -->
{#if competitionId}
  {#key competitionId}
    <RegistrationView {competitionId} />
  {/key}
{:else}
  <p class="muted">…</p>
{/if}

<style>
  .muted {
    color: var(--fg-muted);
  }
</style>
