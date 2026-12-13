// Authored for lool. Not ported from upstream.
//
// GET /api/maskot: the organiser's own mascot from the data dir, public,
// and only a real PNG, JPEG or WebP of at most 1 MB.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildServer } from '../server.ts';
import { openDatabase } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';

/** A 1×1 transparent PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

test('serves the mascot from the data dir to anyone, and only a real image', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'lool-maskot-test-'));
  const handle = openDatabase(path.join(dataDir, 'lool.db'));
  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId: ensureNodeId(handle),
    dataDir,
    allowLan: true,
  });
  // A phone or TV on the LAN, with no event code.
  const get = () =>
    app.inject({ method: 'GET', url: '/api/maskot', remoteAddress: '192.168.50.77' });
  const put = (name: string, body: Buffer | string) =>
    writeFileSync(path.join(dataDir, name), body);
  try {
    assert.equal((await get()).statusCode, 404);

    put('maskot.png', PNG);
    const res = await get();
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(res.rawPayload, PNG);

    // An SVG under the name is not served: it could carry script.
    put('maskot.png', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.equal((await get()).statusCode, 404);
    put('maskot.png', Buffer.concat([PNG, Buffer.alloc(1_000_000)]));
    assert.equal((await get()).statusCode, 404);
    rmSync(path.join(dataDir, 'maskot.png'));

    // The type is read from the bytes, whatever the name says.
    for (const [name, head, type] of [
      ['maskot.webp', 'RIFF\0\0\0\0WEBPVP8 ', 'image/webp'],
      ['maskot.jpg', '\xff\xd8\xff\xe0', 'image/jpeg'],
    ] as const) {
      put(name, Buffer.from(head, 'latin1'));
      assert.equal((await get()).headers['content-type'], type, name);
      rmSync(path.join(dataDir, name));
    }
  } finally {
    await app.close();
    handle.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
