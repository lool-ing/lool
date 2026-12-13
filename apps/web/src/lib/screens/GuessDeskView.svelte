<!--
  Authored for lool. Not ported from upstream.

  GuessDeskView — the "Gissa tid" desk of the guess-your-time form
  (ADR-0019), /competition/:id/gissa. The runner inserts their card and
  types the time they guess; the screen goes back to "Sätt i pinnen" for
  the next one.

   - Live card reads only: replayed reads (the server's hello) are old
     news (ignoreReplayCardReads). The screen claims the competition so
     the reader's reads come here.
   - GET guess-desk per card. No runner: entry on the day and card
     binding (WalkupModal, as on /registration), then the card again.
   - A pre-guess from outside is only a suggestion: nothing is saved until
     the cardholder confirms it or types another time.
   - Saved shows "Sparat" with Ångra (the latest guess, ADR-0011 rule 2).
     A guess typed for one runner and replaced by the next card is named,
     never dropped silently (rule 3).
   - Beside it: who in a guessing class has not guessed yet, and whose
     web guess waits for the desk. A row opens the runner without a card;
     the official vouches for who stands there, so the web guess is
     offered as from a card.
   - A fika guest guesses a number of portions instead of a time; on this
     screen guess_ms and draft_ms then hold that count (`asDesk`).
   - With printing on (auto_print), before the start, a card read with a
     guess or a web guess prints a slip with the guess alone, so it need
     not be said aloud; the edge skips the same guess within a minute. A
     printer error is a line on the panel, never a stop.
-->
<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import { createCardSubscription } from '#lib/services/cardSubscription.ts';
  import {
    ApiError,
    getActiveCompetition,
    getCompetition,
    getGuessDesk,
    getGuessEntrants,
    getGuesses,
    lookupEventorBySiCard,
    postGuess,
    printGuessSlip,
    setActiveCompetition,
    undoGuess,
    type CardRebind,
    type GuessDesk,
    type GuessRef,
    type GuessRunner,
  } from '#lib/api/client.ts';
  import WalkupModal from '#lib/screens/WalkupModal.svelte';
  import CardRebindNotices from '#lib/components/CardRebindNotices.svelte';
  import Button from '#lib/ui/Button.svelte';
  import {
    formatClockTime,
    formatGuess,
    parseFikaCount,
    parseGuess,
    type ClassDTO,
    type EventorLookupHit,
    type EventorLookupMany,
  } from '@lool-ing/shared-types';

  interface Props {
    competitionId: string;
    /** Open this runner once the list is in (the link from Anmälda). */
    runnerId?: string | null;
  }
  let { competitionId, runnerId = null }: Props = $props();

  /** The card at the desk and what the edge said about it. */
  /** `byHand`: typed, not read; a typed number is no proof of the
   * cardholder, so the pre-guess stays hidden (ADR-0019). */
  /** `card` is null for a runner opened from the list. */
  let current = $state<{ card: number | null; desk: GuessDesk; byHand: boolean } | null>(null);
  let text = $state('');
  let error: string | null = $state(null);
  let lookupError: string | null = $state(null);
  let busy = $state(false);
  type Saved = {
    id: string;
    name: string;
    fika: boolean;
    /** A time in ms, or a fika guest's count. */
    guessMs: number | null;
    /** Set until undone. */
    ref: GuessRef | null;
    error: string | null;
  };
  /** The latest saves, newest first, each with undo (ADR-0011 rule 2). */
  let saves: Saved[] = $state([]);
  /** A runner whose typed guess was not saved: a new card replaced it, or
   * the save failed after the next card came. */
  let dropped: { id: string; name: string } | null = $state(null);
  /** Public names (ADR-0006) for what stays on screen after a runner's turn. */
  /** Name and club as the public sees them (ADR-0006): runners at the
   * desk see the list and the panel. */
  let publicNames = $state(new Map<string, { name: string; club: string | null }>());
  const nameOf = (id: string, name: string) => publicNames.get(id)?.name ?? name;
  /** Public names (ADR-0006): runners at the desk see this list. */
  /** Everyone who may guess, with the guess in force. */
  let list: GuessRunner[] | null = $state(null);
  let search = $state('');
  let onlyMissing = $state(false);
  const shown = $derived.by(() => {
    const words = search.toLocaleLowerCase('sv').split(/[\s,]+/).filter(Boolean);
    return (list ?? []).filter((r) => {
      if (onlyMissing && guessOf(r) !== null) return false;
      if (!publicNames.has(r.competitor_id)) return false;
      const hay = [nameOf(r.competitor_id, r.name), r.class_name, publicNames.get(r.competitor_id)?.club, r.card_number]
        .join(' ')
        .toLocaleLowerCase('sv');
      return words.every((w) => hay.includes(w));
    });
  });
  let listError = $state(false);
  let claimError = $state(false);
  let resultForm: string | null = $state(null);
  let autoPrint = $state(false);
  let raceStarted = $state(false);
  /** The slip of the runner on the panel could not be printed. */
  let slipFailed = $state(false);
  /** A slip is due for what the panel shows: a guess, or a web guess. */
  const slipDue = (d: GuessDesk) =>
    autoPrint && !raceStarted && (d.guess_ms ?? d.draft_ms) !== null;
  let offsetMin: number | null = $state(null);
  /** Web guesses not yet confirmed at the desk. */
  const waiting = $derived.by(
    () => (list ?? []).filter((r) => r.draft !== null && publicNames.has(r.competitor_id)).length
  );
  /** A guess as shown: a time, or a fika guest's count. */
  const show = (v: number, fika: boolean | undefined) =>
    fika ? t('gissa.fikaValue', { count: v }) : formatGuess(v);
  const guessOf = (r: GuessRunner) => (r.fika ? (r.fika_count ?? null) : r.guess_ms);
  const draftOf = (r: GuessRunner) => (r.fika ? r.draft?.fika_count : r.draft?.guess_ms) ?? null;
  const asDesk = (d: GuessDesk): GuessDesk =>
    d.competitor?.fika
      ? { ...d, guess_ms: d.fika_count ?? null, draft_ms: d.draft_count ?? null }
      : d;
  const draftNote = (r: GuessRunner) => {
    const time = show(draftOf(r)!, r.fika);
    const at = r.draft!.at_ms;
    return at === null || offsetMin === null
      ? t('gissa.rowDraft', { time })
      : t('gissa.rowDraftAt', { time, at: formatClockTime(at, offsetMin).slice(0, 5) });
  };
  let classes: ClassDTO[] = $state([]);
  let walkupCard: number | null = $state(null);
  let walkupByHand = false;
  let eventorHint: EventorLookupHit | EventorLookupMany | null = $state(null);
  let rebinds: CardRebind[] = $state([]);
  let manualCard = $state('');
  let manualError = $state(false);
  let input: HTMLInputElement | null = $state(null);
  let lookupGen = 0;
  let listGen = 0;
  let pendingRunner = untrack(() => runnerId);
  let subscription: ReturnType<typeof createCardSubscription> | null = null;
  let listPoll: ReturnType<typeof setInterval> | null = null;

  const runner = $derived(current?.desk.competitor ?? null);
  /** Only a runner's latest save can be undone: an older one waits until
   * the newer is undone. */
  const undoable = (i: number) =>
    saves[i]!.ref !== null && !saves.slice(0, i).some((x) => x.id === saves[i]!.id && x.ref !== null);

  onMount(() => {
    // Without the claim the reader's reads go to another competition.
    void setActiveCompetition(competitionId).catch(async (e: unknown) => {
      console.error('claim failed:', e);
      // A LAN desk may not claim (ADR-0007): only a reader sending
      // elsewhere is worth a warning.
      const active = await getActiveCompetition().catch(() => null);
      claimError = active?.competition_id !== competitionId;
    });
    void getCompetition(competitionId)
      .then((r) => {
        classes = r.classes;
        resultForm = r.competition.result_form ?? 'standard';
        autoPrint = r.competition.auto_print === true;
        raceStarted = r.competition.race_started_at_ms != null;
        offsetMin = r.competition.clock_offset_min;
      })
      .catch((e: unknown) => console.error('competition load failed:', e));
    void loadList();
    // Other desks and entry on the day change it too.
    listPoll = setInterval(() => void loadList(), 15_000);
    subscription = createCardSubscription({
      competitionId,
      ignoreReplayCardReads: true,
      onCardRead: (card, _hint, _class, replay) => {
        if (!replay) onCard(card);
      },
    });
    subscription.connect();
  });

  onDestroy(() => {
    subscription?.disconnect();
    if (listPoll) clearInterval(listPoll);
  });

  // The runner types straight away: the guess field takes focus.
  $effect(() => {
    if (runner?.guesses) input?.focus();
  });

  function onCard(card: number): void {
    // An open entry form is the operator's work in progress: it stays.
    if (walkupCard !== null) {
      lookupError = t('gissa.walkupOpen', { card });
      return;
    }
    void showCard(card, true);
  }

  async function showCard(card: number, openWalkup: boolean, byHand = false): Promise<void> {
    const mine = ++lookupGen;
    // A card in hand wins over the runner a link named.
    pendingRunner = null;
    lookupError = null;
    // Another card: the previous runner leaves the screen at once, so
    // nothing is saved for them while this one is looked up.
    if (current !== null && current.card !== card) {
      if (current.desk.competitor !== null && text.trim() !== '')
        dropped = { id: current.desk.competitor.id, name: current.desk.competitor.name };
      current = null;
      text = '';
      error = null;
      slipFailed = false;
    }
    try {
      const desk = asDesk(await getGuessDesk(competitionId, card));
      if (mine !== lookupGen) return;
      if (desk.competitor === null) {
        current = null;
        if (openWalkup) openEntry(card, byHand);
        return;
      }
      if (current?.desk.competitor?.id !== desk.competitor.id) {
        text = '';
        error = null;
      }
      current = { card, desk: byHand ? { ...desk, draft_ms: null } : desk, byHand };
      // A card in the reader: the slip prints by itself.
      if (openWalkup && !byHand && slipDue(current.desk)) void printSlip(desk.competitor.id);
    } catch (e) {
      if (mine === lookupGen) lookupError = userMessage(e);
    }
  }

  /** A runner from the list, no card in: the official vouches for who
   * stands at the desk, so the web guess is offered (ADR-0019). */
  function openRunner(r: GuessRunner): void {
    const shownAs = publicNames.get(r.competitor_id);
    if (!shownAs) return;
    lookupGen++;
    pendingRunner = null;
    lookupError = null;
    if (current?.desk.competitor && current.desk.competitor.id !== r.competitor_id) {
      if (text.trim() !== '')
        dropped = { id: current.desk.competitor.id, name: current.desk.competitor.name };
    }
    if (current?.desk.competitor?.id !== r.competitor_id) {
      text = '';
      error = null;
      slipFailed = false;
    }
    current = {
      card: r.card_number,
      desk: {
        competitor: {
          id: r.competitor_id,
          name: shownAs.name,
          club: shownAs.club,
          class_name: r.class_name,
          guesses: true,
          ...(r.fika ? { fika: true as const } : {}),
        },
        guess_ms: guessOf(r),
        draft_ms: guessOf(r) === null ? draftOf(r) : null,
      },
      byHand: true,
    };
  }

  async function printSlip(id: string, again = false): Promise<void> {
    slipFailed = false;
    try {
      await printGuessSlip(competitionId, id, again);
    } catch (e) {
      console.error('guess slip:', e);
      if (current?.desk.competitor?.id === id) slipFailed = true;
    }
  }

  function openEntry(card: number, byHand: boolean): void {
    walkupCard = card;
    walkupByHand = byHand;
    eventorHint = null;
    void lookupEventorBySiCard(card, competitionId)
      .then((r) => {
        if (walkupCard === card && r.hit !== false) eventorHint = r;
      })
      .catch(() => {
        /* no Eventor prefill */
      });
  }

  /** Entered or bound: the same card again, now with a runner. */
  function onEntryClose(didSave: boolean): void {
    const card = walkupCard;
    walkupCard = null;
    eventorHint = null;
    if (didSave && card !== null) void showCard(card, false, walkupByHand);
    void loadList();
  }

  async function loadList(): Promise<void> {
    const mine = ++listGen;
    try {
      const [r, entrants] = await Promise.all([
        getGuesses(competitionId),
        getGuessEntrants(competitionId),
      ]);
      if (mine !== listGen) return;
      list = r.runners;
      publicNames = new Map(entrants.map((x) => [x.competitor_id, { name: x.name, club: x.club }]));
      // Sorted by the public name, as the list shows it.
      list.sort(
        (a, b) =>
          a.class_name.localeCompare(b.class_name, 'sv') ||
          nameOf(a.competitor_id, a.name).localeCompare(nameOf(b.competitor_id, b.name), 'sv')
      );
      // Another desk may have saved for the runner on screen.
      const open = current?.desk.competitor;
      const fresh = open ? list.find((x) => x.competitor_id === open.id) : undefined;
      if (current !== null && fresh && guessOf(fresh) !== current.desk.guess_ms)
        current = { ...current, desk: { ...current.desk, guess_ms: guessOf(fresh) } };
      // A web guess on screen follows a change; a typed card never shows one.
      const draftMs = fresh ? draftOf(fresh) : null;
      if (current !== null && fresh && current.desk.draft_ms !== null && draftMs !== current.desk.draft_ms)
        current = { ...current, desk: { ...current.desk, draft_ms: draftMs } };
      listError = false;
      const wanted = pendingRunner === null ? undefined : list.find((x) => x.competitor_id === pendingRunner);
      pendingRunner = null;
      if (wanted) openRunner(wanted);
    } catch (e) {
      console.error('guess list failed:', e);
      if (mine === listGen) listError = true;
    }
  }

  function guessError(e: unknown): string {
    const code = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
    if (code === 'guess_locked') return t('gissa.locked');
    if (code === 'not_guessing') return t('gissa.notGuessing');
    if (code === 'stale_undo') return t('gissa.staleUndo');
    return userMessage(e);
  }

  /** `ms` is a fika guest's count. */
  async function save(ms: number): Promise<void> {
    const at = current;
    const who = at?.desk.competitor;
    if (!who || busy) return;
    busy = true;
    error = null;
    try {
      const fika = who.fika === true;
      const ref = await postGuess(competitionId, {
        competitor_id: who.id,
        ...(fika ? { fika_count: ms } : { guess_ms: ms }),
      });
      const saved = { id: who.id, name: who.name, fika, guessMs: ms, ref, error: null };
      saves = [saved, ...saves].slice(0, 5);
      dropped = null;
      // Back to "Sätt i pinnen", unless the next card came meanwhile.
      if (current === at) {
        current = null;
        text = '';
      }
      void loadList();
    } catch (e) {
      // Said where it belongs: under this runner, or named if the next
      // card has come.
      if (current === at) error = guessError(e);
      else dropped = { id: who.id, name: who.name };
    } finally {
      busy = false;
    }
  }

  function onSubmit(e: SubmitEvent): void {
    e.preventDefault();
    const fika = runner?.fika === true;
    const ms = (fika ? parseFikaCount : parseGuess)(text);
    if (ms === null) {
      error = t(fika ? 'gissa.badFika' : 'gissa.badGuess');
      return;
    }
    void save(ms);
  }

  async function undo(s: Saved): Promise<void> {
    if (s.ref === null || busy) return;
    busy = true;
    s.error = null;
    try {
      const r = await undoGuess(competitionId, s.ref);
      s.ref = null;
      const now = (s.fika ? r.fika_count : r.guess_ms) ?? null;
      s.guessMs = now;
      // The runner's card is open: show the guess now in force.
      if (current !== null && current.desk.competitor?.id === s.id) {
        if (current.card !== null && !current.byHand)
          void showCard(current.card, false, current.byHand);
        else current = { ...current, desk: { ...current.desk, guess_ms: now } };
      }
      void loadList();
    } catch (e) {
      s.error = guessError(e);
    } finally {
      busy = false;
    }
  }

  function cancel(): void {
    lookupGen++;
    current = null;
    text = '';
    error = null;
  }

  function onManual(e: SubmitEvent): void {
    e.preventDefault();
    const s = manualCard.trim();
    if (!/^\d+$/.test(s) || Number(s) < 1) {
      manualError = true;
      return;
    }
    manualError = false;
    manualCard = '';
    if (walkupCard === null) void showCard(Number(s), true, true);
  }
</script>

<div class="desk" data-testid="guess-desk">
  <div class="main">
    <header class="head">
      <h1>{t('gissa.title')}</h1>
    </header>

    {#if resultForm !== null && resultForm !== 'guess_time'}
      <p class="warn" role="status" data-testid="guess-not-form">{t('gissa.notForm')}</p>
    {/if}

    {#if claimError}
      <p class="warn" role="alert" data-testid="guess-claim-error">{t('gissa.claimFailed')}</p>
    {/if}

    {#if saves.length > 0}
      <ul class="saves" aria-live="polite">
        {#each saves as s, i (s)}
          <li class="saved" class:latest={i === 0} data-testid="guess-saved">
            {#if s.ref !== null}
              <span>
                {t('gissa.saved', { name: nameOf(s.id, s.name), time: show(s.guessMs ?? 0, s.fika) })}
              </span>
              {#if undoable(i)}
                <Button
                  variant="secondary"
                  onclick={() => void undo(s)}
                  disabled={busy}
                  data-testid="guess-undo"
                >
                  {t('gissa.undo')}
                </Button>
              {/if}
            {:else if s.guessMs === null}
              <span>{t('gissa.undoneNone', { name: nameOf(s.id, s.name) })}</span>
            {:else}
              <span>
                {t('gissa.undone', { name: nameOf(s.id, s.name), time: show(s.guessMs, s.fika) })}
              </span>
            {/if}
            {#if s.error}<span class="err" role="alert">{s.error}</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if dropped !== null}
      <p class="warn" role="status" data-testid="guess-dropped">
        {t('gissa.dropped', { name: nameOf(dropped.id, dropped.name) })}
      </p>
    {/if}
    {#if lookupError !== null}
      <p class="err" role="alert" data-testid="guess-lookup-error">{lookupError}</p>
    {/if}

    {#if current !== null && runner !== null}
      {@const desk = current.desk}
      <section class="panel" data-testid="guess-runner" aria-labelledby="guess-name">
        {#if current.card !== null}
          <p class="card mono">{t('gissa.card', { card: current.card })}</p>
        {/if}
        <h2 id="guess-name" class="name" data-testid="guess-name">{runner.name}</h2>
        <p class="who">{[runner.club, runner.class_name].filter(Boolean).join(' · ')}</p>

        {#if !runner.guesses}
          <p class="fika" data-testid="guess-no-guess">
            {resultForm !== null && resultForm !== 'guess_time'
              ? t('gissa.notForm')
              : t('gissa.fika')}
          </p>
          <div class="actions">
            <Button variant="secondary" onclick={cancel} data-testid="guess-cancel">
              {t('gissa.done')}
            </Button>
          </div>
        {:else}
          {#if desk.guess_ms !== null}
            <p class="current" data-testid="guess-current">
              {t('gissa.current', { time: show(desk.guess_ms, runner.fika) })}
            </p>
          {:else if desk.draft_ms !== null}
            {@const draft = desk.draft_ms}
            <div class="draft" data-testid="guess-draft">
              <p>{t('gissa.draft', { time: show(draft, runner.fika) })}</p>
              <Button
                size="lg"
                onclick={() => void save(draft)}
                disabled={busy}
                data-testid="guess-draft-yes"
              >
                {t('gissa.draftYes', { time: show(draft, runner.fika) })}
              </Button>
            </div>
          {/if}
          {#if slipDue(desk)}
            <div class="slip">
              {#if slipFailed}
                <p class="err" role="alert" data-testid="guess-slip-failed">
                  {t('gissa.slipFailed')}
                </p>
              {/if}
              <Button
                variant="secondary"
                size="sm"
                onclick={() => void printSlip(runner.id, true)}
                data-testid="guess-slip-again"
              >
                {t('gissa.slipAgain')}
              </Button>
            </div>
          {/if}
          <form class="guess" onsubmit={onSubmit} novalidate data-testid="guess-form">
            <label for="guess-input">
              {desk.guess_ms !== null
                ? t('gissa.change')
                : desk.draft_ms !== null
                  ? t(runner.fika ? 'gissa.otherFika' : 'gissa.other')
                  : t(runner.fika ? 'gissa.labelFika' : 'gissa.label')}
            </label>
            <div class="row">
              <input
                id="guess-input"
                class="mono"
                type="text"
                autocomplete="off"
                placeholder={runner.fika ? '8' : 'mm:ss'}
                inputmode={runner.fika ? 'numeric' : undefined}
                bind:this={input}
                bind:value={text}
                readonly={busy}
                oninput={() => (error = null)}
                aria-invalid={error !== null ? 'true' : undefined}
                aria-describedby={error !== null ? 'guess-hint guess-error' : 'guess-hint'}
                data-testid="guess-input"
              />
              <Button
                type="submit"
                variant={desk.draft_ms !== null ? 'secondary' : 'primary'}
                size="lg"
                disabled={busy}
                data-testid="guess-save"
              >
                {t('gissa.save')}
              </Button>
              <Button variant="ghost" onclick={cancel} data-testid="guess-cancel">
                {t('gissa.cancel')}
              </Button>
            </div>
            <p class="hint" id="guess-hint">{t(runner.fika ? 'gissa.hintFika' : 'gissa.hint')}</p>
            {#if error !== null}
              <p class="err" role="alert" id="guess-error" data-testid="guess-error">{error}</p>
            {/if}
          </form>
        {/if}
      </section>
    {:else}
      <section class="panel idle" data-testid="guess-idle">
        <p class="insert">{t('gissa.insert')}</p>
        <p class="hint">{t('gissa.insertHint')}</p>
        <form class="manual" onsubmit={onManual} data-testid="guess-manual-form">
          <label for="guess-manual">{t('gissa.manual')}</label>
          <div class="row">
            <input
              id="guess-manual"
              class="mono"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              bind:value={manualCard}
              oninput={() => (manualError = false)}
              aria-invalid={manualError ? 'true' : undefined}
              aria-describedby={manualError ? 'guess-manual-error' : undefined}
              data-testid="guess-manual-input"
            />
            <Button type="submit" variant="secondary" data-testid="guess-manual-submit">
              {t('gissa.manualSubmit')}
            </Button>
          </div>
          {#if manualError}
            <p class="err" role="alert" id="guess-manual-error">{t('gissa.manualInvalid')}</p>
          {/if}
        </form>
      </section>
    {/if}
  </div>

  <aside class="list" data-testid="guess-list" aria-labelledby="guess-list-head">
    <h2 id="guess-list-head">
      {t('gissa.list')}
      {#if list !== null}
        <span class="count mono">{list.filter((r) => guessOf(r) !== null).length}/{list.length}</span>
      {/if}
    </h2>
    <input
      class="search"
      type="search"
      placeholder={t('gissa.search')}
      aria-label={t('gissa.search')}
      bind:value={search}
      data-testid="guess-search"
    />
    {#if waiting > 0}
      <p class="waiting" role="status" data-testid="guess-drafts-waiting">
        {t('gissa.draftsWaiting', { count: waiting })}
      </p>
    {/if}
    <label class="only">
      <input type="checkbox" bind:checked={onlyMissing} data-testid="guess-only-missing" />
      {t('gissa.onlyMissing')}
    </label>
    {#if listError}
      <p class="err" role="alert">{t('gissa.missingError')}</p>
      <Button variant="secondary" onclick={() => void loadList()}>{t('common.retry')}</Button>
    {:else if list !== null && shown.length === 0}
      <p class="hint">{onlyMissing && search === '' ? t('gissa.missingNone') : t('gissa.listNone')}</p>
    {:else if list !== null}
      <ul>
        {#each shown as r (r.competitor_id)}
          <li>
            <button
              type="button"
              class="runner-row"
              class:open={current?.desk.competitor?.id === r.competitor_id}
              onclick={() => openRunner(r)}
              data-testid="guess-row"
            >
              <span class="m-name">{nameOf(r.competitor_id, r.name)}</span>
              <span class="m-guess mono">{guessOf(r) === null ? '–' : show(guessOf(r)!, r.fika)}</span>
              <span class="m-meta">{[r.class_name, r.card_number].filter((x) => x !== null).join(' · ')}</span>
              {#if r.draft !== null}
                <span class="m-draft" data-testid="guess-row-draft">{draftNote(r)}</span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </aside>
</div>

{#if walkupCard !== null}
  {#key walkupCard}
    <WalkupModal
      cardNumber={walkupCard}
      {competitionId}
      {classes}
      {eventorHint}
      onClose={onEntryClose}
      onRebound={(r) => (rebinds = [r, ...rebinds])}
    />
  {/key}
{/if}

<!-- A binding taken back: that card no longer names the runner on screen. -->
<CardRebindNotices
  {competitionId}
  {rebinds}
  onUndone={(r) => {
    if (current?.card === r.card_number) cancel();
    void loadList();
  }}
  onClose={(r) => (rebinds = rebinds.filter((x) => x !== r))}
/>

<style>
  .desk {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(280px, 340px);
    gap: var(--space-lg);
    padding: var(--space-lg);
    align-items: start;
  }
  @media (max-width: 900px) {
    .desk {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .main {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    min-width: 0;
  }
  .head h1 {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 600;
  }
  .panel {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: var(--space-lg);
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .idle {
    align-items: center;
    text-align: center;
    padding: var(--space-xl) var(--space-lg);
  }
  .insert {
    margin: 0;
    font-size: 40px;
    font-weight: 700;
  }
  .card {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .name {
    margin: 0;
    font-size: 36px;
    font-weight: 700;
    line-height: 1.1;
  }
  .who {
    margin: 0;
    font-size: 20px;
    color: var(--fg-muted);
  }
  .fika,
  .current {
    margin: var(--space-sm) 0 0;
    font-size: 24px;
    font-weight: 600;
  }
  .draft {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-md);
    margin-top: var(--space-sm);
    padding: var(--space-md);
    border: 2px solid var(--accent);
    border-radius: var(--radius-lg);
  }
  .draft p {
    margin: 0;
    font-size: 24px;
    font-weight: 600;
  }
  .guess,
  .manual {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    margin-top: var(--space-sm);
  }
  .guess label,
  .manual label {
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .row {
    display: flex;
    gap: var(--space-sm);
    align-items: stretch;
    flex-wrap: wrap;
  }
  #guess-input {
    width: 8ch;
    min-height: 64px;
    padding: 0 var(--space-sm);
    font-size: 40px;
    background: var(--bg);
    border: 2px solid var(--border-strong);
    border-radius: var(--radius);
    color: var(--fg);
  }
  #guess-manual {
    width: 12ch;
    min-height: var(--hit);
    padding: 0 var(--space-sm);
    font-size: var(--fs-body);
    background: var(--bg);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    color: var(--fg);
  }
  #guess-input:focus,
  #guess-manual:focus {
    border-color: var(--accent);
  }
  .actions {
    display: flex;
    gap: var(--space-sm);
  }
  .hint {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .saves {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--space-xs);
  }
  .saved:not(.latest) {
    font-size: var(--fs-body);
    font-weight: 400;
    border-color: var(--border);
  }
  .saved {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
    background: var(--bg-elev);
    border: 1px solid var(--ok);
    border-radius: var(--radius-lg);
    font-size: 18px;
    font-weight: 600;
  }
  .warn {
    margin: 0;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-strong);
    border-left: 4px solid var(--mp, var(--accent));
    border-radius: var(--radius);
    background: var(--bg-elev);
    font-size: var(--fs-body);
  }
  .err {
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-body);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: var(--space-md);
    max-height: calc(100vh - 2 * var(--space-lg));
    overflow: auto;
  }
  .list h2 {
    margin: 0;
    font-size: 18px;
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .count {
    padding: 0 8px;
    border-radius: 999px;
    background: var(--bg-sunken);
    font-size: var(--fs-body);
  }
  .search {
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border-strong, var(--border));
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font-size: var(--fs-body);
  }
  .only {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    min-height: 44px;
    font-size: var(--fs-body);
  }
  .only input {
    width: 20px;
    height: 20px;
  }
  .list ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 2px;
  }
  .runner-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: var(--space-sm);
    width: 100%;
    min-height: 44px;
    padding: 6px 8px;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: none;
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }
  .runner-row:hover,
  .runner-row.open {
    background: var(--bg-sunken);
  }
  .m-guess {
    font-size: var(--fs-body);
    font-weight: 600;
    text-align: right;
  }
  .m-name {
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .m-meta {
    font-size: var(--fs-body);
    color: var(--fg-muted);
  }
  .m-draft {
    grid-column: 1 / -1;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .waiting {
    margin: 0;
    font-weight: 600;
  }
  .mono {
    font-family: var(--font-mono);
    font-feature-settings:
      'tnum' 1,
      'zero' 1;
  }
</style>
