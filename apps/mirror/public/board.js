// Authored for lool. Not ported from upstream.
//
// What the live page decides about a class, kept apart from the DOM so
// board.test.ts can check it.

export const HIDDEN_NOTE = 'Resultaten avslöjas på prisutdelningen 🎁';

/** Results are public only once an official has revealed them at the
 * prize-giving; a missing flag (an older edge or snapshot) counts as not. */
export const revealed = (results) => results?.results_revealed === true;

/** Everyone with the closest and the furthest guess in a class (a tie
 * names them all), or null until someone has placed. Provisional while
 * runners are still out. */
export function podium(c) {
  const winners = c.finished.filter((r) => r.winner);
  const worst = c.finished.filter((r) => r.worst && !r.winner);
  // One winner over the whole race leaves the other classes without one.
  if (winners.length === 0 && worst.length === 0) return null;
  return { winners, worst, provisional: c.out.length > 0 };
}

/** The organisers list: one entry per class that counts it, all marked
 * (the rest, if an edge ever sends any, after), or null until someone is
 * on it. */
export function organiserList(organisers) {
  if (!organisers || organisers.length === 0) return null;
  return {
    marked: organisers.filter((o) => o.marked),
    rest: organisers.filter((o) => !o.marked),
  };
}

/** Runners still out in any class that counts the largest deviation can
 * still move the organisers list, and so each class's furthest. */
export function organisersProvisional(classes) {
  return classes.some((c) => c.counts_worst && c.out.length > 0);
}
