// Authored for lool. Not ported from upstream.
//
// What the IOF ResultList needs beyond the projection, shared by the export
// download and the Eventor push: the courses (length per class, SOFT TR
// 7.8.2), each runner's Eventor person id (SOFT TA till TR 7.8.3) and the
// fees LooL charged (SOFT TR 4.12.4, 4.12.6).

import { and, eq, gt, isNotNull, isNull, or } from 'drizzle-orm';

import type { DbHandle } from '../db/index.ts';
import { competitors } from '../db/schema.ts';
import type { ExportInput, RunnerFees } from '../xml/iofExport.ts';
import { loadCourseDTOs } from './_courses.ts';

export function resultListInputs(
  handle: DbHandle,
  competitionId: string
): Pick<ExportInput, 'courses' | 'eventorPersonIds' | 'fees'> {
  const ids = handle.db
    .select({ id: competitors.id, eventorPersonId: competitors.eventorPersonId })
    .from(competitors)
    .where(
      and(
        eq(competitors.competitionId, competitionId),
        isNotNull(competitors.eventorPersonId),
        // ADR-0006: a scrubbed row names nobody.
        isNull(competitors.scrubbedAtMs)
      )
    )
    .all();
  // The charges as recorded at registration and when the rental opened
  // (routes/competitors.ts), Eventor fee ids included; nothing is derived
  // from the current class, card or birth year.
  const charged = handle.db
    .select({
      id: competitors.id,
      entry: competitors.entryFee,
      late: competitors.lateFee,
      card: competitors.cardFee,
      paid: competitors.paidAmount,
      entryFeeId: competitors.eventorEntryFeeId,
      lateFeeId: competitors.eventorLateFeeId,
    })
    .from(competitors)
    .where(
      and(
        eq(competitors.competitionId, competitionId),
        or(
          isNotNull(competitors.entryFee),
          isNotNull(competitors.cardFee),
          gt(competitors.paidAmount, 0)
        )
      )
    )
    .all();
  return {
    courses: loadCourseDTOs(handle, competitionId),
    eventorPersonIds: new Map(ids.map((r) => [r.id, r.eventorPersonId!])),
    fees: new Map(charged.map((r): [string, RunnerFees] => [r.id, r])),
  };
}
