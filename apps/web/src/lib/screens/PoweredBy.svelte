<!--
  Authored for lool. Not ported from upstream.

  The quiet "Drivs av ⅃ooL" line of the TV screens. It lies in the bottom
  padding of a positioned screen, so it takes no room from the results.
  No link: there is no page to send anyone to yet.
-->
<script lang="ts">
  import { t } from '#lib/i18n/index.ts';
</script>

<p class="powered">{t('big.poweredBy')}</p>

<style>
  .powered {
    position: absolute;
    right: 40px;
    /* The overview's bottom padding is 19 px at 1366×768. */
    bottom: 1px;
    margin: 0;
    font-size: 16px;
    line-height: 18px;
    /* The screen's own text colour, muted: right in every theme. */
    opacity: 0.75;
  }
  /* The line is for the TVs; a phone has no padding to hold it. */
  @media (max-width: 900px) {
    .powered {
      display: none;
    }
  }
</style>
