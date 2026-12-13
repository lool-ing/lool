// Authored for lool. Not ported from upstream.
//
// One upload to Liveresultat: what is sent, and which answers are failures.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { pushToLiveresultat } from './push.ts';

const PUSH_URL = 'https://push.test/upload';
const upload = { mode: 'complete' as const, classes: [], runners: [], results: [] };
const push = (fetchImpl: typeof fetch, timeoutMs?: number) =>
  pushToLiveresultat({
    url: PUSH_URL,
    competitionId: '12345',
    password: 'secret',
    upload,
    fetchImpl,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

describe('pushToLiveresultat', () => {
  // https://liveresultat.orientering.se/beta/docs, "JSON API".
  it('posts the upload with the competition id and the password', async () => {
    let sent: Request | undefined;
    await push(async (input, init) => {
      sent = new Request(input, init);
      return Response.json({ ok: true, mode: 'complete', summary: {} });
    });
    assert.equal(sent?.url, PUSH_URL);
    assert.equal(sent?.method, 'POST');
    assert.equal(sent?.headers.get('content-type'), 'application/json');
    assert.deepEqual(await sent?.json(), { eventid: 12345, password: 'secret', ...upload });
  });

  it('says the status when refused, and never what was sent', async () => {
    for (const status of [400, 401, 404, 500])
      await assert.rejects(
        push(async () => new Response('secret Anna', { status })),
        { message: `liveresultat answered ${status}` }
      );
    await assert.rejects(
      push(async () => Response.json({ ok: false, message: 'secret' })),
      { message: 'liveresultat did not accept the upload' }
    );
  });

  it('gives up when no answer comes in time', async () => {
    await assert.rejects(
      push(
        (_input, init) =>
          new Promise((_resolve, reject) =>
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error))
          ),
        10
      )
    );
  });
});
