<!--
  Authored for lool. Not ported from upstream.

  LottningView — operator draw panel for start-time lottning.
  Provides class selector, draw mode picker (SOFT, random, mass start,
  seeded, pursuit, reverse pursuit), first-start time, interval, vacant
  slots and where they go, late entrants (before, after, on vacant places;
  SOFT TR 7.5.7/7.5.8), seeding groups (TR 7.4.5) and the pursuit fields
  (TR 7.4.1), and a Lotta button. The class's kind and the competition level
  are shown, because the SOFT rules the server applies depend on them; a
  refused draw says why in Swedish and, for an unconfirmed class kind,
  offers the confirmation right there (ADR-0011 rules 1 and 6). Form logic
  lives in screens/lottning.ts.
  After drawing, shows the sorted start list with assigned start times.
  Re-lotta draws at once; the history below offers Ångra (ADR-0011 rule 2).
  Per-runner inline start-time edit is via PATCH competitor start_time_ms.
  SOFT TR 7.5.4: the start list shows the class's start place and course
  length, and a bib column once the class has bibs; bibs are numbered in
  start order (again after every whole-class draw) and can be changed per
  runner in the same inline edit.
-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { t } from '#lib/i18n/index.ts';
  import {
    ApiError,
    getCompetition,
    listClasses,
    listCompetitors,
    postLottning,
    getLottning,
    patchClass,
    patchCompetitorStartTime,
    putSeeding,
    postBibs,
    editCompetitorProfile,
    type DrawMode,
    type DrawType,
    type LottningResponse,
    type LottningResult,
    type VacantPosition,
  } from '#lib/api/client.ts';
  import Field from '#lib/ui/Field.svelte';
  import HelpTip from '#lib/ui/HelpTip.svelte';
  import Select from '#lib/ui/Select.svelte';
  import Input from '#lib/ui/Input.svelte';
  import Button from '#lib/ui/Button.svelte';
  import LoadError from '#lib/ui/LoadError.svelte';
  import SavedNote from '#lib/ui/SavedNote.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { createSaveState } from '#lib/ui/saveState.svelte.ts';
  import { createSaveQueue, type SaveQueue } from '#lib/ui/saveQueue.ts';
  import ClassKindsPanel from '#lib/components/ClassKindsPanel.svelte';
  import StartTimeHistory from '#lib/components/StartTimeHistory.svelte';
  import PreviousResultsUpload, {
    type UploadStatus,
  } from '#lib/components/PreviousResultsUpload.svelte';
  import type {
    ClassDTO,
    CompetitionDistance,
    CompetitionLevel,
    CompetitorDTO,
    StartMethod,
  } from '@lool-ing/shared-types';
  import { clockToEpochMs, formatClockTime } from '@lool-ing/shared-types';
  import {
    clockHmLabel,
    fetchCompetitionClock,
    type CompetitionClock,
  } from './competition-clock.ts';
  import { kindStatus } from './class-kinds.ts';
  import { formatMaxTime, parseMaxTime } from './max-time.ts';
  import {
    DRAW_MODES,
    DRAW_TYPES,
    VACANT_POSITIONS,
    bibTakenOf,
    buildLottningBody,
    closingMoved,
    firstControlWarning,
    lateEntrantsAllowed,
    refusalOf,
    seedGroupsFromInput,
    startOrderNote,
    visibleFields,
    type Refusal,
  } from './lottning.ts';

  interface Props {
    competitionId: string;
  }

  let { competitionId }: Props = $props();

  // --- state ----------------------------------------------------------------

  let classes: ClassDTO[] = $state([]);
  let selectedClassId: string = $state('');
  let drawMode: DrawMode = $state('SOFT');
  /** Whole class or only the late entrants (shown once the class has a list). */
  let drawType: DrawType = $state('All');
  let vacantPosition: VacantPosition = $state('Mixed');
  /** Seeded: strongest group first (default last, as MeOS). */
  let bestFirst = $state(false);
  /** Seeded: the typed group per runner id ('' = unseeded). */
  let seedTyped: Record<string, string> = $state({});
  /** Pursuit: restart block (omstart) as HH:MM, and the minutes behind the
   * leader that send a runner there; scale is the time factor. */
  let restartHHMM: string = $state('11:00');
  let maxBehindMin: number = $state(30);
  let scale: number = $state(1);

  /** HH:MM string for the first-start time input. Converted to epoch ms on
   * the competition clock (start times are epoch ms). */
  let firstStartHHMM: string = $state('10:00');

  /** Start interval in seconds: the class's, else the distance's norm (SOFT
   * TA till TR 7.4.4) once the class loads; 120 until then. */
  let intervalSec: number = $state(120);

  /** Number of vacant slots to insert. Default 0. */
  let vacantSlots: number = $state(0);

  /** Max time in seconds for the class (mm:ss input). Null = not set. */
  let maxTimeInput: string = $state('');
  /** The class's stored max time (null = none, undefined = not loaded). */
  let maxTimeStored: number | null | undefined = $state(undefined);
  const maxSave = createSaveState();
  /** The save was refused because the first start has passed (SOFT TR 4.21.2). */
  let maxLocked = $state(false);
  /** The typed max time is not a well-formed one: nothing is sent. */
  let maxInvalid = $state(false);
  /** Only the newest save may set the locked flag or the stored hint. */
  let maxSaveGen = 0;

  /** The start-method and "utan tidtagning" saves, as the notes show them. */
  const startSave = createSaveState();
  const noTimingSave = createSaveState();
  const hiddenSave = createSaveState();

  let submitting = $state(false);
  let error: string | null = $state(null);
  /** A refused draw, with its confirm path (ADR-0011 rule 6). */
  let refusal: Refusal | null = $state(null);
  let viewEl: HTMLElement | undefined = $state();
  let errorEl: HTMLElement | undefined = $state();
  let refusalEl: HTMLElement | undefined = $state();
  let refusalH = $state(0);
  /** What the last draw did (ADR-0011 rule 1, "confirm after"). */
  let done: string | null = $state(null);

  /** Competition level (SOFT TR 3.3.1), shown because seeding depends on it. */
  let level: CompetitionLevel | null = $state(null);
  /** Distance (SOFT TA till TR 7.4.4): the interval hint names its norm. */
  let distance: CompetitionDistance | null = $state(null);
  /** The race has started (the competition's race_started_at_ms is set). */
  let raceStarted = $state(false);
  /** GET lottning's class (SOFT TR 7.4.2/7.4.3 fields), for the start note. */
  let lottClass: LottningResponse['class'] | null = $state(null);
  /** The class the interval was last prefilled for, and whether the
   * operator has typed one for this class: neither a reload of the same
   * class nor a slow first load replaces a typed interval (ADR-0011). */
  let intervalClassId = '';
  let intervalTouched = false;
  /** SOFT TR 4.16.3: the last draw moved the closing time (for the PM). */
  let closingMove: { from: number; to: number } | null = $state(null);
  /** SOFT TA till TR 6.5.1: classes sharing the first control in the same
   * minute after the last draw; the reason typed to draw a clash anyway. */
  let firstControl: string | null = $state(null);
  let clashReason = $state('');
  /** Every runner of the selected class, drawn or not. */
  let classRunners: CompetitorDTO[] = $state([]);
  /** Previous-stage results stored for a class (pursuit), with the class
   * they belong to: shown only while that class is the selected one. */
  let previousResults: { classId: string; results: number; ok: number } | null = $state(null);
  /** A previous-stage result list is being read in: a pursuit drawn now
   * would use the old input times, so the draw waits. */
  let resultsStatus = $state<UploadStatus>('none');
  /** The draw waits while a chosen file is unread, being read or failed. */
  const resultsHold = $derived(resultsStatus !== 'none');
  /** The read is in flight: the form's class and mode stay put. */
  const uploading = $derived(resultsStatus === 'reading');
  /** Bumped whenever start times may have changed: the history refetches. */
  let historyKey = $state(0);
  /** The newest historyKey whose history load has landed. */
  let historyLoadedKey = $state(0);

  /** Start list after a draw or on initial load. */
  let startList: LottningResponse['start_list'] = $state([]);
  /** The class fields of the last load (SOFT TR 7.5.4). */
  let classInfo = $state<LottningResponse['class'] | null>(null);
  /** Bib numbering form; filled from the class on load. */
  let bibPrefix = $state('');
  let bibBaseInput = $state('');
  let startNameInput = $state('');
  let startListLoaded = $state(false);

  /** The last draw replaced an existing list: point at the undo. */
  let redrawn = $state(false);
  let historyEl: HTMLElement | undefined = $state();
  /** A failed load of the classes or the class's draw, with a retry. */
  let loadError = $state(false);
  /** "Fler val" opens by itself for the modes that need its fields. */
  let moreOpen = $state(false);

  /** Per-runner inline edit state. Key = competitor id, value = HH:MM:SS string. */
  let editingStartTime: Record<string, string> = $state({});
  /** Why a row's save failed, shown in that row. */
  let rowError: Record<string, string> = $state({});
  /** The bib typed in the same inline edit. */
  let editingBib: Record<string, string> = $state({});
  let savingStartTime: Record<string, boolean> = $state({});

  // --- lifecycle ------------------------------------------------------------

  onMount(() => {
    void loadClasses();
  });

  async function loadClasses(): Promise<void> {
    loadError = false;
    try {
      const res = await listClasses(competitionId);
      classes = res.classes;
      if (classes.length > 0 && !selectedClassId) {
        // The class in the URL (Kontroll links here); an unknown id falls
        // back to the first class. Same path as a pick in the select.
        const wanted = page.url.searchParams.get('klass');
        selectedClassId = classes.find((c) => c.id === wanted)?.id ?? classes[0]!.id;
        await onClassChange();
      }
    } catch {
      loadError = true;
    }
  }

  function retryLoad(): void {
    if (classes.length === 0) void loadClasses();
    else void loadStartList();
  }

  /** Loads overlap (an upload refresh, a class switch, a draw); only the
   * latest may set the list, so an older answer never replaces newer state. */
  let loadGeneration = 0;

  async function loadStartList(): Promise<void> {
    if (!selectedClassId) return;
    const mine = ++loadGeneration;
    loadError = false;
    try {
      // The clock with the list it formats: both reflect the server now.
      const classId = selectedClassId;
      const [res, detail, runners] = await Promise.all([
        getLottning(competitionId, classId),
        getCompetition(competitionId),
        listCompetitors(competitionId),
      ]);
      if (mine !== loadGeneration) return;
      clock = { date: detail.competition.date, offsetMin: detail.competition.clock_offset_min };
      level = detail.competition.level ?? null;
      distance = detail.competition.distance ?? null;
      raceStarted = detail.competition.race_started_at_ms != null;
      if (classId !== intervalClassId) {
        intervalClassId = classId;
        if (!intervalTouched && res.class.suggested_interval_sec != null)
          intervalSec = res.class.suggested_interval_sec;
      }
      lottClass = res.class;
      startList = res.start_list;
      // The class fields are filled when the class is loaded, not on every
      // refresh, so a value typed and not yet saved stays (ADR-0011 rule 3).
      if (classInfo?.id !== res.class.id) {
        bibPrefix = res.class.bib_prefix ?? '';
        bibBaseInput = res.class.bib_base === null ? '' : String(res.class.bib_base);
        startNameInput = res.class.start_name ?? '';
        maxTimeInput = formatMaxTime(res.class.max_time_sec);
        maxTimeStored = res.class.max_time_sec;
      }
      classInfo = res.class;
      previousResults = { classId, ...res.previous_results };
      // A late-entrant choice only means something next to an existing list.
      if (startList.length === 0) drawType = 'All';
      classRunners = runners.competitors.filter((r) => r.class_id === classId);
      // The stored seeding groups of every runner in the class, drawn or
      // not (a redraw reuses them; a refused seeded draw has already stored
      // them); what the operator has typed and not yet drawn with stays.
      seedTyped = {
        ...Object.fromEntries(res.seeding.map((r) => [r.id, String(r.seed_group)])),
        ...seedTyped,
      };
      startListLoaded = true;
      historyKey++;
    } catch {
      if (mine !== loadGeneration) return;
      startList = [];
      classInfo = null;
      classRunners = [];
      previousResults = null;
      lottClass = null;
      startListLoaded = false;
      loadError = true;
    }
  }

  async function onClassChange(): Promise<void> {
    startListLoaded = false;
    startList = [];
    classInfo = null;
    previousResults = null;
    lottClass = null;
    refusal = null;
    done = null;
    closingMove = null;
    firstControl = null;
    clashReason = '';
    error = null;
    redrawn = false;
    rowError = {};
    maxTimeInput = '';
    maxTimeStored = undefined;
    maxSave.reset();
    maxLocked = false;
    maxInvalid = false;
    maxSaveGen++;
    startSave.reset();
    noTimingSave.reset();
    hiddenSave.reset();
    drawType = 'All';
    intervalTouched = false;
    await loadStartList();
  }

  /** A pick in the select: the class goes in the URL, so a reload keeps it. */
  function onClassSelect(): Promise<void> {
    const url = new URL(page.url.href);
    url.searchParams.set('klass', selectedClassId);
    void goto(url, { state: page.state, shallow: true, replace: true });
    return onClassChange();
  }

  /** The class kind was confirmed from the refusal: refresh the kind line. */
  async function onKindSaved(): Promise<void> {
    refusal = null;
    done = t('lottning.kindSaved');
    const fresh = (await listClasses(competitionId)).classes;
    // The settings saved here are not the reload's to set: it may have been
    // read before a save went through.
    classes = fresh.map((c) => {
      const mine = classes.find((o) => o.id === c.id);
      return mine === undefined
        ? c
        : { ...c, start_method: mine.start_method, no_timing: mine.no_timing };
    });
    // The start-order rule reads the confirmed kind (SOFT TR 7.4.2).
    await loadStartList();
  }

  // --- helpers --------------------------------------------------------------

  /** The competition clock (date + UTC offset, ADR-0009) the start list
   * was loaded with; refreshed with every list load. */
  let clock: CompetitionClock | null = $state(null);

  /** HH:MM on the competition clock to epoch ms. */
  function hhmmToMs(hhmm: string, c: CompetitionClock): number {
    const [hh, mm] = hhmm.split(':').map(Number);
    return clockToEpochMs(c.date, (hh ?? 0) * 3600 + (mm ?? 0) * 60, c.offsetMin);
  }

  /** Format epoch ms as HH:MM:SS on the competition clock. */
  function msToHHMMSS(ms: number | null): string {
    if (ms === null || clock === null) return '—';
    return formatClockTime(ms, clock.offsetMin);
  }

  /** A plain message for a failed row save; the raw error goes to the console. */
  function plainError(e: unknown): string {
    console.error('save failed:', e);
    return t('common.unknownError');
  }

  // --- draw -----------------------------------------------------------------

  const selectedClassName = $derived(classes.find((c) => c.id === selectedClassId)?.name ?? '');
  /** Late entrants can be placed once the class has a start list. */
  const effectiveDrawType = $derived<DrawType>(
    startList.length > 0 && lateEntrantsAllowed(drawMode) ? drawType : 'All'
  );
  const fields = $derived(visibleFields(drawMode, effectiveDrawType));
  const namedRunners = $derived(classRunners.filter((r) => r.name.trim().length > 0));
  const lateEntrants = $derived(namedRunners.filter((r) => r.start_time_ms === null));

  /** What the draw will do, shown before it (ADR-0011 rule 1). */
  const preview = $derived(
    effectiveDrawType === 'All'
      ? t('lottning.preview.all', { count: namedRunners.length, class: selectedClassName })
      : t('lottning.preview.late', { count: lateEntrants.length, class: selectedClassName })
  );

  function summaryOf(res: LottningResult, className: string): string {
    const head = t('lottning.done', { count: res.drawn, class: className });
    if (res.restarted === undefined) return head;
    return `${head} ${t('lottning.donePursuit', {
      restarted: res.restarted,
      without: res.without_result ?? 0,
    })}`;
  }

  /** override: the reason to draw despite a start clash. */
  async function submitDraw(override?: string): Promise<void> {
    if (!selectedClassId || resultsHold) return;
    // No confirmation: the draw is undone from the history (ADR-0011 rule 2).
    const hadList = startList.length > 0;
    follow = true;
    drawTries++;
    submitting = true;
    error = null;
    redrawn = false;
    refusal = null;
    done = null;
    closingMove = null;
    firstControl = null;
    // Everything the draw uses is read now, before the first await: the
    // form is disabled while it runs, and a change made meanwhile must not
    // reach this draw.
    const classId = selectedClassId;
    const className = selectedClassName;
    const mode = drawMode;
    // The class's bib numbering, renumbered after a whole-class draw.
    const bibs = classInfo?.id === classId && classInfo.bib_base != null ? classInfo : null;
    const settings = {
      drawType: effectiveDrawType,
      firstStartHHMM,
      restartHHMM,
      intervalSec: intervalSec ?? 0,
      vacantSlots: vacantSlots ?? 0,
      vacantPosition,
      bestFirst,
      maxBehindMin: maxBehindMin ?? 0,
      scale: scale || 1,
    };
    const groups =
      mode === 'Seeded'
        ? seedGroupsFromInput(
            classRunners.map((r) => r.id),
            seedTyped
          )
        : null;
    try {
      if (mode === 'Seeded') {
        if (groups === null) {
          error = t('lottning.err.seedInvalid');
          return;
        }
        await putSeeding(competitionId, classId, groups);
      }
      // Fetched now: the offset may have been corrected since the list loaded.
      const c = await fetchCompetitionClock(competitionId);
      const body = buildLottningBody({
        mode,
        drawType: settings.drawType,
        firstStartMs: hhmmToMs(settings.firstStartHHMM, c),
        intervalSec: settings.intervalSec,
        vacantSlots: settings.vacantSlots,
        vacantPosition: settings.vacantPosition,
        bestFirst: settings.bestFirst,
        restartMs: hhmmToMs(settings.restartHHMM, c),
        maxBehindMin: settings.maxBehindMin,
        scale: settings.scale,
      });
      const res = await postLottning(
        competitionId,
        classId,
        override === undefined
          ? body
          : { ...body, allowStartClash: true, startClashReason: override }
      );
      done = summaryOf(res, className);
      closingMove = closingMoved(res);
      firstControl = firstControlWarning(res);
      clashReason = '';
      // A whole-class draw changes the start order: the class's bibs follow it.
      if (settings.drawType === 'All' && bibs !== null) {
        try {
          await postBibs(competitionId, classId, {
            bib_prefix: bibs.bib_prefix,
            bib_base: bibs.bib_base!,
          });
        } catch (e) {
          const bib = bibTakenOf(e);
          error = bib !== null ? t('lottning.bibs.err.taken', { bib }) : plainError(e);
        }
      }
      await loadStartList();
      // After the reloads: the undo link must not target the previous draw.
      redrawn = hadList && settings.drawType === 'All';
    } catch (e) {
      const r = refusalOf(e, className);
      // One code from the edge; the flag says which of the two reasons holds.
      refusal =
        r.key === 'lottning.drawHint.freeStart' && freeStartRequired
          ? { key: 'lottning.drawHint.required' }
          : r;
    } finally {
      submitting = false;
      void showProblem();
    }
  }

  const refusalText = $derived.by(() => {
    const r: Refusal | null = refusal;
    if (r === null) return '';
    return t(r.key, {
      ...r.vars,
      ...(r.fieldKey !== undefined ? { field: t(r.fieldKey) } : {}),
    });
  });

  async function saveMaxTime(): Promise<void> {
    if (!classLoaded) return;
    const classId = selectedClassId;
    const sec = parseMaxTime(maxTimeInput);
    if (sec === 'invalid') {
      // Only the field error: no note of an older save next to it.
      maxInvalid = true;
      maxSave.reset();
      maxLocked = false;
      maxSaveGen++;
      return;
    }
    maxInvalid = false;
    maxLocked = false;
    const mine = ++maxSaveGen;
    await maxSave.run(
      saveClassSetting(classId, 'maxTimeSec', sec, maxTimeStored ?? null, (saved) => {
        if (classId === selectedClassId) {
          maxTimeStored = saved;
          // Shown as mm:ss, unless more was typed meanwhile.
          if (parseMaxTime(maxTimeInput) === saved) maxTimeInput = formatMaxTime(saved);
        }
      }).catch((e: unknown) => {
        if (mine === maxSaveGen)
          maxLocked =
            e instanceof ApiError &&
            (e.body as { error?: string } | null)?.error === 'max_time_locked';
        throw e;
      }),
      { error: t('lottning.maxTimeFailed') }
    );
  }

  /** The selected class has no timing (no times/places shown). */
  const selectedNoTiming = $derived(
    classes.find((c) => c.id === selectedClassId)?.no_timing ?? false
  );
  /** Which start the selected class's times run from. */
  const selectedStartMethod = $derived<StartMethod>(
    classes.find((c) => c.id === selectedClassId)?.start_method ?? 'auto'
  );
  /** The three answers; `auto` is only ever stored by older competitions. */
  const START_CHOICES = ['start_time', 'start_punch', 'free_start'] as const;
  /** The rule flags belong to the class shown, not the one before a switch. */
  const ruleClass = $derived.by(() => {
    const c = lottClass;
    return c !== null && c.id === selectedClassId ? c : null;
  });
  const freeStartBanned = $derived(ruleClass?.free_start_banned === true);
  const freeStartRequired = $derived(ruleClass?.free_start_required === true);
  const startChoiceDisabled = (m: (typeof START_CHOICES)[number]): boolean =>
    m === 'free_start' ? freeStartBanned : freeStartRequired;
  /** The rule text under the group: why an answer is closed, or (in the
   * error style) that the stored answer breaks the rule. */
  const startRule = $derived.by(() => {
    if (freeStartBanned)
      return { key: 'lottning.startChoice.banned', conflict: selectedStartMethod === 'free_start' };
    if (freeStartRequired)
      return {
        key: 'lottning.startChoice.required',
        conflict: selectedStartMethod !== 'free_start',
      };
    return null;
  });
  /** Free start keeps start times that already exist (as a fallback). */
  const hasStartTimes = $derived(classRunners.some((r) => r.start_time_ms !== null));
  /** Lotta waits for a drawn answer: free start has no start list to make. */
  const drawBlockedKey = $derived(
    freeStartRequired
      ? 'lottning.drawHint.required'
      : selectedStartMethod === 'free_start'
        ? 'lottning.drawHint.freeStart'
        : null
  );
  const startNote = $derived.by(() => {
    const c = ruleClass;
    return c === null ? null : startOrderNote({ ...c, start_method: selectedStartMethod });
  });

  /** The class settings saved from this form; each decides how the class
   * is timed or placed. */
  type ClassSettings = {
    start_method: StartMethod;
    no_timing: boolean;
    hidden: boolean;
    maxTimeSec: number | null;
  };
  /** One save at a time per class and setting (ui/saveQueue.ts): a choice
   * made while one saves waits and goes out next, so the edge always ends on
   * the newest. `newest` counts the saves; only the newest may change what
   * the screen shows. Dropped when idle, so the next save starts from the
   * stored value. */
  const settingSaves = new Map<
    string,
    { queue: SaveQueue<Partial<ClassSettings>>; newest: number; pending: number }
  >();

  /** Save one setting of a class; the PATCH carries only that setting.
   * `settled` runs for the newest save of that setting only, with the value
   * the server last confirmed. Rejects if this save failed. */
  function saveClassSetting<K extends keyof ClassSettings>(
    id: string,
    key: K,
    value: ClassSettings[K],
    stored: ClassSettings[K],
    settled: (saved: ClassSettings[K], ok: boolean) => void
  ): Promise<void> {
    const k = `${id}:${key}`;
    let s = settingSaves.get(k);
    if (s === undefined) {
      // The competition is taken now, not when a queued save goes out.
      const comp = competitionId;
      s = {
        queue: createSaveQueue<Partial<ClassSettings>>({ [key]: stored }, (change) =>
          patchClass(comp, id, change)
        ),
        newest: 0,
        pending: 0,
      };
      settingSaves.set(k, s);
    }
    const entry = s;
    const mine = ++entry.newest;
    entry.pending++;
    const finish = (ok: boolean): void => {
      if (--entry.pending === 0) settingSaves.delete(k);
      if (mine === entry.newest) settled(entry.queue.saved[key] as ClassSettings[K], ok);
    };
    return entry.queue.save({ [key]: value }).then(
      () => finish(true),
      (e: unknown) => {
        finish(false);
        throw e;
      }
    );
  }

  /** The box and the select keep the user's choice in the DOM, so a failed
   * newest save puts the stored value back on the class still shown. */
  function saveNoTiming(box: HTMLInputElement): void {
    if (!selectedClassId) return;
    const id = selectedClassId;
    const stored = classes.find((c) => c.id === id)?.no_timing ?? false;
    void noTimingSave.run(
      saveClassSetting(id, 'no_timing', box.checked, stored, (saved, ok) => {
        classes = classes.map((c) => (c.id === id ? { ...c, no_timing: saved } : c));
        if (!ok && id === selectedClassId) box.checked = saved;
      }),
      { error: t('lottning.noTimingFailed') }
    );
  }

  /** Dölj klassen: kept off Liveresultat. */
  function saveHidden(box: HTMLInputElement): void {
    if (!selectedClassId) return;
    const id = selectedClassId;
    const stored = classes.find((c) => c.id === id)?.hidden ?? false;
    void hiddenSave.run(
      saveClassSetting(id, 'hidden', box.checked, stored, (saved, ok) => {
        classes = classes.map((c) => (c.id === id ? { ...c, hidden: saved } : c));
        if (!ok && id === selectedClassId) box.checked = saved;
      }),
      { error: t('lottning.noTimingFailed') }
    );
  }

  /** The 409s the rules answer a start choice with, in plain words. */
  function startRefusalText(e: unknown): string | null {
    const code = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
    if (code === 'free_start_forbidden') return t('lottning.startChoice.banned');
    if (code === 'free_start_required') return t('lottning.startChoice.required');
    return null;
  }

  let startGroupEl: HTMLFieldSetElement | undefined = $state();

  function saveStartMethod(value: StartMethod): void {
    if (!selectedClassId) return;
    const id = selectedClassId;
    let why = t('lottning.startChoice.failed');
    void startSave.run(
      saveClassSetting(id, 'start_method', value, selectedStartMethod, (saved, ok) => {
        classes = classes.map((c) => (c.id === id ? { ...c, start_method: saved } : c));
        // The DOM keeps the clicked radio when the stored answer did not change.
        if (!ok && id === selectedClassId)
          for (const r of startGroupEl?.querySelectorAll<HTMLInputElement>('input') ?? [])
            r.checked = r.value === saved;
      }).catch((e: unknown) => {
        why = startRefusalText(e) ?? why;
        throw e;
      }),
      {
        get error() {
          return why;
        },
      }
    );
  }

  // --- SOFT TR 7.5.4: start place and bibs ---------------------------------

  /** The class fields shown belong to the selected class (not the one
   * before a class switch whose list is still loading). */
  const classLoaded = $derived(classInfo !== null && classInfo.id === selectedClassId);

  async function saveStartName(): Promise<void> {
    if (!classLoaded) return;
    try {
      await patchClass(competitionId, selectedClassId, {
        start_name: startNameInput.trim() || null,
      });
      await loadStartList();
    } catch (e) {
      error = plainError(e);
    }
  }

  let numbering = $state(false);
  async function assignBibs(): Promise<void> {
    if (!classLoaded) return;
    const bibBase = Number(bibBaseInput.trim());
    if (!/^\d+$/.test(bibBaseInput.trim()) || bibBase > 99999) {
      error = t('lottning.bibs.err.base');
      return;
    }
    const prefix = bibPrefix.trim() || null;
    numbering = true;
    error = null;
    done = null;
    try {
      const res = await postBibs(competitionId, selectedClassId, {
        bib_prefix: prefix,
        bib_base: bibBase,
      });
      done = t('lottning.bibs.done', { count: res.numbered, first: `${prefix ?? ''}${bibBase}` });
      await loadStartList();
    } catch (e) {
      const bib = bibTakenOf(e);
      error = bib !== null ? t('lottning.bibs.err.taken', { bib }) : plainError(e);
    } finally {
      numbering = false;
    }
  }

  /** The bib column shows once the class is numbered or a runner has one. */
  const showBibs = $derived(
    classInfo?.bib_base != null || startList.some((r) => r.bib !== null)
  );

  // --- per-runner start-time inline edit -----------------------------------

  function startEditTime(id: string, currentMs: number | null, bib: string | null): void {
    editingStartTime = { ...editingStartTime, [id]: msToHHMMSS(currentMs) };
    editingBib = { ...editingBib, [id]: bib ?? '' };
    clearRowError(id);
  }

  function clearRowError(id: string): void {
    const next = { ...rowError };
    delete next[id];
    rowError = next;
  }

  /** Enter saves and Escape cancels, in either input of the row. */
  function onRowKey(e: KeyboardEvent, id: string): void {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!savingStartTime[id]) void saveEditTime(id);
    } else if (e.key === 'Escape') {
      cancelEditTime(id);
    }
  }

  function cancelEditTime(id: string): void {
    const next = { ...editingStartTime };
    delete next[id];
    editingStartTime = next;
    const nextBib = { ...editingBib };
    delete nextBib[id];
    editingBib = nextBib;
    clearRowError(id);
  }

  async function saveEditTime(id: string): Promise<void> {
    const raw = editingStartTime[id] ?? '';
    clearRowError(id);
    const parts = raw.split(':').map(Number);
    let newSec: number | null = null;
    if (parts.length >= 2) {
      const h = parts[0] ?? 0;
      const m = parts[1] ?? 0;
      const s = parts[2] ?? 0;
      if (Number.isNaN(h) || Number.isNaN(m) || Number.isNaN(s)) {
        rowError = { ...rowError, [id]: t('lottning.invalidTime') };
        return;
      }
      newSec = h * 3600 + m * 60 + s;
    }
    if (newSec === null) { cancelEditTime(id); return; }
    const runner = startList.find((r) => r.id === id);
    const bib = (editingBib[id] ?? '').trim();
    savingStartTime = { ...savingStartTime, [id]: true };
    try {
      if (runner !== undefined && bib !== (runner.bib ?? '')) {
        try {
          await editCompetitorProfile(id, { bib: bib || null });
        } catch (e) {
          const taken = bibTakenOf(e);
          rowError = {
            ...rowError,
            [id]: taken !== null ? t('lottning.bibs.err.takenOne', { bib: taken }) : plainError(e),
          };
          return;
        }
      }
      // An unchanged time is not written: rebuilt from the competition date
      // it would move a start after midnight back a day.
      if (runner === undefined || raw !== msToHHMMSS(runner.start_time_ms)) {
        const { date, offsetMin } = await fetchCompetitionClock(competitionId);
        const newMs = clockToEpochMs(date, newSec, offsetMin);
        await patchCompetitorStartTime(competitionId, id, newMs);
      }
      // Refresh the start list
      await loadStartList();
      cancelEditTime(id);
    } catch (e) {
      rowError = { ...rowError, [id]: plainError(e) };
    } finally {
      const next = { ...savingStartTime };
      delete next[id];
      savingStartTime = next;
    }
  }

  const selectedClass = $derived(classes.find((c) => c.id === selectedClassId) ?? null);
  /** The selected class's kind as stored; a name guess is not confirmed. */
  const selectedKindStatus = $derived(
    selectedClass === null
      ? null
      : kindStatus({
          class_id: selectedClass.id,
          name: selectedClass.name,
          class_kind: selectedClass.class_kind ?? null,
          age_class: selectedClass.age_class ?? null,
          class_kind_source: selectedClass.class_kind_source ?? null,
          suggestion: null,
        })
  );
  const MODE_KEYS: Record<DrawMode, string> = {
    SOFT: 'lottning.soft',
    Simultaneous: 'lottning.simultaneous',
    Seeded: 'lottning.seeded',
    Pursuit: 'lottning.pursuit',
    ReversePursuit: 'lottning.reversePursuit',
  };
  const classNames = $derived(Object.fromEntries(classes.map((c) => [c.id, c.name])));
  $effect(() => {
    if (fields.seeding || fields.pursuit) moreOpen = true;
  });

  /** The link after a draw: scroll to the history's newest entry. */
  function showHistory(e: MouseEvent): void {
    e.preventDefault();
    historyEl?.focus({ preventScroll: true });
    const row = historyEl?.querySelector('[data-testid="history-row"]') ?? historyEl;
    row?.scrollIntoView({ block: 'center' });
  }

  // What stopped a draw sits at the end of a long form, far from the sticky
  // button that was pressed: bring it, and the fix it holds, into view above
  // the button (ADR-0011 rule 1). Then follow it as the refusal's class-kind
  // panel loads or the button row grows, until the user does something else.
  let follow = false;
  let drawTries = $state(0);
  // A failed reload comes before an error: its retry is what brings Lotta back.
  const problemEl = (): Element | null | undefined =>
    refusalEl ?? (loadError ? viewEl?.querySelector('.load-error') : null) ?? errorEl;
  async function showProblem(): Promise<void> {
    await tick();
    problemEl()?.scrollIntoView({ block: 'nearest' });
  }
  $effect(() => {
    void refusalH;
    void barH;
    if (follow) problemEl()?.scrollIntoView({ block: 'nearest' });
  });

  let barH = $state(0);
  // A field already inside the window but under the sticky button row is not
  // scrolled on focus by the browser; scroll-margin then lifts it clear. Only
  // for keyboard focus: a control moved under a pressed mouse loses the click.
  let byPointer = false;
  function clearOfBar(e: FocusEvent): void {
    const el = e.target as HTMLElement;
    if (!byPointer && !el.closest('.draw-btn-row')) el.scrollIntoView({ block: 'nearest' });
  }
  const infoHref = $derived(`/competition/${encodeURIComponent(competitionId)}/info`);
</script>

<svelte:window
  onpointerdown={() => {
    byPointer = true;
    follow = false;
  }}
  onkeydown={() => {
    byPointer = false;
    follow = false;
  }}
  onwheel={() => (follow = false)}
  ontouchmove={() => (follow = false)}
  onresize={() => (follow = false)}
/>

<div class="lottning" data-testid="lottning-view" bind:this={viewEl}>
  <header class="lottning-head">
    <h1>{t('lottning.title')}</h1>
  </header>

  {#if loadError}
    <LoadError message={t('lottning.loadError')} onretry={retryLoad} />
  {/if}

  <div class="lottning-body">
  <div class="lottning-form" style:--bar-h="{barH}px" onfocusin={clearOfBar}>
    <!-- The draw's settings, locked while a draw runs -->
    <fieldset
      class="draw-settings"
      disabled={submitting || uploading}
      data-testid="lottning-settings"
    >
      <!-- Class selector -->
      <Field label={t('common.class')} htmlFor="lottning-class">
        <Select
          id="lottning-class"
          bind:value={selectedClassId}
          onchange={onClassSelect}
          data-testid="lottning-class-select"
        >
          {#each classes as klass (klass.id)}
            <option value={klass.id}>{klass.name}</option>
          {/each}
        </Select>
      </Field>

      <!-- How the class starts: one choice, three answers (ADR-0012). Keyed on
           the class: the DOM keeps a clicked choice, so it must not carry over. -->
      {#key selectedClassId}
      <fieldset
        class="radio-group"
        bind:this={startGroupEl}
        disabled={!selectedClassId}
        aria-describedby="lottning-start-method-rule"
        data-testid="lottning-start-method"
      >
        <legend>{t('lottning.startChoice')}</legend>
        {#each START_CHOICES as m (m)}
          <label class="choice-row">
            <input
              type="radio"
              name="lottning-start-method"
              value={m}
              checked={selectedStartMethod === m}
              disabled={startChoiceDisabled(m)}
              aria-describedby="lottning-start-{m}-desc"
              onchange={() => saveStartMethod(m)}
              data-testid="lottning-start-{m}"
            />
            <span>
              {t(`lottning.startChoice.${m}`)}
              <span class="hint" id="lottning-start-{m}-desc"
                >{t(`lottning.startChoice.${m}.desc`)}</span
              >
            </span>
          </label>
        {/each}
        <div id="lottning-start-method-rule">
          {#if selectedStartMethod === 'auto' && selectedClassId}
            <p class="hint" data-testid="lottning-start-method-none">
              {t('lottning.startChoice.none')}
            </p>
          {/if}
          {#if startRule !== null}
            <p
              class={startRule.conflict ? 'rule-err' : 'hint'}
              data-testid="lottning-start-method-rule"
              data-conflict={startRule.conflict}
            >
              {#if startRule.conflict}<Icon name="alert-triangle" />{/if}
              <span>{t(startRule.key)}</span>
            </p>
            <HelpTip
              id="lottning-start-help"
              tr={startRule.key.endsWith('banned') ? 'TR 7.4.2' : 'TR 7.4.3'}
              text={t(startRule.key.endsWith('banned') ? 'help.startBanned' : 'help.startRequired')}
            />
          {/if}
          {#if selectedStartMethod === 'free_start' && hasStartTimes}
            <p class="hint" data-testid="lottning-start-method-keep">
              {t('lottning.startChoice.keepTimes')}
            </p>
          {/if}
          {#if raceStarted}
            <p class="hint" data-testid="lottning-start-method-running">
              {t('lottning.startChoice.running')}
            </p>
          {/if}
        </div>
      </fieldset>
      {/key}
      <div class="max-time-state" data-testid="lottning-start-method-note">
        <SavedNote state={startSave.state} error={startSave.error} />
      </div>

      <!-- What the SOFT rules read: class kind (TR 3.4.2) and level (TR 3.3.1) -->
      {#if selectedClass !== null && selectedKindStatus !== null}
        <div class="context">
          <p class="kind" data-testid="lottning-class-kind" data-status={selectedKindStatus}>
            <span class="kind-line"
              >{t('lottning.kindLine', {
                kind: selectedClass.class_kind
                  ? t(`classKinds.kind.${selectedClass.class_kind}`)
                  : '–',
              })}</span
            >
            <span>
              {t(`classKinds.status.${selectedKindStatus}`)} ·
              <a href={`${infoHref}#klasser`}
                >{t(
                  selectedKindStatus === 'eventor' || selectedKindStatus === 'operator'
                    ? 'lottning.changeKindLink'
                    : 'lottning.confirmKindLink'
                )}</a
              >
            </span>
          </p>
          <p data-testid="lottning-level">
            {t('info.level.label')}:
            <strong>{level === null ? t('info.level.none') : t(`info.level.${level}`)}</strong>
            <a href={infoHref}>{t('lottning.changeLevelLink')}</a>
          </p>
          {#if startNote !== null}
            <p
              class:warn={startNote.key !== 'lottning.freeStartNote'}
              data-testid="lottning-start-note"
            >
              {t(startNote.key, startNote.vars)}
            </p>
          {/if}
        </div>
      {/if}

      <!-- Draw mode -->
      <Field label={t('lottning.mode')} htmlFor="lottning-mode">
        <Select id="lottning-mode" bind:value={drawMode} data-testid="lottning-mode-select">
          {#each DRAW_MODES as m (m)}
            <option value={m}>{t(MODE_KEYS[m])}</option>
          {/each}
        </Select>
      </Field>

      <!-- Whole class or late entrants only (SOFT TR 7.5.7, 7.5.8) -->
      {#if startList.length > 0 && lateEntrantsAllowed(drawMode)}
        <fieldset class="radio-group" data-testid="lottning-draw-type">
          <legend>{t('lottning.drawType')}</legend>
          {#each DRAW_TYPES as dt (dt)}
            <label class="radio-row">
              <input type="radio" name="lottning-draw-type" value={dt} bind:group={drawType} />
              <span>{t(`lottning.drawType.${dt}`)}</span>
            </label>
          {/each}
        </fieldset>
      {/if}

      <!-- First start time -->
      {#if fields.firstStart}
        <Field
          label={t(fields.pursuit ? 'lottning.firstStartPursuit' : 'lottning.firstStart')}
          htmlFor="lottning-first-start"
        >
          <Input
            id="lottning-first-start"
            type="time"
            bind:value={firstStartHHMM}
            data-testid="lottning-first-start"
          />
        </Field>
      {/if}

      <!-- Interval (hidden for Simultaneous) -->
      {#if fields.interval}
        <Field
          label={t('lottning.interval')}
          htmlFor="lottning-interval"
          {...!fields.firstStart
            ? { hint: t('lottning.intervalLateHint') }
            : fields.pursuit
              ? { hint: t('lottning.intervalPursuitHint') }
              : distance !== null
                ? { hint: t(`lottning.intervalNorm.${distance}`) }
                : {}}
        >
          <Input
            id="lottning-interval"
            type="number"
            min="0"
            bind:value={intervalSec}
            oninput={() => (intervalTouched = true)}
            data-testid="lottning-interval"
          />
        </Field>
      {/if}

      <!-- Vacant slots and where they go -->
      {#if fields.vacancies}
        <Field label={t('lottning.vacants')} htmlFor="lottning-vacants">
          <Input
            id="lottning-vacants"
            type="number"
            min="0"
            bind:value={vacantSlots}
            data-testid="lottning-vacants"
          />
        </Field>
        {#if vacantSlots > 0}
          <Field label={t('lottning.vacantPosition')} htmlFor="lottning-vacant-position">
            <Select
              id="lottning-vacant-position"
              bind:value={vacantPosition}
              data-testid="lottning-vacant-position"
            >
              {#each VACANT_POSITIONS as vp (vp)}
                <option value={vp}>{t(`lottning.vacantPosition.${vp}`)}</option>
              {/each}
            </Select>
          </Field>
        {/if}
      {/if}

    </fieldset>

    <!-- Max time -->
    <Field
      label={t('lottning.maxTime')}
      hint={t('lottning.maxTimeHint')}
      htmlFor="lottning-max-time"
    >
      <div class="max-time-row">
        <Input
          id="lottning-max-time"
          type="text"
          placeholder="60:00"
          bind:value={maxTimeInput}
          disabled={!classLoaded}
          oninput={() => (maxInvalid = false)}
          aria-invalid={maxInvalid ? 'true' : undefined}
          aria-describedby={maxInvalid ? 'lottning-max-time-error' : undefined}
          data-testid="lottning-max-time"
        />
        <Button
          variant="secondary"
          onclick={saveMaxTime}
          disabled={!classLoaded}
          data-testid="lottning-max-time-save"
        >
          {t('info.save')}
        </Button>
      </div>
      {#if maxInvalid}
        <p class="err" role="alert" id="lottning-max-time-error" data-testid="lottning-max-time-error">
          {t('lottning.maxTimeInvalid')}
        </p>
      {/if}
      <div class="max-time-state" data-testid="lottning-max-time-note">
        <SavedNote
          state={maxSave.state}
          error={maxLocked ? t('lottning.maxTimeLocked') : maxSave.error}
        />
        {#if maxLocked}
          <HelpTip id="lottning-max-time-locked" tr="TR 4.21.2" text={t('help.maxTimeLocked')} />
        {/if}
        {#if maxTimeStored === null && maxSave.state !== 'error'}
          <span class="muted">{t('lottning.maxTimeNone')}</span>
        {/if}
      </div>
    </Field>

    <!-- Class without timing -->
    {#key selectedClassId}
    <label class="check-row">
      <input
        type="checkbox"
        checked={selectedNoTiming}
        disabled={!selectedClassId}
        onchange={(e) => saveNoTiming(e.currentTarget)}
        data-testid="lottning-no-timing"
      />
      <span>{t('lottning.noTiming')}</span>
    </label>
    {/key}
    <div class="max-time-state" data-testid="lottning-no-timing-note">
      <SavedNote state={noTimingSave.state} error={noTimingSave.error} />
    </div>

    <!-- Not sent to Liveresultat; Eventor keeps it -->
    {#key selectedClassId}
    <label class="check-row">
      <input
        type="checkbox"
        checked={classes.find((c) => c.id === selectedClassId)?.hidden ?? false}
        disabled={!selectedClassId}
        onchange={(e) => saveHidden(e.currentTarget)}
        aria-describedby="lottning-hidden-hint"
        data-testid="lottning-hidden"
      />
      <span>{t('lottning.hidden')}</span>
    </label>
    {/key}
    <p class="muted small" id="lottning-hidden-hint" data-testid="lottning-hidden-hint">
      {t('lottning.hiddenHint')}
    </p>
    <div class="max-time-state" data-testid="lottning-hidden-note">
      <SavedNote state={hiddenSave.state} error={hiddenSave.error} />
    </div>

    <!-- The rarely used fields: seeding, pursuit, start place and bibs -->
    <details class="more" bind:open={moreOpen}>
      <summary>{t('lottning.moreOptions')}</summary>
      <div class="more-body">
      <fieldset class="draw-settings" disabled={submitting}>
      <!-- Seeding groups (SOFT TR 7.4.5) -->
      {#if fields.seeding}
        <fieldset class="group" data-testid="lottning-seeding">
          <legend>{t('lottning.seeding')}</legend>
          <p class="hint">{t('lottning.seedingHint')}</p>
          <label class="check-row">
            <input type="checkbox" bind:checked={bestFirst} data-testid="lottning-best-first" />
            <span>{t('lottning.bestFirst')}</span>
          </label>
          {#if namedRunners.length === 0}
            <p class="hint">{t('lottning.seedingEmpty')}</p>
          {:else}
            <table class="start-table seed-table">
              <thead>
                <tr>
                  <th>{t('runners.addSheet.nameLabel')}</th>
                  <th>{t('runners.addSheet.clubLabel')}</th>
                  <th>{t('lottning.seedGroup')}</th>
                </tr>
              </thead>
              <tbody>
                {#each namedRunners as r (r.id)}
                  <tr>
                    <td>{r.name}</td>
                    <td class="col-club">{r.club ?? '–'}</td>
                    <td>
                      <input
                        class="seed-input"
                        type="text"
                        inputmode="numeric"
                        aria-label={t('lottning.seedGroupFor', { name: r.name })}
                        value={seedTyped[r.id] ?? ''}
                        oninput={(e) => {
                          seedTyped = { ...seedTyped, [r.id]: e.currentTarget.value };
                        }}
                        data-testid="lottning-seed-input"
                      />
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        </fieldset>
      {/if}

      <!-- Pursuit and reverse pursuit (SOFT TR 7.4.1) -->
      {#if fields.pursuit}
        <fieldset class="group" data-testid="lottning-pursuit">
          <legend>{t('lottning.pursuitSettings')}</legend>
          <p class="hint">{t('lottning.pursuitHint')}</p>
          <PreviousResultsUpload
          {competitionId}
          className={selectedClassName}
          loaded={previousResults?.classId === selectedClassId ? previousResults : null}
          onstatus={(st) => (resultsStatus = st)}
          onuploaded={() => loadStartList()}
        />
          <Field label={t('lottning.restart')} htmlFor="lottning-restart">
            <Input
              id="lottning-restart"
              type="time"
              bind:value={restartHHMM}
              data-testid="lottning-restart"
            />
          </Field>
          <Field label={t('lottning.maxBehind')} htmlFor="lottning-max-behind">
            <Input
              id="lottning-max-behind"
              type="number"
              min="1"
              bind:value={maxBehindMin}
              data-testid="lottning-max-behind"
            />
          </Field>
          <Field label={t('lottning.scale')} hint={t('lottning.scaleHint')} htmlFor="lottning-scale">
            <Input
              id="lottning-scale"
              type="number"
              min="0.1"
              max="10"
              step="0.1"
              bind:value={scale}
              data-testid="lottning-scale"
            />
          </Field>
        </fieldset>
      {/if}

      </fieldset>

    <!-- SOFT TR 7.5.4: start place and bibs -->
    <Field label={t('lottning.startName')} hint={t('lottning.startNameHint')} htmlFor="lottning-start-name">
      <div class="max-time-row">
        <Input
          id="lottning-start-name"
          type="text"
          placeholder="Start 1"
          bind:value={startNameInput}
          disabled={!classLoaded}
          data-testid="lottning-start-name"
        />
        <Button variant="secondary" onclick={saveStartName} disabled={!classLoaded} data-testid="lottning-start-name-save">
          {t('info.save')}
        </Button>
      </div>
    </Field>

    <fieldset class="group" data-testid="lottning-bibs">
      <legend>{t('lottning.bibs.legend')}</legend>
      <p class="hint">{t('lottning.bibs.hint')}</p>
      <div class="bib-row">
        <Field label={t('lottning.bibs.prefix')} htmlFor="lottning-bib-prefix">
          <Input id="lottning-bib-prefix" type="text" maxlength={8} bind:value={bibPrefix} disabled={!classLoaded} data-testid="lottning-bib-prefix" />
        </Field>
        <Field label={t('lottning.bibs.base')} htmlFor="lottning-bib-base">
          <Input id="lottning-bib-base" type="text" inputmode="numeric" placeholder="101" bind:value={bibBaseInput} disabled={!classLoaded} data-testid="lottning-bib-base" />
        </Field>
      </div>
      <div class="bib-btn-row">
        <Button
          variant="secondary"
          onclick={() => void assignBibs()}
          disabled={numbering || !classLoaded || startList.length === 0}
          data-testid="lottning-bibs-assign"
        >
          {t('lottning.bibs.assign')}
        </Button>
      </div>
    </fieldset>
      </div>
    </details>

    {#if error}
      <!-- A new node per press, so a repeated error is announced again. -->
      {#key drawTries}
        <p class="err" role="alert" bind:this={errorEl}>{error}</p>
      {/key}
    {/if}

    {#if refusal !== null}
      <div
        class="refusal"
        role="alert"
        data-testid="lottning-refusal"
        bind:this={refusalEl}
        bind:clientHeight={refusalH}
      >
        <p class="err">{refusalText}</p>
        {#if refusal.fix === 'class_kind' && selectedClassId}
          <ClassKindsPanel
            {competitionId}
            onlyClassId={selectedClassId}
            onSaved={() => void onKindSaved()}
          />
        {:else if refusal.fix === 'start_clash'}
          <Field label={t('lottning.startClash.reason')} htmlFor="lottning-clash-reason">
            <Input
              id="lottning-clash-reason"
              type="text"
              maxlength={500}
              bind:value={clashReason}
              data-testid="lottning-clash-reason"
            />
          </Field>
          <Button
            variant="secondary"
            onclick={() => void submitDraw(clashReason.trim())}
            disabled={submitting || clashReason.trim() === ''}
            data-testid="lottning-clash-override"
          >
            {t('lottning.startClash.override')}
          </Button>
        {:else if refusal.fix === 'level'}
          <a href={infoHref} data-testid="lottning-set-level">{t('lottning.setLevelLink')}</a>
        {/if}
      </div>
    {/if}

    <!-- Every clash minute, so it can be long: in the form, not the sticky row. -->
    {#if firstControl !== null}
      <p class="warn" role="status" data-testid="lottning-first-control">
        {t('lottning.firstControlWarning', { clashes: firstControl })}
      </p>
    {/if}

    <!-- Draw button — label changes based on whether a start list exists.
         What it will do and what it did sit beside it (ADR-0011 rule 1). -->
    <div class="draw-btn-row" bind:clientHeight={barH}>
      <div class="draw-status">
        {#if done !== null}
          <p class="done" role="status" data-testid="lottning-done">{done}</p>
        {/if}
        {#if redrawn && historyLoadedKey >= historyKey}
          <p class="done" role="status" data-testid="lottning-redrawn">
            {t('lottning.redrawn')}
            <a href="#lottning-history" onclick={showHistory}>{t('lottning.redrawnUndo')}</a>
          </p>
        {/if}
        {#if closingMove !== null && clock !== null}
          <p class="warn" role="status" data-testid="lottning-closing-moved">
            {t('lottning.closingMoved', {
              from: clockHmLabel(closingMove.from, clock),
              to: clockHmLabel(closingMove.to, clock),
            })}
          </p>
        {/if}
        {#if selectedClassId && startListLoaded}
          <p class="preview" data-testid="lottning-preview">{preview}</p>
        {/if}
      </div>
      <Button
        variant="primary"
        onclick={() => void submitDraw()}
        disabled={submitting ||
          resultsHold ||
          drawBlockedKey !== null ||
          !selectedClassId ||
          !startListLoaded}
        {...resultsHold
          ? {
              disabledHint: t(
                resultsStatus === 'failed' ? 'lottning.resultsFailed' : 'lottning.waitResults'
              ),
            }
          : drawBlockedKey !== null
            ? { disabledHint: t(drawBlockedKey) }
            : {}}
        data-testid="lottning-draw-btn"
      >
        {submitting
          ? '…'
          : effectiveDrawType !== 'All'
            ? t('lottning.drawLate')
            : startList.length > 0
              ? t('lottning.redraw')
              : t('lottning.draw')}
      </Button>
      <span class="bar-cover" aria-hidden="true"></span>
    </div>
  </div>

  <div class="lottning-side">
  <!-- Recent start-time changes with undo (ADR-0011 rule 2) -->
  <div id="lottning-history" class="history-anchor" tabindex="-1" bind:this={historyEl}>
    <StartTimeHistory
      {competitionId}
      {classNames}
      refreshKey={historyKey}
      onLoaded={(key) => (historyLoadedKey = Math.max(historyLoadedKey, key))}
      onUndone={() => {
        redrawn = false;
        void loadStartList();
      }}
    />
  </div>

  <!-- Start list result table -->
  {#if startListLoaded && startList.length > 0}
    <section class="start-list" data-testid="lottning-start-list">
      <h2 class="start-list-heading">
        {t('lottning.drawn', { count: startList.length })}
      </h2>
      {#if classInfo?.start_name || classInfo?.course_length_m != null}
        <p class="class-info" data-testid="lottning-class-info">
          {[
            classInfo?.start_name ? t('lottning.classInfo.startName', { name: classInfo.start_name }) : null,
            classInfo?.course_length_m != null
              ? t('lottning.classInfo.length', { length: classInfo.course_length_m })
              : null,
          ]
            .filter((x) => x !== null)
            .join(' · ')}
        </p>
      {/if}
      <table class="start-table" data-testid="lottning-table">
        <thead>
          <tr>
            <th class="col-pos">#</th>
            {#if showBibs}
              <th class="col-bib">{t('lottning.bibs.col')}</th>
            {/if}
            <th class="col-name">{t('runners.addSheet.nameLabel')}</th>
            <th class="col-club">{t('runners.addSheet.clubLabel')}</th>
            <th class="col-start">{t('common.startTime')}</th>
            <th class="col-edit"></th>
          </tr>
        </thead>
        <tbody>
          {#each startList as runner, i (runner.id)}
            <tr data-testid="lottning-row">
              <td class="col-pos mono">{i + 1}</td>
              {#if showBibs}
                <td class="col-bib mono" data-testid="lottning-bib">
                  {#if editingBib[runner.id] !== undefined}
                    <input
                      type="text"
                      class="bib-edit-input"
                      maxlength="16"
                      aria-label={t('lottning.bibs.col')}
                      value={editingBib[runner.id]}
                      oninput={(e) => { editingBib = { ...editingBib, [runner.id]: (e.currentTarget as HTMLInputElement).value }; }}
                      onkeydown={(e) => onRowKey(e, runner.id)}
                      data-testid="lottning-edit-bib-input"
                    />
                  {:else}
                    {runner.bib ?? '—'}
                  {/if}
                </td>
              {/if}
              <td class="col-name">
                {runner.name}
                {#if runner.marker || runner.seed_group !== null}
                  <span class="markers" data-testid="lottning-marker">
                    {[
                      runner.marker ? t(`lottning.marker.${runner.marker}`) : null,
                      runner.seed_group !== null
                        ? t('lottning.marker.seeded', { group: runner.seed_group })
                        : null,
                    ]
                      .filter((x) => x !== null)
                      .join(' · ')}
                  </span>
                {/if}
              </td>
              <td class="col-club">{runner.club ?? '—'}</td>
              <td class="col-start mono">
                {#if editingStartTime[runner.id] !== undefined}
                  {@const editVal = editingStartTime[runner.id] ?? ''}
                  <input
                    type="text"
                    class="time-edit-input"
                    value={editVal}
                    oninput={(e) => { editingStartTime = { ...editingStartTime, [runner.id]: (e.currentTarget as HTMLInputElement).value }; }}
                    onkeydown={(e) => onRowKey(e, runner.id)}
                    aria-label={t('common.startTime')}
                    data-testid="lottning-edit-time-input"
                  />
                {:else}
                  {msToHHMMSS(runner.start_time_ms)}
                {/if}
              </td>
              <td class="col-edit">
                {#if editingStartTime[runner.id] !== undefined}
                  <div class="edit-actions">
                    <Button
                      variant="secondary"
                      onclick={() => void saveEditTime(runner.id)}
                      disabled={savingStartTime[runner.id]}
                      data-testid="lottning-save-time"
                    >{t('info.save')}</Button>
                    <button
                      type="button"
                      class="edit-action-btn cancel"
                      onclick={() => cancelEditTime(runner.id)}
                      data-testid="lottning-cancel-time"
                    >{t('race.confirm.cancel')}</button>
                  </div>
                {:else}
                  <Button
                    variant="ghost"
                    onclick={() => startEditTime(runner.id, runner.start_time_ms, runner.bib)}
                    data-testid="lottning-edit-time-btn"
                  >{t('runners.row.edit')}</Button>
                {/if}
              </td>
            </tr>
            {#if rowError[runner.id] !== undefined}
              <tr class="row-error" data-testid="lottning-row-error-row">
                <td colspan={showBibs ? 6 : 5}>
                  <p class="err" role="alert" data-testid="lottning-row-error">{rowError[runner.id]}</p>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </section>
  {:else if startListLoaded && startList.length === 0}
    <p class="empty-hint" data-testid="lottning-empty">{t('lottning.emptyHint')}</p>
  {/if}
  </div>
  </div>
</div>

<style>
  .lottning {
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
    container-type: inline-size;
  }
  .lottning-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
  }
  .lottning-side {
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
    min-width: 0;
    max-width: 60rem;
  }
  .history-anchor:focus {
    outline: none;
  }
  /* Side by side once the screen itself is wide enough (the sidebar
     takes part of the window); the start list gets what the form does not need. */
  @container (min-width: 56rem) {
    .lottning-body {
      display: grid;
      grid-template-columns: min(40%, 26rem) minmax(0, 1fr);
      align-items: start;
    }
  }
  .lottning-head h1 {
    margin: 0;
    font-size: var(--fs-heading);
    font-weight: 600;
  }
  .lottning-form {
    --bar-h: 0px;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: var(--space-lg);
  }
  .max-time-row {
    display: flex;
    gap: var(--space-sm);
    align-items: stretch;
  }
  .max-time-row :global(.select),
  .max-time-row :global(input) {
    flex: 1;
  }
  .max-time-state {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    min-height: 20px;
  }
  .muted {
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
  .more summary {
    cursor: pointer;
    min-height: var(--hit);
    display: flex;
    align-items: center;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .more-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .kind-line {
    display: block;
    font-weight: 600;
  }
  .check-row {
    display: flex;
    align-items: center;
    min-height: var(--hit);
    gap: var(--space-xs);
  }
  .draw-settings {
    border: 0;
    margin: 0;
    padding: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .context {
    display: grid;
    gap: 2px;
  }
  .context p,
  .preview,
  .done,
  .warn {
    margin: 0;
    font-size: var(--fs-body);
  }
  .warn {
    color: var(--mp-fg);
    font-weight: 600;
  }
  .context a,
  .refusal a {
    color: var(--fg);
    text-decoration: underline;
    margin-left: var(--space-xs);
  }
  .radio-group,
  .group {
    /* A fieldset and its grid grow to the widest child by default; a phone
       has no room for the file chooser in Jaktstart. */
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: var(--space-sm) var(--space-md);
    margin: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xs);
  }
  .radio-group legend,
  .group legend {
    font-size: var(--fs-label);
    font-weight: 500;
    color: var(--fg-muted);
    padding: 0 4px;
  }
  .radio-row {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    min-height: var(--hit);
  }
  .choice-row {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    min-height: var(--hit);
    cursor: pointer;
  }
  .choice-row input {
    width: 24px;
    height: 24px;
    margin: 0;
    flex-shrink: 0;
  }
  .choice-row .hint {
    display: block;
  }
  .rule-err {
    display: flex;
    align-items: flex-start;
    gap: var(--space-xs);
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-label);
  }
  .hint {
    margin: 0;
    font-size: var(--fs-caption);
    color: var(--fg-muted);
  }
  .seed-input {
    width: 4.5rem;
    min-height: var(--hit);
    padding: 0 var(--space-sm);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  .refusal {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xs);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: var(--space-sm);
    background: var(--bg-sunken);
  }
  .refusal .err {
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .preview {
    font-weight: 600;
  }
  /* A focused field scrolls clear of the sticky button row, which sticks
     above the shell's bottom padding (--space-lg on a laptop). */
  .lottning-form :global(:is(input, select, textarea, button, a, summary)),
  .err,
  .refusal {
    scroll-margin-bottom: calc(var(--bar-h) + var(--space-lg) + var(--space-xs));
  }
  .draw-btn-row :global(:is(button, a)) {
    scroll-margin-bottom: 0;
  }
  .draw-btn-row {
    position: sticky;
    bottom: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-sm);
    margin-top: var(--space-xs);
    padding: var(--space-sm) 0;
    background: var(--bg-elev);
  }
  /* Covers the shell's bottom padding under the stuck row, where form text
     would otherwise scroll past; on the card's own padding when not stuck.
     Overlaps the row by 1px: at 125 % scaling the seam let a line of text through.
     An element, not ::after, so axe still checks the contrast of the row's text. */
  .bar-cover {
    position: absolute;
    top: calc(100% - 1px);
    left: 0;
    right: 0;
    height: calc(var(--space-lg) + 1px);
    background: var(--bg-elev);
  }
  .draw-status {
    flex: 1 1 12rem;
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .bib-btn-row {
    display: flex;
    justify-content: flex-end;
  }
  .err {
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-label);
  }
  .done a {
    color: var(--fg);
    text-decoration: underline;
  }
  .start-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    /* A row in edit can be wider than a phone or the column beside the form. */
    overflow-x: auto;
  }
  .start-list-heading {
    margin: 0;
    font-size: var(--fs-label);
    font-weight: 600;
    color: var(--fg-muted);
  }
  .start-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-body);
  }
  .start-table th,
  .start-table td {
    padding: 8px 10px;
    text-align: left;
    border-bottom: 1px solid var(--border);
  }
  .start-table th {
    font-size: var(--fs-label);
    font-weight: 600;
    color: var(--fg-muted);
    background: var(--bg-elev);
  }
  .start-table tr:last-child td {
    border-bottom: none;
  }
  .start-table tr:hover td {
    background: var(--bg-sunken);
  }
  .col-pos {
    width: 3rem;
    text-align: center;
  }
  .col-name {
    min-width: 8rem;
  }
  .markers {
    display: block;
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
  .col-bib {
    width: 4.5rem;
    white-space: nowrap;
  }
  .bib-edit-input {
    min-height: var(--hit);
    width: 4.5rem;
    font-family: var(--font-mono);
  }
  .bib-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-sm);
  }
  .class-info {
    margin: 0;
    font-size: var(--fs-body);
  }
  .col-club {
    color: var(--fg-muted);
  }
  .col-start {
    white-space: nowrap;
  }
  .col-edit {
    width: 6rem;
    text-align: right;
  }
  .mono {
    font-family: var(--font-mono);
    font-feature-settings: 'tnum' 1;
  }
  .row-error td {
    padding-top: 0;
  }
  .time-edit-input {
    min-height: var(--hit);
    width: 8rem;
    font-family: var(--font-mono);
  }
  .edit-actions {
    display: flex;
    gap: var(--space-xs);
    justify-content: flex-end;
  }
  .edit-action-btn {
    background: none;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    font: inherit;
    font-size: var(--fs-label);
    min-height: var(--hit);
    padding: 0 var(--space-sm);
    cursor: pointer;
    color: var(--fg);
  }
  .edit-action-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .empty-hint {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
</style>
