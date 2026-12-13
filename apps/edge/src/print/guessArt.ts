// Authored for lool. Not ported from upstream.
//
// The pictures of the guess receipt (templates/guess.ts). Those in
// guess-art/ are black-and-white PNGs at their printed size, made by
// scripts/guess-receipt-art.ts, so a print only reads a file, once. They
// are line drawings by Google Gemini for lool (December 2026), with no
// third-party artwork, logos or club names. A
// club's mascot never goes in the repository: an operator may put
// kvitto-maskot.png beside the database; it is thresholded on first use.
//
// sharp is required lazily, as in kids-svg-to-bitmap.ts: only the mascot
// and the art script need it.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sharp, SharpOptions } from 'sharp';

/** A list across the top of the receipt. */
export const GARLANDS = ['girlang-rak', 'girlang-bage'] as const;
/** The receipt's one picture, drawn at random. */
export const MOTIFS = [
  'gran',
  'gran-i-kruka',
  'paket',
  'hjarta-hangande',
  'bjallror',
  'dalahast',
  'jarnek',
  'kanel',
  'pepparkakshjarta',
  'grot',
  'glogg',
  'mandlar-russin',
  'lussebulle',
  'gubbe-i-mal',
  'gubbe-med-karta',
  'gubbe-springer',
  'gris-med-rosett',
  'julbock',
  'grishuvud',
] as const;
/** The ⅃ooL wordmark (apps/web/static/brand), under "Powered by". */
export const FOOTER = 'lool-ordmarke';
export const MASCOT_FILE = 'kvitto-maskot.png';

/** Widest picture: 64 mm of the 72 mm the printer reaches. */
export const MAX_WIDTH = 512;
export const MOTIF_BOX = 448;
/** The guess slip's motif: small, the slip is a third of a receipt. */
export const SLIP_ART_H = 160;
// Biased dark: thin strokes that a resize greys must stay black.
const LINE_LEVEL = 180;

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The source tree (src/print/), the bundled server (dist/) or bin (dist/bin/).
const ART_DIR =
  [
    path.join(HERE, 'guess-art'),
    path.join(HERE, 'print', 'guess-art'),
    path.join(HERE, '..', 'print', 'guess-art'),
  ].find((d) => existsSync(d)) ?? path.join(HERE, 'guess-art');

const art = new Map<string, Buffer>();

/** One of the pictures in guess-art/, read once. */
export function artPng(name: string): Buffer {
  let png = art.get(name);
  if (png === undefined) {
    png = readFileSync(path.join(ART_DIR, `${name}.png`));
    art.set(name, png);
  }
  return png;
}

function sharp(input?: Buffer | string, opts?: SharpOptions): Sharp {
  const require = createRequire(import.meta.url);
  return (require('sharp') as (i?: Buffer | string, o?: SharpOptions) => Sharp)(input, opts);
}

export function threshold(grey: Uint8Array, level: number): Uint8Array {
  return grey.map((v) => (v < level ? 0 : 255));
}

/** A 1-bit PNG, padded with white to a whole number of bytes per row: the
 * ESC/POS raster (GS v 0) is sent in bytes of eight dots. */
export async function toPrintPng(bits: Uint8Array, width: number, height: number) {
  const padded = Math.ceil(width / 8) * 8;
  const left = Math.floor((padded - width) / 2);
  return sharp(Buffer.from(bits), { raw: { width, height, channels: 1 } })
    .extend({ left, right: padded - width - left, background: { r: 255, g: 255, b: 255 } })
    .png({ palette: true, colours: 2, dither: 0 })
    .toBuffer();
}

/** An SVG as a print PNG, thresholded at mid-grey. */
export async function svgToPrintPng(svg: string): Promise<Buffer> {
  const { data, info } = await sharp(Buffer.from(svg))
    .flatten({ background: '#fff' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return toPrintPng(threshold(new Uint8Array(data), 128), info.width, info.height);
}

/** A black-on-white drawing as a print PNG: margins trimmed, fitted in
 * maxW × maxH and thresholded. A small drawing grows at most twice; more
 * turns its lines into blocks. */
export async function lineArtPng(input: Buffer | string, maxW: number, maxH: number) {
  const trimmed = await sharp(input)
    .flatten({ background: '#fff' })
    .trim({ background: '#fff', threshold: 40 })
    .png()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = trimmed.info;
  const scale = Math.min(maxW / w, maxH / h, 2);
  const { data, info } = await sharp(trimmed.data)
    .resize({
      width: Math.max(1, Math.floor(w * scale)),
      height: Math.max(1, Math.floor(h * scale)),
      fit: 'fill',
      kernel: 'lanczos3',
    })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return toPrintPng(threshold(new Uint8Array(data), LINE_LEVEL), info.width, info.height);
}

/** kvitto-maskot.png beside the database, when the operator put one there. */
export function mascotFile(dbFile: string): string | null {
  if (dbFile === '' || dbFile === ':memory:') return null;
  const file = path.join(path.dirname(dbFile), MASCOT_FILE);
  return existsSync(file) ? file : null;
}

const mascots = new Map<string, { mtimeMs: number; png: Promise<Buffer> }>();

/** The operator's mascot as a print PNG, made again when the file changes. */
export function mascotPng(file: string): Promise<Buffer> {
  const { mtimeMs } = statSync(file);
  let hit = mascots.get(file);
  if (hit?.mtimeMs !== mtimeMs) {
    hit = { mtimeMs, png: lineArtPng(file, MOTIF_BOX, MOTIF_BOX) };
    mascots.set(file, hit);
  }
  return hit.png;
}

const slipArt = new Map<string, Promise<Buffer>>();

/** A motif at the guess slip's size, scaled once and kept. */
export function slipArtPng(name: string): Promise<Buffer> {
  let png = slipArt.get(name);
  if (png === undefined) {
    png = lineArtPng(artPng(name), MAX_WIDTH, SLIP_ART_H);
    slipArt.set(name, png);
  }
  return png;
}
