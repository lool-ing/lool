// Authored for lool. Not ported from upstream.
//
// The public server is the only thing the tunnel reaches. It has no
// edge URL and no way to open a connection: it serves the snapshot file
// and its own pages, and nothing else.

import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { get } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { MirrorSnapshot } from '@lool-ing/shared-types';
import { startServe } from './serve.ts';
import { parseCli } from './cli.ts';
import { json, req } from './testing.ts';
import { raceFixture } from './fixture.ts';

const T0 = Date.UTC(2026, 11, 12, 8, 0);
const snapshot = (written_at_ms: number): MirrorSnapshot => ({
  written_at_ms,
  competition: {
    id: '0b7f6d0e-9a43-4f7e-8f3c-2b1a5d6c7e8f',
    name: 'Klubbträning',
    theme: 'jul',
    planned_start_ms: T0 + 3_600_000,
    race_started_at_ms: null,
  },
  entrants: [],
  results: null,
  fika: null,
});

let t = T0;
let server: Awaited<ReturnType<typeof startServe>> | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(snap?: MirrorSnapshot) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'mirror-serve-'));
  if (snap) writeFileSync(path.join(dataDir, 'snapshot.json'), JSON.stringify(snap));
  t = T0;
  server = await startServe({ port: 0, dataDir, now: () => t, watchMs: 20 });
  return { port: server.port, dataDir };
}

describe('serve', () => {
  test('binds loopback only', async () => {
    await start();
    assert.equal(server?.address, '127.0.0.1');
  });

  test('everything outside its own routes is 404', async () => {
    const { port } = await start(snapshot(T0));
    for (const p of [
      '/api/competitions',
      '/api/competitions/0b7f6d0e-9a43-4f7e-8f3c-2b1a5d6c7e8f',
      '/api/competitions/0b7f6d0e-9a43-4f7e-8f3c-2b1a5d6c7e8f/results',
      '/api/health',
      '/ws',
      '/api/state/x',
      '/snapshot.json',
      '/pre-guesses.json',
      '/../package.json',
      '/%2e%2e/package.json',
      '/src/serve.ts',
    ]) {
      assert.equal((await req(port, 'GET', p)).status, 404, p);
    }
    assert.equal((await req(port, 'POST', '/api/state', '{}')).status, 404);
    assert.equal((await req(port, 'DELETE', '/api/state')).status, 404);
  });

  test('a WebSocket upgrade is refused', async () => {
    const { port } = await start(snapshot(T0));
    for (const p of ['/ws', '/api/stream', '/api/state']) {
      const head = await new Promise<string>((resolve, reject) => {
        const s = connect(port, '127.0.0.1', () => {
          s.write(
            `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
              'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n'
          );
        });
        let text = '';
        s.setEncoding('utf8');
        s.on('data', (c: string) => (text += c));
        s.on('end', () => resolve(text));
        s.on('error', reject);
      });
      assert.match(head, /^HTTP\/1\.1 404/, p);
    }
  });

  test('clients that reset during a refused upgrade do not take serve down', async () => {
    const { port } = await start(snapshot(T0));
    for (let i = 0; i < 50; i++) {
      await new Promise<void>((done) => {
        const s = connect(port, '127.0.0.1', () => {
          s.write(
            'GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
          );
          setImmediate(() => {
            s.resetAndDestroy();
            done();
          });
        });
        s.on('error', () => done());
      });
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await req(port, 'GET', '/api/time')).status, 200);
  });

  test('works with poll stopped: no snapshot file is a stale, empty state', async () => {
    const { port } = await start();
    const r = await req(port, 'GET', '/api/state');
    assert.equal(r.status, 200);
    assert.deepEqual(json(r), {
      written_at_ms: 0,
      competition: null,
      entrants: null,
      results: null,
      fika: null,
      server_time_ms: T0,
      stale: true,
    });
  });

  test('the snapshot turns stale 60 s after poll last wrote it', async () => {
    const { port } = await start(snapshot(T0));
    t = T0 + 60_000;
    let state = json(await req(port, 'GET', '/api/state')) as { stale: boolean };
    assert.equal(state.stale, false);
    t = T0 + 60_001;
    state = json(await req(port, 'GET', '/api/state')) as {
      stale: boolean;
      server_time_ms: number;
    };
    assert.equal(state.stale, true);
  });

  test('state and time carry the server time at response time and are never cached', async () => {
    const { port } = await start(snapshot(T0));
    t = T0 + 1234;
    for (const p of ['/api/state', '/api/time']) {
      const r = await req(port, 'GET', p);
      assert.equal((json(r) as { server_time_ms: number }).server_time_ms, T0 + 1234, p);
      assert.equal(r.headers['cache-control'], 'no-store', p);
    }
    assert.deepEqual(json(await req(port, 'GET', '/api/time')), { server_time_ms: T0 + 1234 });
  });

  test('the stream sends state on connect and again when the snapshot changes', async () => {
    const { port, dataDir } = await start(snapshot(T0));
    const events: string[] = [];
    const res = await new Promise<import('node:http').IncomingMessage>((ok) =>
      get({ host: '127.0.0.1', port, path: '/api/stream' }, ok)
    );
    assert.equal(res.headers['content-type'], 'text/event-stream');
    let buf = '';
    const seen = new Promise<void>((done) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          events.push(buf.slice(0, i));
          buf = buf.slice(i + 2);
          if (events.length === 1) {
            writeFileSync(path.join(dataDir, 'snapshot.json'), JSON.stringify(snapshot(T0 + 5)));
          }
          if (events.length === 2) done();
        }
      });
    });
    await seen;
    res.destroy();
    const written = events.map(
      (e) =>
        JSON.parse(
          e
            .split('\n')
            .find((l) => l.startsWith('data: '))!
            .slice(6)
        ).written_at_ms
    );
    assert.ok(events.every((e) => e.startsWith('event: state\n')));
    assert.deepEqual(written, [T0, T0 + 5]);
  });

  test('a broken snapshot file keeps the last good one', async () => {
    const { port, dataDir } = await start(snapshot(T0));
    writeFileSync(path.join(dataDir, 'snapshot.json'), '{"written_at_ms": 9');
    await new Promise((r) => setTimeout(r, 100));
    const state = json(await req(port, 'GET', '/api/state')) as { written_at_ms: number };
    assert.equal(state.written_at_ms, T0);
  });

  test('a snapshot without its parts keeps the last good one', async () => {
    const { port, dataDir } = await start(snapshot(T0));
    writeFileSync(path.join(dataDir, 'snapshot.json'), JSON.stringify({ written_at_ms: T0 + 9 }));
    await new Promise((r) => setTimeout(r, 100));
    const state = json(await req(port, 'GET', '/api/state')) as { written_at_ms: number };
    assert.equal(state.written_at_ms, T0);
  });

  test('results too broken to hide keep the last good snapshot, and serve keeps going', async () => {
    const { port, dataDir } = await start(snapshot(T0));
    writeFileSync(
      path.join(dataDir, 'snapshot.json'),
      JSON.stringify({ ...snapshot(T0 + 9), results: { name: 'x' } })
    );
    await new Promise((r) => setTimeout(r, 100));
    const state = json(await req(port, 'GET', '/api/state')) as { written_at_ms: number };
    assert.equal(state.written_at_ms, T0);
  });

  test('a request target URL cannot parse is a 400, and serve keeps going', async () => {
    const { port } = await start(snapshot(T0));
    assert.equal((await req(port, 'GET', '//')).status, 400);
    assert.equal((await req(port, 'GET', '/api/time')).status, 200);
  });

  test('HEAD on the stream ends at once and holds no stream', { timeout: 10_000 }, async () => {
    const { port } = await start(snapshot(T0));
    assert.equal((await req(port, 'HEAD', '/api/stream')).status, 404);
  });

  test('results a snapshot holds without the reveal are served hidden, also from an older poller', async () => {
    const race = raceFixture(T0);
    // What an older poller wrote: no flag at all.
    const old = { ...race.results! };
    delete old.results_revealed;
    const { port } = await start({ ...race, results: old });
    const body = (await req(port, 'GET', '/api/state')).body;
    assert.doesNotMatch(body, /"(guess_ms|deviation_s|place|expected_finish_ms)":-?\d/);
    assert.match(body, /"time_place":1/);
    assert.match(body, /"organisers":\[\]/);
    assert.doesNotMatch(body, /no_guess_count/);
    await server!.close();
    server = undefined;
    const open = await start(race);
    const shown = (await req(open.port, 'GET', '/api/state')).body;
    assert.match(shown, /"guess_ms":\d/);
    assert.doesNotMatch(shown, /no_guess_count/);
  });

  test('a snapshot hidden before times were public names no one first', async () => {
    const race = raceFixture(T0);
    // What yesterday's poller wrote: finishers without a time, flag off.
    const results = {
      ...race.results!,
      results_revealed: false,
      classes: race.results!.classes.map((c) => ({
        ...c,
        finished: c.finished.map((r) => ({ ...r, time_ms: null, deviation_s: null, place: null })),
      })),
    };
    const { port } = await start({ ...race, results });
    const body = (await req(port, 'GET', '/api/state')).body;
    assert.doesNotMatch(body, /time_place/);
    assert.match(body, /Alva Testsson/);
  });

  test('names are not served from a snapshot older than a day', async () => {
    const { port } = await start({
      ...snapshot(T0),
      entrants: [
        { competitor_id: 'p1', name: 'Test Löpare', club: null, class_id: 'c', class_name: 'K' },
      ],
    });
    t = T0 + 24 * 3_600_000;
    assert.match((await req(port, 'GET', '/api/state')).body, /Test Löpare/);
    t = T0 + 24 * 3_600_000 + 1;
    const state = json(await req(port, 'GET', '/api/state')) as Record<string, unknown>;
    assert.deepEqual(
      [state['competition'], state['entrants'], state['results'], state['fika'], state['stale']],
      [null, null, null, null, true]
    );
  });

  test("serves the organiser's logo and mascot from the data dir, and only a real image", async () => {
    const { port, dataDir } = await start(snapshot(T0));
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    for (const [route, file] of [
      ['/logo', 'logo.png'],
      ['/maskot', 'maskot.png'],
    ] as const) {
      assert.equal((await req(port, 'GET', route)).status, 404, route);
      writeFileSync(path.join(dataDir, file), png);
      const r = await req(port, 'GET', route);
      assert.equal(r.status, 200, route);
      assert.equal(r.headers['content-type'], 'image/png', route);
      assert.equal(r.headers['x-content-type-options'], 'nosniff', route);
      // An SVG or HTML page under the name is not served: it could carry script.
      writeFileSync(path.join(dataDir, file), '<svg xmlns="http://www.w3.org/2000/svg"/>');
      assert.equal((await req(port, 'GET', route)).status, 404, route);
      writeFileSync(path.join(dataDir, file), Buffer.concat([png, Buffer.alloc(2_000_000)]));
      assert.equal((await req(port, 'GET', route)).status, 404, route);
    }
  });

  test('serves the live page at / and the start clock at /start', async () => {
    const { port } = await start(snapshot(T0));
    for (const [p, type, text] of [
      ['/', /^text\/html/, /live\.js/],
      ['/start', /^text\/html/, /start\.js/],
      ['/live.js', /^text\/javascript/, /follow\(/],
      ['/start.js', /^text\/javascript/, /beepsAt/],
      ['/clock.js', /^text\/javascript/, /export function beepsAt/],
      ['/board.js', /^text\/javascript/, /export function podium/],
      ['/live.css', /^text\/css/, /\.row/],
      ['/start.css', /^text\/css/, /\.big/],
    ] as const) {
      const r = await req(port, 'GET', p);
      assert.equal(r.status, 200, p);
      assert.match(String(r.headers['content-type']), type, p);
      assert.match(r.body, text, p);
    }
  });

  test('serves the shared look: theme, logo helper and the heading font', async () => {
    const { port } = await start(snapshot(T0));
    for (const [p, type, text] of [
      ['/site.css', /^text\/css/, /@font-face/],
      ['/site.js', /^text\/javascript/, /export function dress/],
      ['/fonts/fraunces.woff2', /^font\/woff2$/, /^wOF2/],
      ['/fonts/OFL.txt', /^text\/plain/, /SIL OPEN FONT LICENSE/],
    ] as const) {
      const r = await req(port, 'GET', p);
      assert.equal(r.status, 200, p);
      assert.match(String(r.headers['content-type']), type, p);
      assert.match(r.body, text, p);
    }
  });

  test('serves the Christmas pictures, and nothing else under /img', async () => {
    const { port } = await start(snapshot(T0));
    for (const name of [
      'pepparkaka',
      'grot',
      'glogg',
      'mandlar_russin',
      'lussebulle',
      'vinnare',
      'vilse',
      'grislopare',
      'julgris',
      'julbock',
    ]) {
      const r = await req(port, 'GET', `/img/${name}.webp`);
      assert.equal(r.status, 200, name);
      assert.equal(r.headers['content-type'], 'image/webp', name);
    }
    const icon = await req(port, 'GET', '/img/grishuvud.png');
    assert.equal(icon.status, 200);
    assert.equal(icon.headers['content-type'], 'image/png');
    assert.equal((await req(port, 'GET', '/img/README.md')).status, 404);
    assert.equal((await req(port, 'GET', '/img/../serve.ts')).status, 404);
  });

  test('a data dir that does not exist yet is created', async () => {
    const dataDir = path.join(mkdtempSync(path.join(tmpdir(), 'mirror-serve-')), 'new', 'dir');
    server = await startServe({ port: 0, dataDir, now: () => t });
    assert.equal(existsSync(dataDir), true);
  });
});

describe('serve has no path to lool', () => {
  test('the CLI gives serve no edge URL', () => {
    assert.throws(() =>
      parseCli([
        'serve',
        '--port',
        '3300',
        '--data-dir',
        '/x',
        '--lool-url',
        'http://127.0.0.1:3200',
      ])
    );
    assert.deepEqual(parseCli(['serve', '--port', '3300', '--data-dir', '/x']), {
      command: 'serve',
      port: 3300,
      dataDir: '/x',
    });
  });

  test('nothing serve loads can open a connection or reach the poller', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const allowed = new Set([
      'node:http',
      'node:fs',
      'node:fs/promises',
      'node:path',
      'node:url',
      '@lool-ing/shared-types',
    ]);
    const seen = new Set<string>();
    const todo = [path.join(here, 'serve.ts')];
    while (todo.length > 0) {
      const file = todo.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)) {
        const spec = m[1]!;
        if (spec.startsWith('.')) todo.push(path.resolve(path.dirname(file), spec));
        else assert.ok(allowed.has(spec), `${path.basename(file)} imports ${spec}`);
      }
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'node:http'/g)) {
        const names = m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, ''));
        for (const n of names.filter(Boolean)) {
          assert.ok(
            ['createServer', 'IncomingMessage', 'ServerResponse', 'Server'].includes(n),
            `${path.basename(file)} takes ${n} from node:http`
          );
        }
      }
      assert.doesNotMatch(
        src,
        /\bfetch\s*\(|new\s+WebSocket|\.request\s*\(|\bhttp\.get\b|createConnection|\bconnect\s*\(/,
        path.basename(file)
      );
    }
    assert.ok(![...seen].some((f) => f.endsWith('poll.ts')));
  });

  test('every route answers with fetch trapped', async (t) => {
    const { port } = await start(snapshot(T0));
    t.mock.method(globalThis, 'fetch', () => {
      throw new Error('serve must not fetch');
    });
    for (const p of ['/api/state', '/api/time', '/nope']) await req(port, 'GET', p);
    await req(port, 'POST', '/api/pre-guess', '{"competitor_id":"p1","guess":"32:00"}', {
      'content-type': 'application/json',
    });
    assert.equal(
      (globalThis.fetch as unknown as { mock: { callCount(): number } }).mock.callCount(),
      0
    );
  });
});
