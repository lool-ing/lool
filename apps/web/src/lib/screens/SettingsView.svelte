<!--
  Authored for lool. Not ported from upstream.

  SettingsView.

  Operator-facing surface for managing integration API keys without
  touching ~/.env.lool. Windows operators (the target user
  base) get a UI alternative to dotfiles; Linux operators keep their
  existing env-export workflow because boot precedence
  (env > config > absent) is preserved by apps/edge/src/config/secrets.ts.

  Lifecycle:
   - On mount: GET /api/settings/integrations → list of
     { key, set, source } rows. The `value` field is NEVER returned by
     the API (write-only secret, OWASP A02:2021) so the UI masks set
     rows to '••••••••' and renders "Inte konfigurerad" for unset.
   - "Visa" toggle: flips type=password ↔ text per row so the operator
     can paste-debug a freshly typed value (only matters BEFORE Save
     — after refetch, the input goes back to empty + masked).
   - "Spara": PUT /api/settings/integrations { key, value }. Empty
     string = delete row (server side). On success → toast + refetch.
   - When source='env', a banner explains that env overrides any UI
     save on next boot. The input stays editable — the operator can
     still queue a config-table override that env will trump.

  MeOS-koppling (revised 2026-10-05): password for
  GET /mip + POST /mop (never shown, only "set"), and the explicit
  "Tillåt MeOS utan lösenord" choice with its warning. Without either,
  MeOS only works from this machine.

  Notes:
  - apps/edge/src/routes/settings.ts (the REST surface)
  - apps/edge/src/config/secrets.ts (boot precedence contract)
-->
<script lang="ts">
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { t } from '#lib/i18n/index.ts';
  import {
    listIntegrations,
    setIntegration,
    getMeosSettings,
    setMeosSettings,
    type MeosSettings,
    type IntegrationStatus,
    type IntegrationSource,
    listEventCodes,
    generateEventCode,
    revokeEventCode,
    type EventCodeSummary,
    type EventCodeRole,
    getRadioStatus,
    setRadioSettings,
  } from '#lib/api/client.ts';
  import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';
  import LiveresultatSection from '#lib/components/LiveresultatSection.svelte';
  import Button from '#lib/ui/Button.svelte';
  import EventorStatusLine from '#lib/components/EventorStatusLine.svelte';
  import { refreshEventorStatus, triggerEventorRefresh } from '#lib/stores/eventorStatus.svelte.ts';
  import AppearanceSettings from '#lib/components/AppearanceSettings.svelte';
  import { baselineKey, latestOnly } from '#lib/screens/radio-status.ts';
  import type { RadioStatus } from '@lool-ing/shared-types';

  // Per-row UI state. Keyed by integration key so we can find a row
  // fast on save and so adding a future key needs no extra wiring.
  interface RowState {
    /** Current draft value typed by the operator (cleared after Save). */
    draft: string;
    /** Toggle: masked vs paste-debug. */
    visibility: 'password' | 'text';
    /** True while a PUT is in flight. Disables Spara to prevent double-save. */
    saving: boolean;
    /** Last-action toast: 'saved' | 'cleared' | 'error' | null. Auto-cleared
     * after the next user interaction. */
    toast: 'saved' | 'cleared' | 'error' | null;
  }

  let integrations: IntegrationStatus[] = $state([]);
  let loading = $state(true);
  let loadError: string | null = $state(null);
  let rows: Record<string, RowState> = $state({});

  // A link like /installningar#eventor lands on that section: scroll to it
  // and focus its heading so keyboard and screen-reader users start there.
  // The sections above load their data after the first paint and push the
  // target down, so keep it in place until the page settles or the user
  // scrolls.
  let root: HTMLElement | undefined = $state();
  /** The hash already focused: a deep link is followed once. */
  let focusedHash = '';
  $effect(() => {
    const id = page.url.hash.slice(1);
    // The competition sections exist only once the competition has loaded, so
    // wait for it; the id is read so a late arrival re-runs this.
    if (!id || !root || !compKnown || focusedHash === id) return;
    void currentCompId;
    const heading = root.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"] h3`);
    if (!heading) return;
    focusedHash = id;
    heading.focus();
    const settle = (): void => heading.scrollIntoView({ block: 'start' });
    settle();
    const observer = new ResizeObserver(settle);
    observer.observe(root);
    const stop = (): void => observer.disconnect();
    const timer = setTimeout(stop, 2000);
    window.addEventListener('wheel', stop, { once: true });
    window.addEventListener('touchstart', stop, { once: true });
    return () => {
      stop();
      clearTimeout(timer);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
    };
  });

  onMount(() => {
    void fetchAll();
    void fetchMeos();
  });

  // MeOS-koppling.
  let meos: MeosSettings | null = $state(null);
  let meosDraft = $state('');
  let meosAllow = $state(false);
  let meosSaving = $state(false);
  let meosToast: RowState['toast'] = $state(null);

  async function fetchMeos(): Promise<void> {
    try {
      meos = await getMeosSettings();
      meosAllow = meos.meos_allow_without_password;
    } catch {
      meos = null;
    }
  }

  async function saveMeos(body: {
    meos_password?: string;
    meos_allow_without_password?: boolean;
  }): Promise<void> {
    meosSaving = true;
    meosToast = null;
    try {
      meos = await setMeosSettings(body);
      meosAllow = meos.meos_allow_without_password;
      meosToast = body.meos_password === '' ? 'cleared' : 'saved';
      meosDraft = '';
    } catch {
      meosToast = 'error';
    } finally {
      meosSaving = false;
    }
  }

  const meosDirty = $derived.by(() => {
    const m: MeosSettings | null = meos;
    return m !== null && (meosAllow !== m.meos_allow_without_password || meosDraft.length > 0);
  });

  /** One Spara for both fields. An empty password is never sent from here:
   * the server would clear it (that is "Ta bort lösenord"). */
  function saveMeosCard(): void {
    if (!meos) return;
    void saveMeos({
      ...(meosAllow !== meos.meos_allow_without_password
        ? { meos_allow_without_password: meosAllow }
        : {}),
      ...(meosDraft.length > 0 ? { meos_password: meosDraft } : {}),
    });
  }

  async function fetchAll(): Promise<void> {
    loading = true;
    loadError = null;
    try {
      const r = await listIntegrations();
      integrations = r.integrations;
      // Initialise per-row state for any new keys discovered on the
      // server. Preserve existing state (visibility, lingering toast)
      // so a refetch after Save doesn't wipe the operator's view.
      for (const row of r.integrations) {
        if (!rows[row.key]) {
          rows[row.key] = {
            draft: '',
            visibility: 'password',
            saving: false,
            toast: null,
          };
        }
      }
    } catch (e) {
      loadError = (e as Error).message || t('settings.integrations.loadError');
    } finally {
      loading = false;
    }
  }

  function toggleVisibility(key: string): void {
    const row = rows[key];
    if (!row) return;
    row.visibility = row.visibility === 'password' ? 'text' : 'password';
  }

  async function save(key: string): Promise<void> {
    const row = rows[key];
    if (!row) return;
    row.saving = true;
    row.toast = null;
    try {
      const result = await setIntegration(key, row.draft);
      // Reflect the server's authoritative state.
      const idx = integrations.findIndex((i) => i.key === key);
      if (idx >= 0) {
        integrations[idx] = {
          key: result.key,
          set: result.set,
          source: result.source,
        };
      }
      row.toast = result.set ? 'saved' : 'cleared';
      // Clear the draft so the masked placeholder shows the new value.
      row.draft = '';
      row.visibility = 'password';
      if (key === 'EVENTOR_API_KEY')
        void (result.set ? triggerEventorRefresh() : refreshEventorStatus());
    } catch {
      row.toast = 'error';
    } finally {
      row.saving = false;
    }
  }

  function placeholderForRow(row: IntegrationStatus): string {
    return row.set
      ? t('settings.integrations.masked')
      : t('settings.integrations.notConfigured');
  }

  function keyLabel(key: string): string {
    // Falls back to the bare key if we ever add a future integration
    // without an i18n entry (defensive ships all three).
    const labelKey = `settings.integrations.key.${key}`;
    const translated = t(labelKey);
    return translated === labelKey ? key : translated;
  }

  function sourceBadge(source: IntegrationSource): string | null {
    if (source === 'env') return t('settings.integrations.sourceEnvBadge');
    if (source === 'config') return t('settings.integrations.sourceConfigBadge');
    return null;
  }

  function toastLabel(state: RowState['toast']): string | null {
    if (state === 'saved') return t('settings.integrations.saved');
    if (state === 'cleared') return t('settings.integrations.cleared');
    if (state === 'error') return t('settings.integrations.saveError');
    return null;
  }

  // ---------------------------------------------------------------------------
  // Hjälpkoder (event admin codes)
  // ---------------------------------------------------------------------------

  let helperCodes: EventCodeSummary[] = $state([]);
  let helperCodesLoading = $state(false);
  let generatingCode = $state(false);
  let revokingId: string | null = $state(null);
  let codeErr: string | null = $state(null);
  /** id → revealed plaintext code (visible for 30s) */
  let revealedCodes: Record<string, string> = $state({});
  /** id → setTimeout handle */
  const revealTimers: Record<string, ReturnType<typeof setTimeout>> = {};

  // Only one the list has: nothing is loaded or saved for an id alone.
  const currentCompId = $derived(activeCompetition.value?.id ?? null);
  /** Which competition, or that there is none. */
  const compKnown = $derived(currentCompId !== null || activeCompetition.settled);

  /** One token per load: a list that arrives for the competition the
   * operator has left, or after a newer load, is dropped. */
  const codesRequest = latestOnly();
  /** One token per competition switch: a generate or revoke that answers
   * for the competition the operator has left writes nothing. */
  const codesSwitch = latestOnly();
  let codesCurrent = codesSwitch();

  async function loadHelperCodes(): Promise<void> {
    // Taken first, so a switch to no competition also drops a late list.
    const isCurrent = codesRequest();
    const id = currentCompId;
    if (!id) return;
    helperCodesLoading = true;
    try {
      const r = await listEventCodes(id);
      if (isCurrent()) helperCodes = r.codes;
    } catch {
      // soft fail — list stays stale
    } finally {
      if (isCurrent()) helperCodesLoading = false;
    }
  }

  async function handleGenerate(role: EventCodeRole): Promise<void> {
    if (!currentCompId || generatingCode) return;
    const isCurrent = codesCurrent;
    generatingCode = true;
    codeErr = null;
    try {
      const generated = await generateEventCode(currentCompId, role);
      if (!isCurrent()) return;
      // Show the plaintext code immediately for 30 seconds.
      revealedCodes[generated.id] = generated.code;
      if (revealTimers[generated.id]) clearTimeout(revealTimers[generated.id]);
      revealTimers[generated.id] = setTimeout(() => {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete revealedCodes[generated.id];
      }, 30_000);
      await loadHelperCodes();
    } catch {
      if (isCurrent()) codeErr = t('settings.helperCodes.generateError');
    } finally {
      if (isCurrent()) generatingCode = false;
    }
  }

  async function handleRevoke(codeId: string): Promise<void> {
    if (!currentCompId || revokingId) return;
    const isCurrent = codesCurrent;
    revokingId = codeId;
    codeErr = null;
    try {
      await revokeEventCode(currentCompId, codeId);
      if (isCurrent()) await loadHelperCodes();
    } catch {
      if (isCurrent()) codeErr = t('settings.helperCodes.revokeError');
    } finally {
      if (isCurrent()) revokingId = null;
    }
  }

  function formatExpiry(ms: number): string {
    return new Date(ms).toLocaleDateString('sv-SE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  $effect(() => {
    // Reload helper codes whenever the active competition changes, and show
    // nothing of the previous competition meanwhile.
    void currentCompId;
    codesCurrent = codesSwitch();
    helperCodes = [];
    codeErr = null;
    generatingCode = false;
    revokingId = null;
    void loadHelperCodes();
  });

  // ---- Radiokontroller (ROC) ----------------------------------------------
  /** The club's ROC id; offered when none is saved yet. */
  const DEFAULT_ROC_ID = '2380';
  let radioEnabled = $state(false);
  let radioId = $state(DEFAULT_ROC_ID);
  let radioStartId = $state('');
  let radioStartIdLoaded = '';
  let radioControls = $state('');
  let radioStartCodes = $state('');
  let radioCheckCodes = $state('');
  let radioFinishCodes = $state('');
  let radioHeard = $state('');
  let radioBaseline: { key: string; id: number | null } | null = $state(null);
  /** True only once the current competition's settings have been loaded: until
   * then the form holds defaults and must not be saved over the real ones. */
  let radioReady = $state(false);
  let radioBusy = $state(false);
  let radioMsg: string | null = $state(null);
  let radioErr: string | null = $state(null);

  function parseCodes(text: string): number[] {
    return text
      .split(/[,\s]+/)
      .filter((x) => x !== '')
      .map(Number);
  }

  function applyRadio(r: RadioStatus): void {
    radioEnabled = r.settings.enabled;
    radioId = r.settings.roc_competition_id ?? DEFAULT_ROC_ID;
    radioStartId = r.settings.start_id === null ? '' : String(r.settings.start_id);
    radioStartIdLoaded = radioStartId;
    radioControls = r.settings.radio_controls.join(', ');
    radioStartCodes = r.settings.start_codes.join(', ');
    radioCheckCodes = r.settings.check_codes.join(', ');
    radioFinishCodes = r.settings.finish_codes.join(', ');
    radioHeard = r.settings.heard_codes.join(', ');
    radioBaseline = baselineKey(r);
  }

  /** One token per load/switch/save: only the latest response may touch the form. */
  const radioRequest = latestOnly();

  async function loadRadio(): Promise<void> {
    const isCurrent = radioRequest();
    radioMsg = null;
    radioErr = null;
    // Blank the form first, so nothing of the previous competition can be saved
    // into this one while its settings are loading.
    radioEnabled = false;
    radioId = DEFAULT_ROC_ID;
    radioStartId = '';
    radioStartIdLoaded = '';
    radioControls = '';
    radioStartCodes = '';
    radioCheckCodes = '';
    radioFinishCodes = '';
    radioHeard = '';
    radioBaseline = null;
    radioReady = false;
    // A save still running belongs to the competition left: it no longer locks.
    radioBusy = false;
    const id = currentCompId;
    if (!id) return;
    try {
      const r = await getRadioStatus(id);
      if (isCurrent()) {
        applyRadio(r);
        radioReady = true;
      }
    } catch {
      // Save stays off: the form holds defaults, not the real settings.
      if (isCurrent()) radioErr = t('settings.radio.loadError');
    }
  }

  async function saveRadio(): Promise<void> {
    const id = currentCompId;
    if (!id || radioBusy || !radioReady) return;
    const codes = parseCodes(radioControls);
    const startCodes = parseCodes(radioStartCodes);
    const checkCodes = parseCodes(radioCheckCodes);
    const finishCodes = parseCodes(radioFinishCodes);
    const startText = radioStartId.trim();
    if (
      !/^\d+$/.test(radioId.trim()) ||
      [codes, startCodes, checkCodes, finishCodes].some((l) =>
        l.some((n) => !Number.isInteger(n) || n <= 0)
      ) ||
      (startText !== '' && !/^\d+$/.test(startText))
    ) {
      radioErr = t('settings.radio.invalid');
      radioMsg = null;
      return;
    }
    const isCurrent = radioRequest();
    radioBusy = true;
    radioErr = null;
    radioMsg = null;
    try {
      const r = await setRadioSettings(id, {
          enabled: radioEnabled,
          roc_competition_id: radioId.trim(),
          radio_controls: codes,
          start_codes: startCodes,
          check_codes: checkCodes,
          finish_codes: finishCodes,
          // Only when changed: setting it makes the next fetch start over from there.
          ...(startText !== radioStartIdLoaded
            ? { start_id: startText === '' ? null : Number(startText) }
            : {}),
      });
      if (isCurrent()) {
        applyRadio(r);
        radioMsg = t('settings.radio.saved');
      }
    } catch {
      if (isCurrent()) radioErr = t('settings.radio.saveError');
    } finally {
      if (isCurrent()) radioBusy = false;
    }
  }

  $effect(() => {
    void currentCompId;
    void loadRadio();
  });
</script>

<section class="settings-view" data-testid="settings-view" bind:this={root}>
  <header class="head">
    <h1 class="title">{t('settings.title')}</h1>
  </header>

  <div class="group" data-testid="settings-group-competition">
    <h2 class="group-title">
      {activeCompetition.value
        ? t('settings.group.competition', { name: activeCompetition.value.name })
        : t('settings.group.competitionPlain')}
    </h2>
    {#if !compKnown}
      <p class="muted">{t('settings.integrations.loading')}</p>
    {:else if !currentCompId}
      <p class="muted no-competition" data-testid="settings-no-competition">
        {t('settings.group.noCompetition')}
        <a href={resolve('/')}>{t('settings.group.toCompetitions')}</a>
      </p>
    {:else}
    <!-- ------------------------------------------------------------------ -->
    <!-- Liveresultat (SOFT TR 7.7.1)                                         -->
    <!-- ------------------------------------------------------------------ -->
    {#key currentCompId}
      <LiveresultatSection
        competitionId={currentCompId}
        offsetMin={activeCompetition.value?.clock_offset_min ?? null}
      />
    {/key}

    <!-- ------------------------------------------------------------------ -->
    <!-- Radiokontroller (ROC)                                                -->
    <!-- ------------------------------------------------------------------ -->
    <section class="card" id="radio" data-testid="radio-section">
      <header class="section-head">
        <h3 tabindex="-1">{t('settings.radio.title')}</h3>
      </header>
      <p class="desc muted small">{t('settings.radio.description')}</p>

      <div class="live-form">
        <label>
          <span>{t('settings.radio.id')}</span>
          <input type="text" inputmode="numeric" bind:value={radioId} data-testid="radio-id" />
        </label>
        <label>
          <span>{t('settings.radio.startId')}</span>
          <input
            type="text"
            inputmode="numeric"
            bind:value={radioStartId}
            data-testid="radio-start-id"
          />
        </label>
        <label>
          <span>{t('settings.radio.controls')}</span>
          <input type="text" bind:value={radioControls} data-testid="radio-controls" />
        </label>
        <label>
          <span>{t('settings.radio.startCodes')}</span>
          <input type="text" bind:value={radioStartCodes} data-testid="radio-start-codes" />
        </label>
        <label>
          <span>{t('settings.radio.checkCodes')}</span>
          <input type="text" bind:value={radioCheckCodes} data-testid="radio-check-codes" />
        </label>
        <label>
          <span>{t('settings.radio.finishCodes')}</span>
          <input type="text" bind:value={radioFinishCodes} data-testid="radio-finish-codes" />
        </label>
        <label class="radio-toggle">
          <input type="checkbox" bind:checked={radioEnabled} data-testid="radio-enabled" />
          <span>{t('settings.radio.enabled')}</span>
        </label>
      </div>
      <p class="desc muted small">{t('settings.radio.startIdHelp')}</p>
      <p class="desc muted small">{t('settings.radio.controlsHelp')}</p>
      <p class="desc muted small">{t('settings.radio.unitsHelp')}</p>
      {#if radioHeard}
        <p class="muted" data-testid="radio-heard-codes">
          {t('settings.radio.heard', { codes: radioHeard })}
        </p>
      {/if}
      {#if radioBaseline}
        <p class="muted" data-testid="radio-settings-baseline">
          {t(radioBaseline.key, { id: radioBaseline.id })}
        </p>
      {/if}
      {#if radioErr}
        <p class="err" role="alert">{radioErr}</p>
      {/if}
      {#if radioMsg}
        <p class="muted" role="status" data-testid="radio-saved">{radioMsg}</p>
      {/if}
      <div class="generate-row">
        <Button
          variant="primary"
          size="sm"
          disabled={radioBusy || !radioReady}
          onclick={() => void saveRadio()}
          data-testid="radio-save"
        >
          {t('settings.radio.save')}
        </Button>
      </div>
    </section>

    <!-- ------------------------------------------------------------------ -->
    <!-- Hjälpkoder section                                                   -->
    <!-- ------------------------------------------------------------------ -->
    <section class="card" id="hjalpkoder" data-testid="helper-codes-section">
      <header class="section-head">
        <h3 tabindex="-1">{t('settings.helperCodes.title')}</h3>
      </header>
      <p class="desc muted small">{t('settings.helperCodes.description')}</p>

      <div class="generate-row">
        {#each ['registration', 'secretariat'] as const as role (role)}
          <Button
            variant="primary"
            size="sm"
            disabled={generatingCode}
            onclick={() => void handleGenerate(role)}
            data-testid="helper-codes-generate-{role}"
          >
            {generatingCode
              ? t('settings.helperCodes.generating')
              : t(`settings.helperCodes.generate.${role}`)}
          </Button>
        {/each}
      </div>
      {#if codeErr}
        <p class="err" role="alert">{codeErr}</p>
      {/if}

      {#if helperCodesLoading && helperCodes.length === 0}
        <p class="muted">{t('settings.integrations.loading')}</p>
      {:else if helperCodes.length === 0}
        <p class="muted codes-empty" data-testid="helper-codes-empty">{t('settings.helperCodes.empty')}</p>
      {:else}
        <ul class="code-list">
          {#each helperCodes as code (code.id)}
            <li
              class="code-row"
              class:revoked={code.revoked_at_ms !== null}
              data-testid="helper-code-row"
            >
              <div class="code-meta">
                {#if revealedCodes[code.id]}
                  <span class="code-reveal" data-testid="helper-code-revealed">
                    {t('settings.helperCodes.revealed')}
                    <span class="code-mono">{revealedCodes[code.id]}</span>
                  </span>
                  <span class="muted small">{t('settings.helperCodes.revealHint')}</span>
                {:else}
                  <span class="code-masked" data-testid="helper-code-masked">{code.masked_code}</span>
                {/if}
                <span class="muted small" data-testid="helper-code-role">
                  {t(`settings.helperCodes.role.${code.role}`)}
                </span>
                <span class="code-expiry muted small">
                  {code.revoked_at_ms !== null
                    ? t('settings.helperCodes.revoked')
                    : `${t('settings.helperCodes.expires')} ${formatExpiry(code.expires_at_ms)}`}
                </span>
              </div>
              {#if code.revoked_at_ms === null}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={revokingId === code.id}
                  onclick={() => void handleRevoke(code.id)}
                  data-testid="helper-code-revoke"
                >
                  {revokingId === code.id
                    ? t('settings.helperCodes.revoking')
                    : t('settings.helperCodes.revoke')}
                </Button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
    {/if}
  </div>

  <div class="group">
    <h2 class="group-title">{t('settings.group.install')}</h2>
    <section class="card" id="eventor">
      <header class="section-head">
        <h3 tabindex="-1">{t('settings.integrations.title')}</h3>
      </header>
      <p class="desc muted small">{t('settings.integrations.desc')}</p>
      <EventorStatusLine />

      {#if loading}
        <p class="muted" data-testid="settings-loading">{t('settings.integrations.loading')}</p>
      {:else if loadError}
        <p class="err" data-testid="settings-error">{loadError}</p>
      {:else if integrations.length === 0}
        <p class="muted" data-testid="settings-empty">{t('settings.integrations.empty')}</p>
      {:else}
        <ul class="row-list">
          {#each integrations as row (row.key)}
            {@const state = rows[row.key] ?? { draft: '', visibility: 'password', saving: false, toast: null }}
            <li class="row" data-testid="settings-row" data-integration-key={row.key}>
              <div class="row-head">
                <label class="label" for={`settings-input-${row.key}`}>
                  {keyLabel(row.key)}
                </label>
                {#if sourceBadge(row.source)}
                  <span class="badge" data-testid="settings-row-source-badge">
                    {sourceBadge(row.source)}
                  </span>
                {/if}
              </div>

              {#if row.source === 'env'}
                <p class="banner" data-testid="settings-row-env-banner">
                  {t('settings.integrations.sourceEnvBanner')}
                </p>
              {/if}

              <div class="input-line">
                <input
                  id={`settings-input-${row.key}`}
                  class="key-input"
                  type={state.visibility}
                  placeholder={placeholderForRow(row)}
                  bind:value={state.draft}
                  autocomplete="off"
                  spellcheck="false"
                  data-testid="settings-row-input"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={() => toggleVisibility(row.key)}
                  data-testid="settings-row-visa"
                >
                  {state.visibility === 'password'
                    ? t('settings.integrations.show')
                    : t('settings.integrations.hide')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={state.saving}
                  onclick={() => void save(row.key)}
                  data-testid="settings-row-save"
                >
                  {state.saving
                    ? t('settings.integrations.saving')
                    : state.draft.length === 0 && row.set
                      ? t('settings.integrations.clear')
                      : t('settings.integrations.save')}
                </Button>
              </div>

              {#if toastLabel(state.toast)}
                <p
                  class="toast"
                  class:toast-err={state.toast === 'error'}
                  role="status"
                  aria-live="polite"
                  data-testid="settings-row-toast"
                >
                  {toastLabel(state.toast)}
                </p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="card" id="meos" data-testid="meos-settings-section">
      <header class="section-head">
        <h3 tabindex="-1">{t('settings.meos.title')}</h3>
      </header>
      <p class="desc muted small">{t('settings.meos.desc')}</p>

      {#if meos === null}
        <p class="muted">{t('settings.integrations.loading')}</p>
      {:else}
        <label class="label" for="meos-password-input">{t('settings.meos.password')}</label>
        <div class="input-line">
          <input
            id="meos-password-input"
            class="key-input"
            type="password"
            placeholder={meos.has_meos_password
              ? t('settings.meos.passwordSet')
              : t('settings.meos.passwordNotSet')}
            bind:value={meosDraft}
            oninput={() => (meosToast = null)}
            autocomplete="new-password"
            spellcheck="false"
            data-testid="meos-password-input"
          />
        </div>

        <label class="check">
          <input
            type="checkbox"
            bind:checked={meosAllow}
            disabled={meosSaving}
            onchange={() => (meosToast = null)}
            data-testid="meos-allow-checkbox"
          />
          {t('settings.meos.allowWithoutPassword')}
        </label>
        <p class="banner" data-testid="meos-allow-warning">{t('settings.meos.allowWarning')}</p>

        <div class="input-line">
          <Button
            variant="primary"
            size="sm"
            disabled={meosSaving || !meosDirty}
            onclick={saveMeosCard}
            data-testid="meos-password-save"
          >
            {meosSaving ? t('settings.integrations.saving') : t('settings.integrations.save')}
          </Button>
          {#if meos.has_meos_password}
            <Button
              variant="secondary"
              size="sm"
              disabled={meosSaving || meosDirty}
              {...meosDirty && !meosSaving ? { disabledHint: t('settings.meos.saveFirst') } : {}}
              onclick={() => void saveMeos({ meos_password: '' })}
              data-testid="meos-password-clear"
            >
              {t('settings.meos.clearPassword')}
            </Button>
          {/if}
        </div>

        {#if toastLabel(meosToast)}
          <p
            class="toast"
            class:toast-err={meosToast === 'error'}
            role="status"
            aria-live="polite"
            data-testid="meos-settings-toast"
          >
            {toastLabel(meosToast)}
          </p>
        {/if}
            {/if}
    </section>

    <section class="card" id="utseende" data-testid="appearance-section">
      <header class="section-head">
        <h3 tabindex="-1">{t('tw.title')}</h3>
      </header>
      <AppearanceSettings />
    </section>
  </div>
</section>

<style>
  .group {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .group-title {
    margin: 0;
    padding-bottom: var(--space-xs);
    border-bottom: 1px solid var(--border-strong);
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .live-form .radio-toggle {
    flex-direction: row;
    justify-content: flex-start;
    align-items: center;
    gap: var(--space-sm);
    min-height: 44px;
  }
  .live-form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }
  .live-form label {
    display: flex;
    flex-direction: column;
    /* A label that wraps keeps its field in line with the others. */
    justify-content: space-between;
    gap: 4px;
    flex: 1 1 200px;
  }
  /* As the Liveresultat fields above them. */
  .live-form input:not([type='checkbox']) {
    min-height: var(--hit);
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  .settings-view {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
    max-width: 720px;
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
  }
  .title {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 600;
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
  .card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .section-head h3 {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 600;
  }
  .desc,
  .codes-empty {
    margin: 0;
  }
  .desc {
    line-height: 1.4;
  }
  .row-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding-top: var(--space-sm);
    border-top: 1px solid var(--border);
  }
  .row:first-child {
    border-top: none;
    padding-top: 0;
  }
  .row-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
  }
  .label {
    font-size: var(--fs-label);
    font-weight: 600;
  }
  .badge {
    font-size: var(--fs-label);
    background: var(--bg-sunken);
    color: var(--fg-muted);
    padding: 2px 8px;
    border-radius: 999px;
  }
  .banner {
    margin: 0;
    padding: 8px 12px;
    background: var(--mp-soft);
    color: var(--mp-fg);
    border: 1px solid color-mix(in oklch, var(--mp) 35%, transparent);
    border-radius: var(--radius);
    font-size: var(--fs-label);
    line-height: 1.4;
  }
  .input-line {
    display: flex;
    gap: var(--space-xs);
    align-items: center;
    flex-wrap: wrap;
  }
  .key-input {
    flex: 1 1 240px;
    min-height: var(--hit);
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: var(--fs-label);
  }
  .toast {
    margin: 0;
    font-size: var(--fs-label);
    color: var(--ok);
  }
  .toast-err {
    color: var(--dnf);
  }
  .check {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    min-height: var(--hit);
    font-size: var(--fs-label);
  }
  .check input,
  .radio-toggle input {
    width: 24px;
    height: 24px;
    accent-color: var(--fg);
  }
  .generate-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }
  .code-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .code-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding: var(--space-xs) 0;
    border-top: 1px solid var(--border);
  }
  .code-row:first-child {
    border-top: none;
  }
  .code-row.revoked .code-mono,
  .code-row.revoked .code-masked {
    text-decoration: line-through;
  }
  .code-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .code-masked,
  .code-reveal {
    font-family: var(--font-mono);
    font-size: var(--fs-label);
  }
  .code-mono {
    font-family: var(--font-mono);
    font-weight: 600;
  }
  .code-expiry {
    font-size: var(--fs-label);
  }
</style>
