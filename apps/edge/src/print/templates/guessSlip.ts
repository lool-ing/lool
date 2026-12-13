// Authored for lool. Not ported from upstream.
//
// The slip at the guess desk (ADR-0019): when a runner puts the card in
// and has a guess, the guess prints on a small slip, so the official need
// not say it aloud or turn the screen. A small Christmas picture, "Din
// gissning" and the guess large, a joke about tearing it up, and the
// wordmark. Nothing names the
// runner: the envelope holds the guess alone (routes/guesses.ts).

import type { GuessSlipData, ReceiptData } from '../sink.ts';
import type { ThermalPrinterLike } from '../templates.ts';
import { FOOTER, artPng, slipArtPng } from '../guessArt.ts';
import { slipPng } from '../scoreboard.ts';
import { picture } from './guess.ts';

/** The last lines, small: the runner tears the slip up after answering. */
export const SIGN_OFF = [
  'Denna lapp förstörs automatiskt om 5… 4… 3…',
  '…nej, det hann vi inte bygga. Riv den själv när du har svarat.',
];

export default async function guessSlip(
  printer: ThermalPrinterLike,
  data: ReceiptData
): Promise<void> {
  const s = (data as unknown as { slip: GuessSlipData }).slip;
  const text = () => {
    printer.println('Din gissning');
    printer.setTextSize(2, 2); // three times the normal size
    printer.bold(true);
    printer.println(s.value);
    printer.bold(false);
    printer.setTextNormal();
  };

  printer.alignCenter();
  await picture(printer, () => slipArtPng(s.motif));
  printer.newLine();
  if (s.layout === 'scoreboard') {
    try {
      await printer.printImageBuffer(await slipPng(s.value));
    } catch (err) {
      process.stderr.write(`guess slip: scoreboard left out: ${(err as Error).message}\n`);
      text();
    }
  } else text();
  printer.newLine();
  printer.setTypeFontB();
  for (const line of SIGN_OFF) printer.println(line);
  printer.setTypeFontA();
  await picture(printer, () => artPng(FOOTER));
}
