<!--
  Authored for lool. Not ported from upstream.

  FikaBars — the fika board as a bar race (ADR-0019): a row per guest,
  most eaten first, stacked per item with the item's own icon
  (static/fika/<item>.webp, made for lool) and its count. Bars grow and
  rows change places with an animation, readable on a TV across a room.
-->
<script lang="ts">
  import { flip } from 'svelte/animate';
  import { t } from '#lib/i18n/index.ts';
  import type { FikaBoardDTO } from '@lool-ing/shared-types';

  interface Props {
    board: FikaBoardDTO;
    /** The leader's total, when `board` is one page of a longer board. */
    max?: number;
  }
  let { board, max: leaderTotal }: Props = $props();

  const guests = $derived(
    [...board.guests].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'sv'))
  );
  const max = $derived(leaderTotal ?? Math.max(1, ...board.guests.map((g) => g.total)));
  const pct = (n: number) => `${Math.round((n / max) * 1000) / 10}%`;
</script>

<div class="fika-bars" data-testid="fika-bars">
  <ul class="legend">
    {#each board.items as item (item)}
      <li><img src="/fika/{item}.webp" alt="" /><span>{t(`fika.item.${item}`)}</span></li>
    {/each}
  </ul>
  <ol class="rows">
    {#each guests as g (g.competitor_id)}
      <li class="row" data-testid="fika-row" data-id={g.competitor_id} animate:flip={{ duration: 700 }}>
        <span class="name">{g.name}</span>
        <span class="track">
          <span class="bar" style:width={pct(g.total)} data-testid="fika-bar">
            {#each board.items as item (item)}
              {#if g.counts[item] > 0}
                <span
                  class="seg seg-{item}"
                  style:flex-grow={g.counts[item]}
                  data-testid="fika-seg"
                  data-item={item}
                >
                  <img src="/fika/{item}.webp" alt={t(`fika.item.${item}`)} />
                  <span class="n">{g.counts[item]}</span>
                </span>
              {/if}
            {/each}
          </span>
        </span>
        <span class="total">{g.total}</span>
      </li>
    {/each}
  </ol>
</div>

<style>
  .fika-bars {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .legend {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 12px 28px;
    font-size: 24px;
  }
  .legend li {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .legend img {
    width: 40px;
    height: 40px;
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(8ch, 16ch) 1fr 4ch;
    align-items: center;
    gap: 16px;
    font-size: 28px;
  }
  .name {
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .track {
    display: flex;
    height: 56px;
    border-radius: 10px;
    overflow: hidden;
    background: rgb(127 127 127 / 0.15);
  }
  .bar {
    display: flex;
    transition: width 800ms ease;
  }
  /* Each item as long as its count; what does not fit is left out rather
     than cut, the icon first, and the legend names the colour. */
  .seg {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 0;
    min-width: 0;
    overflow: hidden;
    container-type: inline-size;
    color: #1b1b1b;
    font-weight: 700;
    transition: flex-grow 800ms ease;
  }
  /* The spacing is the labels' own: an empty segment is only its share. */
  .seg img {
    width: 40px;
    height: 40px;
    margin-left: 8px;
  }
  .seg .n {
    padding-right: 8px;
  }
  @container (max-width: 76px) {
    .seg img {
      display: none;
    }
    .seg .n {
      padding-left: 8px;
    }
  }
  @container (max-width: 40px) {
    .seg .n {
      display: none;
    }
  }
  .seg img {
    width: 40px;
    height: 40px;
    flex: none;
  }
  .seg-pepparkaka {
    background: #ecc9a6;
  }
  .seg-grot {
    background: #c9dcf0;
  }
  .seg-glogg {
    background: #f3bdc6;
  }
  .seg-mandlar_russin {
    background: #e6d3bd;
  }
  .seg-lussebulle {
    background: #f7e08f;
  }
  .total {
    font-weight: 800;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar,
    .seg {
      transition: none;
    }
  }
</style>
