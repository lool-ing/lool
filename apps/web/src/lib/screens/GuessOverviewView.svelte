<!--
  Authored for lool. Not ported from upstream.

  GuessOverviewView — the "Gissa din tid" overview screen (ADR-0019),
  /competition/:id/storskarm/oversikt, beside the big screen, in the
  speaker screen's manner: every guessing class in its own panel at once,
  each with its leader, and the fika board always beside them. Only what
  does not fit turns: a class longer than its panel pages through its
  lines, and more classes than the grid holds turn in groups, every 15 s.
  Text scales with the screen, the same at 1920×1080 and 1366×768.

   - Data as on the big screen: guess-results on results:<id> (at most once
     a second) and every 10 s, the fika board every 10 s; only the newest
     answer counts; clocks run on the edge's time. Until the prize-giving
     reveals the results: who has finished, in finish order, and who is
     out, by name, and "Resultaten avslöjas på prisutdelningen" where the
     leaders and the organisers would be.
   - Per screen, in the address (no storage on the edge): which classes
     and in what order, the fika panel, the organisers list as a panel
     after the classes (the marked ones on top, the rest pages), the
     columns and the Christmas look (guess-overview.ts). A small box on
     the page writes the link.
-->
<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { WsClient } from '#lib/ws/client.ts';
  import { getFikaBoard, getGuessResults } from '#lib/api/client.ts';
  import FikaBars from './FikaBars.svelte';
  import JulPynt from './JulPynt.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import PoweredBy from './PoweredBy.svelte';
  import { clockSpan, latestRunner, nextFinish, signedDeviation } from './guess-board.ts';
  import {
    chunk,
    classLines,
    overviewGrid,
    overviewQuery,
    pageLines,
    readOverview,
    type OverviewSettings,
  } from './guess-overview.ts';
  import {
    formatGuess,
    hideGuessResults,
    resultsChannel,
    softStatus,
    type FikaBoardDTO,
    type GuessClassDTO,
    type GuessOrganiserDTO,
    type GuessResultsDTO,
    type ResultStatusCode,
  } from '@lool-ing/shared-types';

  interface Props {
    competitionId: string;
    /** The address's query, "?klasser=…&fika=0", or ''. */
    query: string;
    /** Put new settings in the address. */
    onQuery: (query: string) => void;
  }
  let { competitionId, query, onQuery }: Props = $props();

  const TURN_MS = 15_000;
  const POLL_MS = 10_000;
  /** Lines a panel shows before it is measured (and in tests). */
  const FALLBACK_LINES = 10;
  const FALLBACK_FIKA = 8;
  /** A line is 1.5em high. */
  const LINE_EM = 1.5;
  /** Highlights above the list; ties beyond them are in the list. */
  const MAX_WINNERS = 2;
  const MAX_WORST = 1;

  let results = $state<GuessResultsDTO | null>(null);
  let fika = $state<FikaBoardDTO | null>(null);
  let loadError = $state(false);
  /** The organiser's own mascot (the edge's data dir); the pig when none. */
  let mascot = $state('/api/maskot');
  let fikaStale = $state(false);
  let skew = 0;
  let now = $state(Date.now());
  let gen = 0;
  let shown = 0;
  /** The newest answer, good or bad: only it says whether updates work. */
  let settled = 0;
  let fikaGen = 0;
  let fikaShown = 0;
  let fikaSettled = 0;
  let turn = $state(0);
  let ws: WsClient | null = null;
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFetch = 0;
  const timers: ReturnType<typeof setInterval>[] = [];

  let root: HTMLElement | null = $state(null);
  let fontPx = $state(0);
  /** A phone scrolls one column: whole lists, no pages. */
  let phone = $state(false);
  let heights = $state<Record<string, number>>({});
  let fikaHeight = $state(0);
  let fikaBody: HTMLElement | null = $state(null);
  /** Fika rows that fit under the legend, measured once rows are drawn. */
  let fikaFit = $state(0);
  let settingsOpen = $state(false);

  const settings = $derived(readOverview(new URLSearchParams(query)));
  const guessing = $derived((results?.classes ?? []).filter((c) => c.guesses));
  const hidden = $derived(results !== null && results.results_revealed !== true);
  /** Chosen classes in the chosen order; unknown ids are left out. */
  const chosen = $derived.by(() => {
    const ids = settings.classIds;
    if (ids === null) return guessing;
    return ids
      .map((id) => guessing.find((c) => c.id === id))
      .filter((c): c is GuessClassDTO => c !== undefined);
  });
  /** The chosen classes, then the organisers list when asked for. */
  type Panel = { kind: 'class'; c: GuessClassDTO } | { kind: 'organisers' };
  const panelList = $derived<Panel[]>([
    ...chosen.map((c) => ({ kind: 'class' as const, c })),
    ...(settings.organisers ? [{ kind: 'organisers' as const }] : []),
  ]);
  const grid = $derived(overviewGrid(panelList.length, settings.cols, settings.fika));
  const groups = $derived(phone ? [panelList] : chunk(panelList, grid.perPage));
  const group = $derived(groups[turn % groups.length] ?? []);
  /** The grid drawn for the group on screen: a short last group spreads. */
  const drawn = $derived(overviewGrid(group.length, settings.cols, settings.fika));
  /** Panels fill column by column; an odd last panel takes both rows
   * rather than leave a cell empty. */
  const spanLast = $derived(drawn.rows === 2 && group.length % 2 === 1);
  const jul = $derived(settings.jul ?? results?.theme === 'jul');
  const started = $derived(results?.race_started_at_ms ?? null);
  const planned = $derived(results?.planned_start_ms ?? null);
  /** The banners speak only of the classes on this screen. */
  const onScreen = $derived(results && { ...results, classes: chosen });
  const latest = $derived(latestRunner(onScreen));
  const next = $derived(nextFinish(onScreen, now));

  const fit = (px: number, em: number, fallback: number) =>
    px > 0 && fontPx > 0 ? Math.max(1, Math.floor(px / (em * fontPx))) : fallback;
  /** The page of a class's lines on screen now; pages turn after groups. */
  function linesOf(c: GuessClassDTO) {
    const pages = pageLines(
      classLines(c, started !== null),
      phone ? Infinity : fit(heights[c.id] ?? 0, LINE_EM, FALLBACK_LINES)
    );
    const at = Math.floor(turn / groups.length) % pages.length;
    return { lines: pages[at] ?? [], at: at + 1, of: pages.length };
  }
  const ORGANISERS = 'organisers';
  /** The marked organisers and the page of the rest on screen now.
   * shortcut: the marked ones are never paged; a count far above 2, or a
   * long tie at the cut, overflows a small panel. Page them if that comes. */
  function organiserPage() {
    const all = results?.organisers ?? [];
    const pages = chunk(
      all.filter((o) => !o.marked),
      phone ? Infinity : fit(heights[ORGANISERS] ?? 0, LINE_EM, FALLBACK_LINES)
    );
    const at = Math.floor(turn / groups.length) % pages.length;
    const marked: GuessOrganiserDTO[] = all.filter((o) => o.marked);
    return { marked, rest: pages[at] ?? [], at: at + 1, of: pages.length };
  }
  const fikaGuests = $derived(
    [...(fika?.guests ?? [])].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'sv'))
  );
  const fikaPages = $derived(
    chunk(fikaGuests, phone ? Infinity : fikaFit > 0 ? fikaFit : FALLBACK_FIKA)
  );
  const fikaAt = $derived(turn % fikaPages.length);
  // The legend wraps with the panel's width: measure the rows' room and
  // pitch where they are drawn instead of guessing.
  $effect(() => {
    void fikaHeight;
    void fikaPages;
    void fontPx;
    const rows = fikaBody?.querySelector<HTMLElement>('.rows');
    const row = rows?.querySelector<HTMLElement>('[data-testid="fika-row"]');
    if (!fikaBody || !rows || !row || row.offsetHeight === 0) return;
    const gap = parseFloat(getComputedStyle(rows).rowGap) || 0;
    const room = fikaBody.getBoundingClientRect().bottom - rows.getBoundingClientRect().top;
    fikaFit = Math.max(1, Math.floor((room + gap) / (row.offsetHeight + gap)));
  });
  const fikaMax = $derived(Math.max(1, ...fikaGuests.map((g) => g.total)));

  function measure(): void {
    if (root) fontPx = parseFloat(getComputedStyle(root).fontSize) || 0;
    phone = window.innerWidth <= 900;
  }

  onMount(() => {
    void loadResults();
    measure();
    window.addEventListener('resize', measure);
    timers.push(setInterval(() => (now = Date.now() + skew), 1000));
    timers.push(setInterval(() => turn++, TURN_MS));
    timers.push(
      setInterval(() => {
        if (settings.fika) void loadFika();
        void loadResults();
      }, POLL_MS)
    );
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WsClient(`${proto}://${window.location.host}/ws`, () => scheduleRefetch());
    ws.preSubscribe(resultsChannel(competitionId));
    ws.connect();
  });

  // The fika board only for a screen that shows it, at once when turned on.
  $effect(() => {
    if (settings.fika) untrack(() => void loadFika());
  });

  onDestroy(() => {
    ws?.close();
    if (refetchTimer) clearTimeout(refetchTimer);
    for (const h of timers) clearInterval(h);
    if (typeof window !== 'undefined') window.removeEventListener('resize', measure);
  });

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
      if (mine > settled) [settled, loadError] = [mine, false];
      if (mine < shown) return;
      shown = mine;
      results = hideGuessResults(r);
      skew = r.server_time_ms - Date.now();
      now = Date.now() + skew;
    } catch (e) {
      console.error('guess-results failed:', e);
      if (mine > settled) [settled, loadError] = [mine, true];
    }
  }

  async function loadFika(): Promise<void> {
    const mine = ++fikaGen;
    try {
      const board = await getFikaBoard(competitionId);
      if (mine > fikaSettled) [fikaSettled, fikaStale] = [mine, false];
      if (mine < fikaShown) return;
      fikaShown = mine;
      fika = board;
    } catch (e) {
      console.error('fika-board failed:', e);
      if (mine > fikaSettled) [fikaSettled, fikaStale] = [mine, true];
    }
  }

  const publicStatus = (s: string) => t(`soft.status.${softStatus(s as ResultStatusCode)}`);
  const off = (s: number) =>
    Math.abs(s) < 60
      ? t('big.offSeconds', { s: Math.abs(s) })
      : t('big.offMinutes', { time: clockSpan(Math.abs(s) * 1000) });

  // --- settings ------------------------------------------------------------
  /** Every guessing class in the settings box: the chosen in their order,
   * then the rest. */
  const listed = $derived([...chosen, ...guessing.filter((c) => !chosen.includes(c))]);
  const link = $derived(
    typeof window === 'undefined'
      ? ''
      : `${window.location.origin}/competition/${competitionId}/storskarm/oversikt${query}`
  );
  /** A link to this computer's own address opens nothing on another screen. */
  const local = $derived(
    typeof window !== 'undefined' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  );
  function apply(next: Partial<OverviewSettings>): void {
    onQuery(overviewQuery({ ...settings, ...next }));
  }
  function toggleClass(id: string): void {
    const ids = chosen.map((c) => c.id);
    apply({ classIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
  }
  function move(id: string, by: -1 | 1): void {
    const ids = chosen.map((c) => c.id);
    const i = ids.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    apply({ classIds: ids });
  }
</script>

<div class="ov" class:jul bind:this={root} data-testid="ov-screen">
  {#if jul}<JulPynt part="garland" />{/if}
  <header class="top">
    {#if jul}
      <img class="pig" src={mascot} alt="" onerror={() => (mascot = '/jul/grislopare.webp')} />
    {/if}
    <h1>{results?.name ?? ''}</h1>
    {#if next !== null}
      <p class="next" data-testid="ov-next">
        <span class="lbl">{t('big.next')}</span>
        <span class="who">{next.runner.name}</span>
        <span class="time num">{clockSpan(next.atMs - now)}</span>
      </p>
    {/if}
    <p class="clock">
      {#if started !== null}
        <span class="lbl">{t('big.raceTime')}</span>
        <span class="time num">{clockSpan(now - started)}</span>
      {:else if planned !== null && now < planned}
        <span class="lbl">{t('big.startIn')}</span>
        <span class="time num">{clockSpan(planned - now)}</span>
      {/if}
    </p>
    <!-- The screen's own settings, in the header so they cover no results. -->
    <button
      type="button"
      class="settings-open"
      aria-expanded={settingsOpen}
      onclick={() => (settingsOpen = !settingsOpen)}
      data-testid="ov-settings-open"
    >
      {t('ov.settings')}
    </button>
  </header>

  {#if loadError}
    <p class="banner warn" role="alert">{t('big.loadError')}</p>
  {/if}
  {#if started === null && planned !== null && now >= planned}
    <p class="banner warn" role="alert">
      {t('big.notStarted')}
      <a href="/competition/{competitionId}/info#gissa">{t('big.toInfo')}</a>
    </p>
  {/if}
  {#if latest !== null}
    {@const r = latest.runner}
    <section class="banner latest" aria-live="polite" data-testid="ov-latest">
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

  <div class="body" class:with-fika={settings.fika}>
    <div
      class="grid"
      data-testid="ov-grid"
      style:grid-template-columns="repeat({drawn.cols}, minmax(0, 1fr))"
      style:grid-template-rows="repeat({drawn.rows}, minmax(0, 1fr))"
      style:grid-auto-flow="column"
    >
      {#each group as p, i (p.kind === 'class' ? p.c.id : ORGANISERS)}
        {#if p.kind === 'organisers'}
          {@const page = organiserPage()}
          <section
            class="panel"
            data-testid="ov-organisers"
            aria-labelledby="ov-h-organisers"
            style:grid-row={spanLast && i === group.length - 1 ? 'span 2' : undefined}
          >
            {#if jul}<JulPynt part="sprig" />{/if}
            <h2 id="ov-h-organisers">
              {results?.worst_label}
              {#if page.of > 1}
                <span class="page num" data-testid="ov-page-organisers">{page.at}/{page.of}</span>
              {/if}
            </h2>
            {#if page.marked.length > 0}
              <div class="leader" data-testid="ov-organisers-marked">
                {#each page.marked as o (o.competitor_id)}
                  <p>
                    <span class="nm">{o.name}</span>
                    <span class="cls-name">{o.class_name}</span>
                    <span class="num">{signedDeviation(o.deviation_s)}</span>
                  </p>
                {/each}
              </div>
            {/if}
            <div class="lines" bind:clientHeight={heights[ORGANISERS]} data-testid="ov-lines-organisers">
              {#each page.rest as o (o.competitor_id)}
                <div class="line">
                  <span class="plc num">{o.place}</span>
                  <span class="nm">{o.name}</span>
                  <span class="cls-name">{o.class_name}</span>
                  <span class="num dev">{signedDeviation(o.deviation_s)}</span>
                </div>
              {:else}
                {#if hidden}
                  <p class="secret">{t('big.secret')} <Icon name="gift" /></p>
                {:else if page.marked.length === 0}
                  <p class="muted">{t('ov.noOrganisers')}</p>
                {/if}
              {/each}
            </div>
          </section>
        {:else}
          {@const c = p.c}
          {@const page = linesOf(c)}
          {@const winners = c.finished.filter((r) => r.winner)}
          <!-- Furthest first: the one named above the list is the furthest. -->
          {@const worst = c.counts_worst
            ? c.finished
                .filter((r) => r.worst)
                .sort((a, b) => Math.abs(b.deviation_s ?? 0) - Math.abs(a.deviation_s ?? 0))
            : []}
          <section
            class="panel"
            data-testid="ov-class"
            data-id={c.id}
            aria-labelledby="ov-h-{c.id}"
            style:grid-row={spanLast && i === group.length - 1 ? 'span 2' : undefined}
          >
            {#if jul}<JulPynt part="sprig" />{/if}
            <h2 id="ov-h-{c.id}">
              {c.name}
              {#if page.of > 1}
                <span class="page num" data-testid="ov-page-{c.id}">{page.at}/{page.of}</span>
              {/if}
            </h2>
            <div class="leader" data-testid="ov-leader-{c.id}">
              {#if hidden}
                {@const fastest = c.finished.filter((r) => r.time_place === 1)}
                {#if fastest.length > 0}
                  <p data-testid="ov-fastest-{c.id}">
                    <span class="tag win">{t('big.fastest')}</span>
                    <span class="nm">{fastest.map((r) => r.name).join(', ')}</span>
                    {#if fastest[0]!.time_ms !== null}<span class="num">{clockSpan(fastest[0]!.time_ms)}</span>{/if}
                  </p>
                {/if}
                <p class="secret" data-testid="ov-secret-{c.id}">
                  {t('big.secret')} <Icon name="gift" />
                </p>
              {/if}
              {#each hidden ? [] : winners.slice(0, MAX_WINNERS) as r (r.competitor_id)}
                <p>
                  <span class="tag win">{t('big.closest')}</span>
                  <span class="nm">{r.name}</span>
                  {#if r.deviation_s !== null}<span class="num">{signedDeviation(r.deviation_s)}</span>{/if}
                </p>
              {:else}
                {#if !hidden && !c.finished.some((r) => r.place !== null)}
                  <p class="muted">{t('big.noLeader')}</p>
                {/if}
              {/each}
              {#if winners.length > MAX_WINNERS}
                <p class="more">{t('ov.more', { n: winners.length - MAX_WINNERS })}</p>
              {/if}
            </div>
            {#if worst.length > 0}
              <div class="worst" data-testid="ov-worst-{c.id}">
                {#each worst.slice(0, MAX_WORST) as r (r.competitor_id)}
                  <p>
                    <span class="tag bad">{results?.worst_label}</span>
                    <span class="nm">{r.name}</span>
                    {#if r.deviation_s !== null}<span class="num">{signedDeviation(r.deviation_s)}</span>{/if}
                    {#if worst.length > MAX_WORST}
                      <span class="more">{t('ov.more', { n: worst.length - MAX_WORST })}</span>
                    {/if}
                  </p>
                {/each}
              </div>
            {/if}
            <div class="lines" bind:clientHeight={heights[c.id]} data-testid="ov-lines-{c.id}">
              {#each page.lines as l, i (i)}
                {#if l.kind === 'placed'}
                  <div class="line" class:first={l.r.winner}>
                    <span class="plc num">{(hidden ? l.r.time_place : l.r.place) ?? ''}</span>
                    <span class="nm-cell">
                      <span class="nm">{l.r.name}</span>
                      {#if l.r.worst && worst.length > MAX_WORST}
                        <span class="tag bad">{results?.worst_label}</span>
                      {/if}
                    </span>
                    <span class="num">{l.r.time_ms !== null ? clockSpan(l.r.time_ms) : ''}</span>
                    <span class="num dev">{l.r.deviation_s !== null ? signedDeviation(l.r.deviation_s) : ''}</span>
                  </div>
                {:else if l.kind === 'head'}
                  <h3 class="line head">{l.text === 'out' ? t('big.out') : t('big.waiting')}</h3>
                {:else if l.kind === 'out'}
                  <div class="line">
                    <span class="plc"></span>
                    <span class="nm">{l.r.name}</span>
                    <span class="num rest">
                      {#if l.r.expected_finish_ms === null}
                        {hidden ? '' : '—'}
                      {:else if l.r.expected_finish_ms > now}
                        {t('big.expectedIn', { time: clockSpan(l.r.expected_finish_ms - now) })}
                      {:else}
                        {t('big.shouldBeIn')}
                      {/if}
                    </span>
                  </div>
                {:else}
                  <div class="line">
                    <span class="plc"></span>
                    <span class="nm">{l.r.name}</span>
                    <span class="rest">{publicStatus(l.r.status)}</span>
                  </div>
                {/if}
              {:else}
                <p class="muted">{t('big.noneFinished')}</p>
              {/each}
            </div>
          </section>
        {/if}
      {:else}
        {#if results !== null}
          <p class="muted">{guessing.length > 0 ? t('ov.noneChosen') : t('big.empty')}</p>
        {/if}
      {/each}
    </div>

    {#if settings.fika}
      <section class="panel fika" data-testid="ov-fika" aria-labelledby="ov-h-fika">
        {#if jul}<JulPynt part="sprig" />{/if}
        <h2 id="ov-h-fika">
          {t('big.fika')}
          {#if fikaPages.length > 1}
            <span class="page num" data-testid="ov-page-fika">{fikaAt + 1}/{fikaPages.length}</span>
          {/if}
        </h2>
        {#if fikaStale}
          <p class="muted" role="status">{t('big.fikaStale')}</p>
        {/if}
        <div class="fika-body" bind:this={fikaBody} bind:clientHeight={fikaHeight}>
          {#if fika !== null && fikaGuests.length > 0}
            <FikaBars board={{ ...fika, guests: fikaPages[fikaAt] ?? [] }} max={fikaMax} />
          {/if}
        </div>
      </section>
    {/if}
  </div>

  {#if settingsOpen}
    <section class="settings" data-testid="ov-settings" aria-labelledby="ov-set-h">
      <h2 id="ov-set-h">{t('ov.settings')}</h2>
      <fieldset>
        <legend>{t('ov.classes')}</legend>
        {#each listed as c (c.id)}
          {@const on = chosen.includes(c)}
          <div class="set-class">
            <label>
              <input
                type="checkbox"
                checked={on}
                onchange={() => toggleClass(c.id)}
                data-testid="ov-set-class-{c.id}"
              />
              {c.name}
            </label>
            {#if on}
              <button
                type="button"
                onclick={() => move(c.id, -1)}
                aria-label={t('ov.up', { name: c.name })}
                data-testid="ov-set-up-{c.id}">↑</button
              >
              <button
                type="button"
                onclick={() => move(c.id, 1)}
                aria-label={t('ov.down', { name: c.name })}
                data-testid="ov-set-down-{c.id}">↓</button
              >
            {/if}
          </div>
        {/each}
      </fieldset>
      <label class="set-row">
        <input
          type="checkbox"
          checked={settings.fika}
          onchange={() =>
            apply({
              fika: !settings.fika,
              // Beside the fika board at most two columns fit.
              cols: !settings.fika && settings.cols === 3 ? null : settings.cols,
            })}
          data-testid="ov-set-fika"
        />
        {t('ov.showFika')}
      </label>
      <label class="set-row">
        <input
          type="checkbox"
          checked={settings.organisers}
          onchange={() => apply({ organisers: !settings.organisers })}
          data-testid="ov-set-organisers"
        />
        {t('ov.showOrganisers', { label: results?.worst_label ?? '' })}
      </label>
      <label class="set-row">
        {t('ov.cols')}
        <select
          value={settings.cols === null ? '' : String(settings.cols)}
          onchange={(e) => {
            const v = (e.currentTarget as HTMLSelectElement).value;
            apply({ cols: v === '' ? null : Number(v) });
          }}
          data-testid="ov-set-cols"
        >
          <option value="">{t('ov.auto')}</option>
          {#each settings.fika ? [1, 2] : [1, 2, 3] as n (n)}<option value={String(n)}>{n}</option>{/each}
        </select>
      </label>
      <label class="set-row">
        {t('ov.jul')}
        <select
          value={settings.jul === null ? '' : settings.jul ? '1' : '0'}
          onchange={(e) => {
            const v = (e.currentTarget as HTMLSelectElement).value;
            apply({ jul: v === '' ? null : v === '1' });
          }}
          data-testid="ov-set-jul"
        >
          <option value="">{t('ov.julTheme')}</option>
          <option value="1">{t('ov.julOn')}</option>
          <option value="0">{t('ov.julOff')}</option>
        </select>
      </label>
      <label class="set-link">
        {t('ov.link')}
        <input type="text" readonly value={link} data-testid="ov-set-link" onfocus={(e) => e.currentTarget.select()} />
        {#if local}<span class="hint">{t('ov.linkLocal')}</span>{/if}
      </label>
      <div class="set-actions">
        <button type="button" onclick={() => onQuery('')}>{t('ov.reset')}</button>
        <button type="button" onclick={() => (settingsOpen = false)}>{t('ov.close')}</button>
      </div>
    </section>
  {/if}
  <PoweredBy />
</div>

<style>
  .ov {
    --ov-bg: var(--bg);
    --ov-fg: var(--fg);
    --ov-muted: var(--fg-muted);
    --ov-card: var(--bg-elev);
    --ov-line: var(--border);
    --ov-win: #f2c14e;
    --ov-win-ink: #1b1b1b;
    --ov-bad: #c8102e;
    position: fixed;
    inset: 0;
    z-index: 80;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 0.6em;
    padding: 0.9em 1.2em;
    background: var(--ov-bg);
    color: var(--ov-fg);
    /* The same layout in em at 1920×1080 and 1366×768. */
    font-size: clamp(20px, min(1.55vw, 2.75vh), 34px);
    line-height: 1.25;
  }
  .top {
    display: flex;
    align-items: baseline;
    gap: 1.2em;
  }
  /* The margins keep the picture lower than the clock's line, so the
     header and the panels under it keep their height. */
  .pig {
    flex: none;
    align-self: center;
    width: clamp(64px, 2.6em, 80px);
    height: clamp(64px, 2.6em, 80px);
    margin: -0.4em -0.4em -0.4em -0.8em;
    object-fit: contain;
  }
  /* The pig's room comes from the header's air, not from the title. */
  .ov.jul .top {
    gap: 0.8em;
  }
  /* The garland lies over the top padding. */
  .ov.jul {
    padding-top: clamp(42px, 5.5vh, 60px);
  }
  h1 {
    margin: 0;
    flex: 1;
    min-width: 0;
    font-size: 1.6em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .next,
  .clock {
    margin: 0;
    display: flex;
    align-items: baseline;
    gap: 0.4em;
    white-space: nowrap;
  }
  .next {
    min-width: 0;
  }
  .next .who {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 700;
  }
  .next .time,
  .clock,
  .settings-open {
    flex: none;
  }
  .next .time {
    font-size: 1.3em;
    font-weight: 800;
  }
  .lbl {
    color: var(--ov-muted);
  }
  .clock .time {
    font-size: 2.2em;
    font-weight: 800;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .banner {
    margin: 0;
    padding: 0.45em 0.8em;
    border-radius: 0.5em;
    background: var(--ov-card);
    font-size: 1.2em;
  }
  .banner.warn {
    border-left: 0.35em solid var(--ov-bad);
    font-weight: 700;
  }
  .banner a {
    color: inherit;
  }
  .latest {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4em;
  }
  .latest .who {
    font-weight: 800;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.8em;
  }
  .body.with-fika {
    grid-template-columns: minmax(0, 1fr) minmax(0, 0.42fr);
  }
  .grid {
    min-height: 0;
    display: grid;
    gap: 0.8em;
  }
  .panel {
    position: relative;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 0.35em;
    padding: 0.6em 0.8em;
    border-radius: 0.5em;
    background: var(--ov-card);
  }
  h2 {
    margin: 0;
    font-size: 1.35em;
  }
  .leader p,
  .worst p {
    margin: 0;
    display: flex;
    align-items: baseline;
    gap: 0.4em;
    min-width: 0;
  }
  .leader p {
    font-size: 1.15em;
    font-weight: 700;
  }
  .worst p {
    font-size: 0.95em;
  }
  .secret {
    margin: 0;
    font-weight: 700;
  }
  .more {
    margin: 0;
    color: var(--ov-muted);
    white-space: nowrap;
  }
  h2 .page {
    margin-left: 0.4em;
    font-size: 0.7em;
    font-weight: 600;
    color: var(--ov-muted);
  }
  .tag {
    max-width: 12em;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 0.05em 0.5em;
    border-radius: 999px;
    font-size: 0.8em;
    font-weight: 800;
    white-space: nowrap;
  }
  .tag.win {
    background: var(--ov-win);
    color: var(--ov-win-ink);
  }
  .tag.bad {
    background: var(--ov-bad);
    color: #ffffff;
  }
  .lines {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    border-top: 1px solid var(--ov-line);
  }
  .line {
    display: grid;
    grid-template-columns: 1.6em minmax(0, 1fr) auto 3.4em;
    align-items: baseline;
    column-gap: 0.5em;
    height: 1.5em;
    line-height: 1.5em;
    margin: 0;
  }
  .line.first {
    font-weight: 800;
  }
  .line.head {
    display: block;
    font-size: 0.8em;
    height: 1.875em;
    line-height: 1.875em;
    color: var(--ov-muted);
  }
  .line .rest {
    grid-column: 3 / span 2;
    text-align: right;
    color: var(--ov-muted);
  }
  .plc {
    text-align: right;
    font-weight: 800;
  }
  .nm {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nm-cell {
    display: flex;
    align-items: baseline;
    gap: 0.3em;
    min-width: 0;
  }
  /* Only on a tie for worst, when the line above names just the first. */
  .nm-cell .tag {
    flex: 0 1 auto;
    max-width: 8em;
    font-size: 0.72em;
  }
  .dev {
    text-align: right;
    font-weight: 700;
  }
  /* A long class name is cut before the runner's name is. */
  .cls-name {
    max-width: 7em;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--ov-muted);
    font-weight: 400;
    white-space: nowrap;
  }
  .fika-body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  /* The fika board in a narrow panel: the name over its bar, sized with
     the screen. Only here; the big screen keeps its own. */
  .fika :global(.fika-bars) {
    gap: 0.6em;
  }
  .fika :global(.legend) {
    gap: 0.25em 0.9em;
    font-size: 0.75em;
  }
  .fika :global(.legend img) {
    width: 1.3em;
    height: 1.3em;
  }
  .fika :global(.rows) {
    gap: 0.35em;
  }
  .fika :global(.row) {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'name total' 'track track';
    gap: 0.15em 0.5em;
    font-size: 0.9em;
  }
  .fika :global(.name) {
    grid-area: name;
  }
  .fika :global(.total) {
    grid-area: total;
  }
  .fika :global(.track) {
    grid-area: track;
    height: 1.4em;
  }
  /* .fika-body: one class more than FikaBars' own sizes, so these win. */
  .fika .fika-body :global(.seg img) {
    width: 1.1em;
    height: 1.1em;
  }
  /* FikaBars leaves out a label that does not fit at its own sizes, in px;
     the same in em at this screen's sizes (three digits with the icon,
     three alone): whole or left out, never cut. */
  @container (max-width: 3.8em) {
    .fika .fika-body :global(.seg img) {
      display: none;
    }
    .fika .fika-body :global(.seg .n) {
      padding-left: 8px;
    }
  }
  @container (max-width: 2.6em) {
    .fika .fika-body :global(.seg .n) {
      display: none;
    }
  }
  .muted {
    margin: 0;
    color: var(--ov-muted);
  }
  .settings-open {
    align-self: center;
    min-height: 44px;
    padding: 0 16px;
    border: 1px solid var(--ov-line);
    border-radius: 999px;
    background: var(--ov-card);
    color: var(--ov-fg);
    font-size: 16px;
    opacity: 0.85;
  }
  .settings {
    position: fixed;
    right: 12px;
    bottom: 12px;
    z-index: 1;
    width: min(420px, calc(100vw - 24px));
    max-height: calc(100vh - 24px);
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px;
    border: 1px solid var(--ov-line);
    border-radius: 12px;
    background: var(--bg-elev);
    color: var(--fg);
    font-size: 16px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  }
  .settings h2 {
    font-size: 18px;
  }
  .settings fieldset {
    margin: 0;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  .set-class,
  .set-row,
  .set-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .set-class label {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .settings button,
  .settings select {
    min-height: 44px;
    min-width: 44px;
    font-size: 16px;
  }
  .settings input[type='checkbox'] {
    width: 20px;
    height: 20px;
  }
  .set-link {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .set-link .hint {
    font-size: 14px;
    color: var(--fg-muted);
  }
  .set-link input {
    min-height: 44px;
    font-size: 14px;
  }
  .set-actions {
    justify-content: flex-end;
  }
  /* Opened on a phone: one column that scrolls. */
  @media (max-width: 900px) {
    .ov {
      overflow: auto;
      font-size: 20px;
    }
    .top {
      flex-wrap: wrap;
      gap: 0.3em 1em;
    }
    h1 {
      flex-basis: 100%;
    }
    .pig {
      display: none;
    }
    .next {
      flex-wrap: wrap;
      white-space: normal;
    }
    .body {
      flex: none;
    }
    .body.with-fika,
    .grid {
      grid-template-columns: 1fr !important;
      grid-template-rows: none !important;
      grid-auto-flow: row !important;
    }
    .panel {
      grid-row: auto !important;
    }
  }
</style>
