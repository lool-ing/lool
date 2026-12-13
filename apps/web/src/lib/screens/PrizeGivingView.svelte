<!--
  Authored for lool. Not ported from upstream.

  PrizeGivingView — the prize-giving presentation (ADR-0019),
  /competition/:id/prisutdelning, for the TV at 1920×1080. The official
  clicks through it (arrow keys, space, page keys of a presenter clicker, or
  a click on the slide). Everything shown comes from guess-results/full and
  the fika board, read once; prize-giving.ts orders it for the reveal.

   - The step lives in the link (`onStep`), so a reload stays where it was.
   - Moving forward onto the last slide publishes the results, once. Opening
     at that step from the link never does.
   - A Christmas look when the theme is 'jul'. Confetti is CSS only and
     left out for those who ask for less motion.
   - With the operator's own sounds in static/prize (never in git), the
     first press plays the intro and naming someone waits for the fanfare's
     hit. Another press skips the wait. Without the files: no sound, no wait.
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import {
    ApiError,
    getFikaBoard,
    getGuessResultsFull,
    patchCompetition,
  } from '#lib/api/client.ts';
  import { formatGuess, type FikaBoardDTO, type GuessResultsDTO } from '@lool-ing/shared-types';
  import FikaBars from './FikaBars.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import JulPynt from './JulPynt.svelte';
  import PrizeIntro from './PrizeIntro.svelte';
  import { clockSpan, signedDeviation } from './guess-board.ts';
  import { buildDeck, offBy, prizeYear, type ClassWho, type Who } from './prize-giving.ts';

  interface Props {
    competitionId: string;
    /** The step from the link; clamped to the deck. */
    initialStep?: number;
    /** Called with the step after every move, to keep it in the link. */
    onStep?: (step: number) => void;
  }
  let { competitionId, initialStep = 0, onStep = () => {} }: Props = $props();

  let results = $state<GuessResultsDTO | null>(null);
  let fika = $state<FikaBoardDTO | null>(null);
  let problem = $state<'forbidden' | 'load' | null>(null);
  let step = $state(untrack(() => Math.max(0, initialStep)));
  let full = $state(false);
  let publish = $state<'idle' | 'ask' | 'busy' | 'done' | 'failed'>('idle');

  const deck = $derived(results ? buildDeck(results, fika) : []);
  const cur = $derived(Math.min(step, Math.max(deck.length - 1, 0)));
  const slide = $derived(deck[cur]);
  const jul = $derived(results?.theme === 'jul');
  const year = $derived(results ? prizeYear(results) : 0);
  const fikaMax = $derived(Math.max(1, ...(fika?.guests ?? []).map((g) => g.total)));
  const published = $derived(publish === 'done' || results?.results_revealed === true);

  onMount(() => {
    void (async () => {
      // Both before the deck exists: a deck that grows later would move the
      // restored step and could reach the last slide, and publish, too soon.
      // A board that will not load is a deck without the fika part.
      const board = getFikaBoard(competitionId).catch(() => null);
      try {
        const r = await getGuessResultsFull(competitionId);
        fika = await board;
        results = r;
      } catch (e) {
        problem = e instanceof ApiError && e.status === 403 ? 'forbidden' : 'load';
      }
    })();
  });

  async function doPublish(): Promise<void> {
    // Not on the flag read at load: Tävlingsinfo may have hidden it since.
    if (publish === 'busy' || publish === 'done') return;
    publish = 'busy';
    try {
      await patchCompetition(competitionId, { results_revealed: true });
      publish = 'done';
    } catch (e) {
      console.error('publish failed:', e);
      publish = 'failed';
    }
  }

  /** Where in fanfar.mp3 the drum roll ends in its final hit. */
  const FANFARE_HIT_MS = 3400;
  /** Whether the operator has put the two sounds in place. */
  let sounds = false;
  let intro = $state<'ready' | 'playing' | 'done'>('ready');
  let introAt = 0;
  let waiting = $state(false);
  let reveal: ReturnType<typeof setTimeout> | undefined;
  let fanfare: HTMLAudioElement | undefined;

  function stopWaiting(): void {
    clearTimeout(reveal);
    waiting = false;
  }

  /** The slide that names someone, after one that did not. */
  const naming = (i: number): boolean => {
    const next = deck[i];
    if (next === undefined) return false;
    if (next.kind === 'fika-champion') return true;
    return (
      (next.kind === 'award' || next.kind === 'place' || next.kind === 'organiser') &&
      next.who !== null
    );
  };

  function forward(): void {
    if (sounds && cur === 0 && slide?.kind === 'title' && intro !== 'done') {
      if (intro === 'ready') {
        intro = 'playing';
        introAt = Date.now();
        return;
      }
      // A double press must not skip the intro it has just started.
      if (Date.now() - introAt < 1500) return;
      intro = 'done';
    }
    const to = cur + 1;
    if (!sounds || waiting || !naming(to)) {
      stopWaiting();
      move(to);
      return;
    }
    waiting = true;
    const show = () => {
      if (!waiting) return;
      stopWaiting();
      move(to);
    };
    reveal = setTimeout(show, FANFARE_HIT_MS);
    fanfare?.pause();
    fanfare = new Audio('/prize/fanfar.mp3');
    fanfare.play().catch(show);
  }

  function back(): void {
    if (waiting) {
      fanfare?.pause();
      stopWaiting();
    } else move(cur - 1);
  }

  onMount(() => {
    void Promise.all(
      ['intro', 'fanfar'].map(async (name) => {
        const res = await fetch(`/prize/${name}.mp3`, { method: 'HEAD' });
        return res.ok && (res.headers.get('content-type') ?? '').startsWith('audio/');
      })
    ).then(
      (found) => (sounds = found.every(Boolean)),
      () => {}
    );
    return () => {
      clearTimeout(reveal);
      fanfare?.pause();
    };
  });

  function move(to: number): void {
    const from = cur;
    const next = Math.max(0, Math.min(to, deck.length - 1));
    if (next === from) return;
    step = next;
    onStep(next);
    // Only a move forward onto the last slide, never a restored step.
    if (next > from && next === deck.length - 1) void doPublish();
  }

  const fromControl = (e: Event) =>
    e.target instanceof Element && e.target.closest('button, a, input, select, textarea') !== null;

  function onKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey || fromControl(e)) return;
    if (['ArrowRight', ' ', 'PageDown'].includes(e.key)) {
      if (!e.repeat) forward();
    } else if (['ArrowLeft', 'PageUp'].includes(e.key)) back();
    else return;
    e.preventDefault();
  }

  const closest = $derived(results?.rules?.organiser === 'closest');
  const inClass = (name: string | null) => name ?? t('prize.wholeRace');
  const award = (a: string) => t(`prize.award.${a}`);
  /** "gissade 5:00 · sprang 4:56 · 0:04 ifrån, för snabb". */
  const details = (w: Who, d: number) =>
    d === 0
      ? t('prize.spotOn', { guess: formatGuess(w.guess_ms!), time: clockSpan(w.time_ms!) })
      : `${t('prize.details', {
          guess: formatGuess(w.guess_ms!),
          time: clockSpan(w.time_ms!),
          off: offBy(d),
        })}, ${d < 0 ? t('prize.tooFast') : t('prize.tooSlow')}`;
  const CONFETTI = Array.from({ length: 36 }, (_, i) => i);
  const COLORS = ['#f2c14e', '#c8102e', '#ffffff', '#3ba76a', '#5fa8ff'];
</script>

<svelte:window onkeydown={onKey} />
<svelte:document onfullscreenchange={() => (full = document.fullscreenElement !== null)} />

{#snippet confetti()}
  <div class="confetti" aria-hidden="true" data-testid="prize-confetti">
    {#each CONFETTI as i (i)}
      <span
        style:left="{(i * 29) % 100}%"
        style:background={COLORS[i % COLORS.length]}
        style:animation-delay="{(i % 9) * 0.25}s"
        style:animation-duration="{3 + (i % 4)}s"
      ></span>
    {/each}
  </div>
{/snippet}

{#snippet names(list: string[])}
  <ul class="names">
    {#each list as n, i (i)}<li>{n}</li>{/each}
  </ul>
{/snippet}

<!-- One column a class, side by side. -->
{#snippet side(classes: ClassWho[])}
  <div class="side" data-testid="prize-side">
    {#each classes as c (c.className)}
      <section>
        {#if c.className !== null}<p class="sub">{c.className}</p>{/if}
        {#each c.who as w (w.competitor_id)}
          <p class="side-name">{w.name}</p>
          {#if w.deviation_s !== null}
            <p class="detail" data-testid="prize-detail">{details(w, w.deviation_s)}</p>
          {/if}
        {:else}
          <p class="side-name">—</p>
        {/each}
      </section>
    {/each}
  </div>
{/snippet}

<!-- A child gets only how far off; the others the guess and time too. -->
{#snippet people(list: Who[], child: boolean = false)}
  <ul class="names">
    {#each list as w, i (i)}
      <li>
        {w.name}
        {#if w.deviation_s !== null}
          <span class="detail" data-testid="prize-detail">
            {child ? t('prize.childOff', { off: offBy(w.deviation_s) }) : details(w, w.deviation_s)}
          </span>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<div class="prize" class:jul data-testid="prize-giving">
  {#if jul}<JulPynt part="garland" />{/if}
  {#if problem === 'forbidden'}
    <p class="msg" role="alert" data-testid="prize-forbidden">{t('prize.forbidden')}</p>
  {:else if problem === 'load'}
    <p class="msg" role="alert">{t('prize.loadError')}</p>
  {:else if slide && results}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <main
      class="slide"
      class:waiting
      data-testid="prize-slide"
      data-kind={slide.kind}
      onclick={(e) => {
        if (!fromControl(e)) forward();
      }}
    >
      {#if jul}<JulPynt part="corner" />{/if}
      {#if slide.kind === 'title' && intro === 'playing'}
        <PrizeIntro {results} {fika} onDone={() => (intro = 'done')} />
      {:else if slide.kind === 'title'}
        <h1>{results.name}</h1>
        <h2 class="big">{t('prize.title')}</h2>
      {:else if slide.kind === 'award'}
        <p class="sub">{slide.className}</p>
        <h2 class="big">{award(slide.award)}</h2>
        {#if slide.who}
          {@render people(slide.who, true)}
          {@render confetti()}
        {/if}
      {:else if slide.kind === 'place'}
        <h2>{t(`prize.place.${slide.place}`, { class: inClass(slide.className) })}</h2>
        {#if slide.who}
          {@render people(slide.who)}
          {#if slide.place === 1}{@render confetti()}{/if}
        {/if}
      {:else if slide.kind === 'winners'}
        <h2 class="big">{t('prize.winners')}</h2>
        {@render side(slide.classes)}
        {@render confetti()}
      {:else if slide.kind === 'drum'}
        <p class="drum"><Icon name="drum" size={220} /></p>
        <h2>{t(closest ? 'prize.drumClosest' : 'prize.drum', { year })}</h2>
      {:else if slide.kind === 'organiser'}
        <h2>{t(closest ? 'prize.organiserClosestIn' : 'prize.organiserIn', {
            class: inClass(slide.className),
          })}</h2>
        {#if slide.who}
          {@render people(slide.who)}
        {/if}
      {:else if slide.kind === 'organisers'}
        <h2 class="big">
          {t(
            slide.classes.flatMap((c) => c.who).length === 1
              ? 'prize.last.organisers'
              : 'prize.organisers',
            { year }
          )}
        </h2>
        {@render side(slide.classes)}
      {:else if slide.kind === 'fika-title'}
        <h2 class="big">{t('prize.fikaTitle')}</h2>
        <p class="nerd">{t('prize.fikaNerd')}</p>
      {:else if slide.kind === 'fika-bars' && fika}
        <h2>{t('prize.fikaTitle')}</h2>
        <FikaBars board={{ ...fika, guests: slide.guests }} max={fikaMax} />
      {:else if slide.kind === 'fika-champion'}
        <h2>{t('prize.fikaChampion')}</h2>
        {@render names(slide.names)}
        {@render confetti()}
      {:else if slide.kind === 'fika-guess'}
        <h2>{t('prize.fikaGuess')}</h2>
        <ul class="names">
          {#each slide.who as w, i (i)}
            <li>
              {w.name}
              <span class="detail" data-testid="prize-detail">
                {t('prize.fikaGuessDetail', { guess: w.guess, eaten: w.eaten })}
              </span>
            </li>
          {/each}
        </ul>
        {@render confetti()}
      {:else if slide.kind === 'results'}
        {@const c = slide.cls}
        <h2>
          {c.name}
          {#if slide.pages > 1}<span class="sub">{slide.page} / {slide.pages}</span>{/if}
        </h2>
        {#if slide.rows.length === 0}
          <p class="sub">{t('prize.noneFinished')}</p>
        {:else}
          <table class="results">
            <thead>
              <tr>
                {#if c.counts_worst}<th>{t('prize.colPlace')}</th>{/if}
                <th class="nm">{t('big.colName')}</th>
                {#if !c.counts_worst}<th class="nm">{t('prize.colAward')}</th>{/if}
                <th>{t('big.colGuess')}</th>
                <th>{t('big.colRun')}</th>
                {#if c.counts_worst}<th>{t('big.colDev')}</th>{/if}
              </tr>
            </thead>
            <tbody>
              {#each slide.rows as r (r.competitor_id)}
                <tr>
                  {#if c.counts_worst}<td class="plc">{r.place ?? ''}</td>{/if}
                  <td class="nm">{r.name}</td>
                  {#if !c.counts_worst}<td class="nm">{r.award ? award(r.award) : ''}</td>{/if}
                  <td>{r.guess_ms !== null ? formatGuess(r.guess_ms) : '—'}</td>
                  <td>{r.time_ms !== null ? clockSpan(r.time_ms) : '—'}</td>
                  {#if c.counts_worst}
                    <td>{r.deviation_s !== null ? signedDeviation(r.deviation_s) : ''}</td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      {:else if slide.kind === 'last'}
        <h2 class="big" data-testid="prize-last">
          {published ? t('prize.last.title') : t('prize.last.notYet')}
        </h2>
        <ul class="summary">
          {#each slide.summary as s (s.className)}
            <li>
              <strong>{s.className ?? t('prize.wholeRaceHead')}</strong>
              {#if s.winners !== null}
                {t('prize.last.winners')}: {s.winners.join(', ') || '—'}
              {/if}
              {#if s.organisers && s.organisers.length > 0}
                {#if s.winners !== null}·{/if}
                {t('prize.last.organisers', { year })}: {s.organisers.join(', ')}
              {/if}
            </li>
          {/each}
        </ul>
        {#if published}<p class="sub">{t('prize.last.body')}</p>{/if}
      {/if}
    </main>
  {/if}

  <footer class="controls">
    <span class="muted">{t('prize.step', { n: cur + 1, total: Math.max(deck.length, 1) })}</span>
    {#if !full}
      <button type="button" onclick={() => void document.documentElement.requestFullscreen?.()}>
        {t('prize.fullscreen')}
      </button>
    {/if}
    {#if results}
      {#if published}
        <span data-testid="prize-published">{t('prize.published')}</span>
      {:else if publish === 'ask' || publish === 'busy'}
        <span>{t('prize.publish.ask')}</span>
        <button type="button" disabled={publish === 'busy'} onclick={() => (publish = 'idle')}>
          {t('prize.publish.cancel')}
        </button>
        <button type="button" disabled={publish === 'busy'} onclick={() => void doPublish()}>
          {t('prize.publish.confirm')}
        </button>
      {:else}
        <button type="button" data-testid="prize-publish" onclick={() => (publish = 'ask')}>
          {t('prize.publish')}
        </button>
      {/if}
      {#if publish === 'failed'}
        <span role="alert" data-testid="prize-publish-failed">{t('prize.publishFailed')}</span>
      {/if}
    {/if}
  </footer>
</div>

<style>
  .prize {
    --big-bg: var(--bg);
    --big-fg: var(--fg);
    --big-muted: var(--fg-muted);
    --big-card: var(--bg-elev);
    --big-win: var(--fg);
    position: fixed;
    inset: 0;
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 42px 40px 16px;
    overflow: hidden;
    background: var(--big-bg);
    color: var(--big-fg);
    font-size: 36px;
  }
  .prize.jul {
    --big-bg: #0f3d2e;
    --big-fg: #fff8ec;
    --big-muted: #d8cfbf;
    --big-card: #154c3a;
    --big-win: #f2c14e;
  }
  .slide {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 24px;
    padding: 20px 40px;
    overflow: hidden;
    text-align: center;
    cursor: pointer;
    background: var(--big-card);
    border-radius: 16px;
  }
  .waiting h2 {
    animation: shake 0.18s infinite;
  }
  .jul .slide {
    outline: 2px solid rgb(242 193 78 / 0.35);
    outline-offset: -2px;
  }
  h1 {
    margin: 0;
    font-size: 96px;
  }
  h2 {
    margin: 0;
    font-size: 64px;
  }
  h2.big {
    font-size: 110px;
    color: var(--big-win);
  }
  .sub,
  .muted {
    margin: 0;
    color: var(--big-muted);
    font-size: 40px;
  }
  .names {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 120px;
    font-weight: 800;
    line-height: 1.15;
  }
  .names li {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .detail {
    margin: 0;
    font-size: 40px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--big-muted);
  }
  .side {
    display: grid;
    grid-auto-columns: 1fr;
    grid-auto-flow: column;
    gap: 48px;
    width: 100%;
  }
  .side section {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .side .side-name {
    margin: 0;
    font-size: 64px;
    font-weight: 800;
    line-height: 1.15;
    overflow-wrap: anywhere;
  }
  .side .detail {
    font-size: 30px;
  }
  .nerd {
    max-width: 1500px;
    margin: 0;
    font-size: 40px;
    line-height: 1.4;
    color: var(--big-muted);
  }
  .drum {
    margin: 0;
    line-height: 0;
    animation: shake 0.5s infinite;
  }
  .summary {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 40px;
    text-align: left;
  }
  .summary li {
    padding: 6px 0;
  }
  .results {
    border-collapse: collapse;
    font-size: 40px;
    font-variant-numeric: tabular-nums;
  }
  .results th {
    padding: 0 0 6px 28px;
    font-size: 26px;
    color: var(--big-muted);
    text-align: right;
  }
  .results td {
    padding: 6px 0 6px 28px;
    text-align: right;
    white-space: nowrap;
  }
  .results .nm {
    text-align: left;
  }
  .plc {
    font-weight: 800;
  }
  .msg {
    margin: auto;
    max-width: 1300px;
    font-size: 56px;
    text-align: center;
  }
  .controls {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 16px;
    font-size: 22px;
    opacity: 0.8;
  }
  .controls .muted {
    font-size: 22px;
  }
  .controls button {
    font-size: 22px;
    padding: 4px 14px;
    /* The theme's own colours: a browser button is light grey on any card. */
    background: var(--big-card);
    color: var(--big-fg);
    border: 1px solid var(--big-muted);
    border-radius: 8px;
  }
  .confetti {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .confetti span {
    position: absolute;
    top: -40px;
    width: 18px;
    height: 30px;
    border-radius: 3px;
    animation: fall linear infinite;
  }
  @keyframes fall {
    to {
      transform: translateY(1200px) rotate(720deg);
    }
  }
  @keyframes shake {
    0%,
    100% {
      transform: rotate(-6deg);
    }
    50% {
      transform: rotate(6deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .confetti {
      display: none;
    }
    .drum,
    .waiting h2 {
      animation: none;
    }
  }
</style>
