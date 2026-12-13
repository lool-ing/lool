<!--
  Authored for lool. Not ported from upstream.

  GuessSettingsPanel — "Gissa din tid" on Tävlingsinfo (ADR-0019).

   - Tävlingsform, Tema and the label for the largest deviation save on
     change (PATCH competition), each with its own Sparat note.
   - Prisutdelning: the results stay hidden from the public until an
     official reveals them here, after a confirm (ADR-0011), and they can
     be hidden again; a link opens the prize-giving presentation.
   - Regler: who organises next year, and whether the organiser and the
     winner are named per class or over the whole race. Open until the
     results are revealed.
   - With the form on: a row per class with "Gissar" and "Tävlar"
     (PATCH class); a class where nobody guesses is a fika class. The form and the class rules lock once the race has started.
   - Gemensam start: hh:mm(:ss) on the competition clock (date + fixed
     offset, ADR-0009), never the browser's zone. Says what it will do
     and what it did (ADR-0011 rule 1), with a countdown. A planned start
     that has passed without a race start says so and offers Starta.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import {
    ApiError,
    getCompetition,
    patchClass,
    patchCompetition,
    postCommonStart,
    startRace,
  } from '#lib/api/client.ts';
  import Button from '#lib/ui/Button.svelte';
  import SavedNote from '#lib/ui/SavedNote.svelte';
  import { createSaveState } from '#lib/ui/saveState.svelte.ts';
  import { createSaveQueue } from '#lib/ui/saveQueue.ts';
  import { movesStartQuestion } from '#lib/layout/movesStartQuestion.ts';
  import { activeCompetition } from '#lib/stores/activeCompetition.svelte.ts';
  import {
    clockToEpochMs,
    formatClockTime,
    formatGuess,
    parseTimeOfDay,
    GUESS_SCOPES,
    ORGANISER_RULES,
    type ClassDTO,
    type CompetitionDTO,
    type CompetitionTheme,
    type GuessScope,
    type OrganiserRule,
    type ResultForm,
  } from '@lool-ing/shared-types';

  interface Props {
    competitionId: string;
    competition: CompetitionDTO;
    classes: ClassDTO[];
    /** After the start moved or the race started: the info screen reads
     * its closing time and max-time lock again. */
    onChanged?: () => void;
  }
  let { competitionId, competition, classes, onChanged }: Props = $props();

  /** Where a club with a rule of its own can ask for it. */
  const CONTACT = 'jonas@lool.ing';

  const seed = untrack(() => competition);
  // This page's read is newer than the sidebar's cache: it wins (a reset
  // or start elsewhere), and the sidebar's later changes are followed.
  activeCompetition.update(seed);
  /** The clock the start was last converted with (ADR-0009). */
  let ownOffset = $state(seed.clock_offset_min);
  let form: ResultForm = $state(seed.result_form ?? 'standard');
  let theme: CompetitionTheme = $state(seed.theme ?? 'none');
  let label = $state(seed.worst_label ?? '');
  let revealed = $state(seed.results_revealed ?? false);
  let confirmingReveal = $state(false);
  type PrizeRules = {
    organiser_rule: OrganiserRule;
    organiser_scope: GuessScope;
    winner_scope: GuessScope;
  };
  const seedRules: PrizeRules = {
    organiser_rule: seed.organiser_rule ?? 'furthest',
    organiser_scope: seed.organiser_scope ?? 'class',
    winner_scope: seed.winner_scope ?? 'class',
  };
  let prizeRules: PrizeRules = $state({ ...seedRules });
  let ownPlanned: number | null = $state(seed.planned_start_ms ?? null);
  let ownStarted: number | null = $state(seed.race_started_at_ms);
  let rules = $state(
    untrack(() =>
      classes.map((c) => ({
        id: c.id,
        name: c.name,
        guesses: c.guesses ?? true,
        counts_worst: c.counts_worst ?? true,
      }))
    )
  );
  const notes = {
    form: createSaveState(),
    theme: createSaveState(),
    label: createSaveState(),
    reveal: createSaveState(),
    organiser_rule: createSaveState(),
    organiser_scope: createSaveState(),
    winner_scope: createSaveState(),
  };
  /** One save at a time for the competition's fields and for each class
   * row (ADR-0011 rule 3); a failure rolls back to what was saved. */
  type Fields = PrizeRules & {
    result_form: ResultForm;
    theme: CompetitionTheme;
    worst_label: string | null;
    results_revealed: boolean;
  };
  const fields = createSaveQueue<Fields>(
    {
      result_form: seed.result_form ?? 'standard',
      theme: seed.theme ?? 'none',
      worst_label: seed.worst_label ?? null,
      results_revealed: seed.results_revealed ?? false,
      ...seedRules,
    },
    (change) => patchCompetition(competitionId, change)
  );
  const fieldGen: Record<keyof Fields, number> = {
    result_form: 0,
    theme: 0,
    worst_label: 0,
    results_revealed: 0,
    organiser_rule: 0,
    organiser_scope: 0,
    winner_scope: 0,
  };
  const rows = Object.fromEntries(
    untrack(() => rules).map((r) => [
      r.id,
      {
        queue: createSaveQueue(
          { guesses: r.guesses, counts_worst: r.counts_worst },
          (change) => patchClass(competitionId, r.id, change)
        ),
        note: { guesses: createSaveState(), counts_worst: createSaveState() },
        gen: { guesses: 0, counts_worst: 0 },
      },
    ])
  );

  let startText = $state('');
  let startError: string | null = $state(null);
  let startBusy = $state(false);
  let startDone: { ms: number; changed: number } | null = $state(null);
  let raceError: string | null = $state(null);
  let now = $state(Date.now());
  const timer = setInterval(() => (now = Date.now()), 1000);
  onDestroy(() => clearInterval(timer));

  /** The sidebar's copy of this competition, which it keeps reading again,
   * else ours. */
  const row = $derived(activeCompetition.list.find((c) => c.id === competitionId));
  const startedMs = $derived(row ? row.race_started_at_ms : ownStarted);
  const plannedMs = $derived(row ? (row.planned_start_ms ?? null) : ownPlanned);
  const offsetMin = $derived(row ? row.clock_offset_min : ownOffset);
  const locked = $derived(startedMs !== null);
  // A start set or made here or elsewhere: the info screen reads again.
  const startKey = () => `${plannedMs}/${startedMs}`;
  let seen = untrack(startKey);
  function changed(): void {
    seen = untrack(startKey);
    onChanged?.();
  }
  $effect(() => {
    if (startKey() !== seen) untrack(changed);
  });
  const clock = (ms: number) => formatClockTime(ms, offsetMin);
  const passedNotStarted = $derived(plannedMs !== null && startedMs === null && now >= plannedMs);

  const errorCode = (e: unknown) =>
    e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;

  /** Only a field's newest edit may put its saved value back. */
  function saveField<K extends keyof Fields>(
    key: K,
    value: Fields[K],
    note: ReturnType<typeof createSaveState>,
    rollback: (saved: Fields[K]) => void
  ): void {
    const mine = ++fieldGen[key];
    void note.run(
      fields.save({ [key]: value } as Partial<Fields>).catch((e: unknown) => {
        if (mine === fieldGen[key]) rollback(fields.saved[key]);
        throw e;
      }),
      { error: t('guessSettings.saveFailed') }
    );
  }

  function saveForm(next: ResultForm): void {
    form = next;
    saveField('result_form', next, notes.form, (v) => (form = v));
  }

  function saveTheme(next: CompetitionTheme): void {
    theme = next;
    saveField('theme', next, notes.theme, (v) => (theme = v));
  }

  function saveLabel(value: string): void {
    label = value.trim();
    saveField('worst_label', label === '' ? null : label, notes.label, (v) => (label = v ?? ''));
  }

  function saveRuleOf<K extends keyof PrizeRules>(key: K, value: PrizeRules[K]): void {
    prizeRules[key] = value;
    saveField<K>(key, value as Fields[K], notes[key], (v) => {
      prizeRules[key] = v as PrizeRules[K];
    });
  }

  function toggleReveal(): void {
    confirmingReveal = false;
    revealed = !revealed;
    saveField('results_revealed', revealed, notes.reveal, (v) => (revealed = v));
  }

  function saveRule(i: number, key: 'guesses' | 'counts_worst', value: boolean): void {
    const row = rules[i]!;
    const r = rows[row.id]!;
    row[key] = value;
    const mine = ++r.gen[key];
    void r.note[key].run(
      r.queue.save({ [key]: value }).catch((e: unknown) => {
        if (mine === r.gen[key]) row[key] = r.queue.saved[key];
        throw e;
      }),
      { error: t('guessSettings.saveFailed') }
    );
  }

  /** Moving a started race is asked first: results are counted again. */
  let askMove: { secs: number; from: number; question: string } | null = $state(null);

  async function setStart(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (startBusy) return;
    const secs = parseTimeOfDay(startText);
    if (secs === null) {
      startError = t('guessSettings.start.invalid');
      return;
    }
    startError = null;
    if (startedMs !== null) {
      const short = (s: string) => s.replace(/:00$/, '');
      askMove = {
        secs,
        from: startedMs,
        question: t('guessSettings.start.move', {
          from: short(clock(startedMs)),
          to: short(startText.trim()),
        }),
      };
      return;
    }
    await postStart(secs);
  }

  async function postStart(secs: number, replacesMs?: number): Promise<void> {
    askMove = null;
    startBusy = true;
    try {
      // The clock as the edge has it now: a date or offset changed since
      // this page loaded moves every runner's start (ADR-0009).
      const { competition: c } = await getCompetition(competitionId);
      const ms = clockToEpochMs(c.date, secs, c.clock_offset_min);
      const r = await postCommonStart(competitionId, ms, replacesMs);
      ownOffset = c.clock_offset_min;
      ownPlanned = r.planned_start_ms;
      startDone = { ms: r.planned_start_ms, changed: r.changed };
      startText = '';
      // The sidebar says when the race starts by itself.
      if (replacesMs !== undefined) ownStarted = r.planned_start_ms;
      activeCompetition.update({
        ...c,
        planned_start_ms: r.planned_start_ms,
        ...(replacesMs === undefined ? {} : { race_started_at_ms: r.planned_start_ms }),
      });
      changed();
    } catch (err) {
      const code = errorCode(err);
      if (code === 'race_started') await activeCompetition.refreshList();
      startError =
        code === 'not_guess_time'
          ? t('guessSettings.start.notForm')
          : code === 'race_started'
            ? t('guessSettings.start.changed')
            : code === 'start_in_future'
              ? t('guessSettings.start.inFuture')
              : code === 'start_after_finish'
                ? t('guessSettings.start.afterFinish')
                : userMessage(err);
    } finally {
      startBusy = false;
    }
  }

  /** Starting moves every runner's start: asked first, as in the sidebar. */
  let asking: { ms: number; question: string } | null = $state(null);

  async function start(replacesMs: number): Promise<void> {
    raceError = null;
    try {
      const c = await startRace(competitionId, replacesMs);
      asking = null;
      ownStarted = c.race_started_at_ms;
      activeCompetition.update(c);
      changed();
    } catch (err) {
      asking = null;
      if (errorCode(err) === 'start_planned') {
        await activeCompetition.refreshList();
        raceError = t('race.confirm.plannedChanged');
      } else raceError = userMessage(err);
    }
  }
</script>

{#snippet rule(key: keyof PrizeRules, names: string, values: readonly PrizeRules[keyof PrizeRules][])}
  <fieldset class="choice" aria-describedby="guess-rules-hint">
    <legend>{t(`guessSettings.rules.${names === 'organiser' ? names : key}`)}</legend>
    {#each values as v (v)}
      <label class="radio">
        <input
          type="radio"
          name="guess-{key}"
          value={v}
          checked={prizeRules[key] === v}
          disabled={revealed}
          onchange={() => saveRuleOf(key, v)}
          data-testid="guess-{key}-{v}"
        />
        <span>{t(`guessSettings.rules.${names}.${v}`)}</span>
      </label>
    {/each}
    <SavedNote state={notes[key].state} error={notes[key].error} />
  </fieldset>
{/snippet}

<div class="guess-settings" data-testid="guess-settings">
  <fieldset class="choice">
    <legend>{t('guessSettings.form')}</legend>
    {#each ['standard', 'guess_time'] as const as f (f)}
      <label class="radio">
        <input
          type="radio"
          name="guess-form"
          value={f}
          checked={form === f}
          disabled={locked}
          onchange={() => saveForm(f)}
          data-testid="guess-form-{f}"
        />
        <span>{t(`guessSettings.form.${f}`)}</span>
      </label>
    {/each}
    <SavedNote state={notes.form.state} error={notes.form.error} />
  </fieldset>
  {#if locked}
    <p class="hint" data-testid="guess-locked">{t('guessSettings.locked')}</p>
  {/if}

  <fieldset class="choice">
    <legend>{t('guessSettings.theme')}</legend>
    {#each ['none', 'jul'] as const as th (th)}
      <label class="radio">
        <input
          type="radio"
          name="guess-theme"
          value={th}
          checked={theme === th}
          onchange={() => saveTheme(th)}
          data-testid="guess-theme-{th}"
        />
        <span>{t(`guessSettings.theme.${th}`)}</span>
      </label>
    {/each}
    <SavedNote state={notes.theme.state} error={notes.theme.error} />
  </fieldset>

  <div class="field">
    <label for="guess-worst-label">{t('guessSettings.label')}</label>
    <input
      id="guess-worst-label"
      type="text"
      maxlength="60"
      placeholder={t(
        prizeRules.organiser_rule === 'closest'
          ? 'guessSettings.labelClosest'
          : 'guessSettings.labelDefault'
      )}
      value={label}
      onchange={(e) => saveLabel(e.currentTarget.value)}
      onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      data-testid="guess-worst-label"
    />
    <SavedNote state={notes.label.state} error={notes.label.error} />
  </div>

  {#if form === 'guess_time'}
    <section
      class="block reveal"
      class:on={revealed}
      aria-labelledby="guess-reveal-head"
      data-testid="guess-reveal"
    >
      <h3 id="guess-reveal-head">{t('guessSettings.reveal')}</h3>
      <p class="planned" data-testid="guess-reveal-state">
        {revealed ? t('guessSettings.reveal.on') : t('guessSettings.reveal.off')}
      </p>
      {#if confirmingReveal}
        <div class="warn" role="dialog" aria-labelledby="guess-reveal-ask">
          <p id="guess-reveal-ask">
            {revealed ? t('guessSettings.reveal.askHide') : t('guessSettings.reveal.askShow')}
          </p>
          <Button
            variant="secondary"
            onclick={() => (confirmingReveal = false)}
            data-testid="guess-reveal-cancel"
          >
            {t('guessSettings.reveal.cancel')}
          </Button>
          <Button onclick={toggleReveal} data-testid="guess-reveal-confirm">
            {revealed ? t('guessSettings.reveal.hide') : t('guessSettings.reveal.show')}
          </Button>
        </div>
      {:else}
        <div class="row">
          <Button
            variant={revealed ? 'secondary' : 'primary'}
            onclick={() => (confirmingReveal = true)}
            data-testid="guess-reveal-toggle"
          >
            {revealed ? t('guessSettings.reveal.hide') : t('guessSettings.reveal.show')}
          </Button>
        </div>
      {/if}
      <SavedNote state={notes.reveal.state} error={notes.reveal.error} />
    </section>

    <section class="block" data-testid="guess-rules" aria-labelledby="guess-rules-head">
      <h3 id="guess-rules-head">{t('guessSettings.rules')}</h3>
      {@render rule('organiser_rule', 'organiser', ORGANISER_RULES)}
      {#if prizeRules.organiser_rule !== 'none'}
        {@render rule('organiser_scope', 'scope', GUESS_SCOPES)}
      {/if}
      {@render rule('winner_scope', 'scope', GUESS_SCOPES)}
      <p class="hint" id="guess-rules-hint" data-testid="guess-rules-hint">
        {revealed ? t('guessSettings.rules.locked') : t('guessSettings.rules.hint')}
      </p>
      <p class="hint" data-testid="guess-rules-custom">
        {t('guessSettings.rules.custom')} <a href="mailto:{CONTACT}">{CONTACT}</a>
      </p>
    </section>

    <section class="block" data-testid="guess-classes" aria-labelledby="guess-classes-head">
      <h3 id="guess-classes-head">{t('guessSettings.classes')}</h3>
      <ul class="rules">
        {#each rules as row, i (row.id)}
          <li data-testid="guess-class-{row.id}">
            <span class="cls">{row.name}</span>
            <label class="check">
              <input
                type="checkbox"
                checked={row.guesses}
                disabled={locked}
                onchange={(e) => saveRule(i, 'guesses', e.currentTarget.checked)}
                data-testid="guess-guesses-{row.id}"
              />
              <span>{t('guessSettings.guesses')}</span>
            </label>
            <label class="check">
              <input
                type="checkbox"
                checked={row.guesses && row.counts_worst}
                disabled={locked || !row.guesses}
                onchange={(e) => saveRule(i, 'counts_worst', e.currentTarget.checked)}
                data-testid="guess-counts-{row.id}"
              />
              <span>{t('guessSettings.countsWorst')}</span>
            </label>
            <span class="fika">
              {#if !row.guesses}{t('guessSettings.fikaClass')}{/if}
              {#each ['guesses', 'counts_worst'] as const as k (k)}
                <SavedNote state={rows[row.id]!.note[k].state} error={rows[row.id]!.note[k].error} />
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    </section>

    <section class="block" aria-labelledby="guess-start-head">
      <h3 id="guess-start-head">{t('guessSettings.start')}</h3>
      {#if plannedMs !== null}
        <p class="planned" data-testid="guess-start-planned">
          {#if startedMs !== null}
            {t('guessSettings.start.started', { time: clock(startedMs) })}
          {:else if now < plannedMs}
            {t('guessSettings.start.countdown', {
              time: clock(plannedMs),
              left: formatGuess(Math.ceil((plannedMs - now) / 1000) * 1000),
            })}
          {:else}
            {t('guessSettings.start.planned', { time: clock(plannedMs) })}
          {/if}
        </p>
      {/if}
      {#if passedNotStarted}
        <div class="warn" role="alert" data-testid="guess-not-started">
          <p>{t('guessSettings.start.notStarted')}</p>
          {#if asking === null}
            <Button
              onclick={() => {
                if (plannedMs !== null)
                  asking = { ms: plannedMs, question: movesStartQuestion(plannedMs, offsetMin) };
              }}
              data-testid="guess-start-race"
            >
              {t('guessSettings.start.startNow')}
            </Button>
          {:else}
            <p data-testid="guess-start-question">{asking.question}</p>
            <Button onclick={() => (asking = null)} data-testid="guess-start-cancel">
              {t('race.confirm.cancel')}
            </Button>
            <Button onclick={() => void start(asking!.ms)} data-testid="guess-start-confirm">
              {t('race.confirm.go')}
            </Button>
          {/if}
          {#if raceError}<p class="err">{raceError}</p>{/if}
        </div>
      {/if}
      <form class="start" onsubmit={setStart} novalidate data-testid="guess-start-form">
        <label for="guess-start-input">{t('guessSettings.start.label')}</label>
        <div class="row">
          <input
            id="guess-start-input"
            class="mono"
            type="text"
            autocomplete="off"
            placeholder="10:15:00"
            bind:value={startText}
            oninput={() => {
              startError = null;
              askMove = null;
            }}
            aria-invalid={startError !== null ? 'true' : undefined}
            aria-describedby={startError !== null
              ? 'guess-start-hint guess-start-error'
              : 'guess-start-hint'}
            data-testid="guess-start-input"
          />
          <Button type="submit" disabled={startBusy} data-testid="guess-start-set">
            {t('guessSettings.start.set')}
          </Button>
        </div>
        <p class="hint" id="guess-start-hint" data-testid="guess-start-hint">
          {t('guessSettings.start.hint')}
        </p>
        {#if askMove !== null}
          <div class="warn" role="alert" data-testid="guess-move-question">
            <p>{askMove.question}</p>
            <Button onclick={() => (askMove = null)} data-testid="guess-move-cancel">
              {t('race.confirm.cancel')}
            </Button>
            <Button
              onclick={() => void postStart(askMove!.secs, askMove!.from)}
              data-testid="guess-move-confirm"
            >
              {t('guessSettings.start.moveGo')}
            </Button>
          </div>
        {/if}
        {#if startError !== null}
          <p class="err" role="alert" id="guess-start-error" data-testid="guess-start-error">
            {startError}
          </p>
        {/if}
        {#if startDone !== null}
          <p class="done" role="status" data-testid="guess-start-done">
            {t('guessSettings.start.done', {
              time: clock(startDone.ms),
              count: startDone.changed,
            })}
          </p>
        {/if}
      </form>
    </section>

    <p class="links">
      <a href="/competition/{competitionId}/gissa" data-testid="guess-desk-link">
        {t('guessSettings.openDesk')}
      </a>
      <a href="/competition/{competitionId}/storskarm">{t('guessSettings.openBigScreen')}</a>
      <a href="/competition/{competitionId}/storskarm/oversikt">
        {t('guessSettings.openOverview')}
      </a>
      <a href="/competition/{competitionId}/fika">{t('guessSettings.openFika')}</a>
      <a href="/competition/{competitionId}/prisutdelning" data-testid="guess-prize-link">
        {t('guessSettings.reveal.presentation')}
      </a>
      <a href="/competition/{competitionId}/prognos">{t('guessSettings.openPrognos')}</a>
    </p>
  {/if}
</div>

<style>
  .guess-settings {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .choice {
    border: 0;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-md);
  }
  .choice legend,
  .field label,
  .start label {
    font-weight: 600;
    font-size: var(--fs-body);
    margin-bottom: var(--space-2xs);
  }
  .choice legend {
    float: left;
    min-width: 14ch;
  }
  .radio,
  .check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: var(--hit);
    font-size: var(--fs-body);
    cursor: pointer;
  }
  .radio input,
  .check input {
    width: 20px;
    height: 20px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    max-width: 32rem;
  }
  .field input,
  .start input {
    min-height: var(--hit);
    padding: 0 var(--space-sm);
    background: var(--bg);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    font-size: var(--fs-body);
    color: var(--fg);
  }
  .start input {
    width: 13ch;
  }
  .block {
    border-top: 1px solid var(--border);
    padding-top: var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .block h3 {
    margin: 0;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .rules {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--space-2xs);
  }
  .rules li {
    display: grid;
    grid-template-columns: minmax(10rem, 16rem) auto auto 1fr;
    align-items: center;
    gap: var(--space-md);
  }
  /* A phone: the rules wrap under the class name. */
  @media (max-width: 640px) {
    .rules li {
      display: flex;
      flex-wrap: wrap;
      gap: 0 var(--space-md);
    }
    .cls {
      flex-basis: 100%;
    }
  }
  .cls {
    font-weight: 600;
    font-size: var(--fs-body);
  }
  .fika {
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .start {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
  }
  .row {
    display: flex;
    gap: var(--space-sm);
    align-items: stretch;
  }
  /* Public results are loud, so a rehearsal is not left on by mistake. */
  .reveal.on .planned {
    color: var(--dnf);
  }
  .planned {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }
  .warn {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-strong);
    border-left: 4px solid var(--dnf);
    border-radius: var(--radius);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-md);
  }
  .warn p {
    margin: 0;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .hint,
  .done {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--fg-muted);
  }
  .done {
    color: var(--fg);
  }
  .err {
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-body);
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-lg);
  }
  .links a {
    display: inline-flex;
    align-items: center;
    min-height: var(--hit);
    font-size: var(--fs-body);
    font-weight: 600;
    color: var(--fg);
  }
  .mono {
    font-family: var(--font-mono);
  }
</style>
