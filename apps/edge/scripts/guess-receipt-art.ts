// Authored for lool. Not ported from upstream.
//
// Makes the pictures of the guess receipt (src/print/guess-art/): Gemini
// line drawings, black on white, as 1-bit PNGs at their printed size. Run it
// again when a picture changes:
//
//   pnpm --filter @lool-ing/edge exec tsx scripts/guess-receipt-art.ts \
//     <julpynt-sheet.png> <dir-with-gemini-pepparkaka-NN.png>
//
// The sheet (2048 px square) holds many motifs; each is cut out by a box
// measured by hand, with white patches over its neighbours' edges. The
// pepparkaka drawings hold one motif each. The footer is the repository's
// own wordmark.

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import { FOOTER, MAX_WIDTH, MOTIF_BOX, lineArtPng } from '../src/print/guessArt.ts';

const OUT = fileURLToPath(new URL('../src/print/guess-art/', import.meta.url));
const BRAND = fileURLToPath(
  new URL('../../web/static/brand/lool-wordmark-black.svg', import.meta.url)
);

type Box = readonly [left: number, top: number, right: number, bottom: number];
// On a 1000 px view of the sheet. `mask`: patches to whiten, same units.
const SHEET: Record<string, { box: Box; mask?: Box[]; garland?: true }> = {
  'girlang-rak': { box: [322, 205, 678, 296], mask: [[322, 205, 345, 225]], garland: true },
  'girlang-bage': { box: [312, 300, 690, 433], garland: true },
  gran: {
    box: [84, 352, 490, 966],
    mask: [
      [84, 352, 176, 505],
      [84, 352, 215, 425],
      [305, 352, 490, 425],
      [330, 352, 490, 445],
      [470, 445, 490, 720],
    ],
  },
  'gran-i-kruka': { box: [478, 432, 665, 745] },
  paket: { box: [508, 752, 716, 968] },
  'hjarta-hangande': { box: [686, 368, 765, 575] },
  bjallror: { box: [768, 430, 857, 672] },
  dalahast: { box: [850, 625, 957, 755] },
  jarnek: { box: [746, 782, 842, 868] },
  kanel: { box: [860, 786, 967, 866] },
};
const PEPPARKAKA: Record<string, number> = {
  pepparkakshjarta: 12,
  grot: 13,
  glogg: 14,
  'mandlar-russin': 15,
  lussebulle: 16,
  'gubbe-i-mal': 17,
  'gubbe-med-karta': 18,
  'gubbe-springer': 19,
  'gris-med-rosett': 20,
  julbock: 21,
  grishuvud: 22,
};

const px = (b: Box) => b.map((v) => Math.round(v * 2.048)) as unknown as Box;

async function cut(sheet: string, box: Box, mask: Box[] = []): Promise<Buffer> {
  const [l, t, r, b] = px(box);
  const piece = await sharp(sheet)
    .flatten({ background: '#fff' })
    .extract({ left: l, top: t, width: r - l, height: b - t })
    .png()
    .toBuffer();
  const white = (m: Box) => {
    const [ml, mt, mr, mb] = px(m);
    const width = mr - ml;
    const height = mb - mt;
    return {
      input: { create: { width, height, channels: 3 as const, background: '#fff' } },
      left: ml - l,
      top: mt - t,
    };
  };
  return sharp(piece).composite(mask.map(white)).png().toBuffer();
}

async function main(sheet: string, pepparkakaDir: string): Promise<void> {
  const write = (name: string, png: Buffer) => writeFileSync(path.join(OUT, `${name}.png`), png);
  for (const [name, { box, mask, garland }] of Object.entries(SHEET)) {
    const max = garland ? MAX_WIDTH : MOTIF_BOX;
    write(name, await lineArtPng(await cut(sheet, box, mask), max, max));
  }
  for (const [name, n] of Object.entries(PEPPARKAKA)) {
    const file = path.join(pepparkakaDir, `gemini-pepparkaka-${n}.png`);
    write(name, await lineArtPng(file, MOTIF_BOX, MOTIF_BOX));
  }
  // The wordmark, small like MeOS's last line; ⅃ is in no printer code page.
  const wordmark = await sharp(BRAND, { density: 600 }).png().toBuffer();
  write(FOOTER, await lineArtPng(wordmark, 184, 184));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [sheet, pepparkakaDir] = process.argv.slice(2);
  if (sheet === undefined || pepparkakaDir === undefined) {
    console.error('usage: guess-receipt-art.ts <julpynt-sheet.png> <pepparkaka-dir>');
    process.exit(2);
  }
  await main(sheet, pepparkakaDir);
}
