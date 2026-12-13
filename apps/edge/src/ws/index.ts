// Authored for lool. Not ported from upstream.
//
// Fastify @fastify/websocket plugin + /ws route + wsBroadcast decorator.
// Implements 4: WebSocket channels with hello-replay
// reconnect" with four v1 hardenings:
//
//   1. verifyClient: the same Host and Origin checks as every request
//      (auth/host-origin.ts). An upgrade without Origin (a non-browser
//      client) is allowed; a foreign Origin (e.g. http://evil.com) is not.
//
//   2. maxPayload: 256 * 1024.
//
//   3. Per-channel-kind hello-replay branch:
//      `readout:<id>` hello replays missed events via `replay` envelopes.
//      `results:<id>` hello emits NO `replay` envelopes but a
//      `results_full` emission. The branch IS the
//      mitigation: results clients never see raw event replay.
//
//   4. Per-connection state in a Map keyed by the underlying socket;
//      cleaned up on close so dead connections GC.
//
//   5. `readout:<id>` is a staff channel (card reads, card binds with name
//      and club): the operator machine or an active event code for that
//      competition (ADR-0007), checked when it is asked for and again on
//      every broadcast, so a revoked code stops it. A refusal is an `error`
//      envelope; the socket stays open for `results:<id>`, which is public.
//
// wsBroadcast is decorated on the FastifyInstance so route handlers (e.g.
// the /api/__dev/simulate-read endpoint in routes/dev.ts) can fan out
// envelopes to every subscribed client without owning a reference to the
// WebSocket server.
//
// Notes:
// - verifyClient origin, maxPayload

import fp from 'fastify-plugin';
import websocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';

import { eq } from 'drizzle-orm';

import type { ChannelName, WsHelloMessage, WsSubscribeMessage } from '@lool-ing/shared-types';
import { isValidChannel, channelKind, isValidSeq } from './channels.ts';
import { replayChannel } from './replay.ts';
import type { DbHandle } from '../db/index.ts';
import { classes as classesTable } from '../db/schema.ts';
import { createHostGuard } from '../auth/host-origin.ts';

// ---------------------------------------------------------------------------
// FastifyInstance decoration — wsBroadcast + loolDb + loolNodeId.
// Module augmentation so consumers (routes/dev.ts bridge, etc.) get
// typed access without an `as any` cast.
// ---------------------------------------------------------------------------

declare module 'fastify' {
  interface FastifyInstance {
    loolDb: DbHandle;
    loolNodeId: string;
    wsBroadcast: (
      channel: ChannelName,
      envelope: { type: string; payload: unknown; seq?: number }
    ) => void;
  }
}

// ---------------------------------------------------------------------------
// Per-connection state. `channels` tracks which channel names the client
// has subscribed to so wsBroadcast can fan out only to subscribers. The
// Map lives in module scope and is keyed by the underlying socket so a
// `close` event on the socket frees the entry. Plain Map (not WeakMap)
// because ws clients are kept alive by @fastify/websocket's clients set;
// once `close` fires we explicitly delete.
// ---------------------------------------------------------------------------

interface ConnState {
  channels: Set<ChannelName>;
  /** May this socket read the competition's staff channels. */
  staffMay: (competitionId: string) => boolean;
}

async function wsPlugin(app: FastifyInstance): Promise<void> {
  const clients = new Map<WebSocket, ConnState>();

  // server.ts decorates the guard before it registers this plugin;
  // loopback only when the plugin is registered on its own.
  const guard = app.hasDecorator('loolHostGuard') ? app.loolHostGuard : createHostGuard(false);

  await app.register(websocket, {
    options: {
      maxPayload: 256 * 1024, // T-DOS-WS
      verifyClient: (info, next) => {
        const { host, origin } = info.req.headers;
        if (
          guard.allowedHost(host) === null ||
          (origin !== undefined && !guard.originAllowed(origin, host))
        ) {
          // Refuse the upgrade. Second arg is the HTTP status code.
          next(false, 403, 'forbidden origin');
          return;
        }
        next(true);
      },
    },
  });

  app.get('/ws', { websocket: true }, (socket, req) => {
    const state: ConnState = {
      channels: new Set(),
      staffMay: (competitionId) =>
        app.loolStaffMay(req.socket?.remoteAddress, req.headers.cookie, competitionId),
    };
    clients.set(socket, state);

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      let msg: unknown;
      try {
        const text =
          typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        msg = JSON.parse(text);
      } catch {
        // Malformed JSON — silently ignore (don't echo).
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      const obj = msg as { type?: unknown };

      if (obj.type === 'hello') {
        handleHello(socket, state, msg as WsHelloMessage, app);
      } else if (obj.type === 'subscribe') {
        handleSubscribe(socket, state, msg as WsSubscribeMessage);
      }
      // Unknown message types are ignored.
    });

    socket.on('close', () => {
      clients.delete(socket);
    });

    socket.on('error', () => {
      // Connection-level errors are non-fatal at the plugin layer; the
      // close event cleans up state. Logged via fastify's logger by the
      // underlying ws plugin.
      clients.delete(socket);
    });
  });

  function handleHello(
    socket: WebSocket,
    state: ConnState,
    hello: WsHelloMessage,
    app: FastifyInstance
  ): void {
    if (!Array.isArray(hello.channels)) return;

    // T-EVENT-REPLAY: a malformed last_seen_seq (negative, non-integer,
    // NaN, missing) is treated as fail-safe — channels are still
    // subscribed for future broadcasts, but no replay is sent. The
    // client can retry with a valid seq if needed.
    const seqIsValid = isValidSeq(hello.last_seen_seq);

    for (const ch of hello.channels) {
      if (!isValidChannel(ch) || !allowed(socket, state, ch)) continue;
      state.channels.add(ch);

      const kind = channelKind(ch);
      if (kind === 'readout') {
        // raw `replay` envelopes are EXCLUSIVE to readout: channels.
        // T-EVENT-REPLAY: skip replay entirely on a malformed seq.
        if (!seqIsValid) continue;
        const rows = replayChannel(app.loolDb, ch, hello.last_seen_seq, app.loolNodeId);
        for (const row of rows) {
          if (socket.readyState !== 1 /* OPEN */) break;
          try {
            socket.send(
              JSON.stringify({
                type: 'replay',
                channel: ch,
                payload: row.payload,
                seq: row.seq,
              })
            );
          } catch {
            // Dead connection — break out, close handler will clean up.
            break;
          }
        }
      } else {
        // `results:` channel hello. It used to be a
        // no-op; it now emits EXACTLY ONE `results_full`
        // envelope carrying the current projection state. The contract
        // survives: ZERO `replay` envelopes on a results:
        // channel under any condition. If the projection lookup fails
        // (unknown competition) we emit NOTHING — the WS hello succeeds
        // (socket stays open) but no state is replayed. Do NOT fall
        // through to any `replay` codepath.
        const competitionId = ch.slice('results:'.length);
        let projection = app.projectionStore.get(competitionId);
        if (projection === null) projection = app.projectionStore.recomputeNow(competitionId);
        if (projection !== null) {
          const classRows = app.loolDb.db
            .select({ id: classesTable.id, name: classesTable.name })
            .from(classesTable)
            .where(eq(classesTable.competitionId, competitionId))
            .all();
          const payload = {
            classes: classRows.map((c) => ({
              class_id: c.id,
              class_name: c.name,
              rows: projection!.results_by_class.get(c.id) ?? [],
            })),
          };
          if (socket.readyState === 1 /* OPEN */) {
            try {
              socket.send(
                JSON.stringify({
                  type: 'results_full',
                  channel: ch,
                  payload,
                  seq: projection.last_event_seq,
                })
              );
            } catch {
              // Dead connection — close handler will clean up. Do NOT
              // attempt any fallback emission.
            }
          }
        }
        // If projection is null (unknown competition), emit NOTHING. The
        // contract is preserved.
      }
    }
  }

  function handleSubscribe(socket: WebSocket, state: ConnState, msg: WsSubscribeMessage): void {
    if (!isValidChannel(msg.channel) || !allowed(socket, state, msg.channel)) return;
    state.channels.add(msg.channel);
  }

  /** A public channel, or a staff one this socket may read; else tell it. */
  function allowed(socket: WebSocket, state: ConnState, channel: ChannelName): boolean {
    if (channelKind(channel) !== 'readout') return true;
    if (state.staffMay(channel.slice('readout:'.length))) return true;
    try {
      socket.send(
        JSON.stringify({ type: 'error', channel, payload: { error: 'event_code_required' } })
      );
    } catch {
      // Dead connection — close handler will clean up.
    }
    return false;
  }

  // wsBroadcast fan-out. Broadcast is channel-scoped: only clients that
  // explicitly subscribed to `channel` receive the envelope. Per-channel-
  // kind discipline lives in the hello path (above) — `wsBroadcast` itself
  // is kind-agnostic because callers already know what payload type
  // belongs on which channel.
  function broadcast(
    channel: ChannelName,
    envelope: { type: string; payload: unknown; seq?: number }
  ): void {
    const wire = JSON.stringify({ ...envelope, channel });
    for (const [socket, state] of clients) {
      if (!state.channels.has(channel)) continue;
      if (socket.readyState !== 1 /* OPEN */) continue;
      if (!allowed(socket, state, channel)) {
        state.channels.delete(channel);
        continue;
      }
      try {
        socket.send(wire);
      } catch {
        // Drop dead connections silently; close handler removes them.
      }
    }
  }

  app.decorate('wsBroadcast', broadcast);
}

// Plugin must NOT be encapsulated — the decorators (loolDb, loolNodeId,
// wsBroadcast) need to flow up to the parent scope where /api/* routes
// register. Wrap with fastify-plugin to skip encapsulation.
export default fp(wsPlugin, {
  name: '@lool-ing/ws',
  fastify: '5.x',
});
