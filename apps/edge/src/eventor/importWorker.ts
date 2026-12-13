// Authored for lool. Not ported from upstream.
//
// Worker thread that builds the next Eventor register file; cache.ts
// starts it and swaps the file in. Parsing 250 000 runners and filling
// their full-text index takes tens of seconds of CPU: on the server's
// thread that stalls every request, card reads included.
//
//   workerData: { next, competitorsXmlPath, clubsXmlPath }
//   posts { competitors, clubs, nulledClubs }; an error ends the worker
//   (the 'error' event in cache.ts).
//
// Clubs go in first (FK target for competitors.club_id), then competitors
// streamed from parser.streamCompetitorsXml in 1000-row inserts, so the
// 250 000 records are never held in memory at once.

import { closeSync, fsyncSync, openSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';

import { registerDdl } from '../db/eventorRegister.ts';
import { eventorCompetitors, eventorClubs } from '../db/schema.ts';
import type { EventorIngestResult } from './cache.ts';
import { streamCompetitorsXml, parseClubsXmlSync } from './parser.ts';

export interface ImportJob {
  /** The file to build; must not exist. */
  next: string;
  competitorsXmlPath: string;
  clubsXmlPath: string;
}

const BATCH_SIZE = 1000;

async function build(job: ImportJob): Promise<EventorIngestResult> {
  const allClubs = parseClubsXmlSync(job.clubsXmlPath);
  let competitors = 0;
  let clubs = 0;
  let nulledClubs = 0;
  const sqlite = new Database(job.next);
  try {
    // Nothing to roll back or recover: a failed build is deleted whole.
    sqlite.pragma('journal_mode = OFF');
    sqlite.pragma('synchronous = OFF');
    sqlite.exec(registerDdl('main'));
    const db = drizzle(sqlite);
    // One transaction: the full-text index is written once, not per batch.
    sqlite.exec('BEGIN');

    for (let i = 0; i < allClubs.length; i += BATCH_SIZE) {
      const chunk = allClubs.slice(i, i + BATCH_SIZE).map((c) => ({
        clubId: c.club_id,
        name: c.name,
        shortName: c.short_name,
        mediaName: c.media_name,
        parentId: c.parent_id,
        modifyDateMs: c.modify_date_ms,
      }));
      // onConflictDoNothing — survive duplicate club_id rows in the
      // upstream feed.
      db.insert(eventorClubs).values(chunk).onConflictDoNothing().run();
      clubs += chunk.length;
    }

    // FK-safety: null the club_id rather than fail when the competitor
    // references a club we don't have in the just-loaded set (orphan
    // rows are common — see fixture row 1002). Count nullings for
    // observability — boot.ts surfaces this.
    const knownClubIds = new Set(allClubs.map((c) => c.club_id));
    let batch: Array<typeof eventorCompetitors.$inferInsert> = [];
    const flush = () => {
      if (batch.length === 0) return;
      // onConflictDoNothing — a duplicate person_id in
      // cachedcompetitors.xml shouldn't tank the register.
      db.insert(eventorCompetitors).values(batch).onConflictDoNothing().run();
      competitors += batch.length;
      batch = [];
    };
    await streamCompetitorsXml(job.competitorsXmlPath, (r) => {
      const hasClubMatch = r.club_id !== null && knownClubIds.has(r.club_id);
      if (r.club_id !== null && !hasClubMatch) nulledClubs++;
      batch.push({
        personId: r.person_id,
        familyName: r.family_name,
        givenName: r.given_name,
        birthYear: r.birth_year,
        sex: r.sex,
        clubId: hasClubMatch ? r.club_id : null,
        siCard: r.si_card,
        emitCard: r.emit_card,
        modifyDateMs: r.modify_date_ms,
      });
      if (batch.length === BATCH_SIZE) flush();
    });
    flush();
    sqlite.exec('COMMIT');
  } finally {
    sqlite.close();
  }
  // synchronous = OFF left it to the OS: on disk before it goes live.
  const fd = openSync(job.next, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { competitors, clubs, nulledClubs };
}

// No top-level await: the bundle is also built as CommonJS.
if (parentPort) void build(workerData as ImportJob).then((r) => parentPort!.postMessage(r));
