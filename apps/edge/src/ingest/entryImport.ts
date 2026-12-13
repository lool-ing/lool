// Authored for lool. Not ported from upstream.
//
// Pure ingester: writes a ParsedEntryList document into the SQLite layer
// inside a transaction. Used by both /api/competitions/:id/import (existing
// competition, ingester wraps its own transaction) and the atomic
// /api/competitions/from-wizard endpoint (caller owns the outer transaction
// via opts.outerTransaction=true).
//
// EntryList consent semantics (LOCKED here):
//   - Every imported competitor row gets consent_at_ms = NULL AND
//     consent_status = 'pending_first_read'.
//   - The web app surfaces a one-time "Bekräfta samtycke" toast on the first
//     card_read for a pending_first_read competitor; the operator's
//     confirmation flips consent_status → 'confirmed_on_read' AND sets
//     consent_at_ms = Date.now() via an UPDATE.
//   - Walk-up registration uses the schema DEFAULT 'explicit' +
//     Date.now() consent_at_ms and never calls this function.
//
// Classes: a competition without courses (a club race where only the
// finish punch counts) takes its classes from the entry list; a class it
// names that does not exist yet is created, with no course.
//
// Partial-import behavior: in a competition with courses, the classes come
// from the course file. If an EntryList Person references a class name
// that does NOT exist in the competition's classes table, that competitor
// is SKIPPED and the class name added to result.classes_missing; the
// screen surfaces it as a warning. When ALL competitors fall through,
// doIngest throws MissingClassesError so the import is refused with the
// missing names.
//
// Duplicate card_number: if a competitor with the same card_number already
// exists in the competition, the new row is skipped. The
// partial unique index would otherwise abort the whole transaction
// with a constraint error; the pre-flight SELECT keeps the failure mode
// graceful for the bulk-import path.
//
// no silent drops — every skipped row is returned in
// `skipped` with its 1-based PersonEntry position and the reason.
//
// Notes:
// - EntryList consent semantics — pending_first_read + null

import { eq, sql } from 'drizzle-orm';
import crypto from 'node:crypto';

import type { DbHandle } from '../db/index.ts';
import {
  classes,
  clubs,
  competitions,
  competitors,
  courses,
  type EventOrigin,
} from '../db/schema.ts';
import { writeStartTimes } from '../db/startTimes.ts';
import type { ParsedEntryList } from '../xml/parse.ts';
import { insertImportedClass } from './courseImport.ts';

/** No competitor was imported: none of the entry list's classes exists in
 * a competition whose classes come from its courses. */
export class MissingClassesError extends Error {
  readonly classes: string[];
  constructor(classes: string[]) {
    super(
      `EntryList references ${classes.length} class name(s) but no matching classes exist in the competition. ` +
        `Missing: ${classes.join(', ')}`
    );
    this.classes = classes;
  }
}

/** One import row that was not applied. `row` is the 1-based
 * position of the PersonEntry / PersonStart in the file. `no_start_time` is
 * StartList-only: the row had no StartTime to apply. */
export interface SkippedImportRow {
  row: number;
  name: string;
  class: string;
  card: number | null;
  /** duplicate_runner: StartList only — two imported rows matched one runner.
   * duplicate_person, duplicate_name: EntryList only — entered already, by
   * Eventor person id, or by name and class when the row has no id or card. */
  reason:
    | 'unknown_class'
    | 'duplicate_card'
    | 'duplicate_person'
    | 'duplicate_name'
    | 'duplicate_runner'
    | 'no_match'
    | 'no_start_time';
}

export interface EntryImportResult {
  competitors_created: number;
  /** Classes created from the entry list (a competition without courses). */
  classes_created: number;
  /** Class names referenced by PersonEntry that did not match any class in
   * the competition's classes table. Non-empty = some entries were
   * skipped; the wizard surfaces this as a warning. */
  classes_missing: string[];
  /** Count of entries skipped because the runner is there already (same
   * card, Eventor person, or name and class). The
   * eventor-import UI surfaces this so an operator who re-clicks
   * Importera sees "X redan importerade" instead of a bare "0 löpare
   * importerade" that looks like Eventor returned nothing. */
  competitors_skipped_duplicate: number;
  /** Entries skipped because their class does not exist in the competition. */
  competitors_skipped_unknown_class: number;
  /** Every skipped entry, in file order. */
  skipped: SkippedImportRow[];
}

export interface EntryImportOpts {
  outerTransaction?: boolean;
  /** Who logs the start of a runner imported after a common start
   * (ADR-0019). The wizard's new competition has none. */
  log?: { nodeId: string; origin: EventOrigin };
}

function doIngest(
  handle: DbHandle,
  competitionId: string,
  data: ParsedEntryList,
  nowMs: number,
  log: EntryImportOpts['log']
): EntryImportResult {
  // A common start: the new runners of the guessing classes start then too.
  // planned_start_ms follows an early start, a late gun and a clock change,
  // as the other runners' starts do; race_started_at_ms not the last.
  const comp = handle.db
    .select({
      form: competitions.resultForm,
      planned: competitions.plannedStartMs,
    })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .get();
  const startMs = comp?.form === 'guess_time' ? comp.planned : null;
  const toStart: string[] = [];

  // Pre-load classes for this competition into a Map<name, id> so we don't
  // hit the DB once per competitor.
  const classIdByName = new Map<string, string>();
  const existingClasses = handle.db
    .select({ id: classes.id, name: classes.name, guesses: classes.guesses })
    .from(classes)
    .where(sql`${classes.competitionId} = ${competitionId}`)
    .all();
  for (const row of existingClasses) {
    classIdByName.set(row.name, row.id);
  }
  const hasCourses =
    handle.db
      .select({ id: courses.id })
      .from(courses)
      .where(eq(courses.competitionId, competitionId))
      .get() !== undefined;
  const level = hasCourses
    ? null
    : (handle.db
        .select({ level: competitions.level })
        .from(competitions)
        .where(eq(competitions.id, competitionId))
        .get()?.level ?? null);
  let classesCreated = 0;

  const guessing = new Set(existingClasses.filter((c) => c.guesses).map((c) => c.id));

  // The runners there before this file. Each answers for at most one of its
  // rows, the closest first, so a person's new class or a new namesake gets in.
  const left = handle.db
    .select({
      name: competitors.name,
      club: competitors.club,
      classId: competitors.classId,
      personId: competitors.eventorPersonId,
      card: competitors.cardNumber,
      birthYear: competitors.birthYear,
    })
    .from(competitors)
    .where(eq(competitors.competitionId, competitionId))
    .all();
  type Row = ParsedEntryList['competitors'][number];
  const there = new Map<Row, 'duplicate_person' | 'duplicate_name'>();
  const claim = (
    reason: 'duplicate_person' | 'duplicate_name',
    same: (c: (typeof left)[number], e: Row, classId: string) => boolean
  ): void => {
    for (const e of data.competitors) {
      const classId = classIdByName.get(e.class_name);
      if (!classId || there.has(e)) continue;
      const at = left.findIndex((c) => same(c, e, classId));
      if (at === -1) continue;
      left.splice(at, 1);
      there.set(e, reason);
    }
  };
  const person = (c: (typeof left)[number], e: Row) =>
    e.eventor_person_id != null && c.personId === e.eventor_person_id;
  const named = (c: (typeof left)[number], e: Row, classId: string) =>
    e.eventor_person_id == null &&
    e.card_number === null &&
    c.classId === classId &&
    c.name === e.name &&
    (c.birthYear === null || e.birth_year == null || c.birthYear === e.birth_year);
  claim('duplicate_person', (c, e, classId) => person(c, e) && c.classId === classId);
  claim('duplicate_person', person);
  // A runner whose card is in the file belongs to that row, not to a namesake.
  for (const e of data.competitors) {
    if (e.card_number === null || there.has(e)) continue;
    const at = left.findIndex((c) => c.card === e.card_number);
    if (at !== -1) left.splice(at, 1);
  }
  claim('duplicate_name', (c, e, classId) => named(c, e, classId) && c.club === e.club);
  claim('duplicate_name', named);

  const missing = new Set<string>();
  let competitorsCreated = 0;
  let competitorsSkippedDuplicate = 0;
  const skipped: SkippedImportRow[] = [];
  // Bulk-upsert distinct club names ONCE after the competitor loop instead
  // of per-row inside it. For an EntryList
  // with N competitors sharing K distinct clubs, this drops to K writes
  // worst-case versus N writes per import. Save is small at this scale
  // scale (~100ms at most) but the cost is also small (~3 lines) so worth
  // it for clarity.
  //
  // Add to the Set only on the SUCCESSFUL insert path. Before this guard, rows that the loop skipped (duplicate
  // card or missing class) still leaked their club into the clubs table
  // small data-retention drift between the accepted competitor set and
  // the autocomplete table.
  const distinctClubs = new Set<string>();
  // classes the EntryList marks resultListMode=
  // "UnorderedNoTimes". Only turned on, never off (as MeOS readClass).
  const noTimingClassIds = new Set<string>();

  for (const [i, e] of data.competitors.entries()) {
    const skip = (reason: SkippedImportRow['reason']): void => {
      skipped.push({
        row: e.row ?? i + 1,
        name: e.name,
        class: e.class_name,
        card: e.card_number,
        reason,
      });
    };
    let classId = classIdByName.get(e.class_name);
    // Created below, once the row is known to be imported.
    const newClass = !classId && !hasCourses && e.class_name.length > 0;
    if (!classId && !newClass) {
      if (e.class_name.length > 0) missing.add(e.class_name);
      skip('unknown_class');
      continue;
    }
    if (classId && e.class_no_timing === true) noTimingClassIds.add(classId);
    const known = there.get(e);
    if (known) {
      competitorsSkippedDuplicate++;
      skip(known);
      continue;
    }
    // pre-flight duplicate-card check (reported skip on duplicate).
    if (e.card_number !== null) {
      const dup = handle.db
        .select({ id: competitors.id })
        .from(competitors)
        .where(
          sql`${competitors.competitionId} = ${competitionId} AND ${competitors.cardNumber} = ${e.card_number}`
        )
        .get();
      if (dup) {
        competitorsSkippedDuplicate++;
        skip('duplicate_card');
        continue;
      }
    }
    if (!classId) {
      classId = insertImportedClass(handle, competitionId, level, {
        name: e.class_name,
        short_name: null,
        no_timing: e.class_no_timing === true,
      });
      classIdByName.set(e.class_name, classId);
      classesCreated++;
    }
    // EntryList-imported competitors start at pending_first_read +
    // NULL consent_at_ms. The status flips on first card_read.
    const id = crypto.randomUUID();
    if (guessing.has(classId)) toStart.push(id);
    handle.db
      .insert(competitors)
      .values({
        id,
        competitionId,
        name: e.name,
        club: e.club,
        classId,
        cardNumber: e.card_number,
        eventorPersonId: e.eventor_person_id ?? null,
        birthYear: e.birth_year ?? null,
        consentAtMs: null,
        consentStatus: 'pending_first_read',
        scrubbedAtMs: null,
      })
      .run();
    competitorsCreated++;
    if (e.club !== null && e.club.length > 0) distinctClubs.add(e.club);
  }
  if (log !== undefined && startMs !== null && toStart.length > 0)
    writeStartTimes(handle, log.nodeId, competitionId, {
      origin: log.origin,
      cause: 'manual',
      reason: 'Gemensam start',
      classId: null,
      changes: toStart.map((competitorId) => ({ competitorId, startTimeMs: startMs })),
    });
  for (const id of noTimingClassIds) {
    handle.db.update(classes).set({ noTiming: true }).where(eq(classes.id, id)).run();
  }
  for (const clubName of distinctClubs) {
    handle.db
      .insert(clubs)
      .values({ name: clubName, lastSeenAtMs: nowMs })
      .onConflictDoUpdate({ target: clubs.name, set: { lastSeenAtMs: nowMs } })
      .run();
  }

  // If EVERY competitor in the EntryList was rejected because its class
  // name didn't match any class in the competition, refuse the import with
  // the missing names (the transaction rolls back). Distinguish from the
  // duplicate-card-skip path (where competitors_created is 0 but
  // classes_missing is empty) — that's a legitimate idempotent no-op.
  if (competitorsCreated === 0 && competitorsSkippedDuplicate === 0 && missing.size > 0)
    throw new MissingClassesError([...missing]);

  return {
    competitors_created: competitorsCreated,
    classes_created: classesCreated,
    classes_missing: [...missing],
    competitors_skipped_duplicate: competitorsSkippedDuplicate,
    competitors_skipped_unknown_class: skipped.length - competitorsSkippedDuplicate,
    skipped,
  };
}

export function ingestEntryList(
  handle: DbHandle,
  competitionId: string,
  data: ParsedEntryList,
  nowMs: number,
  opts: EntryImportOpts = {}
): EntryImportResult {
  if (opts.outerTransaction) return doIngest(handle, competitionId, data, nowMs, opts.log);
  let result: EntryImportResult = {
    competitors_created: 0,
    classes_created: 0,
    classes_missing: [],
    competitors_skipped_duplicate: 0,
    competitors_skipped_unknown_class: 0,
    skipped: [],
  };
  handle.sqlite.transaction(() => {
    result = doIngest(handle, competitionId, data, nowMs, opts.log);
  })();
  return result;
}
