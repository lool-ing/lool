<!--
  Authored for lool. Not ported from upstream.

  Link shown next to a "no Eventor key" message: one step to the field
  where the key is entered (ADR-0011 rule 4).
-->
<script lang="ts">
  import { resolve } from '$app/paths';
  import { t } from '../i18n/index.ts';
</script>

<a class="key-link" href={resolve('/installningar') + '#eventor'} data-testid="eventor-key-link">
  {t('eventor.keyLink')}
</a>

<style>
  .key-link {
    display: inline-flex;
    align-items: center;
    min-height: var(--hit);
    color: var(--fg);
    font-size: var(--fs-label);
    font-weight: 500;
    text-decoration: underline;
  }
</style>
