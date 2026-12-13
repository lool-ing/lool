// Authored for lool. Not ported from upstream.
//
// What the "Gissa din tid" big screen shows, from guess-results and the
// fika board (ADR-0019): the slides it turns through, the runner of the
// latest read and the next guessed finish. Pure, so the screen's timers
// stay thin.

import type {
  FikaBoardDTO,
  FikaGuestDTO,
  GuessClassDTO,
  GuessOrganiserDTO,
  GuessResultsDTO,
  GuessRunnerDTO,
} from '@lool-ing/shared-types';

/** What fits on a 1080p TV: placed runners per class slide (until the
 * screen has measured what fits), guests per fika slide. A longer list
 * turns through pages. */
export const CLASS_ROWS = 10;
export const OUT_ROWS = 8;
export const FIKA_ROWS = 8;
/** Unmarked organisers per slide, under the marked ones, until the screen
 * has measured what fits. */
export const ORGANISER_ROWS = 8;

export type Slide =
  | { kind: 'class'; cls: GuessClassDTO; rows: GuessRunnerDTO[]; out: GuessRunnerDTO[] }
  | { kind: 'organisers'; marked: GuessOrganiserDTO[]; rows: GuessOrganiserDTO[] }
  | { kind: 'fika'; guests: FikaGuestDTO[] };

const pages = <T>(list: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.max(1, Math.ceil(list.length / size)) }, (_, i) =>
    list.slice(i * size, (i + 1) * size)
  );

/** Each guessing class in the order the edge gives, a slide per page of
 * placed runners and of runners still out, then the organisers list once
 * someone is on it (the marked ones on every page), then the fika board
 * (most eaten first) when it has guests. */
export function slides(
  results: GuessResultsDTO | null,
  fika: FikaBoardDTO | null,
  organiserRows = ORGANISER_ROWS,
  classRows = CLASS_ROWS
): Slide[] {
  const out: Slide[] = (results?.classes ?? [])
    .filter((c) => c.guesses)
    .flatMap((cls) => {
      const placed = pages(cls.finished, classRows);
      const out = pages(cls.out, OUT_ROWS);
      return Array.from({ length: Math.max(placed.length, out.length) }, (_, i) => ({
        kind: 'class' as const,
        cls,
        rows: placed[i] ?? [],
        out: out[i] ?? [],
      }));
    });
  const organisers = results?.organisers ?? [];
  if (organisers.length > 0) {
    const marked = organisers.filter((o) => o.marked);
    // shortcut: the marked ones are never paged; a count far above 2, or a
    // long tie at the cut, overflows the slide. Page them if that comes.
    for (const rows of pages(
      organisers.filter((o) => !o.marked),
      organiserRows
    ))
      out.push({ kind: 'organisers', marked, rows });
  }
  if (fika !== null && fika.guests.length > 0) {
    const byTotal = [...fika.guests].sort(
      (a, b) => b.total - a.total || a.name.localeCompare(b.name, 'sv')
    );
    for (const guests of pages(byTotal, FIKA_ROWS)) out.push({ kind: 'fika', guests });
  }
  return out;
}

const everyone = (c: GuessClassDTO) => [...c.finished, ...c.out, ...c.other];

/** The runner the latest read belongs to, with their class. */
export function latestRunner(
  results: GuessResultsDTO | null
): { runner: GuessRunnerDTO; className: string } | null {
  const id = results?.latest_read?.competitor_id;
  if (id === undefined) return null;
  for (const c of results!.classes) {
    const runner = everyone(c).find((r) => r.competitor_id === id);
    if (runner !== undefined) return { runner, className: c.name };
  }
  return null;
}

/** The first guessed finish still ahead of `nowMs`, over all classes. */
export function nextFinish(
  results: GuessResultsDTO | null,
  nowMs: number
): { runner: GuessRunnerDTO; className: string; atMs: number } | null {
  let best: { runner: GuessRunnerDTO; className: string; atMs: number } | null = null;
  for (const c of results?.classes ?? [])
    for (const r of c.out) {
      const at = r.expected_finish_ms;
      if (at !== null && at > nowMs && (best === null || at < best.atMs))
        best = { runner: r, className: c.name, atMs: at };
    }
  return best;
}

/** "+0:48" / "−1:05": running time minus guess, whole seconds. */
export function signedDeviation(s: number): string {
  const abs = Math.abs(s);
  const mmss = `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
  return `${s < 0 ? '−' : '+'}${mmss}`;
}

/** h:mm:ss from an hour, else m:ss; for clocks and countdowns. */
export function clockSpan(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
