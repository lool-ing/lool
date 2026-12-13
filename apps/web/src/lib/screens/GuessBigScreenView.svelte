<!--
  Authored for lool. Not ported from upstream.

  GuessBigScreenView — the "Gissa din tid" big screen (ADR-0019),
  /competition/:id/storskarm, for a TV across the room at 1920×1080. It
  covers the app shell. A Christmas look when the theme is 'jul'.

   - GET guess-results, again on every message on results:<id>, at most
     once a second, and every 10 s for edits that send none (the label).
     GET fika-board every 10 s (it is not broadcast). Only the newest
     answer counts. Clocks run on the edge's time, not the TV's.
   - The race clock; before the start, the countdown to the planned start.
     A planned start that has passed without a race start says so.
   - The latest read big: "gissade 32:00, sprang 31:12, 48 s ifrån!".
   - A slide every 15 s: each guessing class (placed, still out with the
     guessed finish, other statuses), then the organisers list under the
     label once someone is on it (the marked ones large, the rest after,
     furthest first), then the fika board.
   - Beside it: the leader and the largest deviation of each class, and
     the countdown to the next guessed finish.
   - Until the prize-giving reveals the results: a plain result list by
     time, the fastest so far beside it, and who is still out, by name;
     no guess, deviation, place by deviation, leader or organiser, and
     "Resultaten avslöjas på prisutdelningen". The edge hides them too.
   - With the theme 'jul': the garland, a pig runner by the name, spruce
     on the cards, bells by the latest read and a tree in the free space
     (JulPynt). None of it takes room from the results.
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { WsClient } from '#lib/ws/client.ts';
  import { getFikaBoard, getGuessResults } from '#lib/api/client.ts';
  import FikaBars from './FikaBars.svelte';
  import JulPynt from './JulPynt.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import PoweredBy from './PoweredBy.svelte';
  import {
    clockSpan,
    latestRunner,
    nextFinish,
    signedDeviation,
    slides,
  } from './guess-board.ts';
  import {
    formatGuess,
    hideGuessResults,
    resultsChannel,
    softStatus,
    type FikaBoardDTO,
    type ResultStatusCode,
    type GuessResultsDTO,
    type GuessRunnerDTO,
  } from '@lool-ing/shared-types';

  interface Props {
    competitionId: string;
  }
  let { competitionId }: Props = $props();

  const SLIDE_MS = 15_000;
  const FIKA_MS = 10_000;

  let results = $state<GuessResultsDTO | null>(null);
  let fika = $state<FikaBoardDTO | null>(null);
  let loadError = $state(false);
  /** The organiser's own mascot (the edge's data dir); the pig when none. */
  let mascot = $state('/api/maskot');
  let fikaStale = $state(false);
  /** The edge's clock minus this one, from the last answer. */
  let skew = 0;
  let now = $state(Date.now());
  // Answers older than the one on screen are dropped; in order, all count.
  let gen = 0;
  let shown = 0;
  let fikaGen = 0;
  let fikaShown = 0;
  let slideAt = $state(0);
  let ws: WsClient | null = null;
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFetch = 0;
  const timers: ReturnType<typeof setInterval>[] = [];

  let slideEl: HTMLElement | null = $state(null);
  /** Organisers under the marked ones, and a class's finishers, that fit
   * the slide; 0 = not measured. */
  let organiserFit = $state(0);
  let classFit = $state(0);
  const deck = $derived(
    slides(results, fika, organiserFit || undefined, classFit || undefined)
  );
  const slide = $derived(deck.length > 0 ? deck[slideAt % deck.length] : undefined);
  const latest = $derived(latestRunner(results));
  const next = $derived(nextFinish(results, now));
  const guessing = $derived((results?.classes ?? []).filter((c) => c.guesses));
  const hidden = $derived(results !== null && results.results_revealed !== true);
  const fikaMax = $derived(Math.max(1, ...(fika?.guests ?? []).map((g) => g.total)));
  const started = $derived(results?.race_started_at_ms ?? null);
  const planned = $derived(results?.planned_start_ms ?? null);
  const jul = $derived(results?.theme === 'jul');

  // A 768-high TV fits fewer rows than a 1080 one: measure the room and the
  // row pitch where they are drawn, as the overview does, so no row is cut.
  // A new fit changes the pages and so the slide on screen, which may have
  // other room: the fit only ever shrinks, or two slides swap for ever.
  // shortcut: one tight slide keeps the pages short until the window is
  // resized; measure per class if that costs too many rows.
  $effect(() => {
    void slide;
    // A phone scrolls a slide that grows with its rows: nothing to fit.
    if (!slideEl || getComputedStyle(slideEl).overflowY === 'visible') return;
    const bottom =
      slideEl.getBoundingClientRect().bottom - parseFloat(getComputedStyle(slideEl).paddingBottom);
    const fit = (selector: string) => {
      const row = slideEl!.querySelector<HTMLElement>(selector);
      if (!row || row.offsetHeight === 0) return 0;
      return Math.max(1, Math.floor((bottom - row.getBoundingClientRect().top) / row.offsetHeight));
    };
    organiserFit = tighter(organiserFit, fit('[data-testid="big-organisers-rest"] tbody tr'));
    classFit = tighter(
      classFit,
      fit('[data-testid="big-finished"] tbody tr, [data-testid="big-standings"] tbody tr')
    );
  });
  /** The smaller of two fits; 0 is not measured. */
  const tighter = (a: number, b: number) => (a === 0 || b === 0 ? a || b : Math.min(a, b));

  onMount(() => {
    void loadResults();
    void loadFika();
    timers.push(setInterval(() => (now = Date.now() + skew), 1000));
    timers.push(setInterval(() => slideAt++, SLIDE_MS));
    timers.push(
      setInterval(() => {
        void loadFika();
        void loadResults();
      }, FIKA_MS)
    );
    if (typeof window !== 'undefined') {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WsClient(`${proto}://${window.location.host}/ws`, () => scheduleRefetch());
      ws.preSubscribe(resultsChannel(competitionId));
      ws.connect();
    }
  });

  onDestroy(() => {
    ws?.close();
    if (refetchTimer) clearTimeout(refetchTimer);
    for (const h of timers) clearInterval(h);
  });

  /** A burst of messages is one fetch, at most one a second. */
  function scheduleRefetch(): void {
    if (refetchTimer !== null) return;
    const wait = Math.max(0, lastFetch + 1000 - Date.now());
    refetchTimer = setTimeout(() => {
      refetchTimer = null;
      void loadResults();
    }, wait);
  }

  async function loadResults(): Promise<void> {
    lastFetch = Date.now();
    const mine = ++gen;
    try {
      const r = await getGuessResults(competitionId);
      if (mine < shown) return;
      shown = mine;
      results = hideGuessResults(r);
      skew = r.server_time_ms - Date.now();
      now = Date.now() + skew;
      loadError = false;
    } catch (e) {
      if (mine < shown) return;
      console.error('guess-results failed:', e);
      loadError = true;
    }
  }

  /** A failed read keeps the last board on screen and says it is old. */
  async function loadFika(): Promise<void> {
    const mine = ++fikaGen;
    try {
      const board = await getFikaBoard(competitionId);
      if (mine < fikaShown) return;
      fikaShown = mine;
      fika = board;
      fikaStale = false;
    } catch (e) {
      if (mine < fikaShown) return;
      console.error('fika-board failed:', e);
      fikaStale = true;
    }
  }

  /** What the public lists say (SOFT, ADR-0008), not the desk's code. */
  const publicStatus = (s: string) =>
    t(`soft.status.${softStatus(s as ResultStatusCode)}`);

  const leader = (c: { finished: GuessRunnerDTO[] }) => c.finished.filter((r) => r.winner);
  const worst = (c: { finished: GuessRunnerDTO[] }) => c.finished.filter((r) => r.worst);
  const off = (s: number) =>
    Math.abs(s) < 60
      ? t('big.offSeconds', { s: Math.abs(s) })
      : t('big.offMinutes', { time: clockSpan(Math.abs(s) * 1000) });
</script>

<svelte:window onresize={() => (organiserFit = classFit = 0)} />

<div
  class="big"
  class:jul
  data-testid="guess-big-screen"
>
  {#if jul}<JulPynt part="garland" />{/if}
  <header class="top">
    <h1>
      {#if jul}
        <img class="pig" src={mascot} alt="" onerror={() => (mascot = '/jul/grislopare.webp')} />
      {/if}
      <span class="title">{results?.name ?? ''}</span>
    </h1>
    {#if next !== null}
      <p class="next-mini" data-testid="big-next-mini">
        <span class="lbl">{t('big.next')}</span>
        <span class="row">
          <span class="nm">{next.runner.name}</span>
          <span class="time num">{clockSpan(next.atMs - now)}</span>
        </span>
      </p>
    {/if}
    <div class="clock" data-testid="big-clock">
      {#if started !== null}
        <span class="lbl">{t('big.raceTime')}</span>
        <span class="time">{clockSpan(now - started)}</span>
      {:else if planned !== null && now < planned}
        <span class="lbl">{t('big.startIn')}</span>
        <span class="time">{clockSpan(planned - now)}</span>
      {/if}
    </div>
  </header>

  {#if loadError}
    <p class="banner warn" role="alert">{t('big.loadError')}</p>
  {/if}
  {#if fikaStale && fika === null}
    <p class="banner warn" role="status" data-testid="big-fika-stale">{t('big.fikaStale')}</p>
  {/if}
  {#if started === null && planned !== null && now >= planned}
    <p class="banner warn" role="alert" data-testid="big-not-started">
      {t('big.notStarted')}
      <a href="/competition/{competitionId}/info#gissa">{t('big.toInfo')}</a>
    </p>
  {/if}

  <!-- A banner, not the side column: a narrower TV hides that. -->
  {#if hidden}
    <p class="banner secret" data-testid="big-secret">
      {t('big.secret')} <Icon name="gift" size={40} />
    </p>
  {/if}

  {#if latest !== null}
    {@const r = latest.runner}
    <section class="banner latest" aria-live="polite" data-testid="big-latest">
      {#if jul}<JulPynt part="bells" />{/if}
      <span class="who">{r.name}, {latest.className}:</span>
      {#if r.deviation_s !== null && r.guess_ms !== null && r.time_ms !== null}
        <span>
          {t('big.latestLine', { guess: formatGuess(r.guess_ms), time: clockSpan(r.time_ms) })}
          <strong>{r.deviation_s === 0 ? t('big.spotOn') : off(r.deviation_s)}</strong>
        </span>
      {:else if r.status === 'OK' && r.time_ms !== null}
        <span>{t('big.latestTime', { time: clockSpan(r.time_ms) })}</span>
      {:else if r.status === 'OK'}
        <span>{t('big.latestIn')}</span>
      {:else}
        <span>{publicStatus(r.status)}</span>
      {/if}
    </section>
  {/if}

  <div class="body">
    <main class="slide" bind:this={slideEl} data-testid="big-slide" data-slide={slide?.kind === 'class' ? slide.cls.id : slide?.kind ?? ''}>
      {#if jul}<JulPynt part="corner" />{/if}
      {#if slide?.kind === 'class'}
        {@const c = slide.cls}
        <h2>{c.name}</h2>
        <div class="cols">
          {#if slide.rows.length === 0}
            <p class="empty">{t('big.noneFinished')}</p>
          {:else if hidden}
            <!-- A plain result list: place by time, no guess. -->
            <table class="standings" data-testid="big-finished">
              <thead>
                <tr>
                  <th></th>
                  <th class="nm">{t('big.colName')}</th>
                  <th>{t('big.colRun')}</th>
                </tr>
              </thead>
              <tbody>
                {#each slide.rows as r (r.competitor_id)}
                  <tr>
                    <td class="plc">{r.time_place ?? ''}</td>
                    <td class="nm">{r.name}</td>
                    <td class="num">{r.time_ms !== null ? clockSpan(r.time_ms) : ''}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {:else}
            <table class="standings" data-testid="big-standings">
              <thead>
                <tr>
                  <th></th>
                  <th class="nm">{t('big.colName')}</th>
                  <th>{t('big.colGuess')}</th>
                  <th>{t('big.colRun')}</th>
                  <th>{t('big.colDev')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {#each slide.rows as r (r.competitor_id)}
                  <tr>
                    <td class="plc">{r.place ?? ''}</td>
                    <td class="nm">{r.name}</td>
                    <td class="num">{r.guess_ms !== null ? formatGuess(r.guess_ms) : '—'}</td>
                    <td class="num">{r.time_ms !== null ? clockSpan(r.time_ms) : '—'}</td>
                    <td class="num dev">
                      {r.deviation_s !== null ? signedDeviation(r.deviation_s) : ''}
                    </td>
                    <td>
                      {#if r.winner}<span class="tag win">{t('big.closest')}</span>{/if}
                      {#if r.worst}<span class="tag bad">{results?.worst_label}</span>{/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
          {#if slide.out.length > 0 || c.other.length > 0}
            <div class="side-list">
              {#if slide.out.length > 0}
                <h3>{started === null ? t('big.waiting') : t('big.out')}</h3>
                <ul class="list small">
                  {#each slide.out as r (r.competitor_id)}
                    <li>
                      <span class="nm">{r.name}</span>
                      <span class="num">
                        {#if r.expected_finish_ms === null}
                          {hidden ? '' : '—'}
                        {:else if r.expected_finish_ms > now}
                          {t('big.expectedIn', { time: clockSpan(r.expected_finish_ms - now) })}
                        {:else}
                          {t('big.shouldBeIn')}
                        {/if}
                      </span>
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if c.other.length > 0}
                <ul class="list small">
                  {#each c.other as r (r.competitor_id)}
                    <li>
                      <span class="nm">{r.name}</span>
                      <span>{publicStatus(r.status)}</span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}
        </div>
      {:else if slide?.kind === 'organisers'}
        <h2>{results?.worst_label}</h2>
        <ol class="marked" data-testid="big-organisers-marked">
          {#each slide.marked as o (o.competitor_id)}
            <li>
              <span class="nm">{o.name}</span>
              <span class="cls-name">{o.class_name}</span>
              <span class="num dev">{signedDeviation(o.deviation_s)}</span>
            </li>
          {/each}
        </ol>
        {#if slide.rows.length > 0}
          <table class="standings" data-testid="big-organisers-rest">
            <thead>
              <tr>
                <th></th>
                <th class="nm">{t('big.colName')}</th>
                <th class="cls-name">{t('big.colClass')}</th>
                <th>{t('big.colGuess')}</th>
                <th>{t('big.colRun')}</th>
                <th>{t('big.colDev')}</th>
              </tr>
            </thead>
            <tbody>
              {#each slide.rows as o (o.competitor_id)}
                <tr>
                  <td class="plc">{o.place}</td>
                  <td class="nm">{o.name}</td>
                  <td class="cls-name">{o.class_name}</td>
                  <td class="num">{formatGuess(o.guess_ms)}</td>
                  <td class="num">{clockSpan(o.time_ms)}</td>
                  <td class="num dev">{signedDeviation(o.deviation_s)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      {:else if slide?.kind === 'fika' && fika !== null}
        <h2>
          {t('big.fika')}
          {#if jul}<img class="bock" src="/jul/julbock.webp" alt="" />{/if}
        </h2>
        <p class="muted" data-testid="big-fika-note">{t('big.fikaNote')}</p>
        {#if fikaStale}
          <p class="muted" role="status" data-testid="big-fika-stale">{t('big.fikaStale')}</p>
        {/if}
        <FikaBars board={{ ...fika, guests: slide.guests }} max={fikaMax} />
      {:else}
        <p class="empty">{t('big.empty')}</p>
      {/if}
    </main>

    <aside class="leaders">
      {#if jul}<JulPynt part="sprig" />{/if}
      {#if next !== null}
        <section class="next" data-testid="big-next">
          <h3>{t('big.next')}</h3>
          <p class="nm">{next.runner.name}, {next.className}</p>
          <p class="time num">{clockSpan(next.atMs - now)}</p>
        </section>
      {/if}
      {#each hidden ? guessing : [] as c (c.id)}
        <section class="cls" data-testid="big-fastest-{c.id}">
          <h3>{c.name}</h3>
          {#each c.finished.filter((r) => r.time_place === 1) as r (r.competitor_id)}
            <p>
              <span class="tag win">{t('big.fastest')}</span>
              {r.name} <span class="num">{r.time_ms !== null ? clockSpan(r.time_ms) : ''}</span>
            </p>
          {:else}
            <p class="muted">{t('big.noneFinished')}</p>
          {/each}
        </section>
      {/each}
      {#each hidden ? [] : guessing as c (c.id)}
        <section class="cls" data-testid="big-leaders-{c.id}">
          <h3>{c.name}</h3>
          {#each leader(c) as r (r.competitor_id)}
            <p><span class="tag win">{t('big.closest')}</span> {r.name}</p>
          {:else}
            {#if !c.finished.some((r) => r.place !== null)}
              <p class="muted">{t('big.noLeader')}</p>
            {/if}
          {/each}
          {#if c.counts_worst}
            {#each worst(c) as r (r.competitor_id)}
              <p><span class="tag bad">{results?.worst_label}</span> {r.name}</p>
            {/each}
          {/if}
        </section>
      {/each}
      {#if jul}<JulPynt part="tree" />{/if}
    </aside>
  </div>
  <PoweredBy />
</div>

<style>
  .big {
    --big-bg: var(--bg);
    --big-fg: var(--fg);
    --big-muted: var(--fg-muted);
    --big-card: var(--bg-elev);
    --big-win: #f2c14e;
    --big-bad: #c8102e;
    position: fixed;
    inset: 0;
    z-index: 80;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 20px;
    padding: 28px 40px;
    background: var(--big-bg);
    color: var(--big-fg);
    font-size: 28px;
  }
  .big.jul {
    --big-bg: #0f3d2e;
    --big-fg: #fff8ec;
    --big-muted: #d8cfbf;
    --big-card: #154c3a;
    /* The garland lies over the top padding, as tall as the stripe and
       padding it replaced, so the results keep every row. */
    padding-top: 42px;
  }
  .big.jul .slide,
  .big.jul .leaders,
  .big.jul .banner {
    outline: 2px solid rgb(242 193 78 / 0.35);
    outline-offset: -2px;
  }
  /* The bells need room beside the latest read; a narrower screen keeps
     that room for the text, so the banner stays one line. */
  @media (min-width: 1600px) {
    .big.jul .latest {
      padding-right: 112px;
    }
  }
  @media (max-width: 1599px) {
    .latest > :global(.bells) {
      display: none;
    }
  }
  .latest,
  .slide,
  .leaders {
    position: relative;
  }
  .top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 24px;
  }
  h1 {
    display: flex;
    min-width: 0;
    margin: 0;
    font-size: 48px;
  }
  /* On a TV a long name is cut, not wrapped: a second line costs rows. */
  @media (min-width: 901px) {
    .title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
  /* Beside the name without making the header taller. */
  .big.jul h1 {
    position: relative;
    padding-left: 120px;
  }
  .pig {
    position: absolute;
    left: 0;
    top: 50%;
    height: 104px;
    /* A mascot of another shape stays inside the pig's place. */
    width: 104px;
    object-fit: contain;
    transform: translateY(-50%);
  }
  .bock {
    height: 1.4em;
    margin-left: 16px;
    vertical-align: middle;
  }
  /* Live, so it keeps its width before the name does. */
  .next-mini {
    display: none;
    flex: 0 0 auto;
    max-width: 30%;
    min-width: 0;
    margin-left: auto;
    flex-direction: column;
    align-items: flex-end;
    align-self: center;
    margin: 0;
  }
  .next-mini .lbl {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 22px;
    color: var(--big-muted);
  }
  .next-mini .row {
    display: flex;
    gap: 12px;
    max-width: 100%;
  }
  .next-mini .time {
    font-weight: 800;
    white-space: nowrap;
  }
  .clock {
    display: flex;
    align-items: baseline;
    gap: 16px;
  }
  .clock .lbl {
    font-size: 28px;
    color: var(--big-muted);
  }
  .clock .time {
    font-size: 80px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }
  .banner {
    margin: 0;
    padding: 18px 28px;
    border-radius: 16px;
    background: var(--big-card);
    font-size: 40px;
  }
  .banner.warn {
    border-left: 12px solid var(--big-bad);
    font-weight: 700;
  }
  .latest {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    font-size: 44px;
  }
  .latest .who {
    font-weight: 800;
  }
  .latest strong {
    color: var(--big-win);
  }
  .big:not(.jul) .latest strong {
    color: inherit;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 2fr 1fr;
    gap: 28px;
  }
  .slide,
  .leaders {
    min-height: 0;
    overflow: hidden;
    background: var(--big-card);
    border-radius: 16px;
    padding: 20px 28px;
  }
  h2 {
    margin: 0 0 16px;
    font-size: 44px;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 28px;
    color: var(--big-muted);
  }
  .cols {
    display: grid;
    grid-template-columns: 2fr 1fr;
    gap: 28px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .list li {
    display: flex;
    align-items: baseline;
    gap: 16px;
    padding: 4px 0;
  }
  .list.small li {
    justify-content: space-between;
    font-size: 26px;
  }
  .standings {
    width: 100%;
    border-collapse: collapse;
  }
  .standings th {
    font-size: 22px;
    font-weight: 700;
    color: var(--big-muted);
    text-align: right;
    padding: 0 0 6px 16px;
  }
  .standings td {
    padding: 6px 0 6px 16px;
    text-align: right;
    white-space: nowrap;
  }
  .standings th.nm,
  .standings td.nm {
    text-align: left;
    width: 100%;
    max-width: 0;
  }
  .standings td:last-child {
    text-align: left;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .plc {
    width: 2ch;
    text-align: right;
    font-weight: 800;
  }
  .nm {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 700;
  }
  .dev {
    min-width: 5ch;
    text-align: right;
    font-weight: 700;
  }
  /* The organisers: the marked ones large, then the rest as standings. */
  .marked {
    list-style: none;
    margin: 0 0 20px;
    padding: 0;
  }
  .marked li {
    display: flex;
    align-items: baseline;
    gap: 24px;
    padding: 4px 0;
    font-size: 56px;
  }
  .secret {
    margin: 0;
    font-size: 44px;
    font-weight: 700;
    line-height: 1.3;
  }
  .cls-name {
    color: var(--big-muted);
  }
  .standings th.cls-name,
  .standings td.cls-name {
    text-align: left;
  }
  .marked .cls-name {
    font-size: 32px;
  }
  /* A 768-high TV: the marked ones smaller, so the list starts under them. */
  @media (min-width: 901px) and (max-height: 900px) {
    .marked {
      margin-bottom: 8px;
    }
    .marked li {
      padding: 0;
      font-size: 40px;
    }
  }
  .tag {
    padding: 2px 12px;
    border-radius: 999px;
    font-size: 22px;
    font-weight: 800;
    white-space: nowrap;
  }
  .tag.win {
    background: var(--big-win);
    color: #1b1b1b;
  }
  .tag.bad {
    background: var(--big-bad);
    color: #ffffff;
  }
  .leaders {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .leaders p {
    margin: 0 0 6px;
  }
  /* The class name beside its leaders, not above them: four classes and
     the next finish fit a 1080-high screen. */
  .cls {
    display: grid;
    grid-template-columns: minmax(6.5em, max-content) minmax(0, 1fr);
    column-gap: 16px;
    align-items: start;
  }
  .cls h3 {
    grid-row: span 9;
    margin: 0;
  }
  .cls p {
    grid-column: 2;
  }
  .banner a {
    color: inherit;
  }
  .next .time {
    font-size: 64px;
    font-weight: 800;
  }
  .muted,
  .empty {
    color: var(--big-muted);
  }
  /* A narrower TV, such as 1366 wide, has no room for three columns: the
     standings and who is still out keep it, and the leaders are on them. */
  @media (min-width: 901px) and (max-width: 1599px) {
    .body {
      grid-template-columns: minmax(0, 1fr);
    }
    .leaders {
      display: none;
    }
    /* Its next finish moves into the header, beside the clock, and the
       pig leaves the name its room. */
    .next-mini {
      display: flex;
    }
    .big.jul h1 {
      padding-left: 0;
    }
    .pig {
      display: none;
    }
  }
  /* Opened on a phone from the results page: one column that scrolls. */
  @media (max-width: 900px) {
    .cls {
      display: block;
    }
    .big.jul h1 {
      padding-left: 0;
    }
    .pig {
      display: none;
    }
    .big {
      overflow: auto;
      font-size: 20px;
      padding: 16px;
    }
    .body,
    .cols {
      grid-template-columns: 1fr;
    }
    .slide,
    .leaders {
      overflow: visible;
    }
  }
</style>
