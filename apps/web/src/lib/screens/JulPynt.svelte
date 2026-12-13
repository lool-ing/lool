<!--
  Authored for lool. Not ported from upstream.

  JulPynt — Christmas decoration for the "Gissa din tid" screens. The
  parent shows it only when the competition theme is 'jul'. Every part is
  decoration (alt="", aria-hidden, no pointer events) and takes no room
  from the results:

   - garland: a spruce garland across the top of the nearest positioned
     ancestor, over its top padding.
   - corner: a spruce corner in the top right (or left) of a card that
     has position: relative.
   - sprig: a small sprig in the top right of such a card.
   - bells: bells down the right side of such a banner; the banner keeps
     about 112 px free on its right.
   - tree: a tree with presents at the foot of a flex column. It takes
     the space left over, up to 280 px, and is left out below 96 px.

  The pictures in static/jul were made for lool with Google Gemini in
  December 2026, in the style of the mirror's pictures: no logos, no text,
  no real people.
-->
<script lang="ts">
  interface Props {
    part: 'garland' | 'corner' | 'sprig' | 'bells' | 'tree';
    side?: 'left' | 'right';
  }
  let { part, side = 'right' }: Props = $props();

  const FILE = { corner: 'horn', sprig: 'kvist', bells: 'bjallror' } as const;
</script>

{#if part === 'garland'}
  <div class="garland" aria-hidden="true" data-testid="julpynt"></div>
{:else if part === 'tree'}
  <div class="tree" aria-hidden="true"><img src="/jul/gran.webp" alt="" /></div>
{:else}
  <img class="{part} {side}" src="/jul/{FILE[part]}.webp" alt="" aria-hidden="true" />
{/if}

<style>
  .garland {
    position: absolute;
    inset: 0 0 auto;
    height: clamp(48px, 6vh, 64px);
    background: url('/jul/girlang.webp') repeat-x left center / auto 100%;
    pointer-events: none;
  }
  img {
    pointer-events: none;
  }
  .corner,
  .sprig {
    position: absolute;
    top: 0;
  }
  .corner {
    width: clamp(64px, 9vh, 96px);
  }
  .sprig {
    width: 56px;
  }
  .right {
    right: 0;
  }
  .left {
    left: 0;
    transform: scaleX(-1);
  }
  .bells {
    position: absolute;
    top: 0;
    right: 32px;
    height: 100%;
  }
  .tree {
    flex: 1 1 0;
    min-height: 0;
    max-height: 280px;
    margin-top: auto;
    container-type: size;
  }
  .tree img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center bottom;
  }
  @container (max-height: 96px) {
    .tree img {
      display: none;
    }
  }
</style>
