// Authored for lool. Not ported from upstream.
//
// The "Gissa din tid" overview screen (ADR-0019): its settings, kept in
// the address so each TV has its own link and nothing is stored on the
// edge; the grid of class panels; and the lines a class panel shows.

import type { GuessClassDTO, GuessRunnerDTO } from '@lool-ing/shared-types';

export interface OverviewSettings {
  /** The classes and their order; null = every guessing class. */
  classIds: string[] | null;
  fika: boolean;
  /** The organisers list as a panel after the classes; off unless asked. */
  organisers: boolean;
  /** Columns of class panels; null = by themselves. */
  cols: number | null;
  /** Christmas decorations; null = as the competition's theme says. */
  jul: boolean | null;
}

/** Wider than this a panel leaves a name no room. */
const MAX_COLS = 3;

export function readOverview(q: URLSearchParams): OverviewSettings {
  const list = q.get('klasser');
  const cols = Number(q.get('kolumner'));
  const jul = q.get('jul');
  const fika = q.get('fika') !== '0';
  return {
    classIds: list === null ? null : [...new Set(list.split(',').filter(Boolean))],
    fika,
    organisers: q.get('arrangorer') === '1',
    cols: Number.isInteger(cols) && cols >= 1 && cols <= (fika ? 2 : MAX_COLS) ? cols : null,
    jul: jul === '1' ? true : jul === '0' ? false : null,
  };
}

/** The query for these settings, '' when all are the default. */
export function overviewQuery(s: OverviewSettings): string {
  const q = new URLSearchParams();
  if (s.classIds !== null) q.set('klasser', s.classIds.join(','));
  if (!s.fika) q.set('fika', '0');
  if (s.organisers) q.set('arrangorer', '1');
  if (s.cols !== null) q.set('kolumner', String(s.cols));
  if (s.jul !== null) q.set('jul', s.jul ? '1' : '0');
  const text = q.toString();
  return text === '' ? '' : `?${text}`;
}

/** Panels side by side (at most two beside the fika panel, three
 * without), at most two rows; more classes than that turn in groups. */
export function overviewGrid(
  n: number,
  cols: number | null,
  fika: boolean
): { cols: number; rows: number; perPage: number } {
  const most = fika ? 2 : MAX_COLS;
  const c = Math.max(1, Math.min(cols ?? most, most, n));
  const rows = Math.max(1, Math.min(2, Math.ceil(n / c)));
  // Filled column by column: as many columns as the panels take.
  return { cols: Math.max(1, Math.ceil(Math.min(n, c * rows) / rows)), rows, perPage: c * rows };
}

export type ClassLine =
  | { kind: 'placed'; r: GuessRunnerDTO }
  | { kind: 'head'; text: 'out' | 'waiting' }
  | { kind: 'out'; r: GuessRunnerDTO }
  | { kind: 'other'; r: GuessRunnerDTO };

/** Placed runners, then those still out under a heading, then other
 * statuses: what a class panel pages through when it is too long. */
export function classLines(c: GuessClassDTO, started: boolean): ClassLine[] {
  return [
    ...c.finished.map((r) => ({ kind: 'placed' as const, r })),
    ...(c.out.length > 0
      ? [{ kind: 'head' as const, text: started ? 'out' : 'waiting' } as const]
      : []),
    ...c.out.map((r) => ({ kind: 'out' as const, r })),
    ...c.other.map((r) => ({ kind: 'other' as const, r })),
  ];
}

/** Pages of at most `size` lines; a heading never ends a page. */
export function pageLines(lines: ClassLine[], size: number): ClassLine[][] {
  const pages: ClassLine[][] = [[]];
  // One line a page: a heading alone would fill a whole turn.
  for (const l of size > 1 ? lines : lines.filter((l) => l.kind !== 'head')) {
    const page = pages.at(-1)!;
    const full = page.length >= size || (l.kind === 'head' && page.length === size - 1 && size > 1);
    if (full && page.length > 0) pages.push([l]);
    else page.push(l);
  }
  return pages;
}

export const chunk = <T>(list: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.max(1, Math.ceil(list.length / Math.max(1, size))) }, (_, i) =>
    list.slice(i * size, (i + 1) * size)
  );
