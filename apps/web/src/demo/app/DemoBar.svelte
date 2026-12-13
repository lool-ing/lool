<!--
  Authored for lool. Not ported from upstream.

  The bar under the public app demo: says it is a demo, and plays the
  recorded day one card at a time on every screen (start.ts). The bar
  pauses, takes the next card at once, or starts over.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { resolve } from '$app/paths';
  import { t } from '#lib/i18n/index.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import type { Replay } from './replay.ts';

  interface Props {
    replay: Replay;
    /** Cards in the recording. */
    total: number;
  }

  let { replay, total }: Props = $props();

  // Same form as the speaker demo: no sign-in needed, email optional.
  const FEEDBACK_URL =
    'https://docs.google.com/forms/d/e/1FAIpQLSfnc-C7BEamVhOhkWRmUsqg2c-3OrA8LTEUYLsUBt9A1ONpbw/viewform';
  const FIRST_MS = 2500;
  const EVERY_MS = 6000;

  // The speaker demo sits next to the app on the site (docs/speaker-demo);
  // open in another tab, it follows the cards (SpeakerDemo.svelte).
  const SPEAKER_URL = `${resolve('/')}../speaker-demo/`;
  const sync = new BroadcastChannel('lool-demo');

  let shown = $state(0);
  // The bar wraps on a narrow screen; the page keeps its last rows above it.
  let height = $state(0);
  $effect(() => {
    document.body.style.paddingBottom = `${height}px`;
  });
  let playing = $state(true);
  let timer: ReturnType<typeof setTimeout> | null = null;

  function next(): void {
    replay.next();
    shown = replay.step;
    sync.postMessage({ at_ms: replay.atMs });
    if (shown >= total) playing = false;
  }

  // One card at a time, timed from the last one; the first comes sooner.
  $effect(() => {
    if (timer) clearTimeout(timer);
    timer = playing ? setTimeout(next, shown === 0 ? FIRST_MS : EVERY_MS) : null;
  });
  onDestroy(() => {
    if (timer) clearTimeout(timer);
    sync.close();
  });
</script>

<div
  class="bar"
  role="group"
  aria-label={t('demo.playback')}
  bind:clientHeight={height}
  data-testid="demo-bar"
>
  <span class="note" data-testid="demo-note">
    <Icon name="info" />
    {t('demo.appNote')}
  </span>
  <button
    type="button"
    class="btn"
    disabled={shown >= total}
    onclick={() => (playing = !playing)}
    data-testid="demo-play"
  >
    <Icon name={playing ? 'pause' : 'play'} />
    {playing ? t('demo.pause') : t('demo.play')}
  </button>
  <button type="button" class="btn" disabled={shown >= total} onclick={next} data-testid="demo-next">
    <Icon name="chevron-right" />
    {t('demo.next')}
  </button>
  <span class="count" aria-live="polite" data-testid="demo-count">
    {t('demo.cardOf', { n: shown, total })}
  </span>
  <button type="button" class="btn" onclick={() => window.location.reload()} data-testid="demo-restart">
    {t('demo.restart')}
  </button>
  <a class="speaker" href={SPEAKER_URL} target="_blank" rel="noopener" data-testid="demo-speaker">
    {t('demo.speakerAlongside')}
  </a>
  <a href={FEEDBACK_URL} target="_blank" rel="noopener">{t('demo.feedback')}</a>
</div>

<style>
  .bar {
    position: fixed;
    inset: auto 0 0 0;
    /* Under dialogs (50), the phone menu and toasts. */
    z-index: 40;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-xs) var(--space-md);
    border-top: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--fg);
  }
  .note {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-right: auto;
  }
  .bar a {
    color: var(--fg);
    font-weight: 700;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: var(--hit);
    padding: 0 var(--space-md);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-elev);
    color: var(--fg);
    font-size: var(--fs-body);
    white-space: nowrap;
  }
  .btn:disabled {
    color: var(--fg-muted);
  }
  /* Two tabs side by side need a wide screen. */
  @media (max-width: 640px) {
    .speaker {
      display: none;
    }
  }
  .count {
    font-family: var(--font-mono);
    font-feature-settings: 'tnum' 1;
    font-weight: 700;
  }
</style>
