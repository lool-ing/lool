// Authored for lool. Not ported from upstream.
//
// The readers' competition (issue #37): a claim made by opening a page takes
// it only when no competition has it.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import type { FastifyInstance } from 'fastify';
import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';

let app: FastifyInstance;
let handle: DbHandle;
let tmpDir: string;

beforeEach(async () => {
  tmpDir = mkdtempSync(path.join(tmpdir(), 'lool-sessions-test-'));
  handle = openDatabase(path.join(tmpDir, 'lool.db'));
  app = await buildServer({ logger: false, dbHandle: handle, nodeId: ensureNodeId(handle) });
  for (const id of ['a', 'b'])
    handle.sqlite
      .prepare(`INSERT INTO competitions (id, name, date, created_at_ms) VALUES (?, ?, ?, ?)`)
      .run(id, id, '2026-12-31', 1);
});

afterEach(async () => {
  await app.close();
  handle.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

const url = '/api/sessions/active-competition';
const claim = async (id: string) =>
  (
    await app.inject({
      method: 'POST',
      url,
      payload: { competition_id: id, only_if_unset: true },
    })
  ).json<{ competition_id: string }>().competition_id;
const active = async () => (await app.inject({ url })).json<{ competition_id: string }>();

test('a claim takes the readers when no competition has them', async () => {
  assert.equal(await claim('a'), 'a');
  assert.deepEqual(await active(), { competition_id: 'a' });
});

test('a claim leaves the readers with another competition and says which', async () => {
  await claim('a');
  assert.equal(await claim('b'), 'a');
  assert.deepEqual(await active(), { competition_id: 'a' });
});

test('two claims at once: one wins and both are told it', async () => {
  const [one, two] = await Promise.all([claim('a'), claim('b')]);
  assert.equal(one, two);
  assert.deepEqual(await active(), { competition_id: one });
});

test('a switch without the flag still moves the readers', async () => {
  await claim('a');
  await app.inject({ method: 'POST', url, payload: { competition_id: 'b' } });
  assert.deepEqual(await active(), { competition_id: 'b' });
});
