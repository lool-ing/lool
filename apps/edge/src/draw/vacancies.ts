// Authored for lool. Not ported from upstream.
//
// Vacant start places (vakansplatser, SOFT TR 7.3.2) in a drawn order.
// The three positions mimic MeOS (oEvent::VacantPosition, MeOS
// code/oEvent.h:540-544; drawList moves vacancies first or last,
// code/oEventDraw.cpp:2570-2582 and 2607-2612). Mixed is our own: MeOS draws
// vacancies as runners of a "vacant" club, so its club spreading keeps them
// apart. Here each vacancy takes a random gap between runners, one per gap
// while gaps remain, so a redraw puts them elsewhere (SOFT TR 7.5.2) and no
// runner gets a new same-club neighbour. Gaps between club mates (and at a
// seam to the same club) are taken first: TR 7.5.1 does not say whether a
// vacant place separates two runners, and this way the order has the fewest
// neighbours under both readings (a vacancy breaks at most one pair).

import type { DrawBoundary, DrawRunner, DrawSlot, RngFn, VacantPosition } from './types.ts';

export function placeVacancies(
  order: readonly DrawRunner[],
  count: number,
  position: VacantPosition,
  rng: RngFn,
  boundary: DrawBoundary = {}
): DrawSlot[] {
  if (count <= 0) return [...order];
  const blanks: DrawSlot[] = Array.from({ length: count }, () => null);
  if (position === 'First') return [...blanks, ...order];
  if (position === 'Last') return [...order, ...blanks];

  // Mixed. Gap g lies before order[g]; gap order.length is after the last.
  const gaps = order.length + 1;
  const perGap = new Array<number>(gaps).fill(0);
  const clubBefore = (g: number) => (g === 0 ? boundary.before : order[g - 1]!.club);
  const clubAfter = (g: number) => (g === order.length ? boundary.after : order[g]!.club);
  const mates = (g: number) => clubBefore(g) != null && clubBefore(g) === clubAfter(g);
  const all = Array.from({ length: gaps }, (_, i) => i);
  const first = all.filter(mates);
  for (let left = count, round = 0; left > 0; left -= Math.min(left, gaps), round++) {
    // One round: min(left, gaps) distinct gaps, uniformly (partial Fisher-Yates);
    // in the first round the gaps between club mates come first.
    const idx = round === 0 ? [...first, ...all.filter((g) => !mates(g))] : [...all];
    const split = round === 0 ? first.length : 0;
    for (let i = 0; i < Math.min(left, gaps); i++) {
      const j = i < split ? rng(i, split) : rng(i, gaps);
      [idx[i], idx[j]] = [idx[j]!, idx[i]!];
      perGap[idx[i]!] = perGap[idx[i]!]! + 1;
    }
  }
  const out: DrawSlot[] = [];
  for (let g = 0; g < gaps; g++) {
    for (let v = 0; v < perGap[g]!; v++) out.push(null);
    if (g < order.length) out.push(order[g]!);
  }
  return out;
}
