// Authored for lool. Not ported from upstream.
//
// Pre-guesses on the public page. They are drafts kept by the mirror,
// never written to lool; the desk shows one as a suggestion that the
// cardholder confirms. Everything here goes through serve's HTTP route.

import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { MirrorSnapshot } from '@lool-ing/shared-types';
import { startServe } from './serve.ts';
import { json, req } from './testing.ts';

const T0 = Date.UTC(2026, 11, 11, 18, 0);
const PLANNED = T0 + 3_600_000;
const snapshot = (over: Partial<NonNullable<MirrorSnapshot['competition']>> = {}) => ({
  written_at_ms: T0,
  competition: {
    id: '0b7f6d0e-9a43-4f7e-8f3c-2b1a5d6c7e8f',
    name: 'Klubbträning',
    theme: 'jul' as const,
    planned_start_ms: PLANNED,
    race_started_at_ms: null,
    ...over,
  },
  entrants: [
    {
      competitor_id: 'p1',
      name: 'Test Löpare',
      club: 'Exempelklubben',
      class_id: 'c1',
      class_name: 'Kort',
    },
    { competitor_id: 'p2', name: 'Annan Löpare', club: null, class_id: 'c2', class_name: 'Lång' },
  ],
  results: null,
  fika: null,
});

let t = T0;
let server: Awaited<ReturnType<typeof startServe>> | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(snap: MirrorSnapshot | null = snapshot(), dataDir?: string) {
  const dir = dataDir ?? mkdtempSync(path.join(tmpdir(), 'mirror-preguess-'));
  if (snap) writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(snap));
  server = await startServe({ port: 0, dataDir: dir, now: () => t, watchMs: 20 });
  return { port: server.port, dir };
}

const post = (port: number, body: unknown, ip?: string) =>
  req(port, 'POST', '/api/pre-guess', typeof body === 'string' ? body : JSON.stringify(body), {
    'content-type': 'application/json',
    ...(ip === undefined ? {} : { 'cf-connecting-ip': ip }),
  });
const drafts = (dir: string) =>
  JSON.parse(readFileSync(path.join(dir, 'pre-guesses.json'), 'utf8'));
const error = (r: { body: string }) => (JSON.parse(r.body) as { error: string }).error;

describe('POST /api/pre-guess', () => {
  test('a valid guess is saved as a draft, and a second one replaces it', async () => {
    t = T0;
    const { port, dir } = await start();
    assert.equal((await post(port, { competitor_id: 'p1', guess: '32:00' })).status, 204);
    assert.deepEqual(drafts(dir), { p1: { guess_ms: 1_920_000, at_ms: T0 } });
    t = T0 + 1000;
    assert.equal((await post(port, { competitor_id: 'p1', guess: '33:10' })).status, 204);
    assert.deepEqual(drafts(dir), { p1: { guess_ms: 1_990_000, at_ms: T0 + 1000 } });
    // Drafts are never published.
    const state = await req(port, 'GET', '/api/state');
    assert.doesNotMatch(state.body, /1990000|guess_ms/);
  });

  test('odd input is read by the shared rule or refused as bad_guess', async () => {
    t = T0;
    const { port, dir } = await start();
    const cases: [string, number | 'bad_guess'][] = [
      ['32', 1_920_000],
      ['32:5', 'bad_guess'],
      ['1:05:00', 3_900_000],
      ['0:30', 'bad_guess'],
      ['abc', 'bad_guess'],
      ['', 'bad_guess'],
    ];
    for (const [guess, want] of cases) {
      const r = await post(port, { competitor_id: 'p2', guess });
      if (want === 'bad_guess') {
        assert.equal(r.status, 400, guess);
        assert.equal(error(r), 'bad_guess', guess);
      } else {
        assert.equal(r.status, 204, guess);
        assert.equal(drafts(dir).p2.guess_ms, want, guess);
      }
    }
  });

  test('an unknown competitor is refused and nothing is written', async () => {
    t = T0;
    const { port, dir } = await start();
    const r = await post(port, { competitor_id: 'nobody', guess: '32:00' });
    assert.equal(r.status, 400);
    assert.equal(error(r), 'unknown_competitor');
    assert.equal(existsSync(path.join(dir, 'pre-guesses.json')), false);
  });

  test('closed from the planned start, once the race has started, and on a stale snapshot', async () => {
    const valid = { competitor_id: 'p1', guess: '32:00' };
    let { port } = await start({ ...snapshot(), written_at_ms: PLANNED - 30_000 });
    t = PLANNED - 1;
    assert.equal((await post(port, valid, 'a')).status, 204);
    t = PLANNED;
    assert.equal(error(await post(port, valid, 'a')), 'closed');
    await server?.close();

    ({ port } = await start(snapshot({ race_started_at_ms: T0 })));
    t = T0;
    assert.equal(error(await post(port, valid, 'b')), 'closed');
    await server?.close();

    ({ port } = await start(snapshot({ planned_start_ms: null })));
    t = T0 + 60_000;
    assert.equal((await post(port, valid, 'c')).status, 204);
    t = T0 + 60_001;
    const stale = await post(port, valid, 'c');
    assert.equal(stale.status, 400);
    assert.equal(error(stale), 'closed');
    await server?.close();

    ({ port } = await start(null));
    t = T0;
    assert.equal(error(await post(port, valid, 'd')), 'closed');
  });

  test('the 11th post in a minute from one address is refused; others and a minute later are not', async () => {
    t = T0;
    const { port } = await start();
    for (let i = 0; i < 10; i++) {
      assert.notEqual(
        (await post(port, { competitor_id: 'x', guess: '1' }, '198.51.100.1')).status,
        429
      );
    }
    const r = await post(port, { competitor_id: 'p1', guess: '32:00' }, '198.51.100.1');
    assert.equal(r.status, 429);
    assert.equal(error(r), 'rate_limited');
    assert.equal(
      (await post(port, { competitor_id: 'p1', guess: '32:00' }, '198.51.100.2')).status,
      204
    );
    t = T0 + 60_000;
    assert.equal(
      (await post(port, { competitor_id: 'p1', guess: '32:00' }, '198.51.100.1')).status,
      204
    );
  });

  test('posts without CF-Connecting-IP share one bucket', async () => {
    t = T0;
    const { port } = await start();
    for (let i = 0; i < 10; i++) await post(port, { competitor_id: 'x', guess: '1' });
    assert.equal((await post(port, { competitor_id: 'p1', guess: '32:00' })).status, 429);
  });

  test('at most 300 posts a minute in total', async () => {
    t = T0;
    const { port } = await start();
    for (let ip = 0; ip < 30; ip++) {
      for (let i = 0; i < 10; i++) {
        assert.notEqual(
          (await post(port, { competitor_id: 'x', guess: '1' }, `10.0.0.${ip}`)).status,
          429
        );
      }
    }
    assert.equal(
      (await post(port, { competitor_id: 'p1', guess: '32:00' }, '10.0.1.1')).status,
      429
    );
  });

  test('the 6th change for one entrant is refused', async () => {
    t = T0;
    const { port, dir } = await start();
    for (let i = 0; i < 5; i++) {
      assert.equal((await post(port, { competitor_id: 'p1', guess: `3${i}:00` })).status, 204);
    }
    const r = await post(port, { competitor_id: 'p1', guess: '40:00' }, 'other');
    assert.equal(r.status, 429);
    assert.equal(error(r), 'too_many_changes');
    assert.equal(drafts(dir).p1.guess_ms, 34 * 60_000);
    assert.equal((await post(port, { competitor_id: 'p2', guess: '40:00' }, 'other')).status, 204);
  });

  test(
    'a failed save keeps neither the draft nor a change',
    { skip: process.getuid?.() === 0 },
    async () => {
      t = T0;
      const { port, dir } = await start();
      assert.equal((await post(port, { competitor_id: 'p1', guess: '32:00' })).status, 204);
      chmodSync(dir, 0o500);
      try {
        for (let i = 0; i < 5; i++) {
          assert.equal(
            (await post(port, { competitor_id: 'p1', guess: '50:00' }, `f${i}`)).status,
            500
          );
        }
      } finally {
        chmodSync(dir, 0o700);
      }
      assert.equal((await post(port, { competitor_id: 'p2', guess: '45:00' })).status, 204);
      assert.equal(drafts(dir).p1.guess_ms, 1_920_000);
      assert.equal((await post(port, { competitor_id: 'p1', guess: '33:00' })).status, 204);
    }
  );

  test('drafts survive a restart', async () => {
    t = T0;
    const { port, dir } = await start();
    await post(port, { competitor_id: 'p1', guess: '32:00' });
    await server?.close();
    const again = await start(snapshot(), dir);
    await post(again.port, { competitor_id: 'p2', guess: '45:00' });
    assert.deepEqual(Object.keys(drafts(dir)).sort(), ['p1', 'p2']);
  });

  test('an unreadable drafts file stops serve from starting, and is left alone', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mirror-preguess-'));
    writeFileSync(path.join(dir, 'pre-guesses.json'), '{"p1": {"guess_ms"');
    await assert.rejects(start(snapshot(), dir));
    assert.equal(readFileSync(path.join(dir, 'pre-guesses.json'), 'utf8'), '{"p1": {"guess_ms"');
  });

  test('a malformed request gets a plain error and serve keeps going', async () => {
    t = T0;
    const { port } = await start();
    assert.equal((await post(port, 'not json', 'a')).status, 400);
    assert.equal((await post(port, '[1,2]', 'a')).status, 400);
    assert.equal(error(await post(port, { competitor_id: 'p1', guess: 5 }, 'a')), 'bad_guess');
    assert.equal(
      error(await post(port, { competitor_id: 7, guess: '32:00' }, 'a')),
      'unknown_competitor'
    );
    const big = await post(port, { competitor_id: 'p1', guess: 'x'.repeat(4096) }, 'b');
    assert.equal(big.status, 413);
    const plain = await req(port, 'POST', '/api/pre-guess', '{"competitor_id":"p1","guess":"32"}', {
      'content-type': 'text/plain',
    });
    assert.equal(plain.status, 415);
    assert.equal((await post(port, { competitor_id: 'p1', guess: '32:00' }, 'c')).status, 204);
  });
});

describe('GET /gissa', () => {
  test('serves the page and its files with a strict content policy', async () => {
    t = T0;
    const { port } = await start();
    const page = await req(port, 'GET', '/gissa');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-type']), /^text\/html/);
    assert.match(page.body, /Gissa din tid/);
    assert.match(String(page.headers['content-security-policy']), /default-src 'self'/);
    for (const [p, type] of [
      ['/gissa.js', /^text\/javascript/],
      ['/gissa.css', /^text\/css/],
    ] as const) {
      const r = await req(port, 'GET', p);
      assert.equal(r.status, 200, p);
      assert.match(String(r.headers['content-type']), type, p);
    }
    assert.equal((json(await req(port, 'GET', '/api/state')) as { stale: boolean }).stale, false);
  });
});

describe('POST /api/pre-guess for a fika guest', () => {
  const withGuest = (): MirrorSnapshot => {
    const s = snapshot();
    return {
      ...s,
      entrants: [
        ...s.entrants,
        {
          competitor_id: 'g1',
          name: 'Fika Gäst',
          club: null,
          class_id: 'f',
          class_name: 'Fika',
          fika: true,
        },
      ],
    };
  };

  test('a whole number 1–999 is saved as fika_count, anything else is refused', async () => {
    t = T0;
    const { port, dir } = await start(withGuest());
    for (const guess of ['0', '1000', '2,5', '32:00', 'åtta', 8]) {
      const r = await post(port, { competitor_id: 'g1', guess }, `ip-${guess}`);
      assert.equal(r.status, 400, String(guess));
      assert.equal(error(r), 'bad_guess');
    }
    assert.equal((await post(port, { competitor_id: 'g1', guess: ' 999 ' })).status, 204);
    assert.deepEqual(drafts(dir), { g1: { fika_count: 999, at_ms: T0 } });
    const state = await req(port, 'GET', '/api/state');
    assert.doesNotMatch(state.body, /fika_count/);
  });
});
