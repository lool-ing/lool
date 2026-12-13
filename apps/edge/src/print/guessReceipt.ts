// Authored for lool. Not ported from upstream.
//
// When a read-out prints the guess receipt (templates/guess.ts), and what it
// says. In a "Gissa din tid" competition (ADR-0019) a runner of a guessing
// class read out after the race start gets one; a fika guest, or a card read
// before the start, gets none. The numbers are the guess results' own
// (projection/guessResults.ts), so the receipt and the board agree. It shows
// no place: nobody learns who wins before the prize giving.

import { eq } from 'drizzle-orm';

import type { DbHandle } from '../db/index.ts';
import type { Class, Competition } from '../db/types.ts';
import { classes, competitions } from '../db/schema.ts';
import { loadGuesses, type Guess } from '../projection/guesses.ts';
import { guessResults, type GuessResultsInput } from '../projection/guessResults.ts';
import type { CompetitorView } from '../projection/types.ts';
import { startMs } from '../projection/dnfMp.ts';
import { cardClockToEpochMs } from '../projection/halfDayClockMath.ts';
import { competitionClockOffsetMin, formatClockTime } from '../time/competitionClock.ts';
import { GARLANDS, MOTIFS, mascotFile } from './guessArt.ts';
import type { GuessReceiptData } from './sink.ts';

export interface GuessReceiptInput {
  competition: GuessResultsInput['competition'] & Pick<Competition, 'date' | 'clockOffsetMin'>;
  cls: GuessResultsInput['classes'][number] & Pick<Class, 'startMethod'>;
  view: CompetitorView;
  guesses: ReadonlyMap<string, readonly Guess[]>;
  /** The operator's kvitto-maskot.png, or null. */
  mascot: string | null;
  layout?: GuessReceiptData['layout'];
  random?: () => number;
}

/** The guess receipt for the runner's latest read, or null when none is due. */
export function guessReceipt(input: GuessReceiptInput): GuessReceiptData | null {
  const started = input.competition.raceStartedAtMs;
  const read = input.view.card_read_history.at(-1);
  if (
    input.competition.resultForm !== 'guess_time' ||
    !input.cls.guesses ||
    started === null ||
    read === undefined ||
    read.event_time_ms < started
  )
    return null;
  // The runner alone: the receipt shows no place.
  const board = guessResults({
    competition: input.competition,
    classes: [input.cls],
    competitors: [input.view],
    guesses: input.guesses,
    nowMs: read.event_time_ms,
  }).classes[0]!;
  const row = [...board.finished, ...board.out, ...board.other].find(
    (r) => r.competitor_id === input.view.id
  );
  if (row === undefined) return null;

  const random = input.random ?? Math.random;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const mascot = input.mascot === null ? [] : [{ file: input.mascot }];
  const c = input.competition;
  const v = input.view;
  const offsetMin = competitionClockOffsetMin(c.date, c.clockOffsetMin);
  // The start and finish the running time is measured from, as the IOF
  // export (xml/iofExport.ts raceTimes); none where the class shows no time.
  const start =
    startMs({
      start: read.start,
      cardType: read.card_type,
      readAtMs: read.event_time_ms,
      drawnStartMs: v.start_time_ms,
      clockOffsetMin: offsetMin,
      startMethod: input.cls.startMethod,
    }) ?? c.plannedStartMs;
  const finish =
    v.manual_finish_ms ??
    (read.finish === null
      ? null
      : cardClockToEpochMs(read.finish, read.card_type, read.event_time_ms, offsetMin));
  const clock = (ms: number | null) =>
    ms === null || v.no_timing ? null : formatClockTime(ms, offsetMin);
  return {
    layout: input.layout ?? 'meos',
    start_clock: clock(start),
    finish_clock: clock(finish),
    guess_ms: row.guess_ms,
    deviation_s: row.deviation_s,
    garland: pick(GARLANDS),
    motif: pick([...MOTIFS.map((art) => ({ art })), ...mascot]),
  };
}

/** guessReceipt() from the database. Undefined outside a guess competition,
 * where the competition's own receipt prints. */
export function loadGuessReceipt(
  handle: DbHandle,
  competitionId: string,
  view: CompetitorView
): GuessReceiptData | null | undefined {
  const competition = handle.db
    .select()
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .get();
  if (competition?.resultForm !== 'guess_time') return undefined;
  const cls = handle.db.select().from(classes).where(eq(classes.id, view.class_id)).get();
  if (cls === undefined) return null;
  return guessReceipt({
    competition,
    cls,
    view,
    guesses: loadGuesses(handle, competitionId),
    mascot: mascotFile(handle.sqlite.name),
    layout: guessLayout(),
  });
}

/** The scoreboard stays a choice until it has been printed on real paper,
 * and only on the direct printer: CUPS prints a picture as "[image]". */
export function guessLayout(
  env: Record<string, string | undefined> = process.env
): GuessReceiptData['layout'] {
  const direct = env.LOOL_PRINTER === 'direct' || env.LOOL_PRINTER === 'escpos';
  return direct && env.LOOL_GUESS_RECEIPT_LAYOUT === 'scoreboard' ? 'scoreboard' : 'meos';
}
