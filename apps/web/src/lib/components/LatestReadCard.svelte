<!--
  Authored for lool. Not ported from upstream.

  LatestReadCard — the active runner block at the top of the readout
  view. Three states:
    1. Empty: SI ▢ blinker + "Väntar på kort…" copy.
    2. Unknown card: card_number + DNF-coloured warning + "Registrera"
       CTA (calls onWalkup with the card_number).
    3. Known card: card_number, name, class/club/start, elapsed time,
       optional place + StatusPill. Below the runner row, the parent
       passes its PunchGrid / SplitsTable via the `controls` snippet.

  Manual-status popover:
    - The "Ändra status…" button toggles a confirm popover with a reason input.
    - Saving is awaited: the popover closes when the save resolves and
      stays open, with the reason and the chosen status, when it fails.
    - Confirm fires onManualDnf(competitorId, reason).
    - If status is already DNF, the button surfaces as "Återkalla
      brytning" and fires onUnDnf(competitorId).
    - The parent re-fetches /readout on either action and the
      StatusPill flips in-place via the WS results_update broadcast.

  Late / early start: in a class timed from the start
  time, a start punch more than 60 s late shows "Sen start +3:12" and one
  before the start time "Tjuvstart? −0:05" — for the jury; the time is not
  changed (SOFT TR 4.18.9 (2026-07-01)).

  Missing start: a finished read with neither a start
  punch nor a drawn start shows "Saknar starttid", the suggestion (check +
  median → start), a time field prefilled with it, and "Sätt starttid"
  (fires onSetStartTime with the edited text).
-->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import StatusPill from '#lib/ui/StatusPill.svelte';
  import PulseDot from '#lib/ui/PulseDot.svelte';
  import type { CorrectionLine } from '#lib/screens/corrections.ts';
  import type { FirstLastLine } from '#lib/screens/readout-types.ts';
  import FirstLastPunches from '#lib/components/FirstLastPunches.svelte';

  interface Read {
    cardNumber: number;
    /** SI card model from the read ("SIAC", "SI10", "SI5" …); null when unknown. */
    cardType: string | null;
    name: string | null;
    cls: string;
    club: string | null;
    startTime: string;
    readTime: string;
    elapsed: string;
    status: 'OK' | 'MP' | 'DNF' | 'PEND' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX';
    /** non-null when the current status was asserted
     * by the operator via manual_status_set. null means auto-detected
     * (from card_read + course). Used to decide whether the clear button
     * should appear — auto-DNF shows an explanation popover instead. */
    manual_status: 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP' | null;
    place: number | null;
    /** Class without timing (no_timing): labelled instead of a place. */
    untimed: boolean;
    unknown: boolean;
    /** Competitor id for the manual-DNF endpoint (null on unknown rows). */
    competitorId: string | null;
    /** No start punch and no drawn start. */
    missingStart: boolean;
    /** Suggested start (check + median); null without a check punch. */
    missingStartHint: { check: string; offset: string; suggested: string } | null;
    /** Late / early start punch against the start time. */
    startWarning: { key: 'ro.lateStart' | 'ro.earlyStart'; diff: string } | null;
    /** Secretariat corrections in force (screens/corrections.ts), shown so
     * a read-out never hides them. */
    corrections: CorrectionLine[];
    /** ADR-0013 step 2: first and last start/finish where they differ. */
    firstLast: FirstLastLine[];
  }

  type ManualStatus = 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP';

  interface Props {
    /** null = waiting state. */
    read: Read | null;
    /** Bumped on each card_read; used as the `key` for flashIn animation. */
    flashKey?: string | null;
    /** State of the last print of this read; the card says what happened. */
    printState?: { status: 'idle' | 'busy' | 'ok' | 'failed'; error: string };
    /** True while an older read is pinned and a newer one exists. */
    pinnedOlder?: boolean;
    onShowLatest?: () => void;
    /** Dev builds only: without it the simulate button does not render. */
    onSimulate?: (() => void) | undefined;
    onPrint?: () => void;
    onWalkup?: (cardNumber: number) => void;
    onManualDnf?: (competitorId: string, reason: string) => void | Promise<void>;
    onUnDnf?: (competitorId: string) => void;
    /** generalized override — preferred over onManualDnf when
     * supplied. The popover shows all five manual states (DNF/DNS/DQ/
     * CANCEL/MAX). Falls back to onManualDnf when status==='DNF'. */
    onManualStatus?: (
      competitorId: string,
      status: ManualStatus,
      reason: string
    ) => void | Promise<void>;
    /** v1 clear-override — preferred over onUnDnf when supplied. */
    onClearManualStatus?: (competitorId: string) => void;
    onEdit?: (competitorId: string) => void;
    /** "Sätt starttid" with the edited HH:MM[:SS] text. */
    onSetStartTime?: (competitorId: string, text: string) => void;
    /** Snippet that renders either PunchGrid or SplitsTable (parent
     * owns the density toggle). */
    controls?: Snippet;
  }

  let {
    read,
    flashKey = null,
    printState = { status: 'idle', error: '' },
    pinnedOlder = false,
    onShowLatest,
    onSimulate,
    onPrint,
    onWalkup,
    onManualDnf,
    onUnDnf,
    onManualStatus,
    onClearManualStatus,
    onEdit,
    onSetStartTime,
    controls,
  }: Props = $props();

  // the start-time field is prefilled with the suggestion
  // and reset only when the suggestion changes (not on every re-render).
  const suggestedStart = $derived(read?.missingStartHint?.suggested ?? '');
  let startInput = $state('');
  $effect(() => {
    startInput = suggestedStart;
  });

  // Manual-status popover state. Defaults to DNF so the existing test path
  // (manual-dnf-btn → dnf-reason-input → dnf-confirm) keeps producing a DNF.
  // MP ("Felstämplad") can be set by hand, as in MeOS.
  const MANUAL_STATUSES: ManualStatus[] = ['DNF', 'DNS', 'DQ', 'CANCEL', 'MAX', 'MP'];
  const REASON_BY_STATUS: Record<ManualStatus, string> = {
    DNF: 'Bröt loppet',
    DNS: 'Kom inte till start',
    DQ: 'Diskvalificerad',
    CANCEL: 'Återbud',
    MAX: 'Maxtid passerad',
    MP: 'Felstämplad',
  };

  let dnfOpen = $state(false);
  let popEl = $state<HTMLElement | null>(null);
  // Opens upwards over the punch area; flips down when that would start
  // above the scroll origin of the page, where scrolling cannot reach it.
  let popDown = $state(false);
  let dnfReason = $state('');
  let pickedStatus = $state<ManualStatus>('DNF');
  let dnfBusy = $state(false);
  let dnfError = $state('');
  /** The runner the open popover belongs to; a draft is never saved to another. */
  let dnfFor = $state<string | null>(null);

  $effect(() => {
    if (dnfOpen && (read?.competitorId ?? null) !== dnfFor) cancelDnf();
  });

  // True when the current row carries an OPERATOR-ASSERTED override.
  // fix: use manual_status (non-null = operator set) rather than
  // checking the computed status value — auto-DNF (manual_status=null,
  // status='DNF') should NOT show the clear button; only manual overrides
  // should show it (MEDIUM: auto-DNF vs manual-DNF distinction).
  function isOverridden(r: Read): boolean {
    return r.manual_status !== null;
  }

  const printBusy = $derived(printState.status === 'busy');
  // Nothing to print for an empty card or an unknown card; the disabled
  // button says why. With auto-print on, Print prints the read once more.
  const printHint = $derived(
    printBusy
      ? ''
      : read?.unknown
        ? t('ro.print.unknown')
        : !read?.competitorId
          ? t('ro.print.none')
          : ''
  );
  const printDisabled = $derived(printBusy || !read?.competitorId);

  function toggleDnf(): void {
    if (!read || !read.competitorId || dnfBusy) return;
    if (isOverridden(read)) {
      // Single-click clear — preserves the older un-DNF gesture.
      if (onClearManualStatus) onClearManualStatus(read.competitorId);
      else onUnDnf?.(read.competitorId);
      return;
    }
    dnfOpen = !dnfOpen;
    if (dnfOpen) {
      dnfFor = read.competitorId;
      dnfError = '';
      pickedStatus = 'DNF';
      dnfReason = REASON_BY_STATUS.DNF;
      placePop();
    }
  }

  /** Open upwards, or down when upwards would start above the scroll
   * origin. Measured on open and again when the window is resized. */
  function placePop(): void {
    popDown = false;
    void tick().then(() => {
      const scroller = popEl?.closest('.content');
      if (!popEl || !scroller) return;
      const top =
        popEl.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      if (top < 0) popDown = true;
    });
  }

  function pickStatus(s: ManualStatus): void {
    pickedStatus = s;
    // Pre-fill the reason field with a sensible default for the chosen
    // status; operator can edit before confirm.
    dnfReason = REASON_BY_STATUS[s];
  }

  /** Awaits the save. The draft (reason, chosen status) is kept until it
   * resolves; a failure leaves the popover open with the reason why. */
  async function confirmDnf(): Promise<void> {
    const id = dnfFor;
    if (!read || !id || id !== read.competitorId || dnfBusy) return;
    const reason = dnfReason.trim();
    if (reason.length === 0) return;
    dnfBusy = true;
    dnfError = '';
    try {
      if (onManualStatus) {
        await onManualStatus(id, pickedStatus, reason);
      } else if (pickedStatus === 'DNF') {
        // Legacy single-state callback path — preserved so existing tests +
        // any pre-2.0 consumers keep working.
        await onManualDnf?.(id, reason);
      }
    } catch (e) {
      dnfError = userMessage(e);
      return;
    } finally {
      dnfBusy = false;
    }
    dnfOpen = false;
    dnfReason = '';
    pickedStatus = 'DNF';
  }

  function cancelDnf(): void {
    dnfOpen = false;
    dnfReason = '';
    dnfError = '';
    pickedStatus = 'DNF';
  }
</script>

<svelte:window onresize={() => dnfOpen && placePop()} />

<section
  class="card latest"
  data-testid="latest-read"
  data-flash={flashKey ?? ''}
>
  <header class="head">
    <h3>{t('ro.latest')}</h3>
    <PulseDot variant="green" />
    <span class="meta mono">{t('ro.feed.live')}</span>
    {#if onSimulate}
      <div class="actions">
        <Button variant="ghost" data-testid="simulate-btn" onclick={() => onSimulate()}>
          <Icon name="corner-down-right" size={16} /> {t('ro.simulate')}
        </Button>
      </div>
    {/if}
  </header>

  {#if pinnedOlder}
    <div class="pinned-bar" data-testid="pinned-bar">
      <span>{t('ro.pinned')}</span>
      <Button variant="secondary" size="sm" onclick={() => onShowLatest?.()}>
        {t('ro.pinned.latest')}
      </Button>
    </div>
  {/if}

  {#if !read}
    <div class="body">
      <div class="ro-empty">
        <div class="blink"><Icon name="credit-card" size={32} /></div>
        <div class="empty-title">{t('ro.waiting')}</div>
        <div class="empty-sub">{t('ro.waiting.desc')}</div>
      </div>
    </div>
  {:else if read.unknown}
    <div class="body">
      <div class="runner-row">
        <div class="runner-info">
          <div class="card-num mono" data-testid="card-number">{read.cardNumber}</div>
          <h2 class="runner-name warn"><Icon name="alert-triangle" size={24} /> {t('ro.unknownCard')}</h2>
          <div class="runner-meta">
            <span>{t('ro.card')} <b class="mono">{read.cardNumber}</b></span>
            <span>{t('ro.time')} <b class="mono">{read.readTime}</b></span>
          </div>
        </div>
        <div class="result-col">
          <Button size="lg" data-testid="walkup-cta" onclick={() => onWalkup?.(read.cardNumber)}>
            {t('ro.register')}
          </Button>
        </div>
      </div>
    </div>
  {:else}
    <div class="body">
      <div class="runner-row">
        <div class="runner-info">
          <div class="card-num mono" data-testid="card-number">{read.cardNumber}</div>
          <h2 class="runner-name" data-testid="runner-name">{read.name}</h2>
          <div class="runner-meta">
            <span>{t('ro.class')} <b>{read.cls}</b></span>
            {#if read.club}
              <span>{t('ro.club')} <b>{read.club}</b></span>
            {/if}
            <span>{t('ro.start')} <b class="mono">{read.startTime}</b></span>
            {#if read.cardType}
              <span data-testid="card-type">{t('ro.card')} <b class="mono">{read.cardType}</b></span>
            {/if}
          </div>
        </div>
        <div class="result-col">
          <div class="elapsed mono" data-testid="elapsed">{read.elapsed}</div>
          <div class="place">
            {#if read.untimed}
              <span data-testid="untimed">{t('ro.untimed')}</span> ·
            {/if}
            {#if read.place}
              {t('ro.place')} <b class="mono">{read.place}</b> ·
            {/if}
            <StatusPill status={read.status} />
          </div>
        </div>
      </div>

      {#if read.startWarning}
        <div class="start-warning mono" role="status" data-testid="start-warning">
          <Icon name="alert-triangle" size={16} /> {t(read.startWarning.key, { diff: read.startWarning.diff })}
        </div>
      {/if}

      {#if read.firstLast.length > 0}
        <div class="first-last"><FirstLastPunches lines={read.firstLast} /></div>
      {/if}

      {#if read.corrections.length > 0}
        <ul class="corrections" data-testid="corrections-line">
          {#each read.corrections as line, i (i)}
            <li><Icon name="edit" size={16} /> {t(line.key, line.vars)}</li>
          {/each}
        </ul>
      {/if}

      {#if read.missingStart && read.competitorId}
        <div class="missing-start" role="alert" data-testid="missing-start">
          <b><Icon name="alert-triangle" size={16} /> {t('ro.missingStart')}</b>
          {#if read.missingStartHint}
            <span class="mono" data-testid="missing-start-hint">
              {t('ro.missingStart.hint', read.missingStartHint)}
            </span>
          {/if}
          <input
            type="text"
            class="dnf-input mono start-input"
            placeholder="HH:MM:SS"
            aria-label={t('ro.missingStart.set')}
            aria-describedby="ro-start-hint"
            bind:value={startInput}
            data-testid="missing-start-input"
          />
          <small class="start-hint" id="ro-start-hint">{t('hint.clock')}</small>
          <Button
            size="sm"
            disabled={startInput.trim().length === 0}
            data-testid="missing-start-save"
            onclick={() => read.competitorId && onSetStartTime?.(read.competitorId, startInput)}
          >
            {t('ro.missingStart.set')}
          </Button>
        </div>
      {/if}

      <div class="punch-scroll" data-testid="punch-scroll">
        {@render controls?.()}
      </div>
    </div>
  {/if}

  <div class="foot">
    <Button
      data-testid="print-btn"
      disabled={printDisabled}
      disabledHint={printHint}
      onclick={() => onPrint?.()}
    >
      <Icon name="printer" size={20} /> {t('ro.print')}
    </Button>
    {#if read?.competitorId}
      <Button
        variant="ghost"
        data-testid="edit-competitor-btn"
        onclick={() => read?.competitorId && onEdit?.(read.competitorId)}
      >
        <Icon name="edit" size={20} /> {t('ro.edit')}
      </Button>
      <div class="dnf-wrap">
        <Button variant="ghost" data-testid="manual-dnf-btn" onclick={toggleDnf}>
          {isOverridden(read) && read.manual_status
            ? t('ro.undnf', { status: t(`status.${read.manual_status}`) })
            : t('ro.dnf')}
        </Button>
        {#if dnfOpen}
          <div class="dnf-pop" class:down={popDown} role="dialog" bind:this={popEl}>
            <div class="status-picker" role="radiogroup" aria-label={t('ro.dnf')}>
              {#each MANUAL_STATUSES as s (s)}
                <button
                  type="button"
                  class="status-chip"
                  class:active={pickedStatus === s}
                  data-testid={`status-pick-${s}`}
                  aria-checked={pickedStatus === s}
                  disabled={dnfBusy}
                  role="radio"
                  onclick={() => pickStatus(s)}
                >
                  {#if pickedStatus === s}<Icon name="check" size={16} />{/if}
                  {t(`status.${s}`)}
                </button>
              {/each}
            </div>
            <label class="dnf-label" for="dnf-reason">{t(`status.${pickedStatus}`)}</label>
            <input
              id="dnf-reason"
              type="text"
              class="dnf-input"
              data-testid="dnf-reason-input"
              disabled={dnfBusy}
              bind:value={dnfReason}
              maxlength="500"
            />
            {#if dnfError}
              <div class="dnf-error" role="alert">
                <Icon name="alert-triangle" size={16} />
                <span>{t('ro.status.failed')}</span>
                <span>{dnfError}</span>
              </div>
            {/if}
            <div class="dnf-actions">
              <Button
                variant="ghost"
                size="sm"
                data-testid="dnf-cancel"
                disabled={dnfBusy}
                onclick={cancelDnf}
              >
                {t('wiz.cancel')}
              </Button>
              <Button
                size="sm"
                data-testid="dnf-confirm"
                disabled={dnfReason.trim().length === 0 || dnfBusy}
                onclick={() => void confirmDnf()}
              >
                {t('ro.status.save')}
              </Button>
            </div>
          </div>
        {/if}
      </div>
    {/if}
    {#if read?.competitorId}
      <span class="autoprint-hint">
        <span class="kbd">P</span>
        <span class="faint">{t('ro.print.shortcut')}</span>
      </span>
    {/if}
    <div class="print-status" role="status">
      {#if printState.status === 'busy'}
        {t('ro.print.busy')}
      {:else if printState.status === 'ok'}
        <Icon name="check" size={16} /> {t('ro.print.ok')}
      {/if}
    </div>
    {#if printState.status === 'failed'}
      <div class="print-failed" role="alert" data-testid="print-failed">
        <Icon name="alert-triangle" size={16} />
        <span>{t('ro.print.failed')}</span>
        <Button variant="secondary" size="sm" onclick={() => onPrint?.()}>
          {t('common.retry')}
        </Button>
        <details>
          <summary>{t('ro.print.reason')}</summary>
          <span class="reason">{printState.error}</span>
        </details>
      </div>
    {/if}
  </div>
</section>

<style>
  .card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: visible;
  }
  .latest[data-flash]:not([data-flash='']) {
    animation: flashIn 1.6s ease-out;
  }
  @keyframes flashIn {
    0% {
      background: var(--bg-sunken);
      box-shadow: inset 3px 0 0 var(--fg);
    }
    100% {
      background: var(--bg-elev);
      box-shadow: inset 0 0 0 var(--fg);
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }
  .head h3 {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 600;
  }
  .meta {
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
  .actions {
    margin-left: auto;
  }
  .body {
    padding: 16px 18px;
    /* The punch area scrolls inside the card so the action bar (.foot)
       stays in view on long courses (ADR-0011 rule 4). 240px roughly = top bar
       + page padding + card header + action bar; if the action bar wraps
       the page may scroll a little. 120px floor for 200 % zoom. */
    max-height: max(120px, calc(100dvh - 240px));
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }
  /* Only the punches scroll, so number, name and status stay in view. It
     takes what the runner row leaves; below 120px (200 % zoom) the whole
     body scrolls instead. */
  .punch-scroll {
    flex: 1 1 auto;
    min-height: 120px;
    overflow-y: auto;
    /* scrollHeight is rounded; without this the last row can stay clipped
       by a fraction of a pixel when scrolled to the end. */
    padding-bottom: 2px;
  }
  .ro-empty {
    display: grid;
    place-items: center;
    text-align: center;
    height: 280px;
    color: var(--fg-faint);
  }
  .ro-empty .blink {
    width: 96px;
    height: 96px;
    border-radius: 50%;
    border: 2px dashed var(--border-strong);
    display: grid;
    place-items: center;
    margin: 0 auto 18px;
    color: var(--fg-faint);
  }
  .empty-title {
    font-size: 16px;
    color: var(--fg);
  }
  .empty-sub {
    font-size: var(--fs-label);
    margin-top: 4px;
  }
  .runner-row {
    display: flex;
    align-items: flex-start;
    gap: 18px;
    flex-wrap: wrap;
  }
  .runner-info {
    min-width: 0;
    flex: 1;
  }
  .card-num {
    font-family: var(--font-mono);
    font-size: 44px;
    font-weight: 500;
    letter-spacing: -0.02em;
    color: var(--fg);
    line-height: 1;
  }
  .runner-name {
    font-size: 26px;
    font-weight: 600;
    letter-spacing: -0.01em;
    margin: 0;
  }
  .runner-name.warn {
    color: var(--dnf);
  }
  .runner-meta {
    display: flex;
    gap: 18px;
    font-size: 14px;
    color: var(--fg-muted);
    margin-top: 4px;
    flex-wrap: wrap;
  }
  .runner-meta b {
    color: var(--fg);
    font-weight: 600;
  }
  .result-col {
    margin-left: auto;
    text-align: right;
  }
  .elapsed {
    font-size: 36px;
    font-weight: 500;
    letter-spacing: -0.02em;
    line-height: 1;
  }
  .place {
    font-size: var(--fs-label);
    color: var(--fg-muted);
    margin-top: 6px;
  }
  .foot {
    padding: 14px 18px;
    border-top: 1px solid var(--border);
    display: flex;
    gap: 12px;
    align-items: center;
    flex-wrap: wrap;
    position: relative;
  }
  .dnf-wrap {
    position: relative;
  }
  .dnf-pop {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    background: var(--bg-elev);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: 12px;
    display: grid;
    gap: 8px;
    min-width: 320px;
    z-index: 20;
  }
  .dnf-pop.down {
    bottom: auto;
    top: calc(100% + 8px);
  }
  .status-picker {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .status-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: var(--hit);
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--bg-elev);
    color: var(--fg);
    font-size: var(--fs-label);
    font-weight: 600;
    font-family: var(--font-ui);
    cursor: pointer;
  }
  .status-chip:hover {
    background: var(--bg-sunken);
  }
  /* A check and a 2 px ring, so the pick differs from hover in Sun mode
     too, where every border is black. */
  .status-chip.active {
    background: var(--bg-sunken);
    border-color: var(--fg);
    box-shadow: inset 0 0 0 1px var(--fg);
    color: var(--fg);
    font-weight: 600;
  }
  .dnf-label {
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
  .dnf-input {
    height: var(--hit);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: 0 10px;
    font-family: var(--font-ui);
  }
  .missing-start {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-top: 12px;
    padding: 10px 12px;
    border: 1px solid var(--dnf);
    border-radius: var(--radius);
    color: var(--dnf);
    font-size: 14px;
  }
  .start-warning {
    margin-top: 12px;
    padding: 8px 12px;
    border: 1px solid var(--mp);
    border-radius: var(--radius);
    color: var(--mp-fg);
    font-size: 14px;
    font-weight: 600;
  }
  .start-input {
    width: 9ch;
  }
  .start-hint {
    font-size: var(--fs-caption);
    color: var(--fg-muted);
  }
  .first-last {
    margin-top: 12px;
  }
  .corrections {
    margin: 12px 0 0;
    padding: 8px 12px;
    list-style: none;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-size: 14px;
  }
  .dnf-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    margin: 0;
    padding: 8px 12px;
    border: 1px solid var(--dnf);
    border-radius: var(--radius);
    background: var(--dnf-soft);
    color: var(--fg);
    font-size: var(--fs-label);
  }
  .pinned-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-sunken);
    font-size: var(--fs-label);
    font-weight: 600;
  }
  .print-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-label);
    color: var(--fg);
  }
  .print-failed {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 8px 12px;
    border: 1px solid var(--dnf);
    border-radius: var(--radius);
    background: var(--dnf-soft);
    font-size: var(--fs-label);
  }
  .print-failed summary {
    display: inline-flex;
    align-items: center;
    min-height: var(--hit);
    cursor: pointer;
  }
  .print-failed .reason {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  .dnf-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .autoprint-hint {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .kbd {
    font-family: var(--font-mono);
    font-size: var(--fs-label);
    padding: 2px 6px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-sunken);
    color: var(--fg-muted);
  }
  .faint {
    color: var(--fg-muted);
    font-size: var(--fs-label);
  }
  .mono {
    font-family: var(--font-mono);
    font-feature-settings:
      'tnum' 1,
      'zero' 1;
  }
</style>
