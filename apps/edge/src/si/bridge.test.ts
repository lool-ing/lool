// Authored for lool. Not ported from upstream.
//
// node:test coverage for the SI bridge — the adapter between the reader layer's
// SiMainStation and the SQLite event log + WS broadcast. All tests run
// offline via a PlaybackTransport that replays bench fixtures copied from
// @lool-ing/sportident (__fixtures__/bench/{si5,si8,si10}-bench-001.bytes.hex).
// /dev/ttyUSB0 is never touched.
//
// Coverage matrix:
//   1.  bench replay through bridge: SI10 fixture produces ≥4 events
//       (connection_changed:open + card_inserted + card_read + close);
//       card_read.payload.punches.length > 0 (regression).
//   1b. payload.finish + payload.start non-null on SI10 replay;
//       no card holder data (ADR-0006); punch_count matches
//       payload.punches.length OR the card's c.punchCount. THIS is the
//       explicit regression gate against future revert to the truncated
//       earlier shape.
//   2.  No leak onto an idle channel — no broadcast when getActiveCompetitionId()
//       returns null. Sink call count exactly zero across the SI10 replay.
//   3.  Broadcast fires when active competition is set — all envelopes carry
//       channel === readout:<active-competition-id>; no 'readout:__idle__'.
//   4.  Events persist with competition_id=null when no active competition.
//   5.  Events scoped to active competition when set.
//   6.  UPDATE events row throws via the append-only trigger.
//   7.  detach() stops further inserts on a subsequent station emit.
//   8.  Sequential local_seq across two fixtures back-to-back.
//
// every test opens a fresh `:memory:` db; the broadcast spy is
// a plain array passed by closure. No globals.

import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as url from 'node:url';
import { EventEmitter } from 'node:events';

import { RAW_LAYOUTS, SiMainStation } from '@lool-ing/sportident';
import type { ISerialTransport } from '@lool-ing/sportident';
import { eq, isNull } from 'drizzle-orm';

import { openDatabase } from '../db/index.ts';
import type { DbHandle } from '../db/index.ts';
import { classes, competitors, controls, courseControls, courses, events } from '../db/schema.ts';
import { localToEpochMs } from '../time/competitionClock.ts';
import { attachBridge, type BridgeOpts } from './bridge.ts';
import type { ChannelName } from '@lool-ing/shared-types';
import type { ProjectionStore } from '../projection/store.ts';
import type { CompetitionState } from '../projection/types.ts';
import type { PrinterSink, PrintEnvelope } from '../print/sink.ts';
import { createProjectionStore } from '../projection/store.ts';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.resolve(HERE, '__fixtures__', 'bench');

interface Step {
  dir: 'out' | 'in';
  bytes: number[];
}

function hexEncode(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

function parseTranscript(raw: string): Step[] {
  const steps: Step[] = [];
  for (const lineRaw of raw.split('\n')) {
    const line = lineRaw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const m = /^(out|in)\s+([0-9A-Fa-f \t]+)$/.exec(line);
    if (!m) throw new Error(`bad transcript line: ${JSON.stringify(line)}`);
    const dir = m[1] as 'out' | 'in';
    const bytes = m[2]!
      .split(/\s+/)
      .filter((s) => s.length > 0)
      .map((s) => parseInt(s, 16));
    steps.push({ dir, bytes });
  }
  return steps;
}

class PlaybackTransport extends EventEmitter implements ISerialTransport {
  private cursor = 0;
  private err: string | null = null;
  private readonly steps: Step[];
  constructor(steps: Step[]) {
    super();
    this.steps = steps;
  }
  open(): Promise<void> {
    return Promise.resolve();
  }
  send(bytes: number[]): Promise<void> {
    if (this.err) return Promise.reject(new Error(this.err));
    if (bytes.length === 1 && bytes[0] === 0x06) {
      const step = this.steps[this.cursor];
      if (
        step === undefined ||
        step.dir !== 'out' ||
        step.bytes.length !== 1 ||
        step.bytes[0] !== 0x06
      ) {
        return Promise.resolve();
      }
    }
    const step = this.steps[this.cursor];
    if (!step || step.dir !== 'out') {
      this.err = `out mismatch at cursor=${this.cursor} (sent ${hexEncode(bytes)})`;
      return Promise.reject(new Error(this.err));
    }
    if (hexEncode(step.bytes) !== hexEncode(bytes)) {
      this.err = `out byte mismatch at step ${this.cursor}`;
      return Promise.reject(new Error(this.err));
    }
    this.cursor++;
    while (this.cursor < this.steps.length && this.steps[this.cursor]!.dir === 'in') {
      const chunk = this.steps[this.cursor]!.bytes;
      this.cursor++;
      setImmediate(() => this.emit('data', chunk));
    }
    return Promise.resolve();
  }
  close(): Promise<void> {
    setImmediate(() => this.emit('close'));
    return Promise.resolve();
  }
  pumpRemaining(perTickMs: number = 5): Promise<void> {
    return new Promise<void>((resolve) => {
      const tick = (): void => {
        const step = this.steps[this.cursor];
        if (!step || step.dir === 'out') return resolve();
        this.cursor++;
        setImmediate(() => this.emit('data', step.bytes));
        setTimeout(tick, perTickMs);
      };
      setTimeout(tick, perTickMs);
    });
  }
}

interface BroadcastCall {
  channel: ChannelName;
  envelope: { type: string; payload: unknown; seq?: number };
}

interface ReplayCtx {
  handle: DbHandle;
  broadcasts: BroadcastCall[];
  /** spy — counts markDirty calls per replay. */
  markDirtyCalls: string[];
}

/** No-op projection store with a markDirty counter, wired in the
 * bridge to call store.markDirty after card_inserted + card_read; the
 * other three events must NOT call markDirty. */
function makeSpyProjectionStore(markDirtyCalls: string[]): ProjectionStore {
  return {
    get: (): CompetitionState | null => null,
    markDirty: (id) => {
      markDirtyCalls.push(id);
    },
    recomputeNow: (): CompetitionState | null => null,
    drop: () => {},
    dispose: () => {},
  };
}

async function bootCtx(): Promise<ReplayCtx> {
  const handle = openDatabase(':memory:');
  // Seed two competitions so events with competition_id pass the FK.
  handle.sqlite
    .prepare(
      `INSERT INTO competitions (id, name, date, receipt_template, auto_print, created_at_ms, race_started_at_ms)
       VALUES ('comp-1', 'C1', '2026-01-01', 'classic', 0, 0, 0),
              ('comp-2', 'C2', '2026-01-01', 'classic', 0, 0, 0)`
    )
    .run();
  return { handle, broadcasts: [], markDirtyCalls: [] };
}

async function replayFixtureThroughBridge(
  ctx: ReplayCtx,
  slug: string,
  getActiveCompetitionId: () => string | null
): Promise<void> {
  const raw = fs.readFileSync(path.join(FIXTURE_DIR, `${slug}-bench-001.bytes.hex`), 'utf8');
  const steps = parseTranscript(raw);
  const transport = new PlaybackTransport(steps);
  const station = new SiMainStation(transport);
  const attached = attachBridge(station, {
    handle: ctx.handle,
    nodeId: 'node-bridge',
    getActiveCompetitionId,
    broadcast: (channel, envelope) => {
      ctx.broadcasts.push({ channel, envelope });
    },
    projectionStore: makeSpyProjectionStore(ctx.markDirtyCalls),
  });
  try {
    await transport.open();
    await station.readCards();
    await transport.pumpRemaining();
    await new Promise((r) => setTimeout(r, 80));
    await station.close();
  } finally {
    attached.detach();
  }
}

describe('SI bridge — offline PlaybackTransport replay against the bench fixtures', () => {
  test('test 1: SI10 replay through bridge produces ≥4 events; card_read.punches.length > 0', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const rows = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.nodeId, 'node-bridge'))
        .all();
      // SI10 fixture: opening (transport opening) + open + card_inserted +
      // card_read + closed. Possibly multiple opening states. Just ≥4.
      assert.ok(rows.length >= 4, `expected ≥4 events, got ${rows.length}`);

      const cardReadRow = rows.find((r) => r.eventType === 'card_read');
      assert.ok(cardReadRow, 'card_read row must exist');
      const payload = cardReadRow.payload as { event_type: string; punches: unknown[] };
      assert.equal(payload.event_type, 'card_read');
      assert.ok(Array.isArray(payload.punches));
      assert.ok(payload.punches.length > 0, 'SI10 fixture has 2 punches');
    } finally {
      ctx.handle.close();
    }
  });

  test('raw pages are stored with the read; a guard mismatch stores the read without them', async (t) => {
    const ctx = await bootCtx();
    const original = RAW_LAYOUTS.SI10;
    try {
      t.mock.method(console, 'warn', () => {});
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      // A copy for SI10 only: SI11 and SIAC share the `modern` object.
      RAW_LAYOUTS.SI10 = {
        ...original,
        personal: [...original.personal, { kind: 'holder', from: 0x200, to: 0x203 }], // first punch
      };
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const reads = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.eventType, 'card_read'))
        .all()
        .map(
          (r) =>
            r.payload as { raw: { v: number } | null; raw_dropped?: string; punches: unknown[] }
        );
      assert.equal(reads.length, 2);
      assert.equal(reads[0]!.raw?.v, 1);
      assert.equal(reads[1]!.raw, null);
      assert.equal(reads[1]!.raw_dropped, 'guard_mismatch');
      assert.deepEqual(reads[1]!.punches, reads[0]!.punches);
    } finally {
      RAW_LAYOUTS.SI10 = original;
      ctx.handle.close();
    }
  });

  test('a failing insert with raw pages is retried without them: the read is kept', async (t) => {
    const ctx = await bootCtx();
    try {
      const warn = t.mock.method(console, 'warn', () => {});
      // Stands in for a full disk: only the insert that carries the pages fails.
      ctx.handle.sqlite.exec(
        `CREATE TRIGGER no_room BEFORE INSERT ON events
         WHEN NEW.event_type = 'card_read' AND NEW.payload LIKE '%"blocks"%'
         BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`
      );
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const reads = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.eventType, 'card_read'))
        .all()
        .map((r) => r.payload as { raw: unknown; raw_dropped?: string; punches: unknown[] });
      assert.equal(reads.length, 1);
      assert.equal(reads[0]!.raw, null);
      assert.equal(reads[0]!.raw_dropped, 'insert_failed');
      assert.ok(reads[0]!.punches.length > 0);
      assert.equal(warn.mock.callCount(), 1);
      assert.doesNotMatch(String(warn.mock.calls[0]!.arguments[0]), /\d{5,}/); // no card number
    } finally {
      ctx.handle.close();
    }
  });

  test('the readout broadcast leaves the raw pages out; the stored event keeps them', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => 'comp-1');
      const sent = ctx.broadcasts.find((c) => c.envelope.type === 'card_read');
      assert.ok(sent);
      assert.equal('raw' in (sent.envelope.payload as object), false);
      assert.equal('raw_dropped' in (sent.envelope.payload as object), false);
      const stored = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.eventType, 'card_read'))
        .get();
      assert.equal((stored!.payload as { raw: { v: number } }).raw.v, 1);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 1b (finish + start + punch_count populated, no card holder, on SI10 replay)', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const cardReadRow = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.eventType, 'card_read'))
        .get();
      assert.ok(cardReadRow);
      const payload = cardReadRow.payload as {
        event_type: string;
        start: unknown;
        finish: unknown;
        check: unknown;
        clear: unknown;
        punch_count: number;
        punches: unknown[];
      };
      // regression gate — these four assertions catch any future
      // revert to the old truncated payload shape.
      assert.notEqual(
        payload.finish,
        null,
        'payload.finish must be non-null (SI10 has finishTime)'
      );
      assert.notEqual(payload.start, null, 'payload.start must be non-null');
      // SI10 fixture: check is populated, clear is null. Don't pin clear's
      // value strictly — the gate is about the SHAPE being present.
      // ADR-0006: the card holder data never goes into the event.
      assert.equal('card_holder' in payload, false);
      // punch_count must equal punches.length OR be a valid card-reported
      // count >= punches.length. The SI10 fixture's punch_count is 2.
      assert.ok(typeof payload.punch_count === 'number');
      assert.ok(payload.punch_count >= payload.punches.length);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 2: no broadcast when activeCompetitionId is null', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      assert.equal(
        ctx.broadcasts.length,
        0,
        `expected 0 broadcasts when no active competition; got ${ctx.broadcasts.length}`
      );
      // Sanity: NO envelope ever carries a 'readout:__idle__' channel.
      for (const call of ctx.broadcasts) {
        assert.notEqual(call.channel, 'readout:__idle__');
      }
    } finally {
      ctx.handle.close();
    }
  });

  test('test 3: broadcast fires on readout:<active-comp-id> when activeCompetitionId is set', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => 'comp-1');
      assert.ok(ctx.broadcasts.length > 0, 'expected at least one broadcast');
      for (const call of ctx.broadcasts) {
        assert.equal(
          call.channel,
          'readout:comp-1',
          `every envelope must target readout:comp-1; got ${call.channel}`
        );
      }
      // No phantom idle channel.
      const idle = ctx.broadcasts.find((c) => c.channel === 'readout:__idle__');
      assert.equal(idle, undefined);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 4: events persist with competition_id=null when no active competition', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const nullComp = ctx.handle.db
        .select()
        .from(events)
        .where(isNull(events.competitionId))
        .all();
      assert.ok(nullComp.length > 0, 'every event should have competition_id IS NULL');
      const nonNull = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.competitionId, 'comp-1'))
        .all();
      assert.equal(nonNull.length, 0);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 5: events scoped to active competition when set', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => 'comp-1');
      const scoped = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.competitionId, 'comp-1'))
        .all();
      assert.ok(scoped.length > 0);
      // Every event from the reader is a readout with no person behind it.
      assert.ok(scoped.every((e) => e.source === 'readout' && e.actor === null));
      assert.ok(scoped.some((e) => e.eventType === 'card_read'));
      const idle = ctx.handle.db.select().from(events).where(isNull(events.competitionId)).all();
      assert.equal(idle.length, 0);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 6: UPDATE on the events row throws via the append-only trigger', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const row = ctx.handle.db.select().from(events).get();
      assert.ok(row);
      assert.throws(
        () =>
          ctx.handle.sqlite
            .prepare(`UPDATE events SET event_type = 'mutated' WHERE node_id = ? AND local_seq = ?`)
            .run(row.nodeId, row.localSeq),
        /append-only/i
      );
    } finally {
      ctx.handle.close();
    }
  });

  test('test 7: detach() stops further inserts', async () => {
    const ctx = await bootCtx();
    try {
      const raw = fs.readFileSync(path.join(FIXTURE_DIR, 'si10-bench-001.bytes.hex'), 'utf8');
      const steps = parseTranscript(raw);
      const transport = new PlaybackTransport(steps);
      const station = new SiMainStation(transport);
      const attached = attachBridge(station, {
        handle: ctx.handle,
        nodeId: 'node-detach',
        getActiveCompetitionId: () => null,
        broadcast: () => {},
        projectionStore: makeSpyProjectionStore([]),
      });
      // Detach BEFORE driving any events — no events should land.
      attached.detach();
      await transport.open();
      await station.readCards();
      await transport.pumpRemaining();
      await new Promise((r) => setTimeout(r, 80));
      await station.close();
      const rows = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.nodeId, 'node-detach'))
        .all();
      assert.equal(rows.length, 0, 'detach before drive must keep events table empty');
    } finally {
      ctx.handle.close();
    }
  });

  test('test 8: sequential local_seq across two fixtures replayed back-to-back', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      const after1 = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.nodeId, 'node-bridge'))
        .all();
      const max1 = after1.reduce((m, r) => Math.max(m, r.localSeq), 0);

      await replayFixtureThroughBridge(ctx, 'si5', () => null);
      const after2 = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.nodeId, 'node-bridge'))
        .all();
      const max2 = after2.reduce((m, r) => Math.max(m, r.localSeq), 0);
      assert.ok(max2 > max1, `second replay should advance max localSeq (${max1} → ${max2})`);

      // Verify contiguity: 1..max2 all present.
      const seqs = new Set(after2.map((r) => r.localSeq));
      for (let s = 1; s <= max2; s++) {
        assert.ok(seqs.has(s), `local_seq ${s} missing`);
      }
    } finally {
      ctx.handle.close();
    }
  });

  // ---------------------------------------------------------------------------
  // markDirty regression gates.
  // ---------------------------------------------------------------------------

  test('test 9: markDirty NOT invoked when activeCompetitionId is null', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => null);
      assert.equal(
        ctx.markDirtyCalls.length,
        0,
        `bridge must not markDirty when no active competition; got ${ctx.markDirtyCalls.length}`
      );
    } finally {
      ctx.handle.close();
    }
  });

  test('test 10: markDirty fires on card_inserted + card_read when active competition is set', async () => {
    const ctx = await bootCtx();
    try {
      await replayFixtureThroughBridge(ctx, 'si10', () => 'comp-1');
      // SI10 fixture replays at least one card_inserted + one card_read.
      // Each calls markDirty once.
      assert.ok(
        ctx.markDirtyCalls.length >= 2,
        `expected markDirty >= 2 (card_inserted + card_read); got ${ctx.markDirtyCalls.length}`
      );
      // Every call must target the active competition.
      for (const id of ctx.markDirtyCalls) {
        assert.equal(id, 'comp-1', `markDirty must target comp-1; got ${id}`);
      }
    } finally {
      ctx.handle.close();
    }
  });
});

// ---------------------------------------------------------------------------
// auto-print bridge wiring.
//
// We do NOT use fake timers here because mock.timers (node:test) conflicts
// with the PlaybackTransport's real setImmediate / setTimeout chain that
// drives the SiMainStation handshake. Instead we set autoPrintDelayMs=0
// (production default = 400) and use a real-await window. The
// production timing (400ms) is covered by parseArgs / unit-level tests
// and the bench smoke; what matters here is the CONDITIONAL FIRING +
// contract (recomputeNow before envelope construction + unknown-
// card skip with stderr warning).
//
// ---------------------------------------------------------------------------

interface AutoPrintCtx extends ReplayCtx {
  printed: PrintEnvelope[];
  stderrChunks: string[];
}

/** Capture process.stderr.write into a buffer for the unknown-card-skip
 * assertion. Restored on test teardown. */
function captureStderr(chunks: string[]): () => void {
  const orig = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr.write as any) = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (orig as any)(chunk, ...rest);
  };
  return () => {
    process.stderr.write = orig;
  };
}

async function bootAutoPrintCtx(): Promise<AutoPrintCtx> {
  const handle = openDatabase(':memory:');
  // Seed comp-auto with auto_print=1 + comp-no-auto with auto_print=0.
  handle.sqlite
    .prepare(
      `INSERT INTO competitions (id, name, date, receipt_template, auto_print, created_at_ms, race_started_at_ms)
       VALUES ('comp-auto', 'Auto', '2026-01-01', 'classic', 1, 0, 0),
              ('comp-no-auto', 'NoAuto', '2026-01-01', 'classic', 0, 0, 0)`
    )
    .run();
  return { handle, broadcasts: [], markDirtyCalls: [], printed: [], stderrChunks: [] };
}

function makePrinterSink(printed: PrintEnvelope[]): PrinterSink {
  return {
    async isPrinterConnected(): Promise<boolean> {
      return true;
    },
    async print(envelope: PrintEnvelope): Promise<void> {
      printed.push(envelope);
    },
  };
}

async function replayWithAutoPrint(
  ctx: AutoPrintCtx,
  slug: string,
  competitionId: string | null,
  getCompetition: NonNullable<BridgeOpts['getCompetition']>,
  // Positive tests pass true: wait for the print itself rather than a fixed
  // sleep, which loses the race on a loaded machine. Negative tests cannot
  // wait for an absence, so they keep the short settle delay.
  expectPrint = false
): Promise<void> {
  const raw = fs.readFileSync(path.join(FIXTURE_DIR, `${slug}-bench-001.bytes.hex`), 'utf8');
  const steps = parseTranscript(raw);
  const transport = new PlaybackTransport(steps);
  const station = new SiMainStation(transport);
  const printerSink = makePrinterSink(ctx.printed);
  const projectionStore = createProjectionStore({
    handle: ctx.handle,
    broadcast: () => {},
    debounceMs: 0,
  });
  const attached = attachBridge(station, {
    handle: ctx.handle,
    nodeId: 'node-auto',
    getActiveCompetitionId: () => competitionId,
    broadcast: (channel, envelope) => {
      ctx.broadcasts.push({ channel, envelope });
    },
    projectionStore,
    printerSink,
    getCompetition,
    // Tests run the auto-print path inline (delay 0) so we don't have to
    // fight with the PlaybackTransport's tick loop. The 400ms default is
    // documented in apps/edge/src/si/bridge.ts and exercised on the bench.
    autoPrintDelayMs: 0,
  });
  try {
    await transport.open();
    await station.readCards();
    await transport.pumpRemaining();
    if (expectPrint) {
      const deadline = Date.now() + 10_000;
      while (ctx.printed.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5));
      }
    } else {
      // Give pending auto-print setTimeout(...0) callbacks a tick to fire.
      await new Promise((r) => setTimeout(r, 50));
    }
    await station.close();
  } finally {
    attached.detach();
    projectionStore.dispose();
  }
}

describe('SI bridge auto-print wiring', () => {
  test('auto-print fires when auto_print=true and competitor is known', async () => {
    const ctx = await bootAutoPrintCtx();
    const restore = captureStderr(ctx.stderrChunks);
    try {
      // Seed a class + competitor matching the SI10 fixture card (7524126).
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO classes (id, competition_id, name) VALUES ('cls-1', 'comp-auto', 'H21')`
        )
        .run();
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number, consent_at_ms, consent_status, scrubbed_at_ms)
           VALUES ('cmp-anna', 'comp-auto', 'Anna', 'OK Test', 'cls-1', 7524126, 0, 'explicit', NULL)`
        )
        .run();
      await replayWithAutoPrint(
        ctx,
        'si10',
        'comp-auto',
        () => ({
          id: 'comp-auto',
          name: 'Auto',
          date: '2026-01-01',
          receipt_template: 'classic',
          auto_print: true,
        }),
        true
      );
      assert.equal(ctx.printed.length, 1, 'one auto-print envelope must fire');
      const envelope = ctx.printed[0]!;
      assert.equal(envelope.competition_id, 'comp-auto');
      assert.equal(envelope.card_number, 7524126);
      const data = envelope.data as { competitor: { id: string } };
      assert.equal(
        data.competitor.id,
        'cmp-anna',
        'envelope.data.competitor must be the resolved competitor (post-recompute projection)'
      );
    } finally {
      restore();
      ctx.handle.close();
    }
  });

  test('auto-print does NOT fire when competition.auto_print=false', async () => {
    const ctx = await bootAutoPrintCtx();
    const restore = captureStderr(ctx.stderrChunks);
    try {
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO classes (id, competition_id, name) VALUES ('cls-2', 'comp-no-auto', 'H21')`
        )
        .run();
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number, consent_at_ms, consent_status, scrubbed_at_ms)
           VALUES ('cmp-b', 'comp-no-auto', 'B', NULL, 'cls-2', 7524126, 0, 'explicit', NULL)`
        )
        .run();
      await replayWithAutoPrint(ctx, 'si10', 'comp-no-auto', () => ({
        id: 'comp-no-auto',
        name: 'NoAuto',
        date: '2026-01-01',
        receipt_template: 'classic',
        auto_print: false,
      }));
      assert.equal(ctx.printed.length, 0, 'no auto-print when auto_print=false');
    } finally {
      restore();
      ctx.handle.close();
    }
  });

  test('auto-print does NOT fire when activeCompetitionId is null', async () => {
    const ctx = await bootAutoPrintCtx();
    const restore = captureStderr(ctx.stderrChunks);
    try {
      await replayWithAutoPrint(ctx, 'si10', null, () => ({
        id: 'comp-auto',
        name: 'Auto',
        date: '2026-01-01',
        receipt_template: 'classic',
        auto_print: true,
      }));
      assert.equal(ctx.printed.length, 0, 'no auto-print when activeCompetitionId is null');
    } finally {
      restore();
      ctx.handle.close();
    }
  });

  test('auto-print skipped + stderr warning when card is unknown', async () => {
    const ctx = await bootAutoPrintCtx();
    const restore = captureStderr(ctx.stderrChunks);
    try {
      // Do NOT seed a competitor for card 7524126 — the SI10 fixture's
      // card will arrive as an unknown card; the rule is skip + warn.
      await replayWithAutoPrint(ctx, 'si10', 'comp-auto', () => ({
        id: 'comp-auto',
        name: 'Auto',
        date: '2026-01-01',
        receipt_template: 'classic',
        auto_print: true,
      }));
      assert.equal(ctx.printed.length, 0, 'no print on unknown card');
      const stderr = ctx.stderrChunks.join('');
      assert.match(
        stderr,
        /auto-print skipped/,
        `stderr must contain 'auto-print skipped'; got: ${stderr}`
      );
      assert.match(stderr, /7524126/, `stderr must mention the card number; got: ${stderr}`);
    } finally {
      restore();
      ctx.handle.close();
    }
  });
});

// A "Gissa din tid" competition (ADR-0019) prints the guess receipt, only for
// a runner of a guessing class read out after the race start.
describe('SI bridge auto-print in a guess competition', () => {
  const comp = () => ({
    id: 'comp-guess',
    name: 'Skinkloppet',
    date: '2026-12-12',
    receipt_template: 'classic' as const,
    auto_print: true,
  });

  async function guessRace(guesses: boolean, raceStartedAtMs: number | null, expectPrint: boolean) {
    const ctx = await bootAutoPrintCtx();
    const restore = captureStderr(ctx.stderrChunks);
    try {
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO competitions (id, name, date, receipt_template, auto_print, created_at_ms, race_started_at_ms, result_form)
           VALUES ('comp-guess', 'Skinkloppet', '2026-12-12', 'classic', 1, 0, ?, 'guess_time')`
        )
        .run(raceStartedAtMs);
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO classes (id, competition_id, name, guesses) VALUES ('cls-g', 'comp-guess', 'Kort', ?)`
        )
        .run(guesses ? 1 : 0);
      ctx.handle.sqlite
        .prepare(
          `INSERT INTO competitors (id, competition_id, name, club, class_id, card_number, consent_at_ms, consent_status, scrubbed_at_ms)
           VALUES ('cmp-g', 'comp-guess', 'Greta', NULL, 'cls-g', 7524126, 0, 'explicit', NULL)`
        )
        .run();
      await replayWithAutoPrint(ctx, 'si10', 'comp-guess', comp, expectPrint);
      return { printed: ctx.printed, stderr: ctx.stderrChunks.join('') };
    } finally {
      restore();
      ctx.handle.close();
    }
  }

  test('a guessing runner read out after the start gets the guess receipt', async () => {
    const { printed } = await guessRace(true, 0, true);
    assert.equal(printed.length, 1);
    assert.equal(printed[0]!.template, 'guess');
    const data = printed[0]!.data as { guess?: { garland: string } };
    assert.ok(data.guess?.garland, 'the envelope carries the guess receipt data');
  });

  test('a fika guest gets no receipt', async () => {
    const { printed, stderr } = await guessRace(false, 0, false);
    assert.equal(printed.length, 0);
    assert.match(stderr, /auto-print skipped/);
  });

  test('a read-out before the race has started prints nothing', async () => {
    const { printed } = await guessRace(true, null, false);
    assert.equal(printed.length, 0);
  });
});

// SOFT TR 8.1.4 / 8.5.5 / 8.5.6 (2026-07-01): the punches are read from the
// card after the finish, and one who abandons is read out at the finish and
// does not complete. The SI8 card (9 controls) is replayed through the real
// station + bridge into an active competition with a real projection.
describe("SI bridge — read-out to the competitor's result (SOFT TR 8.1.4, 8.5.5, 8.5.6)", () => {
  const SI8 = fs
    .readFileSync(path.join(FIXTURE_DIR, 'si8-bench-001.expected.json'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('"card_read"'))
    .map(
      (l) => JSON.parse(l) as Record<string, unknown> & { punches: Array<{ code: number }> }
    )[0]!;
  const CODES = SI8.punches.map((p) => p.code);

  async function setup(t: TestContext): Promise<{ ctx: ReplayCtx; store: ProjectionStore }> {
    // Read-outs are anchored to the host clock; pin it after the run (12:00).
    t.mock.timers.enable({ apis: ['Date'], now: localToEpochMs('2026-05-13', 12 * 3600) });
    const ctx = await bootCtx();
    ctx.handle.db
      .insert(classes)
      .values({ id: 'cls-h21', competitionId: 'comp-1', name: 'H21' })
      .run();
    ctx.handle.db
      .insert(courses)
      .values({ id: 'crs-a', competitionId: 'comp-1', name: 'A', classId: 'cls-h21' })
      .run();
    CODES.forEach((code, i) => {
      ctx.handle.db
        .insert(controls)
        .values({ id: `ctl-${code}`, competitionId: 'comp-1', code })
        .run();
      ctx.handle.db
        .insert(courseControls)
        .values({ id: `cc-${i}`, courseId: 'crs-a', controlId: `ctl-${code}`, orderIdx: i })
        .run();
    });
    ctx.handle.db
      .insert(competitors)
      .values({
        id: 'cmp-1',
        competitionId: 'comp-1',
        name: 'Anna',
        classId: 'cls-h21',
        cardNumber: SI8['card_number'] as number,
      })
      .run();
    const store = createProjectionStore({ handle: ctx.handle, broadcast: () => {}, debounceMs: 0 });
    return { ctx, store };
  }

  /** Drive the SI8 transcript; `edit` may change the decoded card before the
   * bridge sees it (a fake station relays it). */
  async function readOut(
    ctx: ReplayCtx,
    store: ProjectionStore,
    edit: (card: { raceResult: { finishTime?: unknown } }) => void = () => {}
  ): Promise<void> {
    const raw = fs.readFileSync(path.join(FIXTURE_DIR, 'si8-bench-001.bytes.hex'), 'utf8');
    const transport = new PlaybackTransport(parseTranscript(raw));
    const station = new SiMainStation(transport);
    const relay = new EventEmitter();
    station.on('cardRead', (card: { raceResult: { finishTime?: unknown } }) => {
      edit(card);
      relay.emit('cardRead', card);
    });
    const attached = attachBridge(relay as unknown as SiMainStation, {
      handle: ctx.handle,
      nodeId: 'node-bridge',
      getActiveCompetitionId: () => 'comp-1',
      broadcast: () => {},
      projectionStore: store,
    });
    try {
      await transport.open();
      await station.readCards();
      await transport.pumpRemaining();
      await new Promise((r) => setTimeout(r, 80));
      await station.close();
    } finally {
      attached.detach();
    }
  }

  test("SOFT TR 8.1.4: an SI8 read-out stores every punch, start and finish, and the runner gets OK with the card's time", async (t) => {
    const { ctx, store } = await setup(t);
    try {
      await readOut(ctx, store);
      const row = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.eventType, 'card_read'))
        .get();
      const payload = row!.payload as Record<string, unknown>;
      for (const key of ['card_number', 'start', 'finish', 'check', 'punch_count', 'punches'])
        assert.deepEqual(payload[key], SI8[key], key);
      assert.equal(CODES.length, 9);
      const anna = store.recomputeNow('comp-1')!.competitors.get('cmp-1')!;
      assert.equal(anna.status, 'OK');
      assert.deepEqual(anna.missing_codes, []);
      const start = SI8['start'] as { seconds_in_half_day: number };
      const finish = SI8['finish'] as { seconds_in_half_day: number };
      assert.equal(
        anna.elapsed_time_ms,
        (finish.seconds_in_half_day - start.seconds_in_half_day) * 1000
      );
    } finally {
      store.dispose();
      ctx.handle.close();
    }
  });

  test('SOFT TR 8.5.5/8.5.6: a runner who abandons (read out without a finish punch) gets DNF', async (t) => {
    const { ctx, store } = await setup(t);
    try {
      await readOut(ctx, store, (card) => {
        card.raceResult.finishTime = undefined;
      });
      const row = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.eventType, 'card_read'))
        .get();
      const payload = row!.payload as Record<string, unknown>;
      assert.equal(payload['finish'], null);
      assert.deepEqual(payload['punches'], SI8['punches']);
      const anna = store.recomputeNow('comp-1')!.competitors.get('cmp-1')!;
      assert.equal(anna.status, 'DNF');
      assert.equal(anna.elapsed_time_ms, null);
    } finally {
      store.dispose();
      ctx.handle.close();
    }
  });
});

describe('SI bridge — frame_error (GAP R51)', () => {
  test('a broken frame stores its length and error code, never its bytes', async () => {
    const ctx = await bootCtx();
    const relay = new EventEmitter();
    const attached = attachBridge(relay as unknown as SiMainStation, {
      handle: ctx.handle,
      nodeId: 'node-frame',
      getActiveCompetitionId: () => 'comp-1',
      broadcast: () => {},
      projectionStore: makeSpyProjectionStore([]),
    });
    try {
      // A damaged card-holder page: "Anna" in the bytes must not be stored.
      const raw = [0x02, 0xef, 0x83, 0x41, 0x6e, 0x6e, 0x61, 0x03];
      relay.emit('frameError', {
        error_code: 'crc_mismatch',
        raw_bytes: raw,
        bytes_consumed: raw.length,
      });
      const row = ctx.handle.db.select().from(events).where(eq(events.nodeId, 'node-frame')).get();
      assert.deepEqual(row?.payload, {
        event_type: 'frame_error',
        reason: 'crc_mismatch',
        length: 8,
        command: null,
      });
    } finally {
      attached.detach();
      ctx.handle.close();
    }
  });
});

describe('SI bridge — card_unsupported', () => {
  test('an unsupported card is stored (number and detect command only) and pushed to the readout', async () => {
    const ctx = await bootCtx();
    const relay = new EventEmitter();
    const sent: Array<{ type: string; payload: unknown; seq?: number }> = [];
    const attached = attachBridge(relay as unknown as SiMainStation, {
      handle: ctx.handle,
      nodeId: 'node-unsupported',
      getActiveCompetitionId: () => 'comp-1',
      broadcast: (_channel, envelope) => sent.push(envelope),
      projectionStore: makeSpyProjectionStore([]),
    });
    try {
      relay.emit('cardUnsupported', { cardNumber: 4_000_123, command: 0xe8, seriesByte: 0x0f });
      const row = ctx.handle.db
        .select()
        .from(events)
        .where(eq(events.nodeId, 'node-unsupported'))
        .get();
      const expected = {
        event_type: 'card_unsupported',
        card_number: 4_000_123,
        detect_command: 0xe8,
        card_series_byte: 0x0f,
      };
      assert.deepEqual(row?.payload, expected);
      assert.equal(row?.source, 'readout');
      assert.deepEqual(sent, [{ type: 'card_unsupported', payload: expected, seq: sent[0]!.seq }]);
    } finally {
      attached.detach();
      ctx.handle.close();
    }
  });
});
