// Authored for lool. Not ported from upstream.
//
// Draws the guess receipt (src/print/templates/guess.ts) as the paper would
// look, 80 mm wide with the printer's 72 mm in the middle, so it can be
// checked without a printer. Three made-up
// runners side by side: too slow, too fast and spot on.
//
//   pnpm --filter @lool-ing/edge exec tsx scripts/guess-receipt-preview.ts <out.png>
//
// With `--print /dev/usb/lp0` (or `--print tcp://<ip>:9100`) it also sends
// the first one to an Epson printer through the real driver: a test print
// that never touches a competition's data. LOOL_GUESS_RECEIPT_LAYOUT=
// scoreboard draws and prints the scoreboard layout, as it does in lool.
//
// Text is set in a monospace font at the size of the printer's Font A
// (12 × 24 dots, 48 to a line); the pictures are the real print PNGs.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import type { CompetitorView } from '../src/projection/types.ts';
import { createNodeThermalPrinterSink } from '../src/print/escposDriver.ts';
import type { GuessReceiptData, ReceiptData, ReceiptTemplate } from '../src/print/sink.ts';
import { renderTemplate, type ThermalPrinterLike } from '../src/print/templates.ts';

/** 80 mm paper; the printer reaches the middle 72 mm (576 dots). */
const PAPER = 640;
const WIDTH = 576;
const EDGE = (PAPER - WIDTH) / 2;
const COLS = 48;

type Line =
  | {
      text: string;
      align: 'left' | 'center';
      bold: boolean;
      sw: number;
      sh: number;
      fontB: boolean;
    }
  | { png: Buffer; width: number; height: number; align: 'left' | 'center' };

/** Records what a template sends; enough of the printer for the guess receipt. */
class PaperPrinter {
  lines: Line[] = [];
  private align: 'left' | 'center' = 'left';
  private isBold = false;
  private sw = 1;
  private sh = 1;
  private fontB = false;
  println(text: string) {
    const { align, isBold: bold, sw, sh, fontB } = this;
    this.lines.push({ text, align, bold, sw, sh, fontB });
  }
  print(text: string) {
    this.println(text);
  }
  newLine() {
    this.println('');
  }
  bold(on: boolean) {
    this.isBold = on;
  }
  alignLeft() {
    this.align = 'left';
  }
  alignCenter() {
    this.align = 'center';
  }
  alignRight() {}
  setTextNormal() {
    [this.sw, this.sh] = [1, 1];
  }
  setTextDoubleHeight() {
    [this.sw, this.sh] = [1, 2];
  }
  setTextDoubleWidth() {
    [this.sw, this.sh] = [2, 1];
  }
  setTextQuadArea() {
    [this.sw, this.sh] = [2, 2];
  }
  setTextSize(height: number, width: number) {
    [this.sw, this.sh] = [width + 1, height + 1];
  }
  setTypeFontA() {
    this.fontB = false;
  }
  setTypeFontB() {
    this.fontB = true;
  }
  drawLine() {
    this.println('-'.repeat(COLS));
  }
  leftRight(left: string, right: string) {
    this.println(left + ' '.repeat(Math.max(1, COLS - left.length - right.length)) + right);
  }
  async printImageBuffer(png: Buffer) {
    const { width = 0, height = 0 } = await sharp(png).metadata();
    this.lines.push({ png, width, height, align: this.align });
    return png;
  }
  async isPrinterConnected() {
    return true;
  }
  cut() {}
  clear() {}
  async execute() {}
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function paper(
  data: ReceiptData,
  template: ReceiptTemplate = 'guess'
): Promise<Buffer> {
  const printer = new PaperPrinter();
  await renderTemplate(printer as unknown as ThermalPrinterLike, template, data);
  const parts: string[] = [];
  let y = 24;
  for (const line of printer.lines) {
    if ('png' in line) {
      const x = EDGE + (line.align === 'center' ? (WIDTH - line.width) / 2 : 0);
      const href = `data:image/png;base64,${line.png.toString('base64')}`;
      parts.push(
        `<image x="${x}" y="${y}" width="${line.width}" height="${line.height}" href="${href}"/>`
      );
      y += line.height;
      continue;
    }
    // Font A is 12 × 24 dots a character, font B 9 × 17; a monospace font
    // at 5/3 of the cell width has that advance.
    const [cw, ch] = line.fontB ? [9, 17] : [12, 24];
    const x = EDGE + (line.align === 'center' ? WIDTH / 2 : 0);
    parts.push(
      `<text transform="translate(${x},${y + (ch - 5) * line.sh}) scale(${line.sw},${line.sh})"` +
        ` text-anchor="${line.align === 'center' ? 'middle' : 'start'}" font-size="${(cw * 5) / 3}"` +
        ` font-weight="${line.bold ? 'bold' : 'normal'}" xml:space="preserve">${esc(line.text)}</text>`
    );
    y += ch * line.sh;
  }
  const height = y + 48;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAPER}" height="${height}">` +
    `<rect width="100%" height="100%" fill="#fff"/>` +
    `<g font-family="DejaVu Sans Mono, monospace" fill="#000">${parts.join('')}</g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export function example(
  name: string,
  elapsedMs: number,
  guess: Partial<GuessReceiptData>
): ReceiptData {
  return {
    competitor: {
      name,
      club: null,
      status: 'OK',
      no_timing: false,
      elapsed_time_ms: elapsedMs,
    } as CompetitorView,
    competition: {
      id: 'c',
      name: 'Skinkloppet',
      date: '2026-12-12',
      receipt_template: 'classic',
      auto_print: true,
    },
    classObj: { id: 'k', name: 'Kort bana' },
    course: { id: '', name: '', length_m: null, climb_m: null, control_codes: [] },
    placeContext: { place: null, behind_leader_ms: null, leader_name: null, class_rows: [] },
    guess: {
      layout: process.env.LOOL_GUESS_RECEIPT_LAYOUT === 'scoreboard' ? 'scoreboard' : 'meos',
      start_clock: '10:15:00',
      finish_clock: new Date(Date.UTC(2026, 0, 1, 10, 15) + elapsedMs).toISOString().slice(11, 19),
      guess_ms: 32 * 60_000,
      deviation_s: Math.floor(elapsedMs / 1000) - 32 * 60,
      garland: 'girlang-rak',
      motif: { art: 'gran' },
      ...guess,
    },
  };
}

export async function preview(): Promise<Buffer> {
  const sheets = await Promise.all([
    paper(example('Anna Andersson', 33 * 60_000 + 15_000, {})),
    paper(
      example('Bertil Berg', 30 * 60_000 + 40_000, {
        garland: 'girlang-bage',
        motif: { art: 'gubbe-i-mal' },
      })
    ),
    paper(example('Cecilia Ceder', 32 * 60_000, { motif: { art: 'gris-med-rosett' } })),
  ]);
  const metas = await Promise.all(sheets.map((s) => sharp(s).metadata()));
  const gap = 32;
  const height = Math.max(...metas.map((m) => m.height ?? 0)) + 2 * gap;
  return sharp({
    create: {
      width: sheets.length * (PAPER + gap) + gap,
      height,
      channels: 3,
      background: '#9a9a9a',
    },
  })
    .composite(sheets.map((input, i) => ({ input, left: gap + i * (PAPER + gap), top: gap })))
    .png()
    .toBuffer();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, flag, device] = process.argv.slice(2);
  if (out === undefined || (flag !== undefined && (flag !== '--print' || device === undefined))) {
    console.error('usage: guess-receipt-preview.ts <out.png> [--print <device | tcp://ip:9100>]');
    process.exit(2);
  }
  writeFileSync(out, await preview());
  console.log(out);
  if (device !== undefined) {
    const sink = createNodeThermalPrinterSink({ printerType: 'epson', devicePath: device });
    await sink.print({
      template: 'guess',
      competition_id: 'provutskrift',
      card_number: 0,
      data: example('Anna Andersson', 33 * 60_000 + 15_000, {}),
    });
    sink.dispose();
    console.log(`printed on ${device}`);
  }
}
