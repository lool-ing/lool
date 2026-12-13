// Authored for lool. Not ported from upstream.
//
// A club race where only the finish punch counts (guess your time): the
// classes have no controls to check, so a runner with a start time and a
// finish punch gets OK and the running time. Two ways to set it up:
//   - no course file: the entry list creates the classes, with no course;
//   - a course file whose courses have only a start and a finish.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';

import { openDatabase, type DbHandle } from '../db/index.ts';
import { ensureNodeId } from '../db/node-id.ts';
import { classes, competitions, competitors } from '../db/schema.ts';
import type { Event } from '../db/types.ts';
import { writeStartTimes } from '../db/startTimes.ts';
import { ingestEntryList } from '../ingest/entryImport.ts';
import { ingestCourseData } from '../ingest/courseImport.ts';
import { parseIofXml } from '../xml/parse.ts';
import { validateXml } from '../xml/validate.ts';
import { localToEpochMs } from '../time/competitionClock.ts';
import { loadCompetitionInputs } from './loader.ts';
import { reduce } from './reduce.ts';
import { preRaceCheck } from './preRaceCheck.ts';

const DAY = '2026-12-12';
const at = (sec: number): number => localToEpochMs(DAY, sec);
const clock = (sec: number) => ({
  seconds_in_half_day: sec % (12 * 3600),
  half_day: sec < 12 * 3600 ? 0 : 1,
  weekday: null,
});
const TEN = 10 * 3600;
const CARD = 8_123_456;

function competition(): { handle: DbHandle; id: string } {
  const handle = openDatabase(':memory:');
  ensureNodeId(handle);
  const id = crypto.randomUUID();
  handle.db
    .insert(competitions)
    .values({
      id,
      name: 'Gissa tiden',
      date: DAY,
      receiptTemplate: 'classic',
      autoPrint: false,
      createdAtMs: 0,
      raceStartedAtMs: at(9 * 3600),
    })
    .run();
  return { handle, id };
}

/** Enter one runner in "Gissa tiden", start 10:00:00, read a card with no
 * start punch and a finish at 10:37:12, and project. */
function finishRun(handle: DbHandle, id: string) {
  ingestEntryList(
    handle,
    id,
    {
      kind: 'EntryList',
      event_name: 'Gissa tiden',
      competitors: [
        { name: 'Ada Alm', club: 'Skogsby OK', class_name: 'Gissa tiden', card_number: CARD },
      ],
    },
    0
  );
  const runner = handle.db
    .select({ id: competitors.id })
    .from(competitors)
    .where(eq(competitors.competitionId, id))
    .get()!;
  writeStartTimes(handle, 'node-A', id, {
    origin: { source: 'screen', actor: null },
    cause: 'manual',
    classId: null,
    changes: [{ competitorId: runner.id, startTimeMs: at(TEN) }],
  });
  const read = {
    nodeId: 'node-B',
    localSeq: 1,
    competitionId: id,
    eventType: 'card_read',
    eventTimeMs: at(TEN + 40 * 60),
    recordedAtMs: at(TEN + 40 * 60),
    source: 'readout',
    actor: null,
    payload: {
      event_type: 'card_read',
      card_number: CARD,
      card_type: 'SI10',
      start: null,
      finish: clock(TEN + 37 * 60 + 12),
      check: null,
      clear: null,
      punch_count: 0,
      punches: [],
      card_holder: null,
    },
  } as Event;
  const input = loadCompetitionInputs(handle, id)!;
  return reduce({ ...input, events: [...input.events, read] }).competitors.get(runner.id)!;
}

describe('a class where only the finish punch counts', () => {
  test('no course: a runner with a start time and a finish punch gets OK and the running time', () => {
    const { handle, id } = competition();
    try {
      const view = finishRun(handle, id);
      const cls = handle.db.select().from(classes).where(eq(classes.competitionId, id)).get()!;
      assert.equal(cls.courseId, null);
      assert.equal(view.status, 'OK');
      assert.equal(view.elapsed_time_ms, (37 * 60 + 12) * 1000);
      // Kontroll: a competition without courses has no class missing one.
      const input = loadCompetitionInputs(handle, id)!;
      assert.deepEqual(preRaceCheck(input, reduce(input), null).classes_without_course, []);
    } finally {
      handle.close();
    }
  });

  test('a course file whose course has only a start and a finish: OK and the running time', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<CourseData xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0">
  <Event><Name>Gissa tiden</Name></Event>
  <RaceCourseData>
    <Control><Id>S1</Id></Control>
    <Control><Id>F1</Id></Control>
    <Course>
      <Name>Gissa tiden</Name>
      <CourseControl type="Start"><Control>S1</Control></CourseControl>
      <CourseControl type="Finish"><Control>F1</Control></CourseControl>
    </Course>
  </RaceCourseData>
</CourseData>`;
    assert.deepEqual(await validateXml(xml), { valid: true, errors: [] });
    const parsed = parseIofXml(xml);
    assert.equal(parsed.kind, 'CourseData');
    const { handle, id } = competition();
    try {
      if (parsed.kind === 'CourseData') ingestCourseData(handle, id, parsed.data);
      const view = finishRun(handle, id);
      const cls = handle.db.select().from(classes).where(eq(classes.competitionId, id)).get()!;
      assert.notEqual(cls.courseId, null);
      assert.equal(view.status, 'OK');
      assert.equal(view.elapsed_time_ms, (37 * 60 + 12) * 1000);
    } finally {
      handle.close();
    }
  });
});
