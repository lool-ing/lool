// Authored for lool. Not ported from upstream.
//
// The IOF StartList's classes, shared by the export download and the
// Eventor push: per class its course (name, length, climb) and start place,
// per runner name, club, start time and bib (SOFT TR 7.5.4).

import { eq } from 'drizzle-orm';

import type { DbHandle } from '../db/index.ts';
import { classes, competitors } from '../db/schema.ts';
import type { CompetitionState } from '../projection/types.ts';
import type { StartListClass } from '../xml/iofExport.ts';
import { loadCourseDTOs } from './_courses.ts';
import { publicIdentity } from '../privacy/protectedIdentity.ts';

/** `state` is the competition's projection: a runner's withdrawal is an
 * event, not a column, so only the projection knows it. */
export function startListClasses(
  handle: DbHandle,
  competitionId: string,
  state: CompetitionState | null
): StartListClass[] {
  const classRows = handle.db
    .select()
    .from(classes)
    .where(eq(classes.competitionId, competitionId))
    .all();
  const runners = handle.db
    .select({
      id: competitors.id,
      name: competitors.name,
      club: competitors.club,
      classId: competitors.classId,
      startTimeMs: competitors.startTimeMs,
      bib: competitors.bib,
      protected: competitors.protected,
      eventorPersonId: competitors.eventorPersonId,
      scrubbedAtMs: competitors.scrubbedAtMs,
    })
    .from(competitors)
    .where(eq(competitors.competitionId, competitionId))
    .all();
  const courses = loadCourseDTOs(handle, competitionId);
  return classRows.map((cls) => {
    // The class's course_id, else the legacy course whose class_id matches.
    const course =
      cls.courseId !== null
        ? courses.find((c) => c.id === cls.courseId)
        : courses.find((c) => c.class_id === cls.id);
    return {
      name: cls.name,
      ...(course !== undefined
        ? { course: { name: course.name, lengthM: course.length_m, climbM: course.climb_m } }
        : {}),
      startName: cls.startName,
      competitors: runners
        .filter((r) => r.classId === cls.id)
        .map((r) => ({
          // A start list is public (export, Eventor push).
          ...publicIdentity(r),
          startTimeMs: r.startTimeMs,
          ...(state?.competitors.get(r.id)?.status === 'CANCEL'
            ? { status: 'CANCEL' as const }
            : {}),
          ...(r.bib !== null ? { bibNumber: r.bib } : {}),
          // ADR-0006: a protected or scrubbed runner names nobody.
          ...(r.eventorPersonId !== null && !r.protected && r.scrubbedAtMs === null
            ? { eventorPersonId: r.eventorPersonId }
            : {}),
        })),
    };
  });
}
