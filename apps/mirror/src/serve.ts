// Authored for lool. Not ported from upstream.
//
// `lool-mirror serve`: the only process the tunnel reaches. It has no
// edge URL and opens no connections. It serves the snapshot the poller
// wrote, its own pages, and nothing else; serve.test.ts checks that
// nothing it loads can reach the edge.

import { readFileSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPreGuess } from './preGuess.ts';
import { EMPTY_SNAPSHOT, readSnapshot, toState } from './snapshot.ts';

const HEARTBEAT_MS = 30_000;
const MAX_STREAMS = 500;
const MAX_BODY = 1_024;

// The only files served: a fixed table, read once at start.
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const WEBP = 'image/webp';
const PAGES: Record<string, [file: string, type: string]> = {
  '/site.css': ['site.css', CSS],
  '/site.js': ['site.js', JS],
  '/fonts/fraunces.woff2': ['fonts/fraunces.woff2', 'font/woff2'],
  '/fonts/OFL.txt': ['fonts/OFL.txt', 'text/plain; charset=utf-8'],
  '/img/pepparkaka.webp': ['img/pepparkaka.webp', WEBP],
  '/img/grot.webp': ['img/grot.webp', WEBP],
  '/img/glogg.webp': ['img/glogg.webp', WEBP],
  '/img/mandlar_russin.webp': ['img/mandlar_russin.webp', WEBP],
  '/img/lussebulle.webp': ['img/lussebulle.webp', WEBP],
  '/img/vinnare.webp': ['img/vinnare.webp', WEBP],
  '/img/vilse.webp': ['img/vilse.webp', WEBP],
  '/img/grislopare.webp': ['img/grislopare.webp', WEBP],
  '/img/julgris.webp': ['img/julgris.webp', WEBP],
  '/img/julbock.webp': ['img/julbock.webp', WEBP],
  '/img/grishuvud.png': ['img/grishuvud.png', 'image/png'],
  '/': ['index.html', HTML],
  '/live.js': ['live.js', JS],
  '/live.css': ['live.css', CSS],
  '/start': ['start.html', HTML],
  '/start.js': ['start.js', JS],
  '/start.css': ['start.css', CSS],
  '/clock.js': ['clock.js', JS],
  '/board.js': ['board.js', JS],
  '/gissa': ['gissa.html', HTML],
  '/gissa.js': ['gissa.js', JS],
  '/gissa.css': ['gissa.css', CSS],
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
};

export interface ServeOpts {
  port: number;
  dataDir: string;
  now?: () => number;
  /** How often the snapshot file is checked for a new version. */
  watchMs?: number;
}

function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'cache-control': 'no-store',
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

/** The organiser's own pictures, if the operator put them in the data
 * dir: they stay off the repository. */
const OWN_PICTURES = new Map([
  ['/logo', 'logo.png'],
  ['/maskot', 'maskot.png'],
]);

/** One of OWN_PICTURES. Only a PNG, JPEG or WebP is served: an SVG or a
 * page could carry script. */
async function readPicture(
  dataDir: string,
  name: string
): Promise<{ body: Buffer; type: string } | null> {
  const file = path.join(dataDir, name);
  let body: Buffer;
  try {
    // A large original dropped in by mistake is refused before it is read.
    if ((await stat(file)).size > 1_000_000) return null;
    body = await readFile(file);
  } catch {
    return null;
  }
  const head = body.toString('latin1', 0, 12);
  const type = head.startsWith('\x89PNG\r\n\x1a\n')
    ? 'image/png'
    : head.startsWith('\xff\xd8\xff')
      ? 'image/jpeg'
      : head.startsWith('RIFF') && head.slice(8) === 'WEBP'
        ? 'image/webp'
        : null;
  return type === null ? null : { body, type };
}

/** The body as text, or null once it passes MAX_BODY. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
      else resolve(null);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startServe(opts: ServeOpts) {
  const now = opts.now ?? Date.now;
  await mkdir(opts.dataDir, { recursive: true });
  let current = (await readSnapshot(opts.dataDir)) ?? EMPTY_SNAPSHOT;
  const preGuess = await createPreGuess(opts.dataDir, now, () => current);
  const files = new Map(
    Object.entries(PAGES).map(([p, [file, type]]) => [
      p,
      { body: readFileSync(path.join(PUBLIC, file)), type },
    ])
  );
  const streams = new Set<ServerResponse>();
  // A client that has not taken the last state skips this one, so a slow
  // reader never piles up snapshots in memory.
  const send = (res: ServerResponse) =>
    res.writableNeedDrain ||
    res.write(`event: state\ndata: ${JSON.stringify(toState(current, now()))}\n\n`);
  const broadcast = () => streams.forEach(send);

  function stream(req: IncomingMessage, res: ServerResponse): void {
    if (streams.size >= MAX_STREAMS) return reply(res, 503, { error: 'busy' });
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
    });
    streams.add(res);
    send(res);
    req.on('close', () => streams.delete(res));
  }

  async function postPreGuess(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') return reply(res, 415, { error: 'json_only' });
    const text = await readBody(req);
    if (text === null) {
      res.setHeader('connection', 'close');
      return reply(res, 413, { error: 'too_large' });
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    const address = String(req.headers['cf-connecting-ip'] ?? '').slice(0, 64);
    const out = await preGuess(body, address);
    reply(res, out.status, out.body);
  }

  const server = createServer((req, res) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://mirror').pathname;
    } catch {
      return reply(res, 400, { error: 'bad_request' });
    }
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (read && pathname === '/api/state') return reply(res, 200, toState(current, now()));
    if (read && pathname === '/api/time') return reply(res, 200, { server_time_ms: now() });
    if (req.method === 'GET' && pathname === '/api/stream') return stream(req, res);
    if (req.method === 'POST' && pathname === '/api/pre-guess') {
      return void postPreGuess(req, res).catch(() => reply(res, 500, { error: 'server_error' }));
    }
    const own = read ? OWN_PICTURES.get(pathname) : undefined;
    if (own) {
      return void readPicture(opts.dataDir, own).then((picture) => {
        if (!picture) return reply(res, 404, { error: 'not_found' });
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'content-type': picture.type,
          'cache-control': 'no-cache',
        });
        res.end(picture.body);
      });
    }
    const page = read ? files.get(pathname) : undefined;
    if (page) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': page.type,
        'cache-control': 'no-cache',
      });
      return void res.end(page.body);
    }
    reply(res, 404, { error: 'not_found' });
  });
  // No WebSocket, on any path. The raw socket has no error handler of its
  // own here: without one, a client that resets would take serve down.
  server.on('upgrade', (_req, socket) => {
    socket.on('error', () => socket.destroy());
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });

  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(opts.port, '127.0.0.1', ok);
  });
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('serve: no address');

  // The poller replaces the file by rename, so it is read again rather
  // than watched; a broken or missing file keeps the last good snapshot.
  const watch = setInterval(async () => {
    const s = await readSnapshot(opts.dataDir);
    if (s && s.written_at_ms !== current.written_at_ms) {
      current = s;
      broadcast();
    }
  }, opts.watchMs ?? 1_000);
  const heartbeat = setInterval(broadcast, HEARTBEAT_MS);

  return {
    port: addr.port,
    address: addr.address,
    close: () =>
      new Promise<void>((ok) => {
        clearInterval(watch);
        clearInterval(heartbeat);
        streams.forEach((s) => s.end());
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
}
