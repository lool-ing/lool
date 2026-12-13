// Authored for lool. Not ported from upstream.

/** A competition's own name, short enough for a menu heading: without the
 * club before it and the year after it ("Byns OK:s Skinkloppet 2026" is
 * "Skinkloppet"). */
export function raceName(name: string): string {
  const short = name
    .trim()
    .replace(/^.*:s\s+(?=\S)/, '')
    .replace(/\s+(19|20)\d\d$/, '');
  return short === '' ? name.trim() : short;
}
