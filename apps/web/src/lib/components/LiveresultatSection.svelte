<!--
  Authored for lool. Not ported from upstream.

  Liveresultat on Inställningar (SOFT TR 7.7.1). LooL creates the
  competition there itself; one that exists already is linked by id and
  password. Linked, it says whether the push works (ADR-0011 rule 5), links
  to the public and the organizer's page, and shows or hides the
  competition in Liveresultat's list. Mount it keyed by competition.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { formatClockTime } from '@lool-ing/shared-types';
  import {
    clearLiveresultatCredentials,
    createLiveresultat,
    getLiveresultatAdminLink,
    getLiveresultatCredentials,
    getLiveresultatEvent,
    getLiveresultatStatus,
    pushLiveresultat,
    setLiveresultatCredentials,
    setLiveresultatPublic,
    type LiveresultatCredentials,
    type LiveresultatEvent,
    type LiveresultatStatus,
  } from '#lib/api/client.ts';
  import { t } from '#lib/i18n/index.ts';
  import Button from '#lib/ui/Button.svelte';

  interface Props {
    competitionId: string;
    /** The competition clock (ADR-0009); null until it is known. */
    offsetMin: number | null;
  }
  let { competitionId, offsetMin }: Props = $props();

  const STATUS_MS = 5_000;

  let live = $state<LiveresultatCredentials | null>(null);
  let event = $state<LiveresultatEvent | null>(null);
  let status = $state<LiveresultatStatus | null>(null);
  let email = $state('');
  let listed = $state(true);
  let liveId = $state('');
  /** Write-only: never prefilled; the server only says whether one is set. */
  let password = $state('');
  let busy = $state(false);
  let error: string | null = $state(null);
  let message: string | null = $state(null);
  const linked = $derived(live?.liveresultat_id != null && live.has_password);

  onMount(() => {
    void getLiveresultatCredentials(competitionId).then(
      (r) => {
        live = r;
        // An id without its password: a database restored without its secrets.
        liveId = r.liveresultat_id ?? '';
        void loadEvent();
      },
      () => {
        // The section says "not configured"; saving tells what is wrong.
      }
    );
    const timer = setInterval(() => void loadStatus(), STATUS_MS);
    return () => clearInterval(timer);
  });

  async function loadStatus(): Promise<void> {
    if (linked) status = await getLiveresultatStatus(competitionId).catch(() => status);
  }
  /** Name and visibility are Liveresultat's own; without them (offline) the
   * rest of the section still works. */
  async function loadEvent(): Promise<void> {
    if (!linked) return;
    void loadStatus();
    event = await getLiveresultatEvent(competitionId).catch(() => null);
  }

  async function run(action: () => Promise<string | null>, failed: string): Promise<void> {
    if (busy) return;
    busy = true;
    error = null;
    message = null;
    try {
      message = await action();
    } catch {
      error = t(failed);
    } finally {
      busy = false;
    }
  }

  function create(): void {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      error = t('settings.liveresultat.emailInvalid');
      return;
    }
    void run(async () => {
      live = await createLiveresultat(competitionId, email.trim(), listed);
      void loadEvent();
      return t('settings.liveresultat.created');
    }, 'settings.liveresultat.createError');
  }

  function link(): void {
    if (!/^\d+$/.test(liveId.trim()) || password.length === 0) {
      error = t('settings.liveresultat.invalid');
      return;
    }
    void run(async () => {
      live = await setLiveresultatCredentials(competitionId, liveId.trim(), password);
      password = '';
      void loadEvent();
      return t('settings.liveresultat.saved');
    }, 'settings.liveresultat.saveError');
  }

  function unlink(): void {
    void run(async () => {
      live = await clearLiveresultatCredentials(competitionId);
      event = null;
      status = null;
      return t('settings.liveresultat.cleared');
    }, 'settings.liveresultat.saveError');
  }

  function toggleListed(): void {
    const next = !event!.is_public;
    void run(async () => {
      event = await setLiveresultatPublic(competitionId, next);
      return null;
    }, 'settings.liveresultat.reachError');
  }

  function sendNow(): void {
    void run(async () => {
      await pushLiveresultat(competitionId);
      return t('settings.liveresultat.sending');
    }, 'settings.liveresultat.saveError');
  }

  function openAdmin(): void {
    // Opened in the click itself, or the browser blocks it as a pop-up.
    const tab = window.open('', '_blank');
    void run(async () => {
      try {
        const { url } = await getLiveresultatAdminLink(competitionId);
        if (tab) {
          tab.opener = null;
          tab.location.href = url;
        }
      } catch (e) {
        tab?.close();
        throw e;
      }
      return null;
    }, 'settings.liveresultat.saveError');
  }

  const pushError = (raw: string): string =>
    t(
      raw.endsWith('answered 401')
        ? 'settings.liveresultat.badPassword'
        : raw.endsWith('answered 404')
          ? 'settings.liveresultat.badCompetition'
          : 'settings.liveresultat.pushError'
    );
</script>

<section class="card" id="liveresultat" data-testid="liveresultat-section">
  <header>
    <h3 tabindex="-1">{t('settings.liveresultat.title')}</h3>
    <span class="muted small" data-testid="liveresultat-state">
      {linked ? t('settings.liveresultat.active') : t('settings.liveresultat.inactive')}
    </span>
  </header>

  {#if linked && live}
    <dl>
      <dt>{t('settings.liveresultat.competition')}</dt>
      <dd data-testid="liveresultat-competition">{live.liveresultat_id}{event ? ` · ${event.name}` : ''}</dd>
      {#if event}
        <dt>{t('settings.liveresultat.list')}</dt>
        <dd>
          <span data-testid="liveresultat-listed">
            {t(event.is_public ? 'settings.liveresultat.listed' : 'settings.liveresultat.hidden')}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onclick={toggleListed}
            data-testid="liveresultat-toggle-listed"
          >
            {t(event.is_public ? 'settings.liveresultat.hide' : 'settings.liveresultat.show')}
          </Button>
        </dd>
      {/if}
      <dt>{t('settings.liveresultat.sent')}</dt>
      <dd data-testid="liveresultat-push">
        {#if status?.lastError}
          <span class="err">{pushError(status.lastError)}</span>
        {:else if status?.lastSuccessAt != null}
          {offsetMin === null
            ? t('settings.liveresultat.sentOk')
            : formatClockTime(status.lastSuccessAt, offsetMin)}
        {:else}
          {t('settings.liveresultat.notSent')}
        {/if}
      </dd>
    </dl>
    <div class="row">
      <a
        href="https://liveresultat.orientering.se/beta/follow/{live.liveresultat_id}"
        target="_blank"
        rel="noreferrer"
        data-testid="liveresultat-public-link">{t('settings.liveresultat.publicPage')}</a
      >
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onclick={openAdmin}
        data-testid="liveresultat-admin"
      >
        {t('settings.liveresultat.adminPage')}
      </Button>
    </div>
  {:else}
    <p class="muted small">{t('settings.liveresultat.description')}</p>
    <div class="form">
      <label>
        <span>{t('settings.liveresultat.email')}</span>
        <input
          type="email"
          autocomplete="email"
          bind:value={email}
          aria-describedby="liveresultat-email-hint"
          data-testid="liveresultat-email"
        />
      </label>
    </div>
    <p class="muted small" id="liveresultat-email-hint">{t('settings.liveresultat.emailHint')}</p>
    <label class="check">
      <input type="checkbox" bind:checked={listed} data-testid="liveresultat-public" />
      <span>{t('settings.liveresultat.showInList')}</span>
    </label>
    <p class="muted small">{t('settings.liveresultat.names')}</p>
  {/if}

  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#if message}
    <p class="muted" role="status" data-testid="liveresultat-result">{message}</p>
  {/if}

  <div class="row">
    {#if linked}
      <Button
        variant="primary"
        size="sm"
        disabled={busy}
        onclick={sendNow}
        data-testid="liveresultat-send"
      >
        {t('settings.liveresultat.sendNow')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onclick={unlink}
        data-testid="liveresultat-clear"
      >
        {t('settings.liveresultat.clear')}
      </Button>
    {:else}
      <Button
        variant="primary"
        size="sm"
        disabled={busy}
        onclick={create}
        data-testid="liveresultat-create"
      >
        {t('settings.liveresultat.create')}
      </Button>
    {/if}
  </div>

  {#if !linked}
    <details open={live?.liveresultat_id != null}>
      <summary data-testid="liveresultat-existing">{t('settings.liveresultat.existing')}</summary>
      <div class="form">
        <label>
          <span>{t('settings.liveresultat.id')}</span>
          <input
            type="text"
            inputmode="numeric"
            bind:value={liveId}
            data-testid="liveresultat-id"
          />
        </label>
        <label>
          <span>{t('settings.liveresultat.password')}</span>
          <input
            type="password"
            autocomplete="off"
            bind:value={password}
            data-testid="liveresultat-password"
          />
        </label>
      </div>
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onclick={link}
        data-testid="liveresultat-save"
      >
        {t('settings.liveresultat.save')}
      </Button>
    </details>
  {/if}
</section>

<style>
  .card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 600;
  }
  p {
    margin: 0;
    line-height: 1.4;
  }
  .muted {
    color: var(--fg-muted);
  }
  .small {
    font-size: var(--fs-label);
  }
  .err {
    color: var(--dnf);
  }
  dl {
    margin: 0;
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-xs) var(--space-md);
    align-items: center;
  }
  dt {
    color: var(--fg-muted);
  }
  dd {
    margin: 0;
    min-height: 44px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }
  .row a {
    min-height: 44px;
    display: flex;
    align-items: center;
  }
  summary {
    line-height: 44px;
    cursor: pointer;
  }
  .form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }
  .form label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1 1 200px;
  }
  .form input {
    min-height: var(--hit);
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  .check input {
    width: 24px;
    height: 24px;
    accent-color: var(--fg);
  }
  details .form {
    margin-bottom: var(--space-sm);
  }
  .check {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-height: 44px;
  }
</style>
