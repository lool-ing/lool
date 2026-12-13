// Authored for lool. Not ported from upstream.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  formatGap,
  formatStartTime,
  renderTemplate,
  type ThermalPrinterLike,
} from './templates.ts';
import type { GuessReceiptData, ReceiptData, ReceiptTemplate } from './sink.ts';
import { FOOTER, artPng, slipArtPng } from './guessArt.ts';
import { SIGN_OFF } from './templates/guessSlip.ts';
import type { CompetitorView } from '../projection/types.ts';
import { softStatus } from '@lool-ing/shared-types';
import { createRequire } from 'node:module';
import sharp from 'sharp';

test('formatGap uses printer-safe text for the leader row', () => {
  assert.equal(formatGap(0), 'Leder');
});

test('formatStartTime renders epoch ms on the competition clock', () => {
  assert.equal(formatStartTime(Date.parse('2026-10-03T08:00:00Z'), 120), '10:00:00');
});

const clock = (sec: number): { seconds_in_half_day: number; half_day: 0; weekday: null } => ({
  seconds_in_half_day: sec,
  half_day: 0,
  weekday: null,
});

/** One runner's receipt data; the defaults are an OK run in an untimed class,
 * with the class row as the reducer produces it. */
function receiptData(over: Partial<CompetitorView> = {}): ReceiptData {
  const competitor: CompetitorView = {
    id: 'c1',
    name: 'Anna Ek',
    club: 'OK Ek',
    protected: false,
    class_id: 'cls-ins',
    card_number: 123,
    status: 'OK',
    card_read_history: [],
    latest_punches: [{ code: 31, ...clock(36_300) }],
    latest_start: clock(36_000),
    latest_finish: clock(36_900),
    missing_codes: [],
    extra_codes: [],
    out_of_order_codes: [],
    elapsed_time_ms: 900_000,
    manual_dnf_reason: null,
    manual_status: null,
    voided_legs: [],
    start_time_ms: null,
    bib: null,
    no_timing: true,
    missing_start: false,
    suggested_start_ms: null,
    suggested_start_offset_ms: null,
    late_start_ms: null,
    early_start_ms: null,
    manual_finish_ms: null,
    manual_finish_reason: null,
    manual_punches: [],
    time_addition_min: 0,
    time_addition_reason: null,
    ...over,
  };
  return {
    competitor,
    competition: {
      id: 'comp',
      name: 'Inskolning',
      date: '2026-10-04',
      receipt_template: 'classic',
      auto_print: false,
    },
    classObj: { id: 'cls-ins', name: 'Inskolning' },
    course: { id: 'k', name: 'Vit', length_m: null, climb_m: null, control_codes: [31] },
    placeContext: {
      place: null,
      behind_leader_ms: null,
      leader_name: null,
      class_rows: [
        {
          competitor_id: 'c1',
          name: 'Anna Ek',
          club: 'OK Ek',
          status: competitor.status,
          elapsed_time_ms: competitor.no_timing ? null : competitor.elapsed_time_ms,
          place: null,
          behind_leader_ms: null,
          soft_status: softStatus(competitor.status, { noTiming: competitor.no_timing }),
        },
      ],
    },
  };
}

const TEMPLATES: ReceiptTemplate[] = ['classic', 'standing', 'detailed', 'top4', 'minimal', 'kids'];

/** The text lines a template prints. */
async function printed(name: ReceiptTemplate, data: ReceiptData): Promise<string> {
  const lines: string[] = [];
  const printer = new Proxy({} as ThermalPrinterLike, {
    get: (_t, prop) => {
      if (prop === 'println' || prop === 'print') return (s: string) => void lines.push(s);
      if (prop === 'leftRight') return (l: string, r: string) => void lines.push(`${l} ${r}`);
      if (prop === 'printImageBuffer' || prop === 'isPrinterConnected' || prop === 'execute')
        return async () => undefined;
      return () => undefined;
    },
  });
  await renderTemplate(printer, name, data);
  return lines.join('\n');
}

// an untimed class prints no running time, split time,
// place or gap on any receipt template.
test('receipts for an untimed class carry no time or place', async () => {
  for (const name of TEMPLATES) {
    const text = await printed(name, receiptData());
    assert.doesNotMatch(text, /\d:\d\d/, `${name}: no time on an untimed receipt:\n${text}`);
    assert.doesNotMatch(text, /Plats|PLATS|Leder/, `${name}: no place on an untimed receipt`);
    assert.doesNotMatch(text, /Väntar/, `${name}: an OK untimed run is not pending`);
  }
});

test('SOFT TR 4.21.3: an OK run in an untimed class prints "Deltagit" on every receipt', async () => {
  for (const name of TEMPLATES) {
    assert.match(await printed(name, receiptData()), /Deltagit/, name);
  }
});

test('SOFT TA till TR 7.8.2: receipts print "Ej godkänd", "Diskad" and "Ej start" instead of a time', async () => {
  const cases: Array<[CompetitorView['status'], string]> = [
    ['MP', 'Ej godkänd'],
    ['DNF', 'Ej godkänd'],
    ['MAX', 'Ej godkänd'],
    ['DQ', 'Diskad'],
    ['DNS', 'Ej start'],
  ];
  for (const [status, label] of cases) {
    for (const name of TEMPLATES) {
      const text = await printed(name, receiptData({ status, no_timing: false }));
      assert.match(text, new RegExp(label), `${name} ${status}:\n${text}`);
      assert.doesNotMatch(text, /Felstämpling|missing punch|\bDNF\b|\bMP\b/, `${name} ${status}`);
      // The supplied running time (15:00) is not printed.
      assert.doesNotMatch(text, /15:00/, `${name} ${status}: no time:\n${text}`);
    }
  }
  // An approved timed run still prints its time.
  assert.match(await printed('classic', receiptData({ no_timing: false })), /TOTAL 15:00/);
});

// Struck (voided) controls and extra / out-of-order punches are printed as
// text: thermal paper has no strike-through and colour is not available.
test('controls table prints "struken", "extra" and "fel ordn." (classic, detailed)', async () => {
  const data = receiptData({
    no_timing: false,
    latest_punches: [
      { code: 31, ...clock(36_100) },
      { code: 34, ...clock(36_200) },
      { code: 33, ...clock(36_300) },
      { code: 99, ...clock(36_400) },
    ],
    missing_codes: [34],
    extra_codes: [34, 99],
    out_of_order_codes: [34],
  });
  data.course = { ...data.course, control_codes: [31, 32, 33, 34], voided_codes: [32] };
  for (const name of ['classic', 'detailed'] as const) {
    const lines = (await printed(name, data)).split('\n');
    const row = (code: number): string =>
      lines.find((l) => new RegExp(`^\\S+\\s+${code}\\s`).test(l)) ?? '';
    assert.match(row(32), /struken/, `${name} struck 32`);
    assert.match(row(99), /extra/, `${name} extra 99`);
    // 34 is on the course but was punched out of order: the course row is
    // empty and the stray punch is labelled.
    assert.match(lines.filter((l) => /\b34\b/.test(l)).join('\n'), /fel ordn\./, `${name} 34`);
    assert.doesNotMatch(row(31) + row(33), /struken|extra|fel ordn\./, `${name} plain rows`);
    // The struck control keeps its place in the course (between 31 and 33)
    // and is not numbered.
    assert.match(row(32), /^–/, `${name} struck row unnumbered`);
  }
});

// SOFT TR 8.1.4 (kommentar): a control punched by hand has no time; the
// receipt says so instead of leaving the row looking missing.
test('a control punched by hand prints as "för hand" (classic, detailed)', async () => {
  const data = receiptData({
    no_timing: false,
    latest_punches: [{ code: 31, ...clock(36_100) }],
    manual_punches: [{ control_code: 32, reason: 'stiftklämma' }],
  });
  data.course = { ...data.course, control_codes: [31, 32] };
  for (const name of ['classic', 'detailed'] as const) {
    const lines = (await printed(name, data)).split('\n');
    const row = (code: number): string =>
      lines.find((l) => new RegExp(`^\\S+\\s+${code}\\s`).test(l)) ?? '';
    assert.match(row(32), /för hand/, `${name} manual 32`);
    assert.doesNotMatch(row(31), /för hand/, `${name} card 31`);
  }
});

// An SI5 card has no PM bit: 12:03 is stored as 00:03. A night relay leg
// crosses midnight. Neither may print a split 12 h too long, and a card
// with a PM bit keeps a time from the start of 12 h or more.
test('splits across noon on an SI5 card, across midnight and over 12 h (classic, detailed)', async () => {
  const pm = (sec: number) => ({ seconds_in_half_day: sec, half_day: 1 as const, weekday: null });
  for (const [what, cardType, start, punch, split] of [
    ['SI5 11:58 → 12:03', 'SI5', clock(43_080), clock(180), '5:00'],
    ['night 23:55 → 00:10', 'SI10', pm(42_900), clock(600), '15:00'],
    ['SI10 08:00 → 21:00', 'SI10', clock(28_800), pm(32_400), '13:00:00'],
  ] as const) {
    const data = receiptData({
      no_timing: false,
      latest_start: start,
      latest_punches: [{ code: 31, ...punch }],
    });
    data.competitor.card_read_history = [
      { card_type: cardType } as (typeof data.competitor.card_read_history)[number],
    ];
    for (const name of ['classic', 'detailed'] as const) {
      const row = (await printed(name, data)).split('\n').find((l) => /^\S+\s+31\s/.test(l)) ?? '';
      assert.match(row, new RegExp(`\\s${split}\\b`), `${name} ${what}: ${row}`);
    }
  }
});

// SI5 punches 31-36 are code only (time null): no split, and the next leg
// runs from the last timed punch, never a negative or 00:00 time.
test('a code-only punch prints without a time and the next leg skips it (classic, detailed)', async () => {
  const data = receiptData({
    no_timing: false,
    latest_punches: [
      { code: 31, ...clock(36_300) },
      { code: 32, seconds_in_half_day: null, half_day: null, weekday: null },
      { code: 33, ...clock(36_600) },
    ],
  });
  data.course.control_codes = [31, 32, 33];
  data.competitor.card_read_history = [
    { card_type: 'SI5' } as (typeof data.competitor.card_read_history)[number],
  ];
  for (const name of ['classic', 'detailed'] as const) {
    const rows = (await printed(name, data)).split('\n');
    const row = (code: number): string =>
      rows.find((l) => new RegExp(`^\\S+\\s+${code}\\s`).test(l)) ?? '';
    assert.doesNotMatch(row(32), /\d:\d\d|-/, `${name} 32: ${row(32)}`);
    if (name === 'detailed') assert.match(row(33), /\s5:00\b/, `${name} 33: ${row(33)}`);
  }
});

test('a punch of a struck control is not printed as extra', async () => {
  const data = receiptData({
    latest_punches: [
      { code: 31, ...clock(36_100) },
      { code: 32, ...clock(36_200) },
    ],
  });
  data.course = { ...data.course, control_codes: [31, 32], voided_codes: [32] };
  const text = await printed('classic', data);
  assert.equal(text.match(/struken/g)?.length, 1);
  assert.doesNotMatch(text, /extra|fel ordn\./);
});

test('"Plats x av y i mål" counts runners with a place, not the whole class', async () => {
  const data = receiptData({ no_timing: false });
  const row = (id: string, place: number | null) => ({
    ...data.placeContext.class_rows[0]!,
    competitor_id: id,
    place,
  });
  data.placeContext = {
    ...data.placeContext,
    place: 1,
    class_rows: [row('c1', 1), row('c2', 2), row('c3', null)],
  };
  for (const name of ['classic', 'detailed', 'standing', 'minimal', 'kids'] as const) {
    assert.match(await printed(name, data), /[Pp][Ll][Aa][Tt][Ss] 1 av 2\b/i, name);
  }
});

test('SOFT TR 7.5.4: classic and detailed print the bib when there is one', async () => {
  for (const name of ['classic', 'detailed'] as const) {
    assert.match(await printed(name, receiptData({ bib: 'A101' })), /Startnr A101/, name);
    assert.doesNotMatch(await printed(name, receiptData()), /Startnr/, name);
  }
});

/** A guess receipt: 32:00 guessed, 33:15 run. */
function guessData(guess: Partial<GuessReceiptData> = {}, over: Partial<CompetitorView> = {}) {
  const data = receiptData({ no_timing: false, elapsed_time_ms: 33 * 60_000 + 15_000, ...over });
  data.competition = { ...data.competition, name: 'Skinkloppet' };
  data.guess = {
    layout: 'meos',
    start_clock: '10:15:00',
    finish_clock: '10:48:15',
    guess_ms: 32 * 60_000,
    deviation_s: 75,
    garland: 'girlang-rak',
    motif: { art: 'gran' },
    ...guess,
  };
  return data;
}

test('the guess receipt prints start, finish, time and guess, then how far off it was', async () => {
  const text = await printed('guess', guessData());
  assert.match(text, /Skinkloppet/);
  assert.match(text, /Anna Ek\n {2}Inskolning/);
  // MeOS's order of the time lines, a 3 mm margin (two characters) each side.
  assert.match(
    text,
    / {2}Start 10:15:00 {2}\n {2}Mål 10:48:15 {2}\n {2}Din tid 33:15 {2}\n {2}Din gissning 32:00 {2}/
  );
  assert.match(text, /Du var 1:15 ifrån\n {2}\(för långsam\)/);
  assert.ok(text.indexOf('Din gissning') < text.indexOf('Du var'), 'the deviation comes last');
  assert.match(text, /Powered by/);
  // Nobody learns a place, the winner or the furthest off before the prize giving.
  assert.doesNotMatch(text, /Plats|Vinn|Längst|sämst/i);
});

test('a run faster than the guess is "för snabb", the exact guess "Exakt rätt"', async () => {
  const fast = await printed(
    'guess',
    guessData({ deviation_s: -60 }, { elapsed_time_ms: 31 * 60_000 })
  );
  assert.match(fast, /Du var 1:00 ifrån\n {2}\(för snabb\)/);
  assert.doesNotMatch(fast, /långsam/);
  const exact = await printed(
    'guess',
    guessData({ deviation_s: 0 }, { elapsed_time_ms: 32 * 60_000 })
  );
  assert.match(exact, /Du var 0:00 ifrån\n {2}\(exakt rätt!\)/);
});

test('a guess receipt without approval or guess prints no deviation or place', async () => {
  const mp = await printed('guess', guessData({ deviation_s: null }, { status: 'MP' }));
  assert.match(mp, /Din tid Ej godkänd/);
  const noFinish = await printed('guess', guessData({ finish_clock: null }));
  assert.match(noFinish, /Mål — /);
  assert.doesNotMatch(mp, /ifrån/);
  const none = await printed('guess', guessData({ guess_ms: null, deviation_s: null }));
  assert.match(none, /Din gissning —/);
  assert.doesNotMatch(none, /ifrån/);
});

test('the guess receipt prints the garland, the motif and the footer as pictures', async () => {
  const images: Buffer[] = [];
  const printer = new Proxy({} as ThermalPrinterLike, {
    get: (_t, prop) =>
      prop === 'printImageBuffer' ? async (b: Buffer) => void images.push(b) : () => undefined,
  });
  await renderTemplate(printer, 'guess', guessData());
  assert.deepEqual(images, [artPng('girlang-rak'), artPng('gran'), artPng(FOOTER)]);
});

test('the Epson driver can print every character of the guess receipt and slip', async () => {
  const require = createRequire(import.meta.url);
  const ntp = require('node-thermal-printer') as {
    printer: new (cfg: Record<string, unknown>) => ThermalPrinterLike & { getBuffer(): Buffer };
    types: Record<string, string>;
  };
  const epson = new ntp.printer({
    type: ntp.types['EPSON'],
    interface: '/dev/null',
    characterSet: 'PC852_LATIN2',
  });
  // Text only: a picture's raster bytes may hold any value.
  const textOnly = new Proxy(epson, {
    get: (t, prop) =>
      prop === 'printImageBuffer' ? async (b: Buffer) => b : Reflect.get(t, prop).bind(t),
  });
  for (const guess of [{}, { guess_ms: null, deviation_s: null, finish_clock: null }])
    await renderTemplate(textOnly, 'guess', guessData(guess));
  for (const value of ['32:00', '8 fika'])
    await renderTemplate(textOnly, 'guess_slip', {
      slip: { value, motif: 'gran', layout: 'meos' },
    } as unknown as ReceiptData);
  assert.ok(!epson.getBuffer().includes(0x3f), 'no character fell back to "?"');
});

test('a missing picture leaves the guess receipt text intact', async () => {
  const text = await printed(
    'guess',
    guessData({ motif: { file: '/nonexistent/kvitto-maskot.png' } })
  );
  assert.match(text, /Du var 1:15 ifrån/);
});

test('the scoreboard layout prints its text as one picture between garland and motif', async () => {
  const images: Buffer[] = [];
  const lines: string[] = [];
  const printer = new Proxy({} as ThermalPrinterLike, {
    get: (_t, prop) =>
      prop === 'printImageBuffer'
        ? async (b: Buffer) => void images.push(b)
        : prop === 'println' || prop === 'leftRight'
          ? (...s: string[]) => void lines.push(s.join(' '))
          : () => undefined,
  });
  await renderTemplate(printer, 'guess', guessData({ layout: 'scoreboard' }));
  assert.equal(images.length, 4);
  assert.deepEqual(images[0], artPng('girlang-rak'));
  assert.deepEqual(images.slice(2), [artPng('gran'), artPng(FOOTER)]);
  assert.doesNotMatch(lines.join('\n'), /Din tid|Du var/, 'the times are in the picture');
  const { width, channels } = await sharp(images[1]!).metadata();
  assert.ok(width <= 512 && width % 8 === 0, `${width} wide`);
  assert.ok(channels !== undefined);
});

test('the text layout puts the club small over the name, broken between words', async () => {
  let quad = false;
  const out: string[] = [];
  const printer = new Proxy({} as ThermalPrinterLike, {
    get: (_t, prop) =>
      prop === 'setTextQuadArea'
        ? () => void (quad = true)
        : prop === 'setTextNormal'
          ? () => void (quad = false)
          : prop === 'println'
            ? (s: string) => void out.push(quad ? `[2x] ${s}` : s)
            : prop === 'printImageBuffer'
              ? async () => undefined
              : () => undefined,
  });
  const data = guessData();
  data.competition = { ...data.competition, name: 'Exempel OK:s Gissa-din-tid-loppet på julafton' };
  await renderTemplate(printer, 'guess', data);
  assert.deepEqual(out.slice(0, 3), [
    'Exempel OK:s',
    '[2x] Gissa-din-tid-loppet',
    '[2x] på julafton',
  ]);
});

test('the guess slip shows the guess large, the motif small, nothing about the runner', async () => {
  let size = '';
  const out: string[] = [];
  const images: Buffer[] = [];
  const printer = new Proxy({} as ThermalPrinterLike, {
    get: (_t, prop) =>
      prop === 'setTextSize'
        ? (h: number, w: number) => void (size = `[${h}${w}] `)
        : prop === 'setTextNormal'
          ? () => void (size = '')
          : prop === 'println'
            ? (s: string) => void out.push(size + s)
            : prop === 'printImageBuffer'
              ? async (b: Buffer) => void images.push(b)
              : () => undefined,
  });
  const slip = (value: string, layout: 'meos' | 'scoreboard') =>
    ({ slip: { value, motif: 'gran', layout } }) as unknown as ReceiptData;
  await renderTemplate(printer, 'guess_slip', slip('32:00', 'meos'));
  assert.deepEqual(out, [
    'Din gissning',
    '[22] 32:00',
    'Denna lapp förstörs automatiskt om 5… 4… 3…',
    '…nej, det hann vi inte bygga. Riv den själv när du har svarat.',
  ]);
  assert.deepEqual(images, [await slipArtPng('gran'), artPng(FOOTER)]);

  out.length = 0;
  images.length = 0;
  await renderTemplate(printer, 'guess_slip', slip('8 fika', 'scoreboard'));
  assert.deepEqual(out, SIGN_OFF, 'the guess is a picture');
  assert.equal(images.length, 3);
  const { width, height } = await sharp(images[1]!).metadata();
  assert.ok(width <= 512 && width % 8 === 0 && height < 300, `${width}×${height}`);
});
