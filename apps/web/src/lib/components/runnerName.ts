// Authored for lool. Not ported from upstream.
//
// A runner picked from Eventor gets the name the entry list import gives
// (edge xml/iofImport.ts): "Given Family". One person, one name, on the
// big screen, the live page and the receipt alike.

export function eventorFullName(p: { given_name: string; family_name: string }): string {
  return `${p.given_name} ${p.family_name}`.trim();
}

/** A search box's words found in a runner's texts, in any order and as
 * parts of words: "ber bo" and "Berg, Bo" both find "Bo Berg". */
export function matchesWords(query: string, ...texts: Array<string | null>): boolean {
  const hay = texts.join(' ').toLocaleLowerCase('sv');
  return query
    .toLocaleLowerCase('sv')
    .split(/[\s,]+/)
    .every((w) => hay.includes(w));
}
