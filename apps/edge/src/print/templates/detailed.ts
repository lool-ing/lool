// Authored for lool. Not ported from upstream.
//
// Detailed receipt — per-leg analysis with split time, leg rank, and
// time-lost-to-leader columns.
// caveat: legRank + timeLost-per-leg are not yet on CompetitorView
// (the IOF XML export computes them). For now we print the
// raw split times + cum; the rank/lost columns surface as `—` placeholders
// that a reducer extension fills in.
//

import type { HalfDayClock } from '@lool-ing/sportident';
import type { ReceiptData } from '../sink.ts';
import type { ThermalPrinterLike } from '../templates.ts';
import {
  controlRows,
  finishedInClass,
  formatElapsed,
  formatGap,
  halfDayClockGapMs,
  receiptTime,
} from '../templates.ts';

export default async function detailed(
  printer: ThermalPrinterLike,
  data: ReceiptData
): Promise<void> {
  printer.alignCenter();
  printer.bold(true);
  printer.println(data.competition.name);
  printer.bold(false);
  printer.println(data.competition.date);
  printer.drawLine();

  printer.alignLeft();
  printer.bold(true);
  printer.println(data.competitor.name);
  printer.bold(false);
  printer.leftRight(data.classObj.name, `Bricka ${data.competitor.card_number ?? '—'}`);
  // SOFT TR 7.5.4: the bib, when the runner has one.
  if (data.competitor.bib !== null) printer.println(`Startnr ${data.competitor.bib}`);
  printer.drawLine();

  printer.println('Str  Kod    Split   Rank Lost');
  let prev = data.competitor.latest_start;
  const cardType = data.competitor.card_read_history.at(-1)?.card_type;
  for (const row of controlRows(data)) {
    const tag = row.no.padEnd(3, ' ');
    const code = String(row.code).padEnd(5, ' ');
    if (row.label === 'struken') {
      printer.println(`${tag}  ${code} struken`);
      continue;
    }
    // no split times for an untimed class.
    const splitMs =
      row.punch === null || data.competitor.no_timing
        ? null
        : halfDayClockGapMs(prev, row.punch, cardType);
    const split = formatElapsed(splitMs).padStart(7, ' ');
    const label = row.label === null ? '' : ` ${row.label}`;
    printer.println(`${tag}  ${code} ${split}     —     —${label}`);
    // An extra punch does not move the running leg start.
    // A code-only punch has no time: the next leg runs from the last timed one.
    if (row.punch !== null && row.label === null && row.punch.seconds_in_half_day !== null) {
      prev = row.punch as HalfDayClock;
    }
  }

  printer.drawLine();
  printer.bold(true);
  printer.leftRight('TOTAL', receiptTime(data.competitor));
  printer.bold(false);

  if (data.placeContext.place !== null) {
    printer.println(`Plats ${data.placeContext.place} av ${finishedInClass(data)} i mål`);
  }
  const gap = formatGap(data.placeContext.behind_leader_ms);
  if (gap.length > 0) printer.println(gap);

  if (data.competitor.missing_codes.length > 0) {
    printer.println(`Saknade: ${data.competitor.missing_codes.join(', ')}`);
  }
}
