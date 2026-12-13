<!--
  Authored for lool. Not ported from upstream.

  FikaDeskView — the fika buttons (ADR-0019), /competition/:id/fika: a
  row per fika guest, by name, with +1 for each of the five items. Each
  press is an event on top of the board's own ticking and is listed with
  Ångra (ADR-0011 rule 2). The board is read again every 10 s.

  Auto-fika (off by default) presses by itself while the race is on, each
  guest at a rate from their pace (autoFika.ts), as long as the page is
  open.
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { t } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import {
    ApiError,
    getFikaBoard,
    getFikaPaces,
    postFika,
    undoFika,
    type GuessRef,
  } from '#lib/api/client.ts';
  import { autoRunning, intervalMs, pickItem } from './autoFika.ts';
  import LoadError from '#lib/ui/LoadError.svelte';
  import Button from '#lib/ui/Button.svelte';
  import type { FikaBoardDTO, FikaItem, FikaPacesDTO } from '@lool-ing/shared-types';

  interface Props {
    competitionId: string;
  }
  let { competitionId }: Props = $props();

  type Done = {
    id: string;
    item: FikaItem;
    ref: GuessRef | null;
    note: string | null;
    auto: boolean;
  };

  let board = $state<FikaBoardDTO | null>(null);
  let loadError = $state(false);
  let error = $state<string | null>(null);
  /** The edge wants the event code (ADR-0007): a helper enters it first. */
  let needCode = $state(false);
  /** The latest presses, each with undo: by hand first, then auto-fika's,
   * five of each, so auto never pushes a hand press away. */
  let done = $state<Done[]>([]);
  let poll: ReturnType<typeof setInterval> | null = null;
  let paces = $state<FikaPacesDTO | null>(null);
  // shortcut: lives in this tab, so two desks with it on serve twice as
  // much; move it to the edge if that ever matters.
  let auto = $state(false);
  let now = $state(Date.now());
  /** Edge clock minus this device's: the start is on the edge's. */
  let skewMs = 0;
  let paceReads = 0;
  let shownPaces = 0;
  let tick: ReturnType<typeof setInterval> | null = null;
  /** When each guest is served next. */
  const due = new Map<string, number>();
  const running = $derived(autoRunning(paces?.race_started_at_ms ?? null, now));
  const paceOf = (id: string) =>
    paces?.guests.find((g) => g.competitor_id === id)?.pace_s_per_km ?? null;

  function serve(): void {
    now = Date.now() + skewMs;
    if (!auto || !running) return due.clear();
    for (const g of guests) {
      const interval = intervalMs(paceOf(g.competitor_id));
      const at = due.get(g.competitor_id);
      // The first one at a random moment, so the guests do not come at once.
      if (at === undefined) due.set(g.competitor_id, now + Math.random() * interval);
      if (now < due.get(g.competitor_id)!) continue;
      // From now, not from when it was due: a sleeping tab serves no backlog.
      due.set(g.competitor_id, now + interval);
      void add(g.competitor_id, pickItem(Math.random()), true);
    }
  }

  function toggleAuto(): void {
    auto = !auto;
    error = null;
    needCode = false;
    due.clear();
    if (auto) void load();
  }

  const guests = $derived(
    [...(board?.guests ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'sv'))
  );
  /** The name the board gives now: masked if protected since (ADR-0006),
   * never an older one. */
  const nameOf = (d: Done) =>
    guests.find((g) => g.competitor_id === d.id)?.name ?? t('fikaDesk.someGuest');
  // A read older than the board on screen is dropped.
  let reads = 0;
  let shownRead = 0;

  onMount(() => {
    void load();
    poll = setInterval(() => void load(), 10_000);
    tick = setInterval(serve, 1000);
  });
  onDestroy(() => {
    if (poll) clearInterval(poll);
    if (tick) clearInterval(tick);
  });

  /** Staff only, unlike the board. An older read never replaces a newer
   * one, and after a failed read auto-fika waits.
   * shortcut: a reset right after a read can still get a serving or two
   * (Ångra); the POST would have to check the start to close that. */
  async function loadPaces(): Promise<void> {
    const mine = ++paceReads;
    try {
      const p = await getFikaPaces(competitionId);
      if (mine < shownPaces) return;
      shownPaces = mine;
      skewMs = p.now_ms - Date.now();
      now = p.now_ms;
      paces = p;
    } catch (e) {
      if (mine < shownPaces) return;
      shownPaces = mine;
      console.error('fika paces failed:', e);
      paces = null;
    }
  }

  async function load(): Promise<void> {
    void loadPaces();
    const mine = ++reads;
    try {
      const b = await getFikaBoard(competitionId);
      if (mine < shownRead) return;
      shownRead = mine;
      board = b;
      loadError = false;
    } catch (e) {
      if (mine < shownRead) return;
      console.error('fika-board failed:', e);
      loadError = true;
    }
  }

  async function add(id: string, item: FikaItem, byAuto = false): Promise<void> {
    if (!byAuto) {
      error = null;
      needCode = false;
    }
    try {
      const ref = await postFika(competitionId, { competitor_id: id, item });
      const all = [{ id, item, ref, note: null, auto: byAuto }, ...done];
      done = [false, true].flatMap((a) => all.filter((d) => d.auto === a).slice(0, 5));
      // Auto servings show at the next poll: a full read each is waste.
      if (!byAuto) void load();
    } catch (e) {
      // Moved out of the fika class since the last read: the rest go on.
      const moved =
        e instanceof ApiError && (e.body as { error?: string } | null)?.error === 'not_fika_guest';
      if (byAuto && moved) return void load();
      // A serving that fails would fail again every time: stop and say why.
      if (byAuto) auto = false;
      if (e instanceof ApiError && e.message === 'event_code_required') needCode = true;
      else error = userMessage(e);
    }
  }

  async function undo(d: Done | undefined): Promise<void> {
    if (d?.ref == null) return;
    try {
      await undoFika(competitionId, d.ref);
      d.ref = null;
      d.note = t('fikaDesk.undone');
      void load();
    } catch (e) {
      const gone =
        e instanceof ApiError && (e.body as { error?: string } | null)?.error === 'already_undone';
      if (gone) d.ref = null;
      d.note = gone ? t('fikaDesk.alreadyUndone') : userMessage(e);
    }
  }
</script>

<div class="fika-desk" data-testid="fika-desk">
  <header>
    <h1>{t('fikaDesk.title')}</h1>
    <p class="hint">{t('fikaDesk.hint')}</p>
  </header>

  <div class="auto">
    <Button
      variant={auto ? 'primary' : 'secondary'}
      aria-pressed={auto}
      onclick={toggleAuto}
      data-testid="fika-auto"
    >
      {t(auto ? 'fikaDesk.autoOn' : 'fikaDesk.autoOff')}
    </Button>
    <p class="hint">{t('fikaDesk.autoHint')}</p>
    {#if auto}
      <p class="hint" role="status" data-testid="fika-auto-state">
        {t(
          paces === null
            ? 'fikaDesk.autoNoStart'
            : running
              ? 'fikaDesk.autoRunning'
              : (paces.race_started_at_ms ?? Infinity) <= now
                ? 'fikaDesk.autoOver'
                : 'fikaDesk.autoWaiting'
        )}
        {#if paces === null}<a href="/access">{t('fikaDesk.toAccess')}</a>{/if}
      </p>
    {/if}
  </div>

  {#if loadError}
    <LoadError message={t('fikaDesk.loadError')} onretry={() => void load()} />
  {/if}
  {#if error}<p class="err" role="alert" data-testid="fika-error">{error}</p>{/if}
  {#if needCode}
    <p class="err" role="alert" data-testid="fika-error">
      {t('fikaDesk.needCode')}
      <a href="/access">{t('fikaDesk.toAccess')}</a>
    </p>
  {/if}

  {#if done.length > 0}
    <ul class="done" aria-live="polite">
      {#each done as d (d)}
        <li data-testid="fika-done">
          <img src="/fika/{d.item}.svg" alt="" />
          <span>{t('fikaDesk.added', { item: t(`fika.item.${d.item}`), name: nameOf(d) })}</span>
          {#if d.ref !== null}
            <Button variant="secondary" onclick={() => void undo(d)} data-testid="fika-undo">
              {t('gissa.undo')}
            </Button>
          {/if}
          {#if d.note}<span class="note">{d.note}</span>{/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if board !== null && guests.length === 0}
    <p class="hint">{t('fikaDesk.empty')}</p>
  {/if}
  <ul class="guests">
    {#each guests as g (g.competitor_id)}
      <li data-testid="fika-guest" data-id={g.competitor_id}>
        <span class="name">
          {g.name}
          {#if paces !== null}
            <span class="rate">
              {t(paceOf(g.competitor_id) === null ? 'fikaDesk.rateAverage' : 'fikaDesk.ratePrognos')}
            </span>
          {/if}
        </span>
        <span class="total">{g.total}</span>
        <span class="buttons">
          {#each board?.items ?? [] as item (item)}
            <button
              type="button"
              class="plus"
              onclick={() => void add(g.competitor_id, item)}
              aria-label={t('fikaDesk.addLabel', { item: t(`fika.item.${item}`), name: g.name })}
              data-testid="fika-add-{g.competitor_id}-{item}"
            >
              <img src="/fika/{item}.svg" alt="" />
              <span>+1</span>
            </button>
          {/each}
        </span>
      </li>
    {/each}
  </ul>
</div>

<style>
  .fika-desk {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
  }
  h1 {
    margin: 0;
    font-size: var(--fs-heading);
  }
  .hint,
  .note {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .err {
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-body);
  }
  .done,
  .guests {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--space-xs);
  }
  .done li {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    font-size: var(--fs-body);
  }
  .done img {
    width: 28px;
    height: 28px;
  }
  .guests li {
    display: grid;
    grid-template-columns: minmax(10rem, 1fr) 3ch auto;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-xs) var(--space-sm);
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .name {
    font-weight: 600;
    font-size: var(--fs-body);
  }
  .rate {
    display: block;
    font-weight: 400;
    color: var(--fg-muted);
  }
  .auto {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }
  .total {
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-body);
  }
  .buttons {
    display: flex;
    gap: var(--space-xs);
  }
  .err a,
  .auto a {
    color: inherit;
  }
  /* A phone: the buttons wrap under the name, the touch targets stay. */
  @media (max-width: 640px) {
    .guests li {
      grid-template-columns: 1fr auto;
    }
    .buttons {
      grid-column: 1 / -1;
      flex-wrap: wrap;
    }
  }
  .plus {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: var(--hit);
    min-width: var(--hit);
    padding: 0 10px;
    background: var(--bg);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    color: var(--fg);
    font: inherit;
    font-size: var(--fs-body);
    font-weight: 700;
    cursor: pointer;
  }
  .plus:hover {
    background: var(--bg-sunken);
  }
  .plus img {
    width: 28px;
    height: 28px;
  }
</style>
