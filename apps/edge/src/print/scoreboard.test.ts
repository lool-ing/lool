// Authored for lool. Not ported from upstream.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

import { scoreboardPng, splitTitle, wrapWords } from './scoreboard.ts';

const board = {
  club: null,
  title: 'Skinkloppet',
  date: '2026-12-12',
  name: 'Anna Andersson',
  cls: 'Kort bana',
  start: '10:15:00',
  finish: '10:48:15',
  time: '33:15',
  guess: '32:00',
  off: 'Du var 1:15 ifrån',
  dir: '(för långsam)',
};

async function pixels(png: Buffer) {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

test('the scoreboard is a black-and-white picture, 512 dots wide', async () => {
  const { data, width, height } = await pixels(await scoreboardPng(board));
  assert.equal(width, 512);
  assert.ok(height > 300, `${height} tall`);
  assert.ok(data.every((v) => v === 0 || v === 255));
});

test('names are text, never markup', async () => {
  const png = await scoreboardPng({ ...board, name: 'A & <b>B</b> "C"' });
  assert.equal((await pixels(png)).width, 512);
});

test('without a deviation the black box is left out', async () => {
  const full = await pixels(await scoreboardPng(board));
  const none = await pixels(await scoreboardPng({ ...board, off: null, dir: null }));
  assert.ok(none.height < full.height);
});

test('a long heading in capitals keeps clear of the edges', async () => {
  const name = 'KLUBBMÄSTERSKAPET 2026';
  const { data, width } = await pixels(await scoreboardPng({ ...board, title: name }));
  // The heading's rows, above the boxes: the outer 6 dots stay white.
  for (let y = 0; y < 50; y++)
    for (const x of [
      0,
      1,
      2,
      3,
      4,
      5,
      width - 6,
      width - 5,
      width - 4,
      width - 3,
      width - 2,
      width - 1,
    ])
      assert.equal(data[y * width + x], 255, `dot ${x},${y}`);
});

test('the club before "OK:s" or " – " goes on a line of its own', () => {
  assert.deepEqual(splitTitle('Exempel OK:s Skinkloppet 2026'), {
    club: 'Exempel OK:s',
    title: 'Skinkloppet 2026',
  });
  assert.deepEqual(splitTitle('Klubbmästerskap – nattetapp'), {
    club: 'Klubbmästerskap',
    title: 'nattetapp',
  });
  assert.deepEqual(splitTitle('Skinkloppet 2026'), { club: null, title: 'Skinkloppet 2026' });
});

test('a heading breaks between words; a word too long keeps a line alone', () => {
  const fits = (n: number) => (line: string) => line.length <= n;
  assert.deepEqual(wrapWords('Skinkloppet 2026 i snön', fits(11)), ['Skinkloppet', '2026 i snön']);
  assert.deepEqual(wrapWords('Skinkloppet', fits(5)), ['Skinkloppet']);
});

/** Height of the first run of rows holding black: the heading's first line. */
function firstInk({ data, width, height }: Awaited<ReturnType<typeof pixels>>): number {
  const black = (y: number) => data.subarray(y * width, (y + 1) * width).includes(0);
  let top = 0;
  while (top < height && !black(top)) top++;
  let bottom = top;
  while (bottom < height && black(bottom)) bottom++;
  return bottom - top;
}

test('the heading is large and wraps rather than shrinks', async () => {
  const one = await pixels(await scoreboardPng(board));
  // Twice the old 34 px heading: "Skinkloppet" stands over 45 dots tall.
  assert.ok(firstInk(one) > 45, `${firstInk(one)} dots`);
  const two = await pixels(await scoreboardPng({ ...board, title: 'Skinkloppet 2026' }));
  assert.equal(firstInk(two), firstInk(one), 'same size, on two lines');
  assert.ok(two.height > one.height);
  const club = await pixels(await scoreboardPng({ ...board, club: 'Exempel OK:s' }));
  assert.ok(club.height > one.height);
  assert.ok(firstInk(club) < 30, 'the club line is small');
});
