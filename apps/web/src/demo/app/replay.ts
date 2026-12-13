// Authored for lool. Not ported from upstream.
//
// The app demo's server: a recording of the real one
// (apps/edge/scripts/recordAppDemo.ts) played back step by step. It
// takes the page's fetch and WebSocket: a GET under /api gets what the
// server answered at the step shown, a write is refused as read-only, and
// moving to the next step sends what the server sent then. A GET that was
// not recorded is answered 404 and counted, so a check can fail on it.

import { t } from '#lib/i18n/index.ts';

/** As the recorder writes it. */
export interface DemoRecording {
  competition_id: string;
  /** Parts the bodies share, written `{"$r": n}` where they occur. */
  nodes: unknown[];
  /** Every distinct answer and envelope once; the steps point into it. */
  bodies: unknown[];
  steps: Array<{
    at_ms: number;
    /** GET <url> → [status, index in bodies]. */
    get: Record<string, [number, number]>;
    /** Envelopes sent at this step, as indexes in bodies. */
    ws: number[];
  }>;
}

export interface Replay {
  /** The step shown, 0 = before the first card. */
  readonly step: number;
  /** Competition time of the step shown, epoch ms. */
  readonly atMs: number;
  /** Show the next step: its GET answers, then its envelopes. */
  next(): void;
  /** Requests the recording had no answer for, as `GET <url>`. */
  readonly misses: string[];
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The two things the replay takes over. */
type Win = Pick<typeof globalThis, 'fetch' | 'WebSocket'>;

export function installReplay(rec: DemoRecording, win: Win = window): Replay {
  let step = 0;
  const misses: string[] = [];
  const sockets = new Set<DemoSocket>();
  const realFetch = win.fetch.bind(win);
  const nodes = new Map<number, unknown>();
  const expand = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(expand);
    const ref = (v as { $r?: unknown }).$r;
    if (typeof ref !== 'number')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]));
    if (!nodes.has(ref)) nodes.set(ref, expand(rec.nodes[ref]));
    return nodes.get(ref);
  };
  const body = (n: number): unknown => expand(rec.bodies[n]);

  win.fetch = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href, 'http://demo/');
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    const key = url.pathname + url.search;
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (method !== 'GET') return json(403, { error: t('demo.readOnly'), demo: true });
    const answer = rec.steps[step]!.get[key];
    if (answer) return json(answer[0], body(answer[1]));
    misses.push(`GET ${key}`);
    return json(404, { error: 'not_in_demo' });
  };

  class DemoSocket {
    readyState = 0;
    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onclose: ((ev: CloseEvent) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    readonly channels = new Set<string>();
    constructor() {
      sockets.add(this);
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.(new Event('open'));
      }, 0);
    }
    send(data: string): void {
      const msg = JSON.parse(data) as { type: string; channels?: string[]; channel?: string };
      if (msg.type === 'hello') for (const c of msg.channels ?? []) this.channels.add(c);
      if (msg.type === 'subscribe' && msg.channel) this.channels.add(msg.channel);
    }
    close(): void {
      this.readyState = 3;
      sockets.delete(this);
    }
    deliver(env: Record<string, unknown>): void {
      if (this.readyState !== 1 || !this.channels.has(env['channel'] as string)) return;
      this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(env) }));
    }
  }
  win.WebSocket = DemoSocket as unknown as typeof WebSocket;

  return {
    get step() {
      return step;
    },
    get atMs() {
      return rec.steps[step]!.at_ms;
    },
    next() {
      if (step >= rec.steps.length - 1) return;
      step++;
      for (const n of rec.steps[step]!.ws)
        for (const s of sockets) s.deliver(body(n) as Record<string, unknown>);
    },
    misses,
  };
}
