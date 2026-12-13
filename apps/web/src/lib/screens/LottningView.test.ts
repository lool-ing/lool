// Authored for lool. Not ported from upstream.
//
// Vitest coverage for LottningView: the "Så startar klassen" choice (ADR-0012:
// i18n keys, the client call, the rule text and the conflict), then the M1
// draw modes (pure body builder, and the mounted view with a routed fake
// fetch).

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import {
  buildLottningBody,
  closingMoved,
  firstControlWarning,
  refusalOf,
  startOrderNote,
  seedGroupsFromInput,
  visibleFields,
  type DrawForm,
} from './lottning.ts';
import { ApiError } from '../api/client.ts';

vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/competition/c1/lottning'), state: {} },
}));
const { goto } = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => ({ goto }));

describe('start method per class', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sv + en have the start choice keys with the agreed texts; the old select keys are gone', async () => {
    const sv = (await import('../i18n/sv.json')).default as Record<string, string>;
    const en = (await import('../i18n/en.json')).default as Record<string, string>;
    expect(sv['lottning.startChoice']).toBe('Så startar klassen');
    expect(sv['lottning.startChoice.start_time']).toBe('Lottad starttid');
    expect(sv['lottning.startChoice.start_punch']).toBe('Lottad starttid och startstämpling');
    expect(sv['lottning.startChoice.free_start']).toBe('Fri start med startstämpling');
    for (const k of Object.keys(sv).filter(
      (k) => k.startsWith('lottning.startChoice') || k.startsWith('lottning.drawHint')
    ))
      expect(en[k], `missing en key ${k}`).toBeTruthy();
    expect(Object.keys(sv).filter((k) => k.startsWith('lottning.startMethod'))).toEqual([]);
    expect(Object.keys(en).filter((k) => k.startsWith('lottning.startMethod'))).toEqual([]);
    expect(sv['lottning.ignoreStartPunch']).toBeUndefined();
  });

  it('patchClass sends start_method to the class PATCH route', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const { patchClass } = await import('../api/client.ts');
    await patchClass('comp-1', 'cls-1', { start_method: 'start_punch' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/competitions/comp-1/classes/cls-1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ start_method: 'start_punch' });
  });
});

// ---------------------------------------------------------------------------
// M1 draw modes: the POST body per mode, seeding groups, and a refused draw
// in plain Swedish with its confirm path (ADR-0011 rules 1 and 6).
// ---------------------------------------------------------------------------

const FORM: DrawForm = {
  mode: 'SOFT',
  drawType: 'All',
  firstStartMs: 1_000_000,
  intervalSec: 120,
  vacantSlots: 0,
  vacantPosition: 'Mixed',
  bestFirst: false,
  restartMs: 2_000_000,
  maxBehindMin: 30,
  scale: 1,
};

describe('M1 — draw body per mode (mirrors the edge LottningInput)', () => {
  it('a whole-class SOFT draw sends vacancies with their position only when there are any', () => {
    expect(buildLottningBody(FORM)).toEqual({
      mode: 'SOFT',
      firstStartMs: 1_000_000,
      intervalSec: 120,
    });
    expect(buildLottningBody({ ...FORM, vacantSlots: 2, vacantPosition: 'Last' })).toEqual({
      mode: 'SOFT',
      firstStartMs: 1_000_000,
      intervalSec: 120,
      vacantSlots: 2,
      vacantPosition: 'Last',
    });
  });

  it('SOFT TR 7.5.7/7.5.8: late entrants send drawType and no first start or vacancies', () => {
    expect(buildLottningBody({ ...FORM, drawType: 'RemainingVacant', vacantSlots: 3 })).toEqual({
      mode: 'SOFT',
      drawType: 'RemainingVacant',
      intervalSec: 120,
    });
  });

  it('SOFT TR 7.4.1: pursuit sends restart, max behind in seconds, no vacancies', () => {
    expect(buildLottningBody({ ...FORM, mode: 'ReversePursuit', vacantSlots: 2 })).toEqual({
      mode: 'ReversePursuit',
      firstStartMs: 1_000_000,
      intervalSec: 120,
      restartMs: 2_000_000,
      maxBehindSec: 1800,
    });
    expect(buildLottningBody({ ...FORM, mode: 'Pursuit', scale: 0.5 }).scale).toBe(0.5);
    expect(visibleFields('Pursuit', 'All')).toMatchObject({ vacancies: false, pursuit: true });
  });

  it('SOFT TR 7.4.5: seeded sends bestFirst; mass start sends interval 0', () => {
    expect(buildLottningBody({ ...FORM, mode: 'Seeded', bestFirst: true }).bestFirst).toBe(true);
    expect(buildLottningBody({ ...FORM, mode: 'Simultaneous' }).intervalSec).toBe(0);
  });

  it('seeding fields become groups, strongest first; bad input is refused', () => {
    expect(seedGroupsFromInput(['a', 'b', 'c', 'd'], { a: '2', b: '1', c: '', d: ' 2 ' })).toEqual([
      ['b'],
      ['a', 'd'],
    ]);
    expect(seedGroupsFromInput(['a'], { a: 'x' })).toBeNull();
    expect(seedGroupsFromInput(['a'], { a: '0' })).toBeNull();
  });

  it('refusals map to Swedish keys with the confirm path', () => {
    const err = (status: number, body: unknown) =>
      new ApiError(status, 'x', body, JSON.stringify(body));
    expect(refusalOf(err(409, { error: 'class_kind_unconfirmed' }), 'H12')).toEqual({
      key: 'lottning.err.classKindUnconfirmed',
      fix: 'class_kind',
      vars: { class: 'H12' },
    });
    expect(refusalOf(err(409, { error: 'competition_level_unknown' }), 'H21').fix).toBe('level');
    expect(
      refusalOf(err(422, { error: 'pursuit_not_allowed', rule: 'SOFT TR 7.4.1' }), 'H12').key
    ).toBe('lottning.err.pursuitNotAllowed');
    expect(
      refusalOf(err(400, { errors: [{ path: 'restartMs', code: 'custom', message: 'm' }] }), 'H')
    ).toEqual({ key: 'lottning.err.invalidField', fieldKey: 'lottning.restart' });
  });

  it('a failure the edge gave no code for shows plain words, never the server text', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = new ApiError(500, 'SQLITE_BUSY', { error: 'SQLITE_BUSY' }, '');
    expect(refusalOf(server, 'H21')).toEqual({
      key: 'lottning.err.failed',
      vars: { error: 'Något gick fel' },
    });
    expect(refusalOf(new TypeError('Failed to fetch'), 'H21').vars).toEqual({
      error: 'Nätverksfel — försök igen',
    });
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('SOFT TR 4.16.3: closingMoved only when both times are known and differ', () => {
    expect(closingMoved({ drawn: 1 })).toBeNull();
    expect(
      closingMoved({ drawn: 1, previous_closing_time_ms: null, closing_time_ms: 5 })
    ).toBeNull();
    expect(closingMoved({ drawn: 1, previous_closing_time_ms: 5, closing_time_ms: 5 })).toBeNull();
    expect(closingMoved({ drawn: 1, previous_closing_time_ms: 5, closing_time_ms: 7 })).toEqual({
      from: 5,
      to: 7,
    });
  });

  it('SOFT TR 7.4.2/7.4.3: startOrderNote — banned with runners left, stored free start, else none', () => {
    expect(startOrderNote({ free_start_banned: true, without_start_time: 3 })).toEqual({
      key: 'lottning.freeStartBanned',
      vars: { count: 3 },
    });
    expect(startOrderNote({ free_start_banned: true, without_start_time: 0 })).toBeNull();
    expect(startOrderNote({ free_start_banned: null, without_start_time: 3 })).toBeNull();
    // It follows the stored answer, not the class kind.
    expect(startOrderNote({ start_method: 'free_start' })?.key).toBe('lottning.freeStartNote');
    expect(startOrderNote({ start_method: 'start_punch' })).toBeNull();
    expect(startOrderNote({ start_method: 'auto' })).toBeNull();
  });

  it('SOFT TA till TR 6.5.1 / TR 7.5.3: a start clash refusal lists the classes and minutes; only first-control warnings warn', () => {
    const e = new ApiError(
      409,
      'x',
      {
        error: 'start_clash',
        clashes: [
          { class_id: 'd', class_name: 'D21', minutes: ['10:02', '10:04'] },
          { class_id: 'h', class_name: 'H50', minutes: ['10:06'] },
        ],
      },
      ''
    );
    expect(refusalOf(e, 'H21')).toEqual({
      key: 'lottning.err.startClash',
      fix: 'start_clash',
      vars: { class: 'H21', clashes: 'D21 (10:02, 10:04), H50 (10:06)' },
    });
    expect(
      firstControlWarning({
        drawn: 1,
        warnings: [{ kind: 'same_course', class_id: 'd', class_name: 'D21', minutes: ['10:02'] }],
      })
    ).toBeNull();
  });

  it('every refusal and mode label exists in sv and en, and names the SOFT rule', async () => {
    const sv = (await import('../i18n/sv.json')).default as Record<string, string>;
    const en = (await import('../i18n/en.json')).default as Record<string, string>;
    const keys = Object.keys(sv).filter(
      (k) => k.startsWith('lottning.err.') || k.startsWith('lottning.drawType')
    );
    expect(keys.length).toBeGreaterThan(15);
    for (const k of keys) expect(en[k], k).toBeTruthy();
    expect(sv['lottning.err.pursuitNotAllowed']).toContain('SOFT TR 7.4.1');
    expect(sv['lottning.err.seedingNotAllowed']).toContain('SOFT TR 7.4.5');
    expect(sv['lottning.err.vacantInElite']).toContain('SOFT TR 7.5.8');
  });
});

describe('LottningView (mounted)', () => {
  let component: ReturnType<typeof mount> | null = null;
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let puts: Array<{ url: string; body: unknown }>;
  let patches: Array<{ url: string; body: unknown }>;
  let drawAnswer: { status: number; body: unknown };
  /** When set, GET start-times/history waits for it. */
  let holdHistory: Promise<void> | null;
  /** When set, the bibs POST answers this instead of drawAnswer. */
  let bibsAnswer: { status: number; body: unknown } | null;
  let startList: unknown[];
  let seeding: Array<{ id: string; seed_group: number }>;
  let previousResults: { results: number; ok: number };
  /** When set, the competition GET (the clock) waits for it. */
  let holdClock: Promise<void> | null;
  /** The previous-results upload waits for it. */
  let holdUpload: Promise<void>;
  /** When set, GET lottning for H12 / D10 waits for it (the answer is the
   * state at request time, as a slow server would send it). */
  let holdH12: Promise<void> | null;
  let holdD10: Promise<void> | null;
  let classKindSource: string;
  /** Extra fields on GET lottning's class for H12, and the distance. */
  let h12Class: Record<string, unknown>;
  let distance: string | null;
  /** When set, every class PATCH waits until the test answers it. */
  let holdClassPatch: boolean;
  let heldPatches: Array<{ body: unknown; answer: (status?: number, body?: unknown) => void }>;
  /** The stored start_method of H12 in the class list, and when the race started. */
  let h12Start: string | undefined;
  let raceStartedAt: number | null;
  let patchAnswer: { status: number; body: unknown } | null;
  /** When set, GET /classes waits for it (the answer is the state at request time). */
  let holdClasses: Promise<void> | null;
  let releaseClasses: () => void;

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await tick();
    }
    flushSync();
  };

  beforeEach(() => {
    posts = [];
    puts = [];
    patches = [];
    startList = [];
    seeding = [];
    previousResults = { results: 0, ok: 0 };
    holdClock = null;
    holdUpload = Promise.resolve();
    holdH12 = null;
    holdD10 = null;
    classKindSource = 'name';
    h12Class = {};
    distance = null;
    holdClassPatch = false;
    heldPatches = [];
    h12Start = undefined;
    raceStartedAt = null;
    patchAnswer = null;
    holdClasses = null;
    drawAnswer = { status: 201, body: { drawn: 2 } };
    bibsAnswer = null;
    holdHistory = null;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.endsWith('/import/previous-results')) {
        await holdUpload;
        return json({ results: 2, matched: 2, unmatched: [] }, 201);
      }
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (init?.method === 'POST') {
        posts.push({ url, body });
        if (bibsAnswer !== null && url.endsWith('/bibs'))
          return json(bibsAnswer.body, bibsAnswer.status);
        return json(drawAnswer.body, drawAnswer.status);
      }
      if (init?.method === 'PATCH') {
        patches.push({ url, body });
        if (holdClassPatch && url.includes('/classes/')) {
          const answer = await new Promise<{ status: number; body: unknown }>((r) =>
            heldPatches.push({
              body,
              answer: (s = 200, b = { error: 'x' }) => r({ status: s, body: b }),
            })
          );
          return answer.status === 200 ? json({ ok: true }) : json(answer.body, answer.status);
        }
        if (patchAnswer !== null && url.includes('/classes/'))
          return json(patchAnswer.body, patchAnswer.status);
        return json({ ok: true, competitor: {} });
      }
      if (init?.method === 'PUT') {
        puts.push({ url, body });
        if (url.endsWith('/classes/kinds')) classKindSource = 'operator';
        return json({ ok: true });
      }
      if (url.endsWith('/start-times/history')) {
        if (holdHistory !== null) await holdHistory;
        return json({ items: [] });
      }
      if (url.endsWith('/classes/kinds'))
        return json({
          eventor: 'not_linked',
          items: [
            {
              class_id: 'h12',
              name: 'H12',
              class_kind: 'ungdom',
              age_class: 12,
              class_kind_source: classKindSource,
              suggestion: { class_kind: 'ungdom', age_class: 12, source: 'name' },
            },
          ],
        });
      if (url.endsWith('/classes')) {
        const stale = holdClasses;
        if (stale !== null) await stale;
        return json({
          classes: [
            {
              id: 'h12',
              competition_id: 'c1',
              name: 'H12',
              short_name: null,
              class_kind: 'ungdom',
              age_class: 12,
              class_kind_source: classKindSource,
              ...(h12Start !== undefined ? { start_method: h12Start } : {}),
            },
            {
              id: 'd10',
              competition_id: 'c1',
              name: 'D10',
              short_name: null,
              class_kind: 'ungdom',
              age_class: 10,
              class_kind_source: 'operator',
            },
          ],
        });
      }
      if (url.includes('/lottning/d10')) {
        if (holdD10 !== null) await holdD10;
        return json({
          class: { id: 'd10', name: 'D10' },
          start_list: [],
          seeding: [],
          previous_results: { results: 0, ok: 0 },
        });
      }
      if (url.includes('/lottning/')) {
        const answer = {
          class: { id: 'h12', name: 'H12', ...h12Class },
          start_list: startList,
          seeding,
          previous_results: previousResults,
        };
        if (holdH12 !== null) await holdH12;
        return json(answer);
      }
      if (url.endsWith('/competitors'))
        return json({
          competitors: [
            {
              id: 'r1',
              name: 'Anna',
              club: 'OK A',
              class_id: 'h12',
              start_time_ms: startList.length > 0 ? 1 : null,
            },
            { id: 'r2', name: 'Bo', club: 'OK B', class_id: 'h12', start_time_ms: null },
          ],
        });
      if (holdClock !== null) await holdClock;
      return json({
        competition: {
          id: 'c1',
          date: '2026-10-08',
          clock_offset_min: 120,
          level: 'niva3',
          race_started_at_ms: raceStartedAt,
          distance,
        },
        classes: [],
        courses: [],
      });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
  });

  const $ = (id: string) => document.querySelector(`[data-testid="${id}"]`);
  const choose = async (id: string, value: string) => {
    const el = $(id) as HTMLSelectElement;
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };

  /** Tick one answer of "Så startar klassen" the way a click does. */
  const pick = async (value: string) => {
    const el = $(`lottning-start-${value}`) as HTMLInputElement;
    el.checked = true;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const ticked = () =>
    [...document.querySelectorAll<HTMLInputElement>('[data-testid="lottning-start-method"] input')]
      .filter((r) => r.checked)
      .map((r) => r.value);

  const mountView = async () => {
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
  };

  it('SOFT TA till TR 7.4.4: the interval starts at the suggested one and the hint names the distance norm', async () => {
    distance = 'sprint';
    h12Class = { suggested_interval_sec: 60 };
    await mountView();
    expect(($('lottning-interval') as HTMLInputElement).value).toBe('60');
    expect(document.body.textContent).toContain('Sprint: normalt 1 minut');
    await choose('lottning-mode-select', 'SOFT');
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(posts[0]!.body.intervalSec).toBe(60);
  });

  it('SOFT TR 7.4.2: an age class at nivå 1–3 with runners without a start time is flagged; a class stored as free start is told it needs no draw', async () => {
    h12Class = { free_start_banned: true, without_start_time: 2 };
    await mountView();
    expect($('lottning-start-note')!.textContent).toContain('2 löpare saknar starttid');
    expect($('lottning-start-note')!.textContent).toContain('TR 7.4.2');
    if (component) void unmount(component);
    document.body.innerHTML = '';
    // An open class that is not stored as free start gets no free-start note.
    h12Class = { class_kind: 'oppen', free_start_banned: false, without_start_time: 2 };
    await mountView();
    expect($('lottning-start-note')).toBeNull();
    if (component) void unmount(component);
    document.body.innerHTML = '';
    h12Start = 'free_start';
    await mountView();
    expect($('lottning-start-note')!.textContent).toContain('behöver ingen startlista');
  });

  it('a reload of the same class keeps the interval the operator typed', async () => {
    h12Class = { suggested_interval_sec: 60 };
    await mountView();
    const input = $('lottning-interval') as HTMLInputElement;
    input.value = '90';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(posts[0]!.body.intervalSec).toBe(90);
    expect(input.value).toBe('90');
  });

  it('an interval typed while the class is still loading is not replaced by the suggestion', async () => {
    h12Class = { suggested_interval_sec: 60 };
    let release!: () => void;
    holdH12 = new Promise((r) => (release = r));
    await mountView();
    const input = $('lottning-interval') as HTMLInputElement;
    input.value = '90';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    release();
    await settle();
    expect(input.value).toBe('90');
  });

  it('SOFT TR 7.4.2: confirming the class kind in place brings the start-order warning', async () => {
    h12Class = {
      get free_start_banned() {
        return classKindSource === 'operator' ? true : null;
      },
      without_start_time: 2,
    };
    drawAnswer = {
      status: 409,
      body: { error: 'class_kind_unconfirmed', message: 'Bekräfta klasstyp för H12' },
    };
    await mountView();
    await choose('lottning-mode-select', 'Pursuit');
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect($('lottning-start-note')).toBeNull();
    ($('class-kind-confirm') as HTMLButtonElement).click();
    await settle();
    await settle();
    expect($('lottning-start-note')?.textContent).toContain('2 löpare saknar starttid');
  });

  it('SOFT TA till TR 6.5.1 / TR 7.5.3: a start clash names the class and minutes; drawing anyway needs a reason; a shared first control is a warning', async () => {
    drawAnswer = {
      status: 409,
      body: {
        error: 'start_clash',
        rule: 'SOFT TA till TR 6.5.1',
        clashes: [{ class_id: 'd21', class_name: 'D21', minutes: ['10:04', '10:06'] }],
      },
    };
    await mountView();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect($('lottning-refusal')!.textContent).toContain(
      'H12 har samma bana som D21 (10:04, 10:06) och skulle starta samma minut (SOFT TA till TR 6.5.1).'
    );
    const override = $('lottning-clash-override') as HTMLButtonElement;
    expect(override.disabled).toBe(true);
    const reason = $('lottning-clash-reason') as HTMLInputElement;
    reason.value = 'Olika startplatser';
    reason.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    drawAnswer = {
      status: 201,
      body: {
        drawn: 2,
        warnings: [
          { kind: 'same_course', class_id: 'd21', class_name: 'D21', minutes: ['10:04'] },
          { kind: 'same_first_control', class_id: 'h50', class_name: 'H50', minutes: ['10:08'] },
        ],
      },
    };
    override.click();
    await settle();
    expect(posts[1]!.body).toMatchObject({
      allowStartClash: true,
      startClashReason: 'Olika startplatser',
    });
    expect($('lottning-refusal')).toBeNull();
    expect($('lottning-first-control')!.textContent).toContain(
      'Samma förstakontroll som H50 (10:08) samma minut.'
    );
    // Every clash minute is listed: the list stays out of the sticky button row.
    expect($('lottning-first-control')!.closest('.draw-btn-row')).toBeNull();
  });

  it('SOFT TR 4.16.3: a draw that moves the closing time says from what to what', async () => {
    // 13:04 → 13:06 on the clock (UTC+2).
    drawAnswer = {
      status: 201,
      body: {
        drawn: 2,
        previous_closing_time_ms: Date.UTC(2026, 9, 8, 11, 4),
        closing_time_ms: Date.UTC(2026, 9, 8, 11, 6),
      },
    };
    await mountView();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect($('lottning-closing-moved')!.textContent).toContain(
      'Målet stänger nu 13:06 (var 13:04)'
    );
  });

  it('shows the class kind, its status and the level; previews what the draw will do', async () => {
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    expect($('lottning-class-kind')!.textContent).toContain('Ungdom (D/H10–16)');
    expect($('lottning-class-kind')!.textContent).toContain('inte bekräftad');
    expect($('lottning-level')!.textContent).toContain('Nivå 3');
    expect($('lottning-preview')!.textContent).toBe('2 löpare i H12 får ny starttid.');
  });

  it('an unconfirmed class kind refuses pursuit with the reason and confirms it right there', async () => {
    drawAnswer = {
      status: 409,
      body: { error: 'class_kind_unconfirmed', message: 'Bekräfta klasstyp för H12' },
    };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Pursuit');
    expect($('lottning-pursuit')).not.toBeNull();
    expect($('lottning-vacants')).toBeNull();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(posts[0]!.body).toMatchObject({ mode: 'Pursuit', maxBehindSec: 1800 });
    expect($('lottning-refusal')!.textContent).toContain(
      'Klasstypen för H12 är bara gissad från klassnamnet.'
    );

    ($('class-kind-confirm') as HTMLButtonElement).click();
    await settle();
    expect(puts[0]!.body).toEqual({
      items: [{ class_id: 'h12', class_kind: 'ungdom', age_class: 12 }],
    });
    expect($('lottning-refusal')).toBeNull();
    expect($('lottning-done')!.textContent).toBe('Klasstypen är sparad. Tryck på Lotta igen.');
    expect($('lottning-class-kind')!.getAttribute('data-status')).toBe('operator');
  });

  it('SOFT TR 7.4.1: a banned pursuit is explained with the rule', async () => {
    drawAnswer = { status: 422, body: { error: 'pursuit_not_allowed', rule: 'SOFT TR 7.4.1' } };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'ReversePursuit');
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect($('lottning-refusal')!.textContent).toContain('(SOFT TR 7.4.1)');
    expect($('class-kinds')).toBeNull();
  });

  it('SOFT TR 7.4.5: a seeded draw saves the typed groups before drawing', async () => {
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Seeded');
    const inputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="lottning-seed-input"]'
    );
    inputs[1]!.value = '1';
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(puts[0]).toEqual({
      url: '/api/competitions/c1/lottning/h12/seeding',
      body: { groups: [['r2']] },
    });
    expect(posts[0]!.body).toMatchObject({ mode: 'Seeded', bestFirst: false });
    expect($('lottning-done')!.textContent).toBe('Klart: 2 löpare i H12 fick starttid.');
  });

  it('the draw uses the settings as they were when Lotta was pressed, and locks them meanwhile', async () => {
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    let release!: () => void;
    holdClock = new Promise((r) => (release = r));
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(($('lottning-settings') as HTMLFieldSetElement).disabled).toBe(true);
    // A change that still gets through (e.g. a keyboard event already queued).
    await choose('lottning-mode-select', 'Simultaneous');
    release();
    await settle();
    expect(posts[0]!.body).toMatchObject({ mode: 'SOFT', intervalSec: 120 });
    expect(($('lottning-settings') as HTMLFieldSetElement).disabled).toBe(false);
  });

  it('SOFT TR 7.4.1: the pursuit fields say what is read in for the class, also after a reload', async () => {
    previousResults = { results: 2, ok: 1 };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Pursuit');
    expect($('pursuit-results-status')!.textContent!.trim()).toBe(
      'Inläst för H12: 2 resultat från förra etappen, varav 1 godkända.'
    );
    // A new file is read in: the status follows the server.
    previousResults = { results: 2, ok: 2 };
    const input = $('pursuit-results-file') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['<ResultList/>'], 'dag1.xml', { type: 'application/xml' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ($('pursuit-results-upload') as HTMLButtonElement).click();
    await settle();
    expect($('pursuit-results-status')!.textContent).toContain('varav 2 godkända');
  });

  it('SOFT TR 7.4.1: the draw stays locked until the refresh after an upload is in', async () => {
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Pursuit');
    let release!: () => void;
    holdH12 = new Promise((r) => (release = r));
    const input = $('pursuit-results-file') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['<ResultList/>'], 'dag1.xml', { type: 'application/xml' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ($('pursuit-results-upload') as HTMLButtonElement).click();
    await settle();
    // The upload is in, its refresh is not: still locked.
    expect($('pursuit-results-done')).not.toBeNull();
    expect(($('lottning-draw-btn') as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle();
    expect(($('lottning-draw-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  it("SOFT TR 7.4.1: on a class switch the old class's results are not shown and the draw waits", async () => {
    previousResults = { results: 2, ok: 1 };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Pursuit');
    expect($('pursuit-results-status')!.textContent).toContain('Inläst för H12: 2 resultat');
    let release!: () => void;
    holdD10 = new Promise((r) => (release = r));
    await choose('lottning-class-select', 'd10');
    expect($('pursuit-results-status')).toBeNull();
    expect(($('lottning-draw-btn') as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle();
    expect($('pursuit-results-status')!.textContent!.trim()).toBe(
      'Ingen resultatlista från förra etappen är inläst för D10.'
    );
    expect(($('lottning-draw-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('an older start-list answer that arrives last does not replace the newer one', async () => {
    startList = [
      {
        id: 'r1',
        name: 'Anna',
        club: 'OK A',
        card_number: null,
        start_time_ms: 1,
        seed_group: null,
      },
    ];
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    let release!: () => void;
    holdD10 = new Promise((r) => (release = r));
    await choose('lottning-class-select', 'd10');
    await choose('lottning-class-select', 'h12');
    expect(document.querySelectorAll('[data-testid="lottning-row"]')).toHaveLength(1);
    release();
    await settle();
    expect(document.querySelectorAll('[data-testid="lottning-row"]')).toHaveLength(1);
  });

  it('SOFT TR 7.4.1: a pursuit cannot be drawn while the previous stage is being read in', async () => {
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Pursuit');
    let release!: () => void;
    holdUpload = new Promise((r) => (release = r));
    const input = $('pursuit-results-file') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['<ResultList/>'], 'dag1.xml', { type: 'application/xml' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    ($('pursuit-results-upload') as HTMLButtonElement).click();
    await settle();
    const draw = $('lottning-draw-btn') as HTMLButtonElement;
    expect(draw.disabled).toBe(true);
    expect(document.body.textContent).toContain('Resultatlistan läses in');
    draw.click();
    await settle();
    expect(posts).toEqual([]);

    release();
    await settle();
    expect(draw.disabled).toBe(false);
    expect(document.body.textContent).not.toContain('Resultatlistan läses in');
  });

  it('SOFT TR 7.4.5: groups stored for runners not yet drawn are shown and sent again, not erased', async () => {
    // A seeded draw refused earlier (e.g. level unset) has already stored
    // the groups; nobody in the class has a start time.
    seeding = [{ id: 'r2', seed_group: 1 }];
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await choose('lottning-mode-select', 'Seeded');
    const inputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="lottning-seed-input"]'
    );
    expect([...inputs].map((i) => i.value)).toEqual(['', '1']);
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(puts[0]!.body).toEqual({ groups: [['r2']] });
  });

  it('SOFT TR 7.5.8: with a start list, late entrants can be placed without a redraw', async () => {
    startList = [
      {
        id: 'r1',
        name: 'Anna',
        club: 'OK A',
        card_number: null,
        start_time_ms: 1,
        seed_group: null,
      },
    ];
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    const late = document.querySelector<HTMLInputElement>(
      'input[name="lottning-draw-type"][value="RemainingAfter"]'
    )!;
    late.click();
    await settle();
    expect($('lottning-first-start')).toBeNull();
    expect($('lottning-preview')!.textContent).toContain('Efteranmälda i H12 som får starttid: 1.');
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    // Nobody already drawn moves: no redraw note either.
    expect($('lottning-redrawn')).toBeNull();
    expect(posts[0]!.body).toEqual({ mode: 'SOFT', drawType: 'RemainingAfter', intervalSec: 120 });
  });

  // ---- SOFT TR 7.5.4: start place, course length and bibs ------------------
  const drawnRunner = (bib: string | null) => ({
    id: 'r1',
    name: 'Anna',
    club: 'OK A',
    card_number: null,
    start_time_ms: 1,
    seed_group: null,
    bib,
  });
  const typeInto = async (id: string, value: string) => {
    const el = $(id) as HTMLInputElement;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };

  it('SOFT TR 7.5.4: the start list shows start place, course length and the bib column', async () => {
    startList = [drawnRunner('A101')];
    h12Class = { start_name: 'Start 1', course_length_m: 5400, bib_prefix: 'A', bib_base: 101 };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    expect($('lottning-class-info')!.textContent!.trim()).toBe(
      'Startplats: Start 1 · Banlängd: 5400 m'
    );
    expect($('lottning-bib')!.textContent!.trim()).toBe('A101');
    expect(($('lottning-bib-base') as HTMLInputElement).value).toBe('101');
  });

  it('SOFT TR 7.5.4: no bib column while the class has no bibs', async () => {
    startList = [drawnRunner(null)];
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    expect($('lottning-bib')).toBeNull();
    expect($('lottning-class-info')).toBeNull();
  });

  it('SOFT TR 7.5.4: Numrera sends the prefix and first number and says what it did', async () => {
    startList = [drawnRunner(null)];
    drawAnswer = { status: 200, body: { numbered: 1 } };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await typeInto('lottning-bib-prefix', 'A');
    await typeInto('lottning-bib-base', '101');
    ($('lottning-bibs-assign') as HTMLButtonElement).click();
    await settle();
    expect(posts[0]!.url).toContain('/lottning/h12/bibs');
    expect(posts[0]!.body).toEqual({ bib_prefix: 'A', bib_base: 101 });
    expect($('lottning-done')!.textContent).toBe(
      'Klart: 1 löpare fick startnummer, A101 och uppåt.'
    );
  });

  it('SOFT TR 7.5.4: a bib used in another class is refused with the number', async () => {
    startList = [drawnRunner(null)];
    drawAnswer = { status: 409, body: { error: 'bib_taken', bib: '103' } };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await typeInto('lottning-bib-base', '101');
    ($('lottning-bibs-assign') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('.err')!.textContent).toBe(
      'Startnummer 103 finns redan i en annan klass. Välj ett annat första nummer.'
    );
  });

  it('the redraw note with its undo link waits for the start list and the history', async () => {
    startList = [drawnRunner('7')];
    await mountView();
    let release = (): void => {};
    holdHistory = new Promise((r) => (release = r));
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect($('lottning-done')).not.toBeNull();
    expect($('lottning-redrawn')).toBeNull();
    release();
    await settle();
    expect($('lottning-redrawn')).not.toBeNull();
  });

  it('a class pick puts the class in the URL without a new history entry', async () => {
    await mountView();
    await choose('lottning-class-select', 'd10');
    const [url, opts] = goto.mock.calls.at(-1) as unknown as [URL, Record<string, unknown>];
    expect(url.searchParams.get('klass')).toBe('d10');
    expect(opts).toMatchObject({ shallow: true, replace: true });
  });

  it('a failed numbering says something went wrong in plain words and logs the raw error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    startList = [drawnRunner(null)];
    drawAnswer = { status: 500, body: { error: 'boom' } };
    await mountView();
    await typeInto('lottning-bib-base', '101');
    ($('lottning-bibs-assign') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('.err')!.textContent).toBe('Något gick fel');
    expect(log).toHaveBeenCalled();
  });

  it('a failed renumbering after a redraw says so in plain words', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    startList = [drawnRunner('7')];
    h12Class = { bib_prefix: null, bib_base: 7 };
    bibsAnswer = { status: 500, body: { error: 'boom' } };
    await mountView();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('.err')!.textContent).toBe('Något gick fel');
    expect(log).toHaveBeenCalled();
  });

  it('a failed start place save says something went wrong in plain words', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    startList = [drawnRunner(null)];
    await mountView();
    holdClassPatch = true;
    await typeInto('lottning-start-name', 'Start 2');
    ($('lottning-start-name-save') as HTMLButtonElement).click();
    await settle();
    heldPatches[0]!.answer(500);
    await settle();
    expect(document.querySelector('.err')!.textContent).toBe('Något gick fel');
    expect(log).toHaveBeenCalled();
  });

  it('SOFT TR 7.5.4: a whole-class redraw renumbers the bibs in the new start order', async () => {
    startList = [drawnRunner('7')];
    h12Class = { bib_prefix: null, bib_base: 7 };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    expect(posts.map((p) => p.url.split('/lottning/')[1])).toEqual(['h12', 'h12/bibs']);
    expect(posts[1]!.body).toEqual({ bib_prefix: null, bib_base: 7 });
  });

  it('start-list markers are text: Ny tid, Efteranmäld, Omstart, Seedad with its group', async () => {
    startList = [
      { ...drawnRunner(null), id: 'r1', marker: 'new_time' },
      { ...drawnRunner(null), id: 'r2', name: 'Bo', marker: 'late_entrant' },
      { ...drawnRunner(null), id: 'r3', name: 'Cia', marker: 'restart' },
      { ...drawnRunner(null), id: 'r4', name: 'Dan', marker: null, seed_group: 1 },
      { ...drawnRunner(null), id: 'r5', name: 'Eva', marker: null },
    ];
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    const texts = [...document.querySelectorAll('[data-testid="lottning-marker"]')].map((e) =>
      e.textContent!.trim()
    );
    expect(texts).toEqual(['Ny tid', 'Efteranmäld', 'Omstart', 'Seedad, grupp 1']);
  });

  it('saving only a bib does not rewrite the start time', async () => {
    // 00:10 the day after the competition date (an overnight start).
    const overnight = Date.parse('2026-10-08T22:10:00Z');
    startList = [{ ...drawnRunner('101'), start_time_ms: overnight }];
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    ($('lottning-edit-time-btn') as HTMLButtonElement).click();
    await settle();
    await typeInto('lottning-edit-bib-input', '150');
    ($('lottning-save-time') as HTMLButtonElement).click();
    await settle();
    expect(patches.map((p) => p.url.split('/api/')[1])).toEqual(['competitors/r1/profile']);
    expect(patches[0]!.body).toEqual({ bib: '150' });
  });

  it('while another class loads, its start place and bibs cannot be saved with the old values', async () => {
    startList = [drawnRunner(null)];
    h12Class = { start_name: 'Start 1' };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    let release = (): void => {};
    holdD10 = new Promise((r) => (release = r));
    await choose('lottning-class-select', 'd10');
    expect(($('lottning-start-name-save') as HTMLButtonElement).disabled).toBe(true);
    expect(($('lottning-bibs-assign') as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle();
    expect(($('lottning-start-name') as HTMLInputElement).value).toBe('');
    expect(($('lottning-start-name-save') as HTMLButtonElement).disabled).toBe(false);
    expect(patches).toEqual([]);
  });

  it('a start place typed and not saved stays when the list reloads', async () => {
    startList = [drawnRunner(null)];
    h12Class = { start_name: 'Start 1' };
    drawAnswer = { status: 200, body: { numbered: 1 } };
    const { default: LottningView } = await import('./LottningView.svelte');
    component = mount(LottningView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    await typeInto('lottning-start-name', 'Start 2');
    await typeInto('lottning-bib-base', '101');
    ($('lottning-bibs-assign') as HTMLButtonElement).click();
    await settle();
    expect(posts[0]!.url).toContain('/bibs');
    expect(($('lottning-start-name') as HTMLInputElement).value).toBe('Start 2');
  });

  // Class settings that decide how the class is scored: one save at a time
  // per class, and only the newest choice decides what the screen shows.
  const classPatches = () => patches.filter((p) => p.url.includes('/classes/'));
  const text = (id: string) => ($(id)?.textContent ?? '').trim();

  it('a second start method chosen while the first saves waits for it and stays chosen', async () => {
    await mountView();
    holdClassPatch = true;
    await pick('start_punch');
    await pick('start_time');
    // One request at a time: the edge cannot apply them in the wrong order.
    expect(classPatches()).toHaveLength(1);
    heldPatches[0]!.answer();
    await settle();
    // The older answer does not bring the older method back.
    expect(ticked()).toEqual(['start_time']);
    expect(text('lottning-start-method-note')).not.toContain('Sparat');
    expect(classPatches().map((p) => p.body)).toEqual([
      { start_method: 'start_punch' },
      { start_method: 'start_time' },
    ]);
    heldPatches[1]!.answer();
    await settle();
    expect(ticked()).toEqual(['start_time']);
    expect(text('lottning-start-method-note')).toContain('Sparat');
  });

  it('a failed newest start method shows the one last saved, with the error', async () => {
    await mountView();
    holdClassPatch = true;
    await pick('start_punch');
    await pick('start_time');
    heldPatches[0]!.answer();
    await settle();
    heldPatches[1]!.answer(500);
    await settle();
    expect(ticked()).toEqual(['start_punch']);
    expect(text('lottning-start-method-note')).toBe('Valet sparades inte. Försök igen.');
  });

  describe('Så startar klassen (ADR-0012)', () => {
    const disabled = (v: string) => ($(`lottning-start-${v}`) as HTMLInputElement).disabled;

    it('three answers with their second lines; a class stored as auto has none ticked and says why', async () => {
      h12Start = 'auto';
      await mountView();
      const group = $('lottning-start-method')!;
      expect(group.tagName).toBe('FIELDSET');
      expect(group.querySelector('legend')!.textContent).toBe('Så startar klassen');
      const rows = [...group.querySelectorAll('label')].map((l) =>
        l.textContent!.replace(/\s+/g, ' ').trim()
      );
      expect(rows).toEqual([
        'Lottad starttid Startlista. Tiden räknas från starttiden.',
        'Lottad starttid och startstämpling Startlista som sprider ut starten. Tiden räknas från startstämplingen.',
        'Fri start med startstämpling Ingen startlista behövs. Kontroll frågar inte efter starttider.',
      ]);
      for (const v of ['start_time', 'start_punch', 'free_start']) {
        const r = $(`lottning-start-${v}`) as HTMLInputElement;
        expect(document.getElementById(r.getAttribute('aria-describedby')!)).not.toBeNull();
      }
      expect(ticked()).toEqual([]);
      expect(text('lottning-start-method-none')).toBe(
        'Inget val gjort (äldre tävling). Tiden räknas från löparens starttid om den finns, annars från startstämplingen.'
      );
    });

    it('the stored answer is ticked; a successful choice saves start_method and says Sparat', async () => {
      h12Start = 'start_punch';
      await mountView();
      expect(ticked()).toEqual(['start_punch']);
      expect($('lottning-start-method-none')).toBeNull();
      await pick('free_start');
      expect(classPatches().map((p) => p.body)).toEqual([{ start_method: 'free_start' }]);
      expect(text('lottning-start-method-note')).toContain('Sparat');
      expect(ticked()).toEqual(['free_start']);
    });

    it('free start with start times that exist says they stay; a drawn answer does not', async () => {
      h12Start = 'free_start';
      startList = [{ id: 'r1' }];
      await mountView();
      expect(text('lottning-start-method-keep')).toBe(
        'Starttider som redan finns ligger kvar och används om löparen saknar startstämpling.'
      );
      await pick('start_time');
      expect($('lottning-start-method-keep')).toBeNull();
    });

    it('free_start_banned closes the third answer with the rule text; a 409 free_start_forbidden shows it, not the code', async () => {
      h12Start = 'start_time';
      h12Class = { free_start_banned: true };
      await mountView();
      expect(disabled('free_start')).toBe(true);
      expect(disabled('start_time')).toBe(false);
      expect(text('lottning-start-method-rule')).toBe(
        'Fri start är inte tillåten i åldersklass på nivå 1–3 (TR 7.4.2).'
      );
      expect($('lottning-start-method-rule')!.getAttribute('data-conflict')).toBe('false');
      patchAnswer = { status: 409, body: { error: 'free_start_forbidden' } };
      await pick('start_punch');
      expect(text('lottning-start-method-note')).toContain(
        'Fri start är inte tillåten i åldersklass'
      );
      expect(document.body.textContent).not.toContain('free_start_forbidden');
      expect(ticked()).toEqual(['start_time']);
    });

    it('the start rule has a ? that opens why, with the TR number', async () => {
      h12Start = 'start_time';
      h12Class = { free_start_banned: true };
      await mountView();
      const btn = $('help-lottning-start-help') as HTMLButtonElement;
      expect(btn.getAttribute('aria-expanded')).toBe('false');
      btn.click();
      flushSync();
      expect(btn.getAttribute('aria-expanded')).toBe('true');
      expect(text('lottning-start-help')).toContain('SOFT TR 7.4.2');
    });

    it('a banned class stored as free start shows the conflict in the error style', async () => {
      h12Start = 'free_start';
      h12Class = { free_start_banned: true };
      await mountView();
      const rule = $('lottning-start-method-rule')!;
      expect(rule.getAttribute('data-conflict')).toBe('true');
      expect(rule.classList.contains('rule-err')).toBe(true);
      expect(rule.querySelector('svg')).not.toBeNull();
      expect(rule.textContent).toContain('Fri start är inte tillåten i åldersklass');
    });

    it('free_start_required closes the two drawn answers; a 409 free_start_required shows the text', async () => {
      h12Start = 'free_start';
      h12Class = { free_start_required: true };
      await mountView();
      expect(disabled('start_time')).toBe(true);
      expect(disabled('start_punch')).toBe(true);
      expect(disabled('free_start')).toBe(false);
      expect(text('lottning-start-method-rule')).toBe(
        'Öppen klass ska ha fri starttid på nivå 1–3 (TR 7.4.3).'
      );
      expect($('lottning-start-method-rule')!.getAttribute('data-conflict')).toBe('false');
      patchAnswer = { status: 409, body: { error: 'free_start_required' } };
      await pick('free_start');
      expect(text('lottning-start-method-note')).toContain('Öppen klass ska ha fri starttid');
      expect(document.body.textContent).not.toContain('free_start_required');
    });

    it('a required class stored with a drawn answer shows the conflict until free start is chosen', async () => {
      h12Start = 'start_punch';
      h12Class = { free_start_required: true };
      await mountView();
      expect($('lottning-start-method-rule')!.getAttribute('data-conflict')).toBe('true');
      await pick('free_start');
      expect($('lottning-start-method-rule')!.getAttribute('data-conflict')).toBe('false');
    });

    it('a required class stored as auto (an older competition) shows the conflict', async () => {
      h12Start = 'auto';
      h12Class = { free_start_required: true };
      await mountView();
      expect($('lottning-start-method-rule')!.getAttribute('data-conflict')).toBe('true');
    });

    it('without the rule flags all three answers are open', async () => {
      h12Start = 'start_punch';
      await mountView();
      for (const v of ['start_time', 'start_punch', 'free_start']) expect(disabled(v)).toBe(false);
      expect($('lottning-start-method-rule')).toBeNull();
      // A drawn answer at a training race can be drawn.
      expect(($('lottning-draw-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    it('when the race has started the group says a change recalculates the times', async () => {
      await mountView();
      expect($('lottning-start-method-running')).toBeNull();
      if (component) void unmount(component);
      document.body.innerHTML = '';
      raceStartedAt = 1_000;
      await mountView();
      expect(text('lottning-start-method-running')).toBe(
        'Tävlingen pågår. Ett byte räknar om tiderna för klassens löpare.'
      );
    });

    it('Lotta is disabled with a hint for free start and for a required class; a 409 free_start_class shows the matching text', async () => {
      h12Start = 'free_start';
      await mountView();
      const draw = $('lottning-draw-btn') as HTMLButtonElement;
      expect(draw.disabled).toBe(true);
      expect(document.body.textContent).toContain(
        'Klassen har fri start. Välj Lottad starttid för att lotta.'
      );
      await pick('start_time');
      expect(draw.disabled).toBe(false);
      drawAnswer = { status: 409, body: { error: 'free_start_class' } };
      draw.click();
      await settle();
      expect(document.body.textContent).toContain(
        'Klassen har fri start. Välj Lottad starttid för att lotta.'
      );
      expect(document.body.textContent).not.toContain('free_start_class');
      if (component) void unmount(component);
      document.body.innerHTML = '';
      h12Start = 'free_start';
      h12Class = { free_start_required: true };
      await mountView();
      expect(($('lottning-draw-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(document.body.textContent).toContain(
        'Öppen klass ska ha fri starttid på nivå 1–3 och lottas inte.'
      );
      drawAnswer = { status: 409, body: { error: 'free_start_class' } };
    });
  });

  it('two max-time saves go out one after the other; the note follows the newest', async () => {
    await mountView();
    holdClassPatch = true;
    await typeInto('lottning-max-time', '90:00');
    ($('lottning-max-time-save') as HTMLButtonElement).click();
    await settle();
    await typeInto('lottning-max-time', '120:00');
    ($('lottning-max-time-save') as HTMLButtonElement).click();
    await settle();
    expect(classPatches()).toHaveLength(1);
    heldPatches[0]!.answer();
    await settle();
    expect(classPatches().map((p) => p.body)).toEqual([{ maxTimeSec: 5400 }, { maxTimeSec: 7200 }]);
    expect(text('lottning-max-time-note')).not.toContain('Sparat');
    heldPatches[1]!.answer();
    await settle();
    expect(text('lottning-max-time-note')).toContain('Sparat');
  });

  it('a max time typed wrong after a failed save shows only the field error', async () => {
    await mountView();
    holdClassPatch = true;
    await typeInto('lottning-max-time', '90:00');
    ($('lottning-max-time-save') as HTMLButtonElement).click();
    await settle();
    heldPatches[0]!.answer(500);
    await settle();
    expect(text('lottning-max-time-note')).toBe('Maxtiden sparades inte. Försök igen.');
    await typeInto('lottning-max-time', '9x');
    ($('lottning-max-time-save') as HTMLButtonElement).click();
    await settle();
    expect($('lottning-max-time-error')).not.toBeNull();
    expect(text('lottning-max-time-note')).not.toContain('sparades inte');
  });

  it('SOFT TR 4.21.2: a refused max time has a ? that opens why', async () => {
    await mountView();
    expect($('help-lottning-max-time-locked')).toBeNull();
    patchAnswer = { status: 409, body: { error: 'max_time_locked' } };
    await typeInto('lottning-max-time', '90:00');
    ($('lottning-max-time-save') as HTMLButtonElement).click();
    await settle();
    ($('help-lottning-max-time-locked') as HTMLButtonElement).click();
    flushSync();
    expect(text('lottning-max-time-locked')).toContain('SOFT TR 4.21.2');
  });

  it('a max-time failure that lands after a class switch is not shown on the new class', async () => {
    await mountView();
    holdClassPatch = true;
    await typeInto('lottning-max-time', '90:00');
    ($('lottning-max-time-save') as HTMLButtonElement).click();
    await settle();
    await choose('lottning-class-select', 'd10');
    heldPatches[0]!.answer(500);
    await settle();
    expect(text('lottning-max-time-note')).toBe('');
  });

  it('Utan tidtagning: one save at a time; a failed newest save keeps what the server holds and says so', async () => {
    await mountView();
    holdClassPatch = true;
    const box = $('lottning-no-timing') as HTMLInputElement;
    box.click();
    await settle();
    box.click();
    await settle();
    box.click();
    await settle();
    expect(classPatches()).toHaveLength(1);
    heldPatches[0]!.answer();
    await settle();
    // The two later clicks went out as one, on the newest value.
    expect(classPatches().map((p) => p.body)).toEqual([{ no_timing: true }, { no_timing: true }]);
    expect(box.checked).toBe(true);
    heldPatches[1]!.answer(500);
    await settle();
    // What the server holds: the first save went through.
    expect(box.checked).toBe(true);
    expect(text('lottning-no-timing-note')).toBe('Valet sparades inte. Försök igen.');
  });

  it('Dölj klassen: saves the choice, says where it applies, and a failed save puts it back', async () => {
    await mountView();
    const box = $('lottning-hidden') as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(text('lottning-hidden-hint')).toBe(
      'Skickas inte till Liveresultat. Följer med till Eventor för faktureringen.'
    );
    box.click();
    await settle();
    expect(classPatches().map((p) => p.body)).toEqual([{ hidden: true }]);
    holdClassPatch = true;
    box.click();
    await settle();
    heldPatches[0]!.answer(500);
    await settle();
    expect(box.checked).toBe(true);
    expect(text('lottning-hidden-note')).toBe('Valet sparades inte. Försök igen.');
  });

  it('Utan tidtagning: a failed save puts the box back as it was', async () => {
    await mountView();
    holdClassPatch = true;
    const box = $('lottning-no-timing') as HTMLInputElement;
    box.click();
    await settle();
    heldPatches[0]!.answer(500);
    await settle();
    expect(box.checked).toBe(false);
    expect(text('lottning-no-timing-note')).toBe('Valet sparades inte. Försök igen.');
  });

  it('a class switch during a save does not show the other class its pending choice', async () => {
    await mountView();
    holdClassPatch = true;
    const box = $('lottning-no-timing') as HTMLInputElement;
    box.click();
    await settle();
    expect(box.checked).toBe(true);
    await choose('lottning-class-select', 'd10');
    expect(($('lottning-no-timing') as HTMLInputElement).checked).toBe(false);
    heldPatches[0]!.answer();
    await settle();
    expect(($('lottning-no-timing') as HTMLInputElement).checked).toBe(false);
  });

  it('confirming the class kind does not overwrite a setting that saved meanwhile', async () => {
    drawAnswer = {
      status: 409,
      body: { error: 'class_kind_unconfirmed', message: 'Bekräfta klasstyp för H12' },
    };
    await mountView();
    await choose('lottning-mode-select', 'Pursuit');
    ($('lottning-draw-btn') as HTMLButtonElement).click();
    await settle();
    holdClasses = new Promise<void>((r) => (releaseClasses = r));
    holdClassPatch = true;
    const box = $('lottning-no-timing') as HTMLInputElement;
    box.click();
    ($('class-kind-confirm') as HTMLButtonElement).click();
    await settle();
    heldPatches[0]!.answer();
    await settle();
    expect(box.checked).toBe(true);
    // The class list read before the save went through arrives last.
    releaseClasses();
    await settle();
    await settle();
    expect(($('lottning-no-timing') as HTMLInputElement).checked).toBe(true);
  });
});
