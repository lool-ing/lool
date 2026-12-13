<!--
  Authored for lool. Not ported from upstream.

  Competition route entry point. Two responsibilities:
   1. If `id === '_new'` AND `?wizard=1`, render the new-competition
      wizard overlay. The wizard fires its own POST and navigates to
      `/competition/<real-id>/readout` on success (atomic flow).
   2. Otherwise, redirect to `./readout` — the readout view is the
      canonical landing route.
-->
<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import NewCompetitionWizard from '#lib/screens/NewCompetitionWizard.svelte';

  const id = $derived(page.params['id'] ?? '');
  const wizardFlag = $derived(page.url.searchParams.get('wizard') === '1');
  const isWizardRoute = $derived(id === '_new' && wizardFlag);

  $effect(() => {
    // Non-wizard navigation: bounce to readout. Avoid bouncing while
    // the wizard overlay is the intended view.
    if (!isWizardRoute && id && id !== '_new') {
      void goto(resolve('/competition/[id]/readout', { id: id }), { replace: true });
    }
  });
</script>

{#if isWizardRoute}
  <NewCompetitionWizard />
{:else if id && id !== '_new'}
  <p class="muted">…</p>
{:else}
  <p class="muted">Ingen tävling vald.</p>
{/if}

<style>
  .muted {
    color: var(--fg-muted);
  }
</style>
