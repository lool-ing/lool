<!--
  Authored for lool. Not ported from upstream.

  PrizeIntro — the show on the prize-giving's title slide while the
  operator's own intro (static/prize/intro.mp3, never in git) plays. What
  shows follows the audio's clock, so the words land with the voice. It
  names nobody and shows no guess: the prizes come after it.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import type { FikaBoardDTO, GuessResultsDTO } from '@lool-ing/shared-types';

  interface Props {
    results: GuessResultsDTO;
    fika: FikaBoardDTO | null;
    /** The intro has ended, or could not be played. */
    onDone: () => void;
  }
  let { results, fika, onDone }: Props = $props();

  let at = $state(0);
  let mascot = $state('/api/maskot');

  // "Stora klubbens Skinkloppet": the organiser small, the race large.
  const words = $derived(results.name.trim().split(/\s+/));
  const race = $derived(words.at(-1) ?? '');
  const organiser = $derived(words.slice(0, -1).join(' '));

  const finished = $derived(results.classes.flatMap((c) => c.finished));
  const runMin = $derived(
    Math.round(finished.reduce((sum, r) => sum + (r.time_ms ?? 0), 0) / 60_000)
  );
  const eaten = $derived((fika?.guests ?? []).reduce((sum, g) => sum + g.total, 0));

  type Scene = { from: number; big: string; small?: string };
  const scenes = $derived<Scene[]>([
    { from: 0, big: '' },
    { from: 2.8, big: 'Mina damer och herrar …' },
    { from: 6.1, big: 'Det är dags …' },
    { from: 7.7, big: 'Prisutdelning!' },
    { from: 12.1, big: 'PRISUTDELNING!' },
    { from: 16.7, big: organiser || race },
    { from: 21.6, big: `${race}!`, small: organiser },
    { from: 26.5, big: `${finished.length}`, small: 'löpare i mål' },
    {
      from: 30,
      big: `${Math.floor(runMin / 60)} tim ${runMin % 60} min`,
      small: 'sprang de tillsammans',
    },
    ...(eaten > 0 ? [{ from: 33.5, big: `${eaten} fika`, small: 'försvann under tiden' }] : []),
    { from: 37, big: 'Men vem gissade bäst?' },
    { from: 41, big: 'Nu kör vi!' },
  ]);
  const index = $derived(scenes.findLastIndex((s) => s.from <= at));
  const scene = $derived(scenes[index]!);
  const party = $derived((at >= 21.6 && at < 26.5) || at >= 41);
  const parade = ['/jul/grislopare.webp', '/jul/julbock.webp', '/fika/pepparkaka.webp'];
  const treats = ['/fika/lussebulle.webp', '/fika/glogg.webp', '/fika/grot.webp'];
  const FLAKES = Array.from({ length: 60 }, (_, i) => i);
  const CONFETTI = Array.from({ length: 70 }, (_, i) => i);
  const COLORS = ['#f2c14e', '#c8102e', '#ffffff', '#3ba76a', '#5fa8ff'];

  onMount(() => {
    const audio = new Audio('/prize/intro.mp3');
    let gone = false;
    const done = () => {
      if (!gone) onDone();
    };
    audio.onended = done;
    audio.onerror = done;
    audio.play().catch(done);
    const tick = setInterval(() => (at = audio.currentTime), 80);
    return () => {
      gone = true;
      clearInterval(tick);
      audio.pause();
    };
  });
</script>

<div class="intro" class:party data-testid="prize-intro">
  <div class="layer" aria-hidden="true">
    {#each FLAKES as i (i)}
      <i
        class="flake"
        style:left="{(i * 37) % 100}%"
        style:animation-delay="-{(i * 7) % 12}s"
        style:animation-duration="{7 + (i % 6)}s"
        style:scale={0.5 + (i % 4) * 0.35}
      ></i>
    {/each}
  </div>

  {#key index}
    <div class="words" class:shout={at >= 12.1 && at < 16.7}>
      {#if scene.small && at < 26.5}<p class="small">{scene.small}</p>{/if}
      <p class="big">{scene.big}</p>
      {#if scene.small && at >= 26.5}<p class="small">{scene.small}</p>{/if}
    </div>
  {/key}

  {#if at >= 21.6}
    <img class="hero" src={mascot} alt="" onerror={() => (mascot = '/jul/grislopare.webp')} />
  {/if}
  {#if at >= 26.5}
    <div class="layer" aria-hidden="true">
      {#each at >= 33.5 && at < 37 ? treats : parade as src, i (src)}
        <img class="runner" {src} alt="" style:animation-delay="{i * 1.1}s" />
      {/each}
    </div>
  {/if}
  {#if party}
    <div class="layer" aria-hidden="true">
      {#each CONFETTI as i (i)}
        <i
          class="bit"
          style:left="{(i * 29) % 100}%"
          style:background={COLORS[i % COLORS.length]}
          style:animation-delay="{(i % 12) * 0.12}s"
          style:animation-duration="{2.2 + (i % 4) * 0.5}s"
        ></i>
      {/each}
    </div>
  {/if}
</div>

<style>
  .intro {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: radial-gradient(circle at 50% 45%, #1d6a4f 0, #0b2c21 70%);
    color: #fff8ec;
  }
  .party {
    background: radial-gradient(circle at 50% 45%, #b3202f 0, #3d0a12 75%);
  }
  .layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .words {
    z-index: 1;
    animation: pop 0.5s cubic-bezier(0.2, 1.6, 0.4, 1);
  }
  .shout {
    animation:
      pop 0.5s cubic-bezier(0.2, 1.6, 0.4, 1),
      pulse 0.6s 0.5s infinite alternate ease-in-out;
  }
  .big {
    margin: 0;
    font-size: clamp(48px, 9vw, 170px);
    font-weight: 800;
    line-height: 1.1;
    color: #f2c14e;
    text-shadow: 0 6px 24px rgb(0 0 0 / 0.5);
  }
  .small {
    margin: 0;
    font-size: clamp(28px, 3.6vw, 70px);
    font-weight: 600;
  }
  .hero {
    z-index: 1;
    max-height: 34%;
    margin-top: 24px;
    animation: pulse 0.6s infinite alternate ease-in-out;
  }
  .runner {
    position: absolute;
    bottom: 12px;
    left: 0;
    height: 18%;
    animation: run 5.5s linear infinite backwards;
  }
  .flake {
    position: absolute;
    top: -20px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.8);
    animation: fall linear infinite;
  }
  .bit {
    position: absolute;
    top: -40px;
    width: 18px;
    height: 30px;
    border-radius: 3px;
    animation: fall linear infinite;
  }
  @keyframes pop {
    from {
      transform: scale(0.3);
      opacity: 0;
    }
  }
  @keyframes pulse {
    to {
      transform: scale(1.08) rotate(1.5deg);
    }
  }
  @keyframes run {
    from {
      transform: translateX(-30vw);
    }
    25% {
      transform: translateX(6vw) translateY(-18px) rotate(-5deg);
    }
    50% {
      transform: translateX(42vw) rotate(4deg);
    }
    75% {
      transform: translateX(74vw) translateY(-18px) rotate(-5deg);
    }
    to {
      transform: translateX(110vw);
    }
  }
  @keyframes fall {
    to {
      transform: translateY(1300px) rotate(720deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .layer {
      display: none;
    }
    .words,
    .hero {
      animation: none;
    }
  }
</style>
