// Authored for lool. Not ported from upstream.
//
// REST handler: `GET /api/competitions/:id/readout`. Returns the live
// readout-view state in a single envelope so's SvelteKit
// /competition/[id]/readout page can paint on mount without waiting for
// the WS hello round-trip:
//
//   {
//     competition_id,
//     active,                  // true iff config.active_competition_id === id
//     current_read,            // last card_read row (any class) or null
//     history,                 // last 12 card_read events, newest first
//     pending_unknown_cards,   // from the projection store
//   }
//
// Each history row carries the per-event status (OK / MP / DNF / PEND)
// derived from the competitor's current projected view AND an
// `unmatched: boolean` flag for cards that didn't bind to any competitor.
// The status reflects the competitor's CURRENT state — re-reads update
// the OK/MP gate via reduce(), so an old card_read that was OK at the
// time but later overridden by manual_dnf shows status=DNF here. This
// matches (the history row label
// reflects the same data the live status pills do).
//
// `pending_unknown_cards` comes straight from the projection cache so
// The walk-up modal trigger reads the same source as the WS
// `results:` channel.
//
// Contract: the SPA mounts → hits this endpoint for
// first paint → subscribes to WS readout:<id> for incremental updates.
// REST is the snapshot; WS is the delta.
//
// Notes:
// - history cap 12; current_read = most recent card_read; pending_unknown_cards drives walk-up modal

import type { FastifyInstance } from 'fastify';
import { eq, and, desc, isNull, count } from 'drizzle-orm';

import {
  classes,
  competitions,
  events,
  competitors as competitorsTable,
  config,
  hiredCards,
  courses,
  courseControls,
  controls,
} from '../db/schema.ts';
import {
  cardClockToEpochMs,
  firstAndLastPunches,
  type FirstAndLast,
} from '../projection/halfDayClockMath.ts';
import { officialMs, rawElapsedMs, startSource } from '../projection/dnfMp.ts';
import { competitionClockOffsetMin } from '../time/competitionClock.ts';
import type { PunchStatus } from '../projection/types.ts';
import type { EventPayload } from '../db/schema.ts';
import { loadVoidedControlCodes } from '../projection/loader.ts';
import { holderName, rememberedHolderName } from '../si/cardHolderHints.ts';

const ACTIVE_COMP_KEY = 'active_competition_id';

interface HistoryRow {
  event_time_ms: number;
  local_seq: number;
  card_number: number;
  card_type: string;
  competitor_id: string | null;
  competitor_name: string | null;
  status: PunchStatus;
  unmatched: boolean;
  /** Raw card punches in card order. Codes match station numbers; the
   * UI computes splits client-side from seconds_in_half_day. */
  punches: Array<{ code: number; seconds_in_half_day: number | null; half_day: number | null }>;
  /** Finish timestamp on the card, or null if the card never reached
   * the finish station. Used by the UI to compute elapsed time. */
  finish_seconds_in_half_day: number | null;
  finish_half_day: number | null;
  /** Start timestamp on the card, or null. */
  start_seconds_in_half_day: number | null;
  start_half_day: number | null;
  /** Suggested name extracted from the SI card's firmware-side
   * card_holder field (the owner programs this via SPORTident Config+).
   * Populated only when the card did NOT match a registered competitor
   * (unmatched=true). Lets the walk-up modal pre-fill the name field.
   * Most rental / club fleet cards have card_holder=null; personal cards
   * often have it set. Never persisted to competitors.name — the
   * operator confirms or edits the suggestion before binding. */
  card_holder_hint: string | null;
  /** Non-null when the card_number for this row
   * has an open hired_cards entry (returned_at_ms IS NULL) in this
   * competition. Drives the Hyrbricka finish-readout toast on the web
   * client. Explicit null (not absent) so the SPA can branch on
   * `hired_card_open !== null` without `in` checks. Single source of
   * truth — no per-card extra fetch. */
  hired_card_open: {
    contact_name: string | null;
    contact_phone: string | null;
    contact_email: string | null;
    note: string | null;
  } | null;
  /** course comparison breakdown for matched cards. The
   * reducer already computes these per CompetitorView; the readout
   * route surfaces them so the UI can show *which* controls are
   * missing / extra / out-of-order rather than just the OK/MP/DNF
   * label. All four lists are empty for unmatched cards and for
   * competitors whose class has no course assigned. */
  missing_codes: number[];
  extra_codes: number[];
  out_of_order_codes: number[];
  /** Ordered expected control codes for the competitor's course.
   * Empty array when the competitor's class has no course. */
  expected_codes: number[];
  /** mirrors CompetitorView.manual_status. Non-null
   * when the operator set an override via the manual_status_set event.
   * null means the status is auto-detected (from card_read + course).
   * The UI uses this to distinguish auto-DNF (no clear button) from
   * manual-DNF (clear button visible). */
  manual_status: 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP' | null;
  /** The competitor's drawn start (CompetitorView.start_time_ms, epoch ms)
   * and this read's official running time as scoring computes it: the
   * projection's for the competitor's latest read, the same helper on this
   * read's own card for an older one. The UI shows these and never
   * recomputes timing. */
  start_time_ms: number | null;
  elapsed_time_ms: number | null;
  /** Mirrors CompetitorView.missing_start /
   * suggested_start_ms / suggested_start_offset_ms: the competitor's latest
   * read has no start of either kind; the suggestion is check + offset. */
  missing_start: boolean;
  suggested_start_ms: number | null;
  suggested_start_offset_ms: number | null;
  /** This read's finish as epoch ms (the card clock on the competition
   * clock, as the running time is computed): the UI resolves an edited
   * start before it. Null without a finish. */
  finish_ms: number | null;
  /** Secretariat corrections (SOFT TR 4.20.6, 8.1.4, 10.4.2), on the
   * competitor's latest read only: that is the read they are scored into.
   * An older row is the card as read, with none (and its own time).
   * The finish by hand is the latest read's finish_ms above;
   * finish_seconds_in_half_day stays the card's. */
  manual_finish_ms: number | null;
  manual_finish_reason: string | null;
  /** SOFT TR 8.1.4 (kommentar) — mirrors CompetitorView.manual_punches:
   * controls punched by hand (no time), not in missing_codes. */
  manual_punches: Array<{ control_code: number; reason: string }>;
  /** SOFT TR 10.4.2 — mirrors CompetitorView.time_addition_min / reason;
   * already in elapsed_time_ms for the latest read. */
  time_addition_min: number;
  time_addition_reason: string | null;
  /** Mirrors CompetitorView.late_start_ms /
   * early_start_ms: start punch late (> 60 s) or early against the start
   * time in a class timed from it. Warnings for the jury only. */
  late_start_ms: number | null;
  early_start_ms: number | null;
  /** ADR-0013 step 2: this read's first and last start and finish where the
   * card's reserve record differs from the main one (null otherwise), and
   * which start the running time takes, so the UI marks the punch in use. */
  first_last: { start: FirstAndLast | null; finish: FirstAndLast | null };
  start_source: 'drawn' | 'punch' | null;
  /** The competitor's CURRENT standing in the class, from the projection's
   * results rows (display only). Refreshes with every readout refetch, so a
   * later finisher moving this runner down shows up on the open card.
   * class_place / class_behind_leader_ms are null for MP, DNF, DNS, PEND, a
   * class without timing and unmatched cards; equal times share a place. */
  class_place: number | null;
  class_behind_leader_ms: number | null;
  /** Runners in the class with a place ("x av y i mål": x = class_place,
   * y = this) and all runners in the class. 0 for unmatched cards. */
  class_finished_count: number;
  class_starters_count: number;
}

interface ReadoutResponse {
  competition_id: string;
  active: boolean;
  current_read: HistoryRow | null;
  history: HistoryRow[];
  /** Every card read of the competition; history holds the latest 12
   * unless ?all=1 asked for all of them. */
  history_total: number;
  pending_unknown_cards: number[];
  /** Control codes voided course-wide now: the UI shows them as struck
   * ("struken") on the course instead of missing. */
  voided_codes: number[];
  /** ADR-0009 — the competition clock's UTC offset in minutes, with the
   * data it formats: a corrected offset reaches open read-out views on
   * their next refetch. Null for an unknown competition. */
  clock_offset_min: number | null;
}

const HISTORY_CAP = 12;

export default async function registerReadoutRoute(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string }; Querystring: { all?: string } }>(
    '/api/competitions/:id/readout',
    async (req, reply): Promise<ReadoutResponse | undefined> => {
      const { id } = req.params;

      // Pull the last 12 card_read events for this competition, newest
      // first. Order by event_time_ms DESC then local_seq DESC so a tied
      // event_time still produces a deterministic order. Deliberately do
      // NOT 404 on unknown competition: an empty result for a nonexistent competition is the
      // same shape as a real-but-empty competition; downstream plans can
      // layer a 404 if desired.
      const isRead = and(eq(events.competitionId, id), eq(events.eventType, 'card_read'));
      const readQuery = app.loolDb.db
        .select()
        .from(events)
        .where(isRead)
        .orderBy(desc(events.eventTimeMs), desc(events.localSeq));
      const cardReadRows = (req.query.all === '1' ? readQuery : readQuery.limit(HISTORY_CAP)).all();
      const historyTotal =
        app.loolDb.db.select({ n: count() }).from(events).where(isRead).get()?.n ?? 0;

      // Build the card_number → competitor index for this competition.
      const compRows = app.loolDb.db
        .select()
        .from(competitorsTable)
        .where(eq(competitorsTable.competitionId, id))
        .all();
      const byCard = new Map<number, (typeof compRows)[number]>();
      for (const c of compRows) {
        if (c.cardNumber !== null) byCard.set(c.cardNumber, c);
      }

      // Source per-event status from the projection cache (or compute on
      // first read). The projection.competitors map keys on competitor_id,
      // and `pending_unknown_cards` is the canonical unknown-card source.
      let projection = app.projectionStore.get(id);
      if (projection === null) projection = app.projectionStore.recomputeNow(id);
      const comp = app.loolDb.db
        .select({ date: competitions.date, clockOffsetMin: competitions.clockOffsetMin })
        .from(competitions)
        .where(eq(competitions.id, id))
        .get();
      const clockOffsetMin =
        comp === undefined ? null : competitionClockOffsetMin(comp.date, comp.clockOffsetMin);
      const classRows = app.loolDb.db
        .select({ id: classes.id, startMethod: classes.startMethod, courseId: classes.courseId })
        .from(classes)
        .where(eq(classes.competitionId, id))
        .all();
      const startMethodByClass = new Map(classRows.map((c) => [c.id, c.startMethod]));

      // build a class_id → expected_codes index so each
      // history row can carry the course's expected control list. Two
      // SELECTs: courses for this competition, then one joined SELECT
      // pulling all course_controls × controls for these courses ordered
      // by (course_id, order_idx). Group in TS.
      const courseRows = app.loolDb.db
        .select()
        .from(courses)
        .where(eq(courses.competitionId, id))
        .all();
      const expectedByClassId = new Map<string, number[]>();
      if (courseRows.length > 0) {
        const codeRows = app.loolDb.db
          .select({
            courseId: courseControls.courseId,
            orderIdx: courseControls.orderIdx,
            code: controls.code,
          })
          .from(courseControls)
          .innerJoin(controls, eq(courseControls.controlId, controls.id))
          .where(eq(controls.competitionId, id))
          .orderBy(desc(courseControls.courseId), desc(courseControls.orderIdx))
          .all();
        const codesByCourse = new Map<string, Array<{ orderIdx: number; code: number }>>();
        for (const c of courseRows) codesByCourse.set(c.id, []);
        for (const r of codeRows) codesByCourse.get(r.courseId)?.push(r);
        for (const codes of codesByCourse.values()) codes.sort((a, b) => a.orderIdx - b.orderIdx);
        // class.courseId wins; the legacy course.classId pointer is the
        // fallback, as in the projection (reduce.ts). Classes that share a
        // course ("H20/H35") reach it through class.courseId only.
        for (const cls of classRows) {
          const course =
            courseRows.find((c) => c.id === cls.courseId) ??
            courseRows.find((c) => c.classId === cls.id);
          if (course) {
            expectedByClassId.set(
              cls.id,
              (codesByCourse.get(course.id) ?? []).map((c) => c.code)
            );
          }
        }
      }

      // build a card_number → open hired_cards row
      // map for this competition so each history row's hired_card_open
      // field comes from a single round-trip rather than a per-card
      // sub-query. The fleet size is small (tens of rentals at small-club scale
      // scale) so the in-memory map is cheap.
      const openHiredRows = app.loolDb.db
        .select()
        .from(hiredCards)
        .where(and(eq(hiredCards.competitionId, id), isNull(hiredCards.returnedAtMs)))
        .all();
      const openHiredByCard = new Map<
        number,
        {
          contact_name: string | null;
          contact_phone: string | null;
          contact_email: string | null;
          note: string | null;
        }
      >();
      for (const r of openHiredRows) {
        openHiredByCard.set(r.cardNumber, {
          contact_name: r.contactName,
          contact_phone: r.contactPhone,
          contact_email: r.contactEmail,
          note: r.note,
        });
      }

      const history: HistoryRow[] = cardReadRows.map((e) => {
        const payload = e.payload as Extract<EventPayload, { event_type: 'card_read' }>;
        const competitor = byCard.get(payload.card_number);
        const view = competitor && projection ? projection.competitors.get(competitor.id) : null;
        const classRows = competitor
          ? (projection?.results_by_class.get(competitor.classId) ?? [])
          : [];
        const classRow = classRows.find((r) => r.competitor_id === competitor?.id);
        // This read's running time: the projection's for the competitor's
        // latest read (manual status, voided legs, MAX included), else the
        // same scoring helper on this read's own card.
        const latest = view?.card_read_history[view.card_read_history.length - 1];
        const isLatest =
          latest?.event_time_ms === e.eventTimeMs && latest.card_number === payload.card_number;
        // Corrections show on the read they are scored into.
        const corrected = isLatest ? view : null;
        const readElapsedMs = (): number | null => {
          if (!view || !competitor || clockOffsetMin === null) return null;
          if (isLatest) return view.elapsed_time_ms;
          const raw = rawElapsedMs({
            start: payload.start,
            finish: payload.finish,
            punches: payload.punches,
            cardType: payload.card_type,
            readAtMs: e.eventTimeMs,
            drawnStartMs: view.start_time_ms,
            clockOffsetMin,
            startMethod: startMethodByClass.get(competitor.classId) ?? 'auto',
          });
          return raw === null ? null : officialMs(raw);
        };
        return {
          event_time_ms: e.eventTimeMs,
          local_seq: e.localSeq,
          card_number: payload.card_number,
          card_type: payload.card_type,
          competitor_id: competitor?.id ?? null,
          competitor_name: competitor?.name ?? null,
          status: view?.status ?? 'PEND',
          unmatched: !competitor,
          // A name for the walk-up form when the card is unknown: from
          // memory for new reads (ADR-0013), from the payload for old ones.
          card_holder_hint: competitor
            ? null
            : (rememberedHolderName(e.nodeId, e.localSeq) ?? holderName(payload.card_holder)),
          // Single source of truth for the
          // Hyrbricka toast. Explicit null when the card has no open
          // rental so the SPA can branch without `in` checks.
          hired_card_open: openHiredByCard.get(payload.card_number) ?? null,
          punches: payload.punches.map((p) => ({
            code: p.code,
            seconds_in_half_day: p.seconds_in_half_day,
            half_day: p.half_day,
          })),
          finish_seconds_in_half_day: payload.finish?.seconds_in_half_day ?? null,
          finish_half_day: payload.finish?.half_day ?? null,
          start_seconds_in_half_day: payload.start?.seconds_in_half_day ?? null,
          start_half_day: payload.start?.half_day ?? null,
          // course comparison. `view` is the projected
          // CompetitorView (already computed by the reducer); we just
          // surface its fields plus the static expected_codes from the
          // course → class index built above.
          missing_codes: view?.missing_codes ?? [],
          extra_codes: view?.extra_codes ?? [],
          out_of_order_codes: view?.out_of_order_codes ?? [],
          expected_codes: competitor ? (expectedByClassId.get(competitor.classId) ?? []) : [],
          // expose manual_status so the web client can
          // distinguish auto-DNF (manual_status=null) from operator-set DNF
          // (manual_status='DNF'). Null for unmatched / pre-read cards.
          manual_status: view?.manual_status ?? null,
          start_time_ms: view?.start_time_ms ?? null,
          elapsed_time_ms: readElapsedMs(),
          missing_start: view?.missing_start ?? false,
          suggested_start_ms: view?.suggested_start_ms ?? null,
          suggested_start_offset_ms: view?.suggested_start_offset_ms ?? null,
          finish_ms:
            isLatest && view?.manual_finish_ms != null
              ? view.manual_finish_ms
              : payload.finish === null || clockOffsetMin === null
                ? null
                : cardClockToEpochMs(
                    payload.finish,
                    payload.card_type,
                    e.eventTimeMs,
                    clockOffsetMin
                  ),
          manual_finish_ms: corrected?.manual_finish_ms ?? null,
          manual_finish_reason: corrected?.manual_finish_reason ?? null,
          manual_punches: corrected?.manual_punches ?? [],
          time_addition_min: corrected?.time_addition_min ?? 0,
          time_addition_reason: corrected?.time_addition_reason ?? null,
          late_start_ms: view?.late_start_ms ?? null,
          early_start_ms: view?.early_start_ms ?? null,
          first_last:
            clockOffsetMin === null
              ? { start: null, finish: null }
              : firstAndLastPunches(payload, e.eventTimeMs, clockOffsetMin),
          start_source:
            !view || !competitor || clockOffsetMin === null
              ? null
              : startSource({
                  start: payload.start,
                  cardType: payload.card_type,
                  readAtMs: e.eventTimeMs,
                  drawnStartMs: view.start_time_ms,
                  clockOffsetMin,
                  startMethod: startMethodByClass.get(competitor.classId) ?? 'auto',
                }),
          class_place: classRow?.place ?? null,
          class_behind_leader_ms: classRow?.behind_leader_ms ?? null,
          class_finished_count: classRows.filter((r) => r.place !== null).length,
          class_starters_count: classRows.length,
        };
      });

      const currentRead = history[0] ?? null;
      const pendingUnknownCards = projection?.pending_unknown_cards ?? [];

      // The active flag mirrors the persisted active_competition_id config
      // singleton (the canonical source — sessions.ts writes to it on POST
      // /api/sessions/active-competition).
      const activeRow = app.loolDb.db
        .select({ value: config.value })
        .from(config)
        .where(eq(config.key, ACTIVE_COMP_KEY))
        .get();
      const isActive = (activeRow?.value ?? null) === id;

      const response: ReadoutResponse = {
        competition_id: id,
        active: isActive,
        current_read: currentRead,
        history,
        history_total: historyTotal,
        pending_unknown_cards: pendingUnknownCards,
        voided_codes: loadVoidedControlCodes(app.loolDb, id),
        clock_offset_min: clockOffsetMin,
      };
      void reply.code(200);
      return response;
    }
  );
}
