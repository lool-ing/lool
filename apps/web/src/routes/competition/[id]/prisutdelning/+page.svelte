<!--
  Authored for lool. Not ported from upstream.

  /competition/:id/prisutdelning — the prize-giving presentation
  (ADR-0019). Thin shell; PrizeGivingView owns the deck. The step is kept
  in the link (?steg=N) so a reload stays where it was.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import PrizeGivingView from '#lib/screens/PrizeGivingView.svelte';

  const competitionId = $derived(page.params['id'] ?? '');
  // Read once; the view clamps it to the deck.
  const initialStep = untrack(() => parseInt(page.url.searchParams.get('steg') ?? '', 10) || 0);

  function onStep(step: number): void {
    const u = new URL(page.url.href);
    u.searchParams.set('steg', String(step));
    replaceState(u, page.state);
  }
</script>

{#if competitionId}
  {#key competitionId}
    <PrizeGivingView {competitionId} {initialStep} {onStep} />
  {/key}
{/if}
