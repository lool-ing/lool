// Authored for lool. Not ported from upstream.
//
// Template dispatcher + the structural type for the subset of
// node-thermal-printer's API that the templates use (ThermalPrinterLike).
// Six templates: classic, standing, detailed, top4, minimal, kids. Each
// is a pure async (printer, data) -> void function — no I/O of its own,
// no state, no second generateSkogis call inside the template (W-3
// LOCKED — kids reads stats from data.skogisStats populated by the route
// handler / auto-print bridge at the envelope construction site).

import type { HalfDayClock } from '@lool-ing/sportident';
import type { StoredPunch } from '@lool-ing/shared-types';
import { softStatus, SOFT_STATUS_SV } from '@lool-ing/shared-types';

import type { ReceiptData, ReceiptTemplate } from './sink.ts';
import type { CompetitorView, ResultView } from '../projection/types.ts';
import { formatClockTime } from '../time/competitionClock.ts';
import { matchCourse } from '../projection/dnfMp.ts';

import classic from './templates/classic.ts';
import standing from './templates/standing.ts';
import detailed from './templates/detailed.ts';
import top4 from './templates/top4.ts';
import minimal from './templates/minimal.ts';
import kids from './templates/kids.ts';
import guess from './templates/guess.ts';
import guessSlip from './templates/guessSlip.ts';

/** Structural subset of node-thermal-printer's ThermalPrinter the templates
 * call. Keeping this typed locally means a) the tests can inject a fake
 * without `as any` casts, and b) we don't import the heavy real-library
 * type into every template module. */
export interface ThermalPrinterLike {
  isPrinterConnected(): Promise<boolean>;
  println(text: string): void;
  print(text: string): void;
  newLine(): void;
  bold(on: boolean): void;
  alignLeft(): void;
  alignCenter(): void;
  alignRight(): void;
  drawLine(character?: string): void;
  cut(options?: { feed?: number; verticalTabAmount?: number }): void;
  printImageBuffer(buffer: Buffer): Promise<Buffer>;
  setTextNormal(): void;
  setTextDoubleHeight(): void;
  setTextDoubleWidth(): void;
  setTextQuadArea(): void;
  /** Magnification 0–7 (1× to 8×) of height and width. */
  setTextSize(height: number, width: number): void;
  setTypeFontA(): void;
  setTypeFontB(): void;
  execute(): Promise<void>;
  clear(): void;
  leftRight(left: string, right: string): void;
}

export type TemplateRenderer = (
  printer: ThermalPrinterLike,
  data: ReceiptData
) => Promise<void> | void;

const RENDERERS: Record<ReceiptTemplate, TemplateRenderer> = {
  classic,
  standing,
  detailed,
  top4,
  minimal,
  kids,
  guess,
  guess_slip: guessSlip,
};

/** Render `data` to the printer using the named template. Pure dispatcher —
 * no fallbacks; an unknown template name is a programmer bug (the route
 * handler validates against the ReceiptTemplate union before reaching us). */
export async function renderTemplate(
  printer: ThermalPrinterLike,
  name: ReceiptTemplate,
  data: ReceiptData
): Promise<void> {
  await RENDERERS[name](printer, data);
}

// Format helpers shared by every text template -------------------------------

/** Format elapsed milliseconds as `M:SS` or `H:MM:SS` (auto). */
export function formatElapsed(ms: number | null): string {
  if (ms === null) return '—';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec - h * 3600) / 60);
  const s = totalSec - h * 3600 - m * 60;
  const pad = (n: number): string => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

/** What a receipt prints for the running time. A run that is not approved
 * prints SOFT's status name instead ("Ej godkänd", "Diskad", "Ej start";
 * TA till TR 7.8.2), and an OK run in an untimed class "Deltagit" (TR
 * 4.21.3: no time). */
export function receiptTime(
  c: Pick<CompetitorView, 'no_timing' | 'status' | 'elapsed_time_ms'>
): string {
  if (c.status === 'PEND') return c.no_timing ? '—' : formatElapsed(c.elapsed_time_ms);
  const soft = softStatus(c.status, { noTiming: c.no_timing });
  return soft === 'OK' ? formatElapsed(c.elapsed_time_ms) : SOFT_STATUS_SV[soft];
}

/** A result-row's time column: the time for an OK row, else SOFT's name. */
export function rowTime(row: Pick<ResultView, 'soft_status' | 'elapsed_time_ms'>): string {
  return row.soft_status === 'OK'
    ? formatElapsed(row.elapsed_time_ms)
    : SOFT_STATUS_SV[row.soft_status];
}

/** One line of the controls table. `label` is text, not colour: thermal
 * paper has no strike-through, so a voided control prints "struken". */
export interface ControlRow {
  /** Running number of a real course control; '–' struck, '+' extra. */
  no: string;
  code: number;
  /** The punch, or null for a struck or missing control. */
  punch: StoredPunch | null;
  label: 'struken' | 'extra' | 'fel ordn.' | 'för hand' | null;
}

/** The controls table of a receipt: course controls in course order (a voided
 * one as "struken", not missing; one punched by hand as "för hand"), then punches not on the course as "extra",
 * or "fel ordn." when the control is on the course but was punched out of
 * order (the reducer's out_of_order_codes). */
export function controlRows(data: ReceiptData): ControlRow[] {
  const voided = new Set(data.course.voided_codes ?? []);
  const punches = data.competitor.latest_punches;
  const live = data.course.control_codes.filter((c) => !voided.has(c));
  const match = matchCourse(
    punches.map((p) => p.code),
    live,
    undefined,
    // A print job queued before manual punches existed has none.
    (data.competitor.manual_punches ?? []).map((p) => p.control_code)
  );
  const manual = new Set(match.manual);
  const used = new Set(match.matched);
  const rows: ControlRow[] = [];
  let n = 0;
  let li = 0;
  for (const code of data.course.control_codes) {
    if (voided.has(code)) {
      rows.push({ no: '–', code, punch: null, label: 'struken' });
      continue;
    }
    const position = li++;
    const idx = match.matched[position] as number;
    rows.push({
      no: String(++n),
      code,
      punch: idx >= 0 ? (punches[idx] as StoredPunch) : null,
      label: manual.has(position) ? 'för hand' : null,
    });
  }
  punches.forEach((p, i) => {
    if (used.has(i) || voided.has(p.code)) return;
    rows.push({
      no: '+',
      code: p.code,
      punch: p,
      label: data.competitor.out_of_order_codes.includes(p.code) ? 'fel ordn.' : 'extra',
    });
  });
  return rows;
}

/** Runners in the class with a place: the "y" of "Plats x av y i mål". */
export function finishedInClass(data: ReceiptData): number {
  return data.placeContext.class_rows.filter((r) => r.place !== null).length;
}

/** Format the +M:SS leader-gap suffix used by every template's place line. */
export function formatGap(behindMs: number | null): string {
  if (behindMs === null) return '';
  if (behindMs === 0) return 'Leder';
  return `+${formatElapsed(behindMs)} efter ledaren`;
}

/** Subtract two half-day clocks (modular wrap-around). Returns the gap in
 * milliseconds, or null if either argument is null. An SI5 card has no PM
 * bit (12:03 reads as 00:03), so its gaps wrap at 12 h, as the readout
 * screen's splits do; other cards use `half_day` and wrap at 24 h.
 * shortcut: an SI5 gap of 12 h or more wraps; use cardClockToEpochMs with
 * the read time if that ever matters. */
export function halfDayClockGapMs(
  from: { seconds_in_half_day: number; half_day: 0 | 1 } | StoredPunch | HalfDayClock | null,
  to: { seconds_in_half_day: number; half_day: 0 | 1 } | StoredPunch | HalfDayClock | null,
  cardType?: string
): number | null {
  if (from === null || to === null) return null;
  // A code-only punch (SI5 31-36) has no time.
  if (
    from.seconds_in_half_day === null ||
    from.half_day === null ||
    to.seconds_in_half_day === null ||
    to.half_day === null
  ) {
    return null;
  }
  const period = cardType === 'SI5' ? 12 * 3600 : 24 * 3600;
  const pm = cardType === 'SI5' ? 0 : 12 * 3600;
  const diff =
    to.seconds_in_half_day + to.half_day * pm - (from.seconds_in_half_day + from.half_day * pm);
  return (((diff % period) + period) % period) * 1000;
}

/** Format epoch ms as HH:MM:SS on the competition clock (`clockOffsetMin`
 * from UTC, ADR-0009), independent of the server's own time zone. */
export function formatStartTime(epochMs: number, clockOffsetMin: number): string {
  return formatClockTime(epochMs, clockOffsetMin);
}
