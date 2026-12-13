// Authored for lool. Not ported from upstream.
//
// PrinterSink interface sink injection. Production passes
// the real node-thermal-printer (ESC/POS) driver; the dev
// routes and unit tests pass the stdout-sink or an in-memory
// recorder. The interface is intentionally minimal: isPrinterConnected
// for the UI status badge, print(envelope) for the actual receipt emit.
//
// refines PrintEnvelope.data into a typed ReceiptData shape that
// the production ESC/POS driver consumes (resolved competitor + competition
// + class + course + placeContext + optional skogisStats for the kids
// template). For backward-compat, the stdout-sink continues to
// accept the same envelope shape verbatim — it serialises to JSON via
// JSON.stringify which doesn't care about the type refinement.
//
// W-3 LOCKED: skogisStats lives inside data so the kids template
// is a thin renderer (NO second generateSkogis call inside the template).
// The print route + auto-print bridge populate skogisStats at the envelope
// construction site for template === 'kids'; for the other 5 templates the
// field is omitted (undefined).
//
// Notes:
// - PrintEnvelope.data refined to ReceiptData
//
// (snake_case at the I/O boundary): receipt fields stay
// snake_case in the print payload — see stdout-sink.ts JSON keys.

import type { CompetitorView, ResultView } from '../projection/types.ts';
import type { SkogisStats } from '@lool-ing/shared-types';

/** 'guess' is never chosen by the operator: every read-out of a guessing
 * runner in a guess_time competition prints it (guessReceipt.ts). */
export type ReceiptTemplate =
  'classic' | 'standing' | 'detailed' | 'top4' | 'minimal' | 'kids' | 'guess' | 'guess_slip';

/** The slip at the guess desk (templates/guessSlip.ts): the guess alone,
 * nothing that names the runner. It is the whole of the envelope's data. */
export interface GuessSlipData {
  /** "32:00", or a fika guest's "8 fika". */
  value: string;
  /** One of MOTIFS (guessArt.ts). */
  motif: string;
  layout: GuessReceiptData['layout'];
}

/** Minimal competition snapshot the templates need. snake_case at the I/O
 * boundary. */
export interface PrintCompetition {
  id: string;
  name: string;
  date: string;
  receipt_template: ReceiptTemplate;
  auto_print: boolean;
}

/** Minimal class snapshot. */
export interface PrintClass {
  id: string;
  name: string;
}

/** Minimal course snapshot — ordered control codes drive the splits table. */
export interface PrintCourse {
  id: string;
  name: string;
  length_m: number | null;
  climb_m: number | null;
  control_codes: number[];
  /** Control codes voided course-wide; printed as "struken", never missing.
   * Omitted/empty when none. */
  voided_codes?: number[];
}

/** Placement context resolved at envelope construction (NOT inside the
 * template). For OK rows: place + behind_leader_ms + leaderName + classRows.
 * For non-OK rows: place=null, behind_leader_ms=null. classRows is the full
 * per-class result list (top-4 template slices it). */
export interface PrintPlaceContext {
  place: number | null;
  behind_leader_ms: number | null;
  leader_name: string | null;
  class_rows: ResultView[];
}

/** The guess receipt's numbers, as the guess results have them, and the
 * pictures drawn for this receipt. No place: nobody learns who wins before
 * the prize giving. */
export interface GuessReceiptData {
  /** 'meos': printer text like a MeOS split receipt. 'scoreboard': the times
   * in boxes, drawn as a picture (LOOL_GUESS_RECEIPT_LAYOUT). */
  layout: 'meos' | 'scoreboard';
  /** The runner's start, else the race's, on the competition clock (HH:MM:SS). */
  start_clock: string | null;
  /** The finish punch's clock, or the finish set by hand; null without one. */
  finish_clock: string | null;
  guess_ms: number | null;
  /** Running time minus guess, whole seconds; null unless both exist. */
  deviation_s: number | null;
  /** A name in print/guess-art/. */
  garland: string;
  /** A picture in print/guess-art/, or the operator's own mascot file. */
  motif: { art: string } | { file: string };
}

/** ReceiptData — the typed `data` field of PrintEnvelope. The
 * generic template surface; stdout-sink consumes it verbatim. */
export interface ReceiptData {
  competitor: CompetitorView;
  competition: PrintCompetition;
  classObj: PrintClass;
  course: PrintCourse;
  placeContext: PrintPlaceContext;
  /** Required when template === 'kids'; omitted otherwise. Populated at
   * the envelope construction site (route handler / auto-print bridge) so
   * the kids template is a thin renderer (W-3 LOCKED). */
  skogisStats?: SkogisStats;
  /** Required when template === 'guess'; omitted otherwise. */
  guess?: GuessReceiptData;
}

export interface PrintEnvelope {
  template: ReceiptTemplate;
  competition_id: string;
  card_number: number;
  /** Stays `unknown` at the interface level because
   * the dev simulate-read path passes a
   * narrow `{ punches }` payload). Production handlers (routes/print.ts +
   * auto-print bridge) pass a fully populated ReceiptData (see the typed
   * shape above); the ESC/POS renderer narrows via a structural cast at
   * the entry point. */
  data: unknown;
}

export interface PrinterSink {
  /** Liveness probe for the UI status badge. The stdout sink always
   * returns true; the ESC/POS driver returns false when no /dev/usb/lp0
   * is detected. */
  isPrinterConnected(): Promise<boolean>;
  /** Emit a receipt. Implementations must not throw on a disconnected
   * printer — surface the failure via isPrinterConnected() instead so the
   * REST handler can return a 503 cleanly. */
  print(envelope: PrintEnvelope): Promise<void>;
}
