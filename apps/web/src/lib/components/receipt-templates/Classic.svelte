<!--
  Authored for lool. Not ported from upstream.

  Classic receipt template — default mall.
  Header rows (event name + date, runner + card, class + club + start),
  then a full controls list (#, code, split, cumulative), then total +
  place + thanks footer.

  Port of the `if (tpl === 'classic')` branch in
  the original design sketch.
-->
<script lang="ts">
  import { t } from '#lib/i18n/index.ts';
  import type { ReceiptTemplateProps } from './types.ts';
  import PunchCode from './PunchCode.svelte';
  import { punchNo } from './punchLabels.ts';

  let { read }: ReceiptTemplateProps = $props();
</script>

<div class="rcpt-title">{t('rcpt.title')}</div>
<div class="rcpt-row">
  <span>{read.competitionName}</span><span>{read.competitionDate}</span>
</div>
<div class="rcpt-row">
  <b>{read.name}</b><span>{read.cardNumber}</span>
</div>
<div class="rcpt-row">
  <span>{read.cls}{read.club ? ` · ${read.club}` : ''}{read.bib ? ` · ${t('rcpt.bib', { bib: read.bib })}` : ''}</span>
  <span>{read.startTime}</span>
</div>
<div class="rcpt-sep"></div>

<div class="ctrl-head">{t('rcpt.controls')}</div>
<table class="splits-rcpt">
  <tbody>
    {#each read.punches as p, i (i)}
      <tr>
        <td>{punchNo(read.punches, i)}</td>
        <td><PunchCode {p} /></td>
        <td>{p.split}</td>
        <td>{p.time}</td>
      </tr>
    {/each}
  </tbody>
</table>

<div class="rcpt-sep"></div>
<div class="rcpt-row rcpt-total">
  <span>{t('rcpt.total')}</span><span>{read.elapsed} {read.statusLabel}</span>
</div>
{#if read.untimed}
  <div class="rcpt-row"><span>{t('ro.untimed')}</span></div>
{/if}
{#if read.place}
  <div class="rcpt-row">
    <span>{t('rcpt.place')} {read.cls}</span><b>{read.place}</b>
  </div>
{/if}
<div class="rcpt-foot">{t('rcpt.thanks')}</div>

<style>
  .ctrl-head {
    font-weight: 700;
    margin-bottom: 4px;
  }
</style>
