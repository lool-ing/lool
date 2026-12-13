<!--
  Authored for lool. Not ported from upstream.

  Unknown routes land here (the edge serves 200.html and the client
  router decides). 404 gets the loo joke; anything else a plain message.
-->
<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import Button from '#lib/ui/Button.svelte';
  import { t } from '../lib/i18n/index.ts';
</script>

<section class="error" data-testid="error-page">
  <h1>
    {page.status === 404 ? t('error.notFound') : t('error.generic')}
  </h1>
  {#if page.status !== 404 && page.error?.message}
    <p data-testid="error-message">{page.error.message}</p>
  {/if}
  <Button size="lg" onclick={() => goto(resolve('/'))} data-testid="error-back">
    {t('error.backToStart')}
  </Button>
</section>

<style>
  .error {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-md);
    padding: var(--space-xl) var(--space-md);
  }
  h1 {
    margin: 0;
    font-size: 26px;
    letter-spacing: -0.01em;
  }
  p {
    margin: 0;
  }
</style>
