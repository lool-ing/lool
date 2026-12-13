// Authored for lool. Not ported from upstream.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import {
  FOOTER,
  GARLANDS,
  MASCOT_FILE,
  MAX_WIDTH,
  MOTIF_BOX,
  MOTIFS,
  SLIP_ART_H,
  artPng,
  lineArtPng,
  mascotFile,
  mascotPng,
  slipArtPng,
  threshold,
  toPrintPng,
} from './guessArt.ts';

const ART_DIR = fileURLToPath(new URL('./guess-art/', import.meta.url));
const NAMES = [...GARLANDS, ...MOTIFS, FOOTER];

async function pixels(png: Buffer) {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

test('guess-art holds exactly the pictures the receipt draws from', () => {
  assert.deepEqual(readdirSync(ART_DIR).toSorted(), NAMES.map((n) => `${n}.png`).toSorted());
});

test('every picture is black and white, at most 512 dots wide, in whole bytes', async () => {
  for (const name of NAMES) {
    const { data, width, height } = await pixels(artPng(name));
    assert.ok(width <= MAX_WIDTH, `${name}: ${width} wide`);
    if ((MOTIFS as readonly string[]).includes(name))
      assert.ok(width <= MOTIF_BOX && height <= MOTIF_BOX, `${name}: ${width}×${height}`);
    assert.equal(width % 8, 0, `${name}: ${width} is not whole bytes`);
    assert.ok(
      data.every((v) => v === 0 || v === 255),
      `${name} has grey`
    );
    assert.ok(data.includes(0), `${name} is blank`);
  }
});

test('the Epson driver sends a picture as one GS v 0 raster of its size', async () => {
  const require = createRequire(import.meta.url);
  const ntp = require('node-thermal-printer') as {
    printer: new (cfg: Record<string, unknown>) => {
      printImageBuffer(b: Buffer): Promise<Buffer>;
    };
    types: Record<string, string>;
  };
  const printer = new ntp.printer({ type: ntp.types['EPSON'], interface: '/dev/null' });
  const png = artPng('gran');
  const { width, height } = await pixels(png);
  const raster = await printer.printImageBuffer(png);
  assert.deepEqual([...raster.subarray(0, 3)], [0x1d, 0x76, 0x30]);
  assert.ok([0, 48].includes(raster[3]!), 'm: normal size, as 0 or ASCII "0"');
  const bytesPerRow = raster[4]! + 256 * raster[5]!;
  assert.equal(bytesPerRow, width / 8);
  assert.equal(raster[6]! + 256 * raster[7]!, height);
  assert.equal(raster.length, 8 + bytesPerRow * height);
});

test('threshold makes every pixel under the level black', () => {
  assert.deepEqual([...threshold(Uint8Array.from([0, 179, 180, 255]), 180)], [0, 0, 255, 255]);
});

test('toPrintPng pads with white to whole bytes', async () => {
  const { data, width, height } = await pixels(await toPrintPng(new Uint8Array(13 * 2), 13, 2));
  assert.equal(width, 16);
  assert.equal(height, 2);
  assert.equal(data[1], 0, 'content stays black');
  assert.equal(data[0], 255, 'padding is white');
  assert.equal(data[15], 255, 'padding is white');
});

test('the mascot is read beside the database, and only when it is there', async () => {
  assert.equal(mascotFile(':memory:'), null);
  const dir = mkdtempSync(path.join(tmpdir(), 'lool-maskot-'));
  const db = path.join(dir, 'lool.db');
  assert.equal(mascotFile(db), null);

  // A grey drawing on white, larger than the motif box.
  const drawing = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#fff' },
  })
    .composite([
      {
        input: { create: { width: 600, height: 400, channels: 3, background: '#555' } },
        left: 300,
        top: 250,
      },
    ])
    .png()
    .toBuffer();
  writeFileSync(path.join(dir, MASCOT_FILE), drawing);
  const file = mascotFile(db);
  assert.equal(file, path.join(dir, MASCOT_FILE));

  const { data, width, height } = await pixels(await mascotPng(file!));
  assert.ok(width <= MOTIF_BOX && height <= MOTIF_BOX, `${width}×${height}`);
  assert.equal(width % 8, 0);
  assert.ok(data.every((v) => v === 0 || v === 255));
});

test('a tall, thin drawing stays inside the motif box', async () => {
  const pole = await sharp({ create: { width: 3, height: 800, channels: 3, background: '#000' } })
    .png()
    .toBuffer();
  const { height } = await pixels(await lineArtPng(pole, MOTIF_BOX, MOTIF_BOX));
  assert.ok(height <= MOTIF_BOX, `${height} tall`);
});

test("the slip's motif is small, black and white, in whole bytes", async () => {
  const { data, info } = await sharp(await slipArtPng('gran'))
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.ok(info.height <= SLIP_ART_H && info.height > SLIP_ART_H / 2, `${info.height} tall`);
  assert.ok(info.width <= MAX_WIDTH && info.width % 8 === 0, `${info.width} wide`);
  assert.ok(data.every((v) => v === 0 || v === 255));
});
