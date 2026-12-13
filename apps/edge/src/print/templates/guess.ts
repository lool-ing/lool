// Authored for lool. Not ported from upstream.
//
// The guess receipt of a "Gissa din tid" competition (ADR-0019), laid out
// like a MeOS split receipt: the heading centred, then name and class, then
// the time lines (start, finish, time, guess) with labels left and times
// right, and last, largest, how far off the guess was. With
// LOOL_GUESS_RECEIPT_LAYOUT=scoreboard that part is a picture instead
// (scoreboard.ts). A garland on top and
// a Christmas picture drawn per receipt; at the foot a quiet "Powered by" over
// the wordmark, as MeOS ends with "Av MeOS". No place: nobody learns who wins
// before the prize giving. data.guess is filled where the envelope is built
// (print/guessReceipt.ts), as the kids template's skogisStats (W-3); the
// pictures are already rasterised (guessArt.ts).

import { formatGuess } from '@lool-ing/shared-types';

import type { ReceiptData } from '../sink.ts';
import type { ThermalPrinterLike } from '../templates.ts';
import { formatElapsed, receiptTime } from '../templates.ts';
import { FOOTER, artPng, mascotPng } from '../guessArt.ts';
import { scoreboardPng, splitTitle, wrapWords } from '../scoreboard.ts';

/** Font A fits 48 characters across the 72 mm the printer reaches; two
 * characters (24 dots) each side make the 3 mm margin. */
const COLS = 48;
const IN = '  ';

/** A picture that cannot be read is left out; the text still prints. */
export async function picture(
  printer: ThermalPrinterLike,
  png: () => Buffer | Promise<Buffer>
): Promise<void> {
  try {
    await printer.printImageBuffer(await png());
  } catch (err) {
    process.stderr.write(`guess receipt: picture left out: ${(err as Error).message}\n`);
  }
}

/** What the receipt says, the same in both layouts. */
function lines(data: ReceiptData) {
  const g = data.guess;
  const off = g?.deviation_s ?? null;
  return {
    start: g?.start_clock ?? '—',
    finish: g?.finish_clock ?? '—',
    time: receiptTime(data.competitor),
    guess: g?.guess_ms != null ? formatGuess(g.guess_ms) : '—',
    off: off === null ? null : `Du var ${formatElapsed(Math.abs(off) * 1000)} ifrån`,
    dir:
      off === null
        ? null
        : `(${off === 0 ? 'exakt rätt!' : off < 0 ? 'för snabb' : 'för långsam'})`,
  };
}

/** The MeOS layout, in the printer's own text. */
function meos(printer: ThermalPrinterLike, data: ReceiptData): void {
  const t = lines(data);
  // A continuous thin line (─ is in the printer's PC437 page).
  const rule = () => printer.println(IN + '─'.repeat(COLS - 2 * IN.length));
  const row = (label: string, value: string) => printer.leftRight(IN + label, value + IN);

  const { club, title } = splitTitle(data.competition.name);
  printer.alignCenter();
  if (club !== null) printer.println(club);
  printer.setTextQuadArea();
  printer.bold(true);
  // Double width: 24 characters a line, two left for the margin.
  for (const l of wrapWords(title, (s) => s.length <= COLS / 2 - 2)) printer.println(l);
  printer.bold(false);
  printer.setTextNormal();
  printer.println(data.competition.date);
  printer.newLine();

  printer.alignLeft();
  printer.bold(true);
  printer.println(IN + data.competitor.name);
  printer.bold(false);
  printer.println(IN + data.classObj.name);
  rule();
  row('Start', t.start);
  row('Mål', t.finish);
  row('Din tid', t.time);
  row('Din gissning', t.guess);
  rule();
  if (t.off !== null) {
    printer.setTextQuadArea();
    printer.bold(true);
    // One double-width character is the same 3 mm.
    printer.println(` ${t.off}`);
    printer.bold(false);
    printer.setTextNormal();
    printer.println(IN + t.dir);
  }
}

export default async function guess(printer: ThermalPrinterLike, data: ReceiptData): Promise<void> {
  const g = data.guess;
  printer.alignCenter();
  if (g !== undefined) await picture(printer, () => artPng(g.garland));
  if (g?.layout === 'scoreboard') {
    const t = lines(data);
    try {
      const board = await scoreboardPng({
        ...t,
        ...splitTitle(data.competition.name),
        date: data.competition.date,
        name: data.competitor.name,
        cls: data.classObj.name,
      });
      printer.alignCenter();
      await printer.printImageBuffer(board);
    } catch (err) {
      // No picture, no lost receipt: the text layout instead.
      process.stderr.write(`guess receipt: scoreboard left out: ${(err as Error).message}\n`);
      meos(printer, data);
    }
  } else {
    meos(printer, data);
  }

  printer.alignCenter();
  if (g !== undefined) {
    printer.newLine();
    const m = g.motif;
    await picture(printer, () => ('file' in m ? mascotPng(m.file) : artPng(m.art)));
  }
  printer.newLine();
  printer.setTypeFontB();
  printer.println('Powered by');
  printer.setTypeFontA();
  await picture(printer, () => artPng(FOOTER));
}
