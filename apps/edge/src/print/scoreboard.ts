// Authored for lool. Not ported from upstream.
//
// The scoreboard layout of the guess receipt (LOOL_GUESS_RECEIPT_LAYOUT=
// scoreboard): heading (the club small, the title large and wrapped), name
// and the start and finish clocks, then two boxes,
// DIN TID and DIN GISSNING, and the deviation white on black. The printer's
// own text cannot draw boxes, so this part is one picture, drawn with a font
// already on the machine and thresholded like the other pictures.

import { svgToPrintPng } from './guessArt.ts';

export interface Board {
  /** The club part of the competition's name (splitTitle), or null. */
  club: string | null;
  title: string;
  date: string;
  name: string;
  cls: string;
  start: string;
  finish: string;
  time: string;
  guess: string;
  /** "Du var 1:15 ifrån", or null: no black box. */
  off: string | null;
  dir: string | null;
}

const W = 512;
const FONT = 'DejaVu Sans, Noto Sans, Liberation Sans, sans-serif';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Width of `text` in em, by an estimate of a bold sans: capitals and
 * digits about 0.8 em, the rest 0.62.
 * shortcut: an estimate, not a measurement; measure the text if a name
 * still reaches the edge. */
const em = (text: string) =>
  [...text].reduce((w, ch) => w + (/[\p{Lu}\d]/u.test(ch) ? 0.8 : 0.62), 0);

/** The largest size up to `max` at which `text` fits `width`. */
const fit = (text: string, width: number, max: number) =>
  Math.min(max, Math.floor(width / Math.max(0.62, em(text))));

/** "Exempel OK:s Skinkloppet 2026" → the club, small on its own line, and
 * the title; also split at " – ". Without either the whole name is the title. */
export function splitTitle(name: string): { club: string | null; title: string } {
  const m = /^(.+?OK:s) (.+)$/.exec(name) ?? /^(.+?) – (.+)$/.exec(name);
  return m ? { club: m[1]!.trim(), title: m[2]!.trim() } : { club: null, title: name };
}

/** Lines of whole words, each as long as `fits` allows; a word too long
 * for a line keeps one of its own. */
export function wrapWords(text: string, fits: (line: string) => boolean): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && fits(`${last} ${word}`)) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** The title's size: twice the old heading; it wraps rather than shrinks. */
const TITLE = 68;

export function scoreboardPng(b: Board): Promise<Buffer> {
  const parts: string[] = [];
  let y = 0;
  const text = (s: string, x: number, size: number, o: { bold?: boolean; fill?: string } = {}) =>
    parts.push(
      `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}"` +
        ` font-weight="${o.bold ? 'bold' : 'normal'}" fill="${o.fill ?? '#000'}">${esc(s)}</text>`
    );
  const line = (s: string, max: number, bold = false) => {
    const size = fit(s, W - 16, max);
    y += Math.round(size * 1.25);
    text(s, W / 2, size, { bold });
  };

  if (b.club !== null) line(b.club, 24);
  const title = wrapWords(b.title, (l) => em(l) * TITLE <= W - 16);
  const size = Math.min(...title.map((l) => fit(l, W - 16, TITLE)));
  for (const l of title) {
    y += Math.round(size * 1.05);
    text(l, W / 2, size, { bold: true });
  }
  y += Math.round(size * 0.2); // clear of the descenders
  line(b.date, 20);
  y += 8;
  line(b.name, 26, true);
  line(b.cls, 22);
  line(`Start ${b.start}  ·  Mål ${b.finish}`, 22);
  y += 14;

  const gap = 12;
  const bw = (W - gap) / 2;
  const top = y;
  for (const [i, label, value] of [
    [0, 'DIN TID', b.time],
    [1, 'DIN GISSNING', b.guess],
  ] as const) {
    const x = i * (bw + gap);
    parts.push(
      `<rect x="${x + 2}" y="${top + 2}" width="${bw - 4}" height="112" rx="10" fill="none" stroke="#000" stroke-width="4"/>`
    );
    y = top + 34;
    parts.push(
      `<text x="${x + bw / 2}" y="${y}" text-anchor="middle" font-size="18" letter-spacing="3">${label}</text>`
    );
    y = top + 94;
    text(value, x + bw / 2, fit(value, bw - 24, 52), { bold: true });
  }
  y = top + 116 + gap;

  if (b.off !== null) {
    const boxTop = y;
    parts.push(`<rect x="0" y="${boxTop}" width="${W}" height="124" rx="10" fill="#000"/>`);
    y = boxTop + 62;
    text(b.off, W / 2, fit(b.off, W - 28, 46), { bold: true, fill: '#fff' });
    if (b.dir !== null) {
      y = boxTop + 104;
      text(b.dir, W / 2, 26, { fill: '#fff' });
    }
    y = boxTop + 124;
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${y + 4}">` +
    `<rect width="100%" height="100%" fill="#fff"/>` +
    `<g font-family="${FONT}">${parts.join('')}</g></svg>`;
  return svgToPrintPng(svg);
}

/** The guess slip's guess as the scoreboard draws it: one box, DIN
 * GISSNING over the guess. */
export function slipPng(value: string): Promise<Buffer> {
  const h = 150;
  const size = fit(value, W - 48, 104);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}">` +
    `<rect width="100%" height="100%" fill="#fff"/>` +
    `<g font-family="${FONT}" text-anchor="middle">` +
    `<rect x="2" y="2" width="${W - 4}" height="${h - 4}" rx="12" fill="none" stroke="#000" stroke-width="4"/>` +
    `<text x="${W / 2}" y="36" font-size="20" letter-spacing="3">DIN GISSNING</text>` +
    `<text x="${W / 2}" y="${36 + 12 + size * 0.8}" font-size="${size}" font-weight="bold">${esc(value)}</text>` +
    `</g></svg>`;
  return svgToPrintPng(svg);
}
