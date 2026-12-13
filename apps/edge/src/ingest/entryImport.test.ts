// Authored for lool. Not ported from upstream.
//
// node:test coverage for ingestEntryList. Covers:
//   - test 1: 2 classes + 3 competitors with 1 missing class → 2 competitors
//     created, missing class recorded.
//   - test 2: duplicate card_number → silently skipped (partial unique
//     index handled gracefully).
//   - test 3: every imported competitor row has
//     consent_status='pending_first_read' AND consent_at_ms=null. The
//     consentAtMs parameter passed to the function is IGNORED for EntryList
//     imports per the locked contract.
//   - a competition with courses but none of the entry list's classes:
//     throws with the missing class names.
//   - a competition without courses: the import creates the missing
//     classes, with no course.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';

import { openDatabase } from '../db/index.ts';
import type { DbHandle } from '../db/index.ts';
import { classes, competitions, competitors, clubs, courses } from '../db/schema.ts';
import { ingestEntryList } from './entryImport.ts';
import { parseIofXml, type ParsedEntryList } from '../xml/parse.ts';

interface Ctx {
  handle: DbHandle;
  competitionId: string;
  h21Id: string;
  d21Id: string;
}

/** By default the competition has a course and the classes H21 and D21, as
 * after a course file. `seedClasses: false` leaves classes out; `noCourses`
 * leaves the course out (a competition created without a course file). */
function bootCtx(opts: { seedClasses?: boolean; noCourses?: boolean; level?: 'niva2' } = {}): Ctx {
  const handle = openDatabase(':memory:');
  const competitionId = crypto.randomUUID();
  handle.db
    .insert(competitions)
    .values({
      id: competitionId,
      name: 'Entry Test',
      date: '2026-05-14',
      receiptTemplate: 'classic',
      autoPrint: false,
      createdAtMs: Date.now(),
      level: opts.level ?? null,
    })
    .run();
  if (!opts.noCourses) {
    handle.db
      .insert(courses)
      .values({ id: crypto.randomUUID(), competitionId, name: 'Bana 1' })
      .run();
  }
  let h21Id = '';
  let d21Id = '';
  if (opts.seedClasses !== false) {
    h21Id = crypto.randomUUID();
    d21Id = crypto.randomUUID();
    handle.db
      .insert(classes)
      .values([
        { id: h21Id, competitionId, name: 'H21', shortName: null },
        { id: d21Id, competitionId, name: 'D21', shortName: null },
      ])
      .run();
  }
  return { handle, competitionId, h21Id, d21Id };
}

const SAMPLE: ParsedEntryList = {
  kind: 'EntryList',
  event_name: 'Klubbträning Tisdag',
  competitors: [
    { name: 'Anna Andersson', club: 'Skogsby OK', class_name: 'H21', card_number: 7524126 },
    { name: 'Bo Berg', club: 'Skogsby OK', class_name: 'H21', card_number: null },
    { name: 'Cia Carlsson', club: null, class_name: 'D21', card_number: 1083339 },
  ],
};

describe('ingestEntryList', () => {
  test('test 1: 3 competitors → 3 created when all classes exist', () => {
    const ctx = bootCtx();
    try {
      const result = ingestEntryList(ctx.handle, ctx.competitionId, SAMPLE, Date.now());
      assert.equal(result.competitors_created, 3);
      assert.deepEqual(result.classes_missing, []);
      const rows = ctx.handle.db
        .select()
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.equal(rows.length, 3);
      // Verify class assignments.
      const anna = rows.find((r) => r.name === 'Anna Andersson');
      assert.ok(anna);
      assert.equal(anna.classId, ctx.h21Id);
      assert.equal(anna.cardNumber, 7524126);
      const cia = rows.find((r) => r.name === 'Cia Carlsson');
      assert.ok(cia);
      assert.equal(cia.classId, ctx.d21Id);
      assert.equal(cia.club, null);
      // Clubs upserted.
      const clubRows = ctx.handle.db.select().from(clubs).all();
      const clubNames = clubRows.map((r) => r.name).sort();
      assert.deepEqual(clubNames, ['Skogsby OK']);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 2: missing class names recorded, partial import succeeds', () => {
    const ctx = bootCtx();
    try {
      const withMissing: ParsedEntryList = {
        ...SAMPLE,
        competitors: [
          ...SAMPLE.competitors,
          { name: 'Dan Doe', club: null, class_name: 'NOSUCH', card_number: 999 },
        ],
      };
      const result = ingestEntryList(ctx.handle, ctx.competitionId, withMissing, Date.now());
      assert.equal(result.competitors_created, 3);
      assert.deepEqual(result.classes_missing, ['NOSUCH']);
      const rows = ctx.handle.db
        .select()
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.equal(rows.length, 3);
      // Dan not in DB.
      const dan = rows.find((r) => r.name === 'Dan Doe');
      assert.equal(dan, undefined);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 3: duplicate card_number silently skipped', () => {
    const ctx = bootCtx();
    try {
      // First import.
      ingestEntryList(ctx.handle, ctx.competitionId, SAMPLE, Date.now());
      // Second import: same card 7524126 again.
      const dup: ParsedEntryList = {
        kind: 'EntryList',
        event_name: 'dup',
        competitors: [{ name: 'Anna Twin', club: 'X', class_name: 'H21', card_number: 7524126 }],
      };
      const result = ingestEntryList(ctx.handle, ctx.competitionId, dup, Date.now());
      assert.equal(result.competitors_created, 0);
      // Still 3 rows total.
      const rows = ctx.handle.db
        .select()
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.equal(rows.length, 3);
    } finally {
      ctx.handle.close();
    }
  });

  test('the same list again adds no runner without a card, and says why', () => {
    const ctx = bootCtx();
    try {
      const bo = { name: 'Bo Berg', club: null, class_name: 'H21', card_number: null };
      const list: ParsedEntryList = {
        kind: 'EntryList',
        event_name: 'twice',
        competitors: [bo, { ...bo, name: 'Eva Ek', eventor_person_id: 11 }],
      };
      ingestEntryList(ctx.handle, ctx.competitionId, list, Date.now());
      const again = ingestEntryList(ctx.handle, ctx.competitionId, list, Date.now());
      assert.equal(again.competitors_created, 0);
      assert.equal(again.competitors_skipped_duplicate, 2);
      assert.equal(again.competitors_skipped_unknown_class, 0);
      assert.deepEqual(
        again.skipped.map((r) => r.reason),
        ['duplicate_name', 'duplicate_person']
      );
      // A namesake in another class is somebody else.
      const other = { ...list, competitors: [{ ...bo, class_name: 'D21' }] };
      assert.equal(
        ingestEntryList(ctx.handle, ctx.competitionId, other, Date.now()).competitors_created,
        1
      );
    } finally {
      ctx.handle.close();
    }
  });

  test('a person already entered is not added again with a new card', () => {
    const ctx = bootCtx();
    try {
      const eva = { name: 'Eva Ek', club: null, class_name: 'H21', card_number: 8100001 };
      const list = (...competitors: ParsedEntryList['competitors']): ParsedEntryList => ({
        kind: 'EntryList',
        event_name: 'card',
        competitors,
      });
      // Two entries of one person in the same file are both kept.
      const first = ingestEntryList(
        ctx.handle,
        ctx.competitionId,
        list(
          { ...eva, eventor_person_id: 11 },
          { ...eva, class_name: 'D21', card_number: null, eventor_person_id: 11 }
        ),
        Date.now()
      );
      assert.equal(first.competitors_created, 2);
      const again = ingestEntryList(
        ctx.handle,
        ctx.competitionId,
        list({ ...eva, card_number: 8100002, eventor_person_id: 11 }),
        Date.now()
      );
      assert.equal(again.competitors_created, 0);
      assert.equal(again.skipped[0]?.reason, 'duplicate_person');
    } finally {
      ctx.handle.close();
    }
  });

  test('a stored runner answers for one row: a new class or namesake gets in', () => {
    const ctx = bootCtx();
    try {
      const eva = { name: 'Eva Ek', club: 'A', class_name: 'H21', card_number: null };
      const bo = { ...eva, name: 'Bo Berg' };
      const load = (...competitors: ParsedEntryList['competitors']) =>
        ingestEntryList(
          ctx.handle,
          ctx.competitionId,
          { kind: 'EntryList', event_name: 'more', competitors },
          Date.now()
        );
      load({ ...eva, eventor_person_id: 11 }, bo);
      // The new rows come first in the file.
      const more = load(
        { ...eva, class_name: 'D21', eventor_person_id: 11 },
        { ...eva, eventor_person_id: 11 },
        { ...bo, club: 'B' },
        bo
      );
      assert.equal(more.competitors_created, 2);
      assert.deepEqual(
        more.skipped.map((r) => r.row),
        [2, 4]
      );
      // Nothing new, one unknown class: still a report, not an error.
      const again = load(bo, { ...bo, class_name: 'Okänd' });
      assert.equal(again.competitors_skipped_duplicate, 1);
    } finally {
      ctx.handle.close();
    }
  });

  test('another class for a known person, or another club for a known name, is the same runner', () => {
    const ctx = bootCtx();
    try {
      const eva = { name: 'Eva Ek', club: 'A', class_name: 'H21', card_number: null };
      const bo = { ...eva, name: 'Bo Berg' };
      const load = (...competitors: ParsedEntryList['competitors']) =>
        ingestEntryList(
          ctx.handle,
          ctx.competitionId,
          { kind: 'EntryList', event_name: 'moved', competitors },
          Date.now()
        );
      load({ ...eva, eventor_person_id: 11 }, bo);
      const again = load(
        { ...eva, class_name: 'D21', eventor_person_id: 11 },
        { ...bo, club: 'B' }
      );
      assert.equal(again.competitors_created, 0);
      assert.deepEqual(
        again.skipped.map((r) => r.reason),
        ['duplicate_person', 'duplicate_name']
      );
    } finally {
      ctx.handle.close();
    }
  });

  test('a namesake with its own card or birth year does not hide a new one', () => {
    const ctx = bootCtx();
    try {
      const bo = { name: 'Bo Berg', club: null, class_name: 'H21', card_number: null };
      const load = (...competitors: ParsedEntryList['competitors']) =>
        ingestEntryList(
          ctx.handle,
          ctx.competitionId,
          { kind: 'EntryList', event_name: 'namesakes', competitors },
          Date.now()
        );
      load({ ...bo, card_number: 8100001 });
      assert.equal(load(bo, { ...bo, card_number: 8100001 }).competitors_created, 1);
      const eva = { ...bo, name: 'Eva Ek', birth_year: 1970 };
      load(eva);
      assert.equal(load({ ...eva, birth_year: 1992 }, eva).competitors_created, 1);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 4: consent_status="pending_first_read" AND consent_at_ms=null on every row; consentAtMs param ignored', () => {
    const ctx = bootCtx();
    try {
      // Pass a non-null consentAtMs to prove it's ignored.
      ingestEntryList(ctx.handle, ctx.competitionId, SAMPLE, 999999);
      const rows = ctx.handle.db
        .select()
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.equal(rows.length, 3);
      for (const row of rows) {
        assert.equal(
          row.consentStatus,
          'pending_first_read',
          `competitor ${row.name} consent_status should be pending_first_read, got ${row.consentStatus}`
        );
        assert.equal(
          row.consentAtMs,
          null,
          `competitor ${row.name} consent_at_ms should be null, got ${row.consentAtMs}`
        );
      }
    } finally {
      ctx.handle.close();
    }
  });

  test('a competition without courses: the import creates the missing classes, with no course', () => {
    const ctx = bootCtx({ seedClasses: false, noCourses: true, level: 'niva2' });
    try {
      const result = ingestEntryList(ctx.handle, ctx.competitionId, SAMPLE, Date.now());
      assert.equal(result.competitors_created, 3);
      assert.equal(result.classes_created, 2);
      assert.deepEqual(result.classes_missing, []);
      const made = ctx.handle.db
        .select()
        .from(classes)
        .where(eq(classes.competitionId, ctx.competitionId))
        .all()
        .sort((a, b) => a.name.localeCompare(b.name));
      // As a course import makes them (ADR-0012: the start choice from the
      // class kind and the competition level).
      assert.deepEqual(
        made.map((c) => [c.name, c.courseId, c.classKind, c.startMethod]),
        [
          ['D21', null, 'senior', 'start_time'],
          ['H21', null, 'senior', 'start_time'],
        ]
      );
      const rows = ctx.handle.db
        .select({ name: competitors.name, classId: competitors.classId })
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      const byName = new Map(made.map((c) => [c.id, c.name]));
      assert.deepEqual(rows.map((r) => [r.name, byName.get(r.classId)]).sort(), [
        ['Anna Andersson', 'H21'],
        ['Bo Berg', 'H21'],
        ['Cia Carlsson', 'D21'],
      ]);
      // A second list adds the class that is new and reuses the others.
      const late: ParsedEntryList = {
        ...SAMPLE,
        competitors: [
          { name: 'Dan Doe', club: null, class_name: 'H21', card_number: 999 },
          { name: 'Eva Ek', club: null, class_name: 'Gissa tiden', card_number: 998 },
          // Anna's card again: skipped, and its class is not created.
          { name: 'Ada Dubbel', club: null, class_name: 'Tom klass', card_number: 7524126 },
        ],
      };
      const again = ingestEntryList(ctx.handle, ctx.competitionId, late, Date.now());
      assert.equal(again.competitors_created, 2);
      assert.equal(again.classes_created, 1);
      assert.equal(again.competitors_skipped_duplicate, 1);
      const names = ctx.handle.db
        .select({ name: classes.name })
        .from(classes)
        .where(eq(classes.competitionId, ctx.competitionId))
        .all()
        .map((c) => c.name)
        .sort();
      assert.deepEqual(names, ['D21', 'Gissa tiden', 'H21']);
    } finally {
      ctx.handle.close();
    }
  });

  test('a competition with courses but none of the classes: throws with the missing names', () => {
    const ctx = bootCtx({ seedClasses: false });
    try {
      assert.throws(
        () => ingestEntryList(ctx.handle, ctx.competitionId, SAMPLE, Date.now()),
        /H21, D21/
      );
      // No rows committed (transaction rolled back).
      const rows = ctx.handle.db
        .select()
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.equal(rows.length, 0);
    } finally {
      ctx.handle.close();
    }
  });

  test('test 6: skipped rows are reported with row + reason', () => {
    const ctx = bootCtx();
    try {
      const data: ParsedEntryList = {
        kind: 'EntryList',
        event_name: 'skips',
        competitors: [
          { name: 'Anna Andersson', club: 'X', class_name: 'H21', card_number: 7524126 },
          { name: 'Dag Ek', club: 'X', class_name: 'H99', card_number: 1 },
          { name: 'Eva Ek', club: 'X', class_name: 'H21', card_number: 7524126 },
          { name: 'Fia Fors', club: null, class_name: 'D21', card_number: null },
        ],
      };
      const result = ingestEntryList(ctx.handle, ctx.competitionId, data, Date.now());
      assert.equal(result.competitors_created, 2);
      assert.deepEqual(result.skipped, [
        { row: 2, name: 'Dag Ek', class: 'H99', card: 1, reason: 'unknown_class' },
        { row: 3, name: 'Eva Ek', class: 'H21', card: 7524126, reason: 'duplicate_card' },
      ]);
      assert.equal(result.competitors_skipped_duplicate, 1);
      assert.equal(result.competitors_skipped_unknown_class, 1);
    } finally {
      ctx.handle.close();
    }
  });

  // Eventor marks untimed classes on the entry's <Class>.
  test('EntryList Class resultListMode="UnorderedNoTimes" marks the class no_timing', () => {
    const ctx = bootCtx();
    try {
      const xml = `<?xml version="1.0"?>
<EntryList xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0">
  <Event><Name>NoTiming</Name></Event>
  <PersonEntry>
    <Person><Name><Family>Ek</Family><Given>Dag</Given></Name></Person>
    <ControlCard punchingSystem="SI">123456</ControlCard>
    <Class resultListMode="UnorderedNoTimes"><Name>D21</Name></Class>
  </PersonEntry>
  <PersonEntry>
    <Person><Name><Family>Berg</Family><Given>Bo</Given></Name></Person>
    <Class><Name>H21</Name></Class>
  </PersonEntry>
</EntryList>`;
      const parsed = parseIofXml(xml);
      assert.equal(parsed.kind, 'EntryList');
      if (parsed.kind !== 'EntryList') return;
      ingestEntryList(ctx.handle, ctx.competitionId, parsed.data, Date.now());
      const rows = ctx.handle.db
        .select({ name: classes.name, noTiming: classes.noTiming })
        .from(classes)
        .where(eq(classes.competitionId, ctx.competitionId))
        .all();
      assert.deepEqual(
        new Map(rows.map((r) => [r.name, r.noTiming])),
        new Map([
          ['H21', false],
          ['D21', true],
        ])
      );
    } finally {
      ctx.handle.close();
    }
  });
  test('UnorderedNoTimes on an already imported runner still marks the class no_timing', () => {
    const ctx = bootCtx();
    try {
      const entry = (attr: string): ParsedEntryList => {
        const parsed = parseIofXml(`<?xml version="1.0"?>
<EntryList xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0">
  <Event><Name>NoTiming</Name></Event>
  <PersonEntry>
    <Person><Name><Family>Ek</Family><Given>Dag</Given></Name></Person>
    <ControlCard punchingSystem="SI">123456</ControlCard>
    <Class${attr}><Name>D21</Name></Class>
  </PersonEntry>
</EntryList>`);
        assert.equal(parsed.kind, 'EntryList');
        return parsed.data as ParsedEntryList;
      };
      ingestEntryList(ctx.handle, ctx.competitionId, entry(''), Date.now());
      const again = ingestEntryList(
        ctx.handle,
        ctx.competitionId,
        entry(' resultListMode="UnorderedNoTimes"'),
        Date.now()
      );
      assert.equal(again.competitors_skipped_duplicate, 1);
      const d21 = ctx.handle.db.select().from(classes).where(eq(classes.id, ctx.d21Id)).get();
      assert.equal(d21?.noTiming, true);
    } finally {
      ctx.handle.close();
    }
  });
  test('SOFT TR 4.12.6: the EntryList import stores the birth year from Person/BirthDate', () => {
    const ctx = bootCtx();
    try {
      const xml = `<?xml version="1.0"?>
<EntryList xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0">
  <Event><Name>Born</Name></Event>
  <PersonEntry>
    <Person><Name><Family>Ek</Family><Given>Eva</Given></Name><BirthDate>2011-01-01</BirthDate></Person>
    <Class><Name>H21</Name></Class>
  </PersonEntry>
  <PersonEntry>
    <Person><Name><Family>Berg</Family><Given>Bo</Given></Name></Person>
    <Class><Name>H21</Name></Class>
  </PersonEntry>
</EntryList>`;
      const parsed = parseIofXml(xml);
      if (parsed.kind !== 'EntryList') throw new Error('expected EntryList');
      ingestEntryList(ctx.handle, ctx.competitionId, parsed.data, Date.now());
      const rows = ctx.handle.db
        .select({ name: competitors.name, birthYear: competitors.birthYear })
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.deepEqual(
        new Map(rows.map((r) => [r.name, r.birthYear])),
        new Map([
          ['Eva Ek', 2011],
          ['Bo Berg', null],
        ])
      );
    } finally {
      ctx.handle.close();
    }
  });
  test('SOFT TA till TR 7.8.3: the EntryList import stores the Eventor person id from Person/Id', () => {
    const ctx = bootCtx();
    try {
      // Eventor types its ids "Sweden"; untyped is accepted, another
      // system's id or a non-numeric one is not Eventor's.
      const entry = (id: string, family: string): string => `
  <PersonEntry>
    <Person>${id}<Name><Family>${family}</Family><Given>A</Given></Name></Person>
    <Class><Name>H21</Name></Class>
  </PersonEntry>`;
      const xml = `<?xml version="1.0"?>
<EntryList xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0">
  <Event><Name>Ids</Name></Event>
  ${entry('<Id type="Sweden">12345</Id>', 'Sweden')}
  ${entry('<Id>678</Id>', 'Untyped')}
  ${entry('<Id type="IOF">999</Id>', 'Other')}
  ${entry('<Id>R0001</Id>', 'Anon')}
  ${entry('', 'None')}
</EntryList>`;
      const parsed = parseIofXml(xml);
      if (parsed.kind !== 'EntryList') throw new Error('expected EntryList');
      ingestEntryList(ctx.handle, ctx.competitionId, parsed.data, Date.now());
      const rows = ctx.handle.db
        .select({ name: competitors.name, eventorPersonId: competitors.eventorPersonId })
        .from(competitors)
        .where(eq(competitors.competitionId, ctx.competitionId))
        .all();
      assert.deepEqual(
        new Map(rows.map((r) => [r.name, r.eventorPersonId])),
        new Map([
          ['A Sweden', 12345],
          ['A Untyped', 678],
          ['A Other', null],
          ['A Anon', null],
          ['A None', null],
        ])
      );
    } finally {
      ctx.handle.close();
    }
  });
});
