<!--
  Authored for lool. Not ported from upstream.

  PrognosView — the nerdy prognosis, /competition/:id/prognos (staff
  only): what each guessing runner should run, from their own Eventor
  results over the last year, beside their guess and the live time. The
  fetch is started by hand and runs on the server; the page is read
  again every 5 s.
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import { ApiError, fetchPrognos, getPrognos } from '#lib/api/client.ts';
  import LoadError from '#lib/ui/LoadError.svelte';
  import Button from '#lib/ui/Button.svelte';
  import {
    formatGuess,
    softStatus,
    type PrognosDTO,
    type ResultStatusCode,
  } from '@lool-ing/shared-types';

  interface Props {
    competitionId: string;
  }
  let { competitionId }: Props = $props();

  let page = $state<PrognosDTO | null>(null);
  let loadError = $state(false);
  let error = $state<string | null>(null);
  let poll: ReturnType<typeof setInterval> | null = null;
  // A read older than the page on screen is dropped.
  let reads = 0;
  let shownRead = 0;

  onMount(() => {
    void load();
    poll = setInterval(() => void load(), 5_000);
  });
  onDestroy(() => {
    if (poll) clearInterval(poll);
  });

  async function load(): Promise<void> {
    const mine = ++reads;
    try {
      const p = await getPrognos(competitionId);
      if (mine < shownRead) return;
      shownRead = mine;
      page = p;
      loadError = false;
    } catch (e) {
      if (mine < shownRead) return;
      console.error('prognos failed:', e);
      loadError = true;
    }
  }

  async function start(): Promise<void> {
    error = null;
    try {
      await fetchPrognos(competitionId);
      void load();
    } catch (e) {
      error =
        e instanceof ApiError && e.message === 'eventor_no_key'
          ? t('prognos.noKey')
          : userMessage(e);
    }
  }

  const signed = (s: number) => `${s < 0 ? '−' : '+'}${formatGuess(Math.abs(s) * 1000)}`;
  const time = (ms: number | null) => (ms === null ? '—' : formatGuess(ms));
  const clock = (ms: number) =>
    new Date(ms).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  const pct = (p: number) => Math.abs(p).toLocaleString('sv-SE', { maximumFractionDigits: 1 });
  /** What the result list says (SOFT, ADR-0008). */
  const statusText = (s: string, noTiming: boolean) =>
    s !== 'PEND'
      ? t(`soft.status.${softStatus(s as ResultStatusCode, { noTiming })}`)
      : page?.race_started_at_ms == null
        ? t('prognos.waiting')
        : t('prognos.out');

  const job = $derived(page?.fetch);
  const duel = $derived(page?.summary.duel ?? null);
  const optimist = $derived(page?.summary.most_optimistic ?? null);
</script>

<div class="prognos" data-testid="prognos">
  <header>
    <h1>{t('prognos.title')}</h1>
    <p class="hint">{t('prognos.hint')}</p>
  </header>

  {#if loadError}
    <LoadError message={t('prognos.loadError')} onretry={() => void load()} />
  {/if}

  <section class="fetch">
    <Button
      onclick={() => void start()}
      disabled={job?.running ?? false}
      data-testid="prognos-fetch"
    >
      {t('prognos.fetch')}
    </Button>
    <p class="hint" role="status" data-testid="prognos-fetch-state">
      {#if job?.running}
        {t('prognos.fetching', { done: job.done, total: job.total })}
      {:else if job?.finished_at_ms != null}
        {t('prognos.fetched', { time: clock(job.finished_at_ms), total: job.total })}
        {#if job.failed > 0}{t('prognos.fetchFailed', { count: job.failed })}{/if}
      {:else}
        {t('prognos.notFetched')}
      {/if}
    </p>
    {#if error}<p class="err" role="alert" data-testid="prognos-error">{error}</p>{/if}
  </section>

  {#if page !== null}
    <section class="figures">
      <div class="figure" data-testid="prognos-optimist">
        <h2>{t('prognos.optimist')}</h2>
        {#if optimist !== null}
          <p class="big">{optimist.name}</p>
          <p class="hint">
            {optimist.pct <= 0
              ? t('prognos.optimistUnder', { pct: pct(optimist.pct) })
              : t('prognos.optimistOver', { pct: pct(optimist.pct) })}
          </p>
        {:else}
          <p class="hint">{t('prognos.optimistNone')}</p>
        {/if}
      </div>
      <div class="figure" data-testid="prognos-duel">
        <h2>{t('prognos.duel')}</h2>
        {#if duel !== null}
          <p class="big">
            {duel.prognos_closer > duel.guess_closer
              ? t('prognos.duelPrognos')
              : duel.guess_closer > duel.prognos_closer
                ? t('prognos.duelRunners')
                : t('prognos.duelTie')}
          </p>
          <p class="hint">
            {t('prognos.duelScore', {
              prognos: duel.prognos_closer,
              runners: duel.guess_closer,
              total: duel.runners,
            })}
          </p>
          <p class="hint">
            {t('prognos.duelMedian', {
              prognos: formatGuess(duel.prognos_median_s * 1000),
              runners: formatGuess(duel.guess_median_s * 1000),
            })}
          </p>
        {:else}
          <p class="hint">{t('prognos.duelNone')}</p>
        {/if}
      </div>
    </section>

    {#if page.rows.length === 0}
      <p class="hint">{t('prognos.empty')}</p>
    {:else}
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>{t('prognos.col.runner')}</th>
              <th>{t('prognos.col.class')}</th>
              <th class="num">{t('prognos.col.prognos')}</th>
              <th class="num">{t('prognos.col.guess')}</th>
              <th class="num">{t('prognos.col.guessVsPrognos')}</th>
              <th class="num">{t('prognos.col.time')}</th>
              <th class="num">{t('prognos.col.vsGuess')}</th>
              <th class="num">{t('prognos.col.vsPrognos')}</th>
            </tr>
          </thead>
          <tbody>
            {#each page.rows as r (r.competitor_id)}
              <tr data-testid="prognos-row" data-id={r.competitor_id}>
                <td>
                  <span class="name">{r.name}</span>
                  {#if r.club}<span class="sub">{r.club}</span>{/if}
                </td>
                <td class="cls">{r.class_name}</td>
                <td class="num">
                  {#if r.prognos !== null}
                    {formatGuess(r.prognos.ms)}
                    <span class="sub">
                      {formatGuess(r.prognos.low_ms)}–{formatGuess(r.prognos.high_ms)}
                    </span>
                    <span class="sub">{t('prognos.races', { races: r.prognos.races })}</span>
                  {:else}
                    <span class="none">{t('prognos.none')}</span>
                    <span class="sub">{t(`prognos.missing.${r.missing}`)}</span>
                  {/if}
                </td>
                <td class="num" class:draft={r.guess_draft}>
                  {time(r.guess_ms)}
                  {#if r.guess_draft}<span class="sub">{t('prognos.draft')}</span>{/if}
                </td>
                <td class="num">
                  {r.guess_vs_prognos_s !== null ? signed(r.guess_vs_prognos_s) : '—'}
                </td>
                <td class="num">
                  {r.status === 'OK' && r.time_ms !== null ? time(r.time_ms) : statusText(r.status, r.no_timing)}
                </td>
                <td class="num">{r.vs_guess_s !== null ? signed(r.vs_guess_s) : '—'}</td>
                <td class="num">{r.vs_prognos_s !== null ? signed(r.vs_prognos_s) : '—'}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</div>

<style>
  .prognos {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
  }
  h1 {
    margin: 0;
    font-size: var(--fs-heading);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--fg-muted);
  }
  .hint {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .err {
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-body);
  }
  .fetch {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm) var(--space-md);
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
    gap: var(--space-md);
  }
  .figure {
    display: grid;
    gap: var(--space-xs);
    padding: var(--space-md);
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .big {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 700;
  }
  /* A phone: the long table scrolls sideways, the page does not. */
  .scroll {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-body);
  }
  th,
  td {
    padding: var(--space-xs) var(--space-sm);
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
  }
  th {
    color: var(--fg-muted);
    font-weight: 600;
    vertical-align: bottom;
  }
  .cls {
    white-space: nowrap;
  }
  .num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* A web guess nobody has confirmed with a card yet. */
  td.draft {
    color: var(--fg-muted);
    font-style: italic;
  }
  td.num {
    white-space: nowrap;
  }
  .name {
    font-weight: 600;
  }
  .sub {
    display: block;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .none {
    font-style: italic;
  }
</style>
