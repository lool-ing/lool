// Authored for lool. Not ported from upstream.
//
// Eventor cache ingester.
//
//   ingestEventorCache(handle, competitorsXmlPath, clubsXmlPath, nowMs)
//     → { competitors: N, clubs: M, nulledClubs: K }
//
// Replaces the register whole without stalling the server:
//   1. A worker thread (importWorker.ts) parses both files and builds the
//      next register in its own file, lool.db-eventor.next. The server's thread
//      goes on answering, and nothing takes the write lock on lool.db.
//   2. Swap the file in (db/eventorRegister.ts), then upsert the config
//      marker `eventor_cache_refreshed_at_ms = String(nowMs)`.
// If anything before the swap fails (parser error, a download cut off,
// SQLite), the next file is deleted: the prior register AND the prior
// marker are untouched.
//
// Callers run one import at a time (boot.ts queues them): two would share
// the next file.
//
// Notes:
// - boot.ts reads the marker this function writes to skip a fresh
//   register at start
// - docs/decisions/0006-personal-data.md (PII trade-off)

import { closeSync, existsSync, openSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { DbHandle } from '../db/index.ts';
import { eventorRegisterPath, swapEventorRegister } from '../db/eventorRegister.ts';
import { config as configTable } from '../db/schema.ts';
import type { ImportJob } from './importWorker.ts';

export interface EventorIngestResult {
  competitors: number;
  clubs: number;
  /** count of competitors whose Eventor-supplied club_id
   * referenced a club NOT present in the just-loaded clubs.xml. These
   * rows are still ingested (the runner stays searchable by si_card and
   * by family_name) but with `club_id = NULL`, so club autocomplete
   * misses them. A jump in this counter is a canary for a clubs.xml
   * regression (e.g. Eventor temporarily omits an org during a server
   * update); the boot.ts handler logs it at warn level so the
   * operator sees `Eventor: N runners nulled (orphan club)` next to the
   * cache-age indicator. */
  nulledClubs: number;
}

const CONFIG_MARKER_KEY = 'eventor_cache_refreshed_at_ms';

/** importWorker in the source tree or in the tsup bundle (an entry of its
 * own), probed like xml/validate.ts finds IOF.xsd. */
function workerFile(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'importWorker.ts'), // source tree (src/eventor/)
    path.join(here, 'eventor', 'importWorker.mjs'), // dist/ (bundled server)
    path.join(here, '..', 'eventor', 'importWorker.mjs'), // dist/bin/ (bundled bin)
  ];
  return candidates.find((c) => existsSync(c)) ?? candidates[0]!;
}

function buildInWorker(job: ImportJob): Promise<EventorIngestResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile(), { workerData: job });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`eventor import worker exited (${code})`)));
  });
}

export async function ingestEventorCache(
  handle: DbHandle,
  competitorsXmlPath: string,
  clubsXmlPath: string,
  nowMs: number
): Promise<EventorIngestResult> {
  const live = eventorRegisterPath(handle.sqlite);
  const next = `${live}.next`;
  rmSync(next, { force: true }); // left by a crash mid-build
  // Names, birth years and card numbers: readable by this user only. The
  // rename keeps the mode.
  closeSync(openSync(next, 'wx', 0o600));
  let result: EventorIngestResult;
  try {
    result = await buildInWorker({ next, competitorsXmlPath, clubsXmlPath });
    swapEventorRegister(handle.sqlite, next, live);
  } catch (err) {
    rmSync(next, { force: true });
    throw err;
  }

  handle.db
    .insert(configTable)
    .values({ key: CONFIG_MARKER_KEY, value: String(nowMs) })
    .onConflictDoUpdate({ target: configTable.key, set: { value: String(nowMs) } })
    .run();

  return result;
}
