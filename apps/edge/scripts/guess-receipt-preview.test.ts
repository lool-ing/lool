// Authored for lool. Not ported from upstream.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

import { preview } from './guess-receipt-preview.ts';

test('the preview draws three receipts the width of the paper', async () => {
  const { width, height } = await sharp(await preview()).metadata();
  assert.equal(width, 3 * 640 + 4 * 32);
  assert.ok((height ?? 0) > 800, `a whole receipt is tall: ${height}`);
});
