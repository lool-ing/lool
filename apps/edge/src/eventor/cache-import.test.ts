// Authored for lool. Not ported from upstream.
//
// The runner register import keeps the server answering: 250 000
// synthetic runners are imported while the event loop, /api/health and a
// card read are timed, and an import that fails part-way leaves the old
// register in place. Synthetic data only.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { eq, sql } from 'drizzle-orm';

import { buildServer } from '../server.ts';
import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { config as configTable, eventorCompetitors, events } from '../db/schema.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { ingestEventorCache } from './cache.ts';

const FIX_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__');
// Generous for a loaded machine; the old import blocked for 20 s and more.
const EVENT_LOOP_LIMIT_MS = 500;
const ANSWER_LIMIT_MS = 1000;

/** Write a synthetic register of `runners` runners in 1500 clubs. A
 * truncated one ends inside a runner, like a download cut off. */
function writeRegister(dir: string, runners: number, truncated = false) {
  const clubsPath = path.join(dir, 'clubs.xml');
  const competitorsPath = path.join(dir, 'competitors.xml');
  const clubs = ['<?xml version="1.0" encoding="UTF-8"?>', '<OrganisationList>'];
  for (let c = 1; c <= 1500; c++) {
    clubs.push(
      `<Organisation type="Club" modifyTime="2026-01-01T00:00:00Z"><Id>${c}</Id><Name>Klubb ${c}</Name></Organisation>`
    );
  }
  clubs.push('</OrganisationList>');
  writeFileSync(clubsPath, clubs.join('\n'));
  writeFileSync(competitorsPath, '<?xml version="1.0" encoding="UTF-8"?>\n<CompetitorList>\n');
  for (let from = 1; from <= runners; from += 10_000) {
    const part: string[] = [];
    for (let id = from; id < Math.min(from + 10_000, runners + 1); id++) {
      part.push(
        `<Competitor modifyTime="2024-12-12T09:46:45Z"><Person sex="F"><Id>${id}</Id>` +
          `<Name><Family>Testsson${id % 5000}</Family><Given>Åsa${id % 300}</Given></Name>` +
          `<BirthDate>1980-01-01</BirthDate></Person><Organisation><Id>${(id % 1500) + 1}</Id>` +
          `</Organisation><ControlCard punchingSystem="SI">${8_000_000 + id}</ControlCard></Competitor>\n`
      );
    }
    appendFileSync(competitorsPath, part.join(''));
  }
  appendFileSync(competitorsPath, truncated ? '<Competitor><Person><Id>9' : '</CompetitorList>\n');
  return { competitorsPath, clubsPath };
}

const runnerCount = (handle: DbHandle) =>
  handle.db
    .select({ n: sql<number>`COUNT(*)` })
    .from(eventorCompetitors)
    .get()!.n;

const marker = (handle: DbHandle) =>
  handle.db
    .select({ value: configTable.value })
    .from(configTable)
    .where(eq(configTable.key, 'eventor_cache_refreshed_at_ms'))
    .get()?.value;

describe('importing the runner register', () => {
  test(
    '250 000 runners: the event loop never stalls, /api/health and a card read answer within 1 s',
    { timeout: 300_000 },
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'lool-import-'));
      const handle = openDatabase(path.join(dir, 'lool.db'));
      const nodeId = ensureNodeId(handle);
      const app = await buildServer({ logger: false, dbHandle: handle, nodeId });
      try {
        const files = writeRegister(dir, 250_000);
        const loop = monitorEventLoopDelay({ resolution: 10 });
        loop.enable();
        let done = false;
        const importing = ingestEventorCache(
          handle,
          files.competitorsPath,
          files.clubsPath,
          Date.now()
        ).finally(() => {
          done = true;
        });

        // Each probe is timed from when it was due, so a stalled loop counts.
        let slowest = 0;
        let probes = 0;
        while (!done) {
          const due = performance.now() + 100;
          await new Promise((r) => setTimeout(r, 100));
          const res = await app.inject({ method: 'GET', url: '/api/health' });
          assert.equal(res.statusCode, 200);
          insertEvent(
            handle,
            nodeId,
            'card_read',
            Date.now(),
            { event_type: 'card_read', card_number: 8_000_001 } as never,
            null,
            { source: 'readout', actor: null }
          );
          probes++;
          slowest = Math.max(slowest, performance.now() - due);
        }
        const result = await importing;
        loop.disable();

        assert.equal(result.competitors, 250_000);
        assert.equal(runnerCount(handle), 250_000);
        const written = handle.db
          .select({ n: sql<number>`COUNT(*)` })
          .from(events)
          .where(eq(events.eventType, 'card_read'))
          .get()!.n;
        assert.equal(written, probes);
        assert.ok(probes > 0, 'no probe ran during the import');
        const stalledMs = loop.max / 1e6;
        assert.ok(
          stalledMs < EVENT_LOOP_LIMIT_MS,
          `event loop stalled ${Math.round(stalledMs)} ms`
        );
        assert.ok(
          slowest < ANSWER_LIMIT_MS,
          `slowest answer ${Math.round(slowest)} ms over ${probes} probes`
        );
      } finally {
        await app.close();
        handle.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  test('an import that fails part-way leaves the old register; the next one works', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-import-'));
    const dbPath = path.join(dir, 'lool.db');
    let handle = openDatabase(dbPath);
    try {
      await ingestEventorCache(
        handle,
        path.join(FIX_DIR, 'competitors-sample.xml'),
        path.join(FIX_DIR, 'clubs-sample.xml'),
        1000
      );
      assert.equal(runnerCount(handle), 3);

      // Cut off after 5000 complete runners: the failure comes after
      // writing has begun.
      const cut = writeRegister(mkdtempSync(path.join(dir, 'cut-')), 5000, true);
      await assert.rejects(ingestEventorCache(handle, cut.competitorsPath, cut.clubsPath, 2000));
      assert.equal(runnerCount(handle), 3);
      assert.equal(marker(handle), '1000');
      const hits = handle.sqlite
        .prepare('SELECT rowid FROM eventor_competitors_fts WHERE eventor_competitors_fts MATCH ?')
        .all('provsson');
      assert.deepEqual(hits, [{ rowid: 1002 }]);
      assert.deepEqual(
        readdirSync(dir).filter((f) => f.endsWith('.next')),
        [],
        'the failed build is left behind'
      );

      const whole = writeRegister(mkdtempSync(path.join(dir, 'whole-')), 5000);
      await ingestEventorCache(handle, whole.competitorsPath, whole.clubsPath, 3000);
      assert.equal(runnerCount(handle), 5000);
      assert.equal(marker(handle), '3000');
      // Names, birth years and card numbers: for this user only.
      assert.equal(statSync(`${dbPath}-eventor`).mode & 0o777, 0o600);

      // The register is kept over a restart.
      handle.close();
      handle = openDatabase(dbPath);
      assert.equal(runnerCount(handle), 5000);
    } finally {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a database file named like a register is never replaced by one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lool-import-'));
    const handle = openDatabase(path.join(dir, 'eventor.db'));
    try {
      const nodeId = ensureNodeId(handle);
      insertEvent(
        handle,
        nodeId,
        'card_read',
        Date.now(),
        { event_type: 'card_read', card_number: 8_000_001 } as never,
        null,
        { source: 'readout', actor: null }
      );
      await ingestEventorCache(
        handle,
        path.join(FIX_DIR, 'competitors-sample.xml'),
        path.join(FIX_DIR, 'clubs-sample.xml'),
        1000
      );
      assert.equal(runnerCount(handle), 3);
      assert.equal(
        handle.db
          .select({ n: sql<number>`COUNT(*)` })
          .from(events)
          .get()!.n,
        1
      );
    } finally {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
