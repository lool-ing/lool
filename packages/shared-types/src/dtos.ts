// Authored for lool. Not ported from upstream.
//
// REST DTOs for the v1 edge<->web contract. Real Zod schemas + inferred
// TS types live here so SvelteKit forms (wizard + walk-up
// modal) and Fastify route handlers share one source of truth at the wire
// boundary. Snake_case at the wire.
//
// v1 schemas:
//   - Competition: CompetitionDTO + CompetitionCreateInput + CompetitionPatchInput
//   - Class:       ClassDTO + ClassCreateInput
//   - Course:      CourseDTO + CourseCreateInput
//   - Competitor:  CompetitorDTO + CompetitorCreateInput
//   - Club:        ClubDTO
//   - Health: HealthDTO (baseline — keep)
//
// Boundary contracts:
//   - CompetitorCreateInput requires `consent: true` literal.
//     The server attests `consent_at_ms = Date.now()`; the client cannot
//     backdate consent.
//   - dates: 'YYYY-MM-DD' string. Regex `^\d{4}-\d{2}-\d{2}$` catches
//     structural failures; SQLite does NOT validate semantic month/day so
//     '2026-13-99' passes the regex by design.
//     NO locale-dependent date inputs.
//   - consent_status arms locked at {explicit, pending_first_read,
//     confirmed_on_read}; CompetitorCreateInput accepts only 'explicit'
//     because walk-up POST is always explicit (the import path hits a different code surface).
//   - Receipt template arms locked at six
//     names; default 'classic' attached server-side, not via Zod default,
//     so an explicit POST sees an explicit echo of what was stored.
//
// Notes:
// - snake_case at the I/O boundary; camelCase inside TS bodies
// - consent_status arms; walk-up = 'explicit'
// - event-level, persisted on competitions row
// - name minLength 2, klubb optional autocomplete, klass required, bricka optional integer
// - explicit consent literal on walk-up POST

import { z } from 'zod';

import { GUESS_SCOPES, ORGANISER_RULES } from './guess.ts';

// ---------------------------------------------------------------------------
// Shared atoms — used across multiple schemas, declared once.
// ---------------------------------------------------------------------------

/** UUID string (any version). Hand-rolled `regex` instead of `z.uuid()` so the
 * generated error path stays `path: 'id'` rather than `path: 'id'` plus a
 * Zod-format token; the REST tests grep on `path` for assertions. The regex
 * mirrors RFC 4122 v1-v8 + the v0 nil UUID; it accepts both lowercase and
 * uppercase hex. */
const UUID = z
  .string()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    'expected UUID'
  );

/** ISO date 'YYYY-MM-DD'. The wire shape is fixed; SQLite does not validate semantic month/day, so '2026-13-99'
 * passes by design (the regex is purely structural). */
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

/** Six template names locked. */
const RECEIPT_TEMPLATE = z.enum(['classic', 'standing', 'detailed', 'top4', 'minimal', 'kids']);

/** Positive integer (>= 1). Used for card_number + course controls. */
const POSITIVE_INT = z.number().int().positive();

// ---------------------------------------------------------------------------
// Competition has four mutable fields: name, date, receipt_template,
// auto_print. receipt_template defaults to 'classic';
// auto_print defaults to false (OFF).
// ---------------------------------------------------------------------------

/** SOFT class category (TR 3.4.6 klasstyp/underkategori, TR 3.4.9): age
 * classes are 'ungdom' (D/H10–16), 'junior' (D/H18–20), 'senior' (D/H21)
 * or 'veteran' (D/H35+); 'elit' is D/H18 Elit, D/H20 Elit, D/H21 Elit;
 * open classes are 'oppen', with 'inskolning' kept apart because rules
 * name it (TR 7.4.1). Stored per class (classes.class_kind). */
export const ClassKind = z.enum([
  'elit',
  'ungdom',
  'junior',
  'senior',
  'veteran',
  'oppen',
  'inskolning',
]);
export type ClassKind = z.infer<typeof ClassKind>;

/** Where a class kind came from: Eventor's ClassTypeId, the SOFT name
 * patterns, or the operator. */
export const ClassKindSource = z.enum(['eventor', 'name', 'operator']);
export type ClassKindSource = z.infer<typeof ClassKindSource>;

/** Competition level (SOFT TR 3.3.1: nivå 1–3 need SOFT/OF approval; nivå 4
 * is närtävlingar incl. motionsorientering, freely designed) or a training. */
export const CompetitionLevel = z.enum(['niva1', 'niva2', 'niva3', 'niva4', 'traning']);
export type CompetitionLevel = z.infer<typeof CompetitionLevel>;

/** Distance (SOFT TA till TR 7.4.4: the normal start interval per distance). */
export const CompetitionDistance = z.enum(['sprint', 'medel', 'lang', 'ultralang', 'natt']);
export type CompetitionDistance = z.infer<typeof CompetitionDistance>;

// ADR-0019 — the result form and the look of the public guess screens
// (the ResultForm and CompetitionTheme types of guess.ts).
const RESULT_FORM = z.enum(['standard', 'guess_time']);
const THEME = z.enum(['none', 'jul']);

export const CompetitionDTO = z.object({
  id: UUID,
  name: z.string().min(1),
  date: ISO_DATE,
  receipt_template: RECEIPT_TEMPLATE,
  auto_print: z.boolean(),
  created_at_ms: z.number().int().nonnegative(),
  /** race-phase gate. NULL = pre-race (card_reads are
   * identity scans only); ms-epoch = race has started at that wall
   * clock instant. Frontend uses this to render the phase pill and
   * enable/disable the "Starta tävling" CTA. */
  race_started_at_ms: z.number().int().nonnegative().nullable(),
  /** display format for elapsed times. 'seconds' is the
   * default; 'tenths' enables one-decimal rendering for sprint events. */
  timing_format: z.enum(['seconds', 'tenths']).default('seconds'),
  /** Linked Eventor event ID. NULL = not linked to
   * any Eventor event. Set by the wizard Eventor quickstart or by
   * PATCH /api/competitions/:id with eventor_event_id. */
  eventor_event_id: z.number().int().positive().nullable().optional(),
  /** SOFT TR 4.21.1 — the competition's max time in seconds, the same for
   * all classes. NULL = none. Set via PUT /api/competitions/:id/max-time. */
  max_time_sec: z.number().int().positive().nullable().optional(),
  /** ADR-0009 — the competition clock's UTC offset in minutes, in force:
   * competitions.clock_offset_min when the operator set one, else the
   * zone's offset at local noon of `date`. Every time of day shown, read
   * off a card or exchanged (IOF, MOP) is epoch + this offset. */
  clock_offset_min: z.number().int(),
  /** Competition level; null = not set (rules that need it refuse). */
  level: CompetitionLevel.nullable().optional(),
  /** Distance; null = not set (no suggested start interval). */
  distance: CompetitionDistance.nullable().optional(),
  /** Evidence hold since (epoch ms); null = none. The scrub skips a held
   * competition (ADR-0006). */
  retention_hold_since_ms: z.number().int().nullable().optional(),
  /** Only in the competition list: no events, no hold and asked from the
   * operator machine, so it can be deleted. */
  deletable: z.boolean().optional(),
  /** ADR-0019 — 'guess_time': each class is ranked by how close the
   * runners came to the time they guessed. */
  result_form: RESULT_FORM.optional(),
  theme: THEME.optional(),
  /** Label for the organisers; null = the rule's default. */
  worst_label: z.string().nullable().optional(),
  /** ADR-0019 — who organises next year, and per class or over the race. */
  organiser_rule: z.enum(ORGANISER_RULES).optional(),
  organiser_scope: z.enum(GUESS_SCOPES).optional(),
  winner_scope: z.enum(GUESS_SCOPES).optional(),
  /** ADR-0019 — the prize-giving has revealed the guess results. */
  results_revealed: z.boolean().optional(),
  /** The common start (epoch ms), set by the common-start route; null = none. */
  planned_start_ms: z.number().int().nullable().optional(),
});
export type CompetitionDTO = z.infer<typeof CompetitionDTO>;

export const CompetitionCreateInput = z.object({
  name: z.string().min(1).max(200),
  date: ISO_DATE,
  receipt_template: RECEIPT_TEMPLATE.optional(),
  auto_print: z.boolean().optional(),
  /** Optional Eventor event ID to link on creation
   * (e.g. set by the wizard Eventor quickstart path). */
  eventor_event_id: z.number().int().positive().nullable().optional(),
});
export type CompetitionCreateInput = z.infer<typeof CompetitionCreateInput>;

export const CompetitionPatchInput = z.object({
  name: z.string().min(1).max(200).optional(),
  date: ISO_DATE.optional(),
  receipt_template: RECEIPT_TEMPLATE.optional(),
  auto_print: z.boolean().optional(),
  /** toggle subsecond display for sprint events. */
  timing_format: z.enum(['seconds', 'tenths']).optional(),
  /** Link (positive integer) or unlink (null) an
   * Eventor event. PATCH with null removes an existing link. */
  eventor_event_id: z.number().int().positive().nullable().optional(),
  /** ADR-0009 — override the competition clock's UTC offset (minutes), e.g.
   * +60 for a night race dated the Sunday it ends on the spring DST night,
   * or stations synced on the other offset. null = back to the date's
   * default. */
  clock_offset_min: z.number().int().min(-720).max(840).nullable().optional(),
  /** Competition level (SOFT TR 3.3.1); null clears it. */
  level: CompetitionLevel.nullable().optional(),
  /** Distance (SOFT TA till TR 7.4.4); null clears it. */
  distance: CompetitionDistance.nullable().optional(),
  /** ADR-0019; the form is locked once the race has started. */
  result_form: RESULT_FORM.optional(),
  theme: THEME.optional(),
  /** Blank or null = the default label. */
  worst_label: z.string().trim().max(60).nullable().optional(),
  /** Editable after the start, until the results are revealed. */
  organiser_rule: z.enum(ORGANISER_RULES).optional(),
  organiser_scope: z.enum(GUESS_SCOPES).optional(),
  winner_scope: z.enum(GUESS_SCOPES).optional(),
  /** Editable after the start: on at the prize-giving, and off again. */
  results_revealed: z.boolean().optional(),
});
export type CompetitionPatchInput = z.infer<typeof CompetitionPatchInput>;

// ---------------------------------------------------------------------------
// Class — mutable config table, always nested under a competition.
// ---------------------------------------------------------------------------

/** Which start a class's running times are measured from:
 * 'auto' = the runner's start time when there is one, else the start punch;
 * 'start_time' = the start time only (start punch ignored, SOFT TR 4.18.9
 * (2026-07-01)); 'start_punch' = the start punch, else the start time (MeOS);
 * 'free_start' = free start time, timed like 'start_punch' (ADR-0012). */
export const StartMethod = z.enum(['auto', 'start_time', 'start_punch', 'free_start']);
export type StartMethod = z.infer<typeof StartMethod>;

export const ClassDTO = z.object({
  id: UUID,
  competition_id: UUID,
  name: z.string().min(1),
  short_name: z.string().nullable(),
  /** Class without timing (IOF resultListMode=
   * "UnorderedNoTimes") — no running time or place is shown. */
  no_timing: z.boolean(),
  /** Not sent to Liveresultat; Eventor keeps it.
   * Omitted where not needed. */
  hidden: z.boolean().optional(),
  /** Which start the running time is measured from. */
  start_method: StartMethod,
  /** SOFT class category; null = not chosen yet. Omitted where not needed. */
  class_kind: ClassKind.nullable().optional(),
  /** The D/H age of an age class (the youngest for a merged class, TR
   * 3.4.7); null for open classes and when unknown. */
  age_class: z.number().int().positive().nullable().optional(),
  class_kind_source: ClassKindSource.nullable().optional(),
  /** The course this class runs (classes.course_id). NULL =
   * not assigned; readers fall back to the course whose class_id is this
   * class. Omitted where the course is not needed. */
  course_id: z.string().nullable().optional(),
  /** ADR-0019, in a 'guess_time' competition: the runners guess their time
   * (false: a fika class), and the class has a largest deviation. */
  guesses: z.boolean().optional(),
  counts_worst: z.boolean().optional(),
});
export type ClassDTO = z.infer<typeof ClassDTO>;

export const ClassCreateInput = z.object({
  name: z.string().min(1).max(120),
  short_name: z.string().max(40).nullable().optional(),
  /** Default: the SOFT-name suggestion (suggestClassKind); none for an unknown name. */
  class_kind: ClassKind.optional(),
  age_class: z.number().int().positive().nullable().optional(),
});
export type ClassCreateInput = z.infer<typeof ClassCreateInput>;

// ---------------------------------------------------------------------------
// Course — controls embedded as { control_code, order_idx } pairs at the wire
// boundary (mirrors the joined SELECT in routes/courses.ts). class_id is
// nullable because XML import may assign later.
// ---------------------------------------------------------------------------

export const CourseControlDTO = z.object({
  control_code: POSITIVE_INT,
  order_idx: z.number().int().nonnegative(),
});
export type CourseControlDTO = z.infer<typeof CourseControlDTO>;

export const CourseDTO = z.object({
  id: UUID,
  competition_id: UUID,
  name: z.string().min(1),
  class_id: UUID.nullable(),
  length_m: z.number().int().nullable(),
  climb_m: z.number().int().nullable(),
  controls: z.array(CourseControlDTO),
});
export type CourseDTO = z.infer<typeof CourseDTO>;

export const CourseCreateInput = z.object({
  name: z.string().min(1).max(120),
  class_id: UUID.nullable().optional(),
  length_m: z.number().int().nullable().optional(),
  climb_m: z.number().int().nullable().optional(),
  controls: z.array(CourseControlDTO),
});
export type CourseCreateInput = z.infer<typeof CourseCreateInput>;

// ---------------------------------------------------------------------------
// Competitor enforces `consent: true` literal. Locks the
// three consent_status arms; walk-up POST is always 'explicit' so the create
// input accepts only that arm (or omits it for the server default).
//
// form contract:
//   - name:        required, min 2 chars
//   - klubb/club:  optional autocomplete
//   - klass:       required (class_id)
//   - bricka/card: optional integer (card_number)
// ---------------------------------------------------------------------------

export const CompetitorDTO = z.object({
  id: UUID,
  competition_id: UUID,
  name: z.string(),
  club: z.string().nullable(),
  class_id: UUID,
  card_number: POSITIVE_INT.nullable(),
  consent_at_ms: z.number().int().nonnegative().nullable(),
  consent_status: z.enum(['explicit', 'pending_first_read', 'confirmed_on_read']),
  scrubbed_at_ms: z.number().int().nullable(),
  /** epoch ms of assigned start time from lottning. NULL when
   * no start time has been drawn yet. Written by the lottning route; this field makes it available at the /competitors endpoint
   * for display in the runners list and readout views. */
  start_time_ms: z.number().int().nonnegative().nullable(),
  /** SOFT TR 7.5.4 — the runner's bib (startnummer); NULL = none. */
  bib: z.string().nullable().optional(),
  /** Whole kronor paid at the desk (fee, surcharge and card rental); 0 = none. */
  paid_amount: z.number().int().nonnegative().optional(),
  paid_method: z.enum(['cash', 'swish']).nullable().optional(),
  /** Protected identity: public outputs show a placeholder (ADR-0006). */
  protected: z.boolean().optional(),
  /** SOFT TA till TR 7.8.3 — the person in Eventor, from the entry list;
   * null = unknown. The desk sees with it that a runner is entered already. */
  eventor_person_id: z.number().int().positive().nullable().optional(),
});
export type CompetitorDTO = z.infer<typeof CompetitorDTO>;

/**
 * Walk-up POST input — two modes selected by presence of
 * `replace_card_for_competitor_id`:
 *
 *   - **Create mode (default walk-up first-class):** name +
 *     class_id + consent are required; the handler inserts a brand-new
 *     competitor row plus optional card_bound event.
 *   - **Replace mode:** the operator notices a misread Bricka
 *     and corrects it without creating a duplicate row. Only
 *     `card_number` is required at the wire; the handler UPDATEs the
 *     existing competitor row's card_number and emits a card_bound event
 *     preserving the original `consent_at_ms` (consent
 *     was already given at walk-up; only the card number is corrected).
 *
 * **Zod superRefine + optional() quirk:** every per-mode field is
 * declared `.optional()` at the base shape so the base-layer parse never
 * errors on a missing key — `superRefine` then enforces the per-mode
 * required set with explicit `path` strings. Putting `.min(2)` directly
 * on an `.optional()` field is fine (the constraint only fires when the
 * value is present; missing keys skip it). The custom issues fall
 * through `issuesToErrors` unchanged so the SvelteKit form sees the
 * same { path, code, message } shape as the structural failures.
 */
/** What a card change takes from a runner (edge routes/_cardResult.ts): the
 * card the runner has and the local_seq of the event that gave it (0: none),
 * the runner's status, how many reads of the card count in the race and the
 * local_seq of the newest (0: none). The 409 has_result carries it, and the
 * request that goes on sends it back unchanged as its confirmation. */
export const LoseResult = z
  .object({
    card_number: POSITIVE_INT.nullable(),
    card_seq: z.number().int().min(0),
    status: z.string(),
    reads: z.number().int().min(0),
    last_read_seq: z.number().int().min(0),
  })
  .strict();
export type LoseResult = z.infer<typeof LoseResult>;

export const CompetitorCreateInput = z
  .object({
    competition_id: UUID,
    /** Min length 2. `.trim()` normalises
     * trailing whitespace before length is checked. Optional at the base
     * layer; the superRefine below enforces presence in create mode. */
    name: z.string().trim().min(2).max(200).optional(),
    /** Optional autocomplete. Empty string + missing key both collapse
     * to null via the transform so the DB sees a single shape. */
    club: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .optional()
      .transform((v) => (v === undefined || v === '' ? null : v)),
    /** Optional at the base layer; superRefine enforces in create mode. */
    class_id: UUID.optional(),
    card_number: POSITIVE_INT.nullable()
      .optional()
      .transform((v) => v ?? null),
    /** Explicit consent literal in create mode. Replace
     * mode does NOT require re-consent (the original row's
     * consent_at_ms is preserved). */
    consent: z.literal(true).optional(),
    /** walk-up POST is always 'explicit'. Omitted = server
     * default 'explicit' (mirrors the schema column DEFAULT). */
    consent_status: z.literal('explicit').optional(),
    /** When set, the POST handler UPDATEs the named
     * competitor's card_number (operator-corrected misread) instead of
     * creating a new row. consent_at_ms is preserved. */
    replace_card_for_competitor_id: UUID.optional(),
    /** Replace mode: confirms that the result the runner has with the
     * present card is lost (409 has_result). */
    lose_result: LoseResult.optional(),
    /** when true, the route ALSO writes
     * a `hired_cards` row inside the same transaction as the competitor
     * INSERT. Default false preserves the v1 wire shape exactly. */
    hired_card: z.boolean().optional().default(false),
    /** contact info for the rental. Required when
     * `hired_card === true` AND at least one of phone OR email must be
     * non-null non-empty (server-side; the UI also blocks save but the
     * server is authoritative). */
    hired_contact: z
      .object({
        name: z.string().nullable(),
        phone: z.string().nullable(),
        email: z.string().nullable(),
        note: z.string().nullable(),
      })
      .nullable()
      .optional(),
    /** The runner's birth year (Eventor or the desk). In an open class
     * it decides the youth fee and that no surcharge is charged (SOFT TR
     * 4.12.1, 4.12.6). */
    birth_year: z.number().int().min(1900).max(2100).nullable().optional(),
    /** The person in Eventor, when the desk filled the runner from the
     * register (SOFT TA till TR 7.8.3). Create mode only. */
    eventor_person_id: POSITIVE_INT.nullable().optional(),
    /** Paid at the desk: the server records the whole amount charged
     * (fee, surcharge, card rental) as paid with this method. */
    paid_method: z.enum(['cash', 'swish']).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.replace_card_for_competitor_id !== undefined) {
      // Replace mode: card_number is the only required field.
      if (val.card_number === null || val.card_number === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['card_number'],
          message: 'card_number required for replace',
        });
      }
    } else {
      // Create mode (default): name + class_id + consent literal required.
      if (val.name === undefined) {
        ctx.addIssue({ code: 'custom', path: ['name'], message: 'name required' });
      }
      if (val.class_id === undefined) {
        ctx.addIssue({ code: 'custom', path: ['class_id'], message: 'class_id required' });
      }
      if (val.consent !== true) {
        ctx.addIssue({
          code: 'custom',
          path: ['consent'],
          message: 'consent required',
        });
      }
    }
  });
export type CompetitorCreateInput = z.infer<typeof CompetitorCreateInput>;

// ---------------------------------------------------------------------------
// manual DNF override + un-DNF reversal.
//
// REST inputs for POST /api/competitions/:id/competitors/:competitorId/manual-dnf
// and .../un-dnf. The un-DNF endpoint takes no body; the schema is exported
// for symmetry with ManualDnfInput so SvelteKit can declare both `import`
// types together (readout view).
//
// the reason field is operator-typed,
// length-capped at 500 to fit the receipt template + readout-row tooltip.
// ---------------------------------------------------------------------------

export const ManualDnfInput = z.object({
  reason: z.string().min(1).max(500),
});
export type ManualDnfInput = z.infer<typeof ManualDnfInput>;

/** Un-DNF takes no body (presence of the POST is the action). Exported as a
 * passthrough object so SvelteKit `import type` consumers can reference a
 * matching name; the route handler does NOT parse the body. */
/** An optional operator reason on a result-affecting manual event (⅃ooL
 * policy, not a SOFT rule). Trimmed; blank is stored as no reason. */
export const OptionalReason = z.string().trim().max(500).optional();

export const UnDnfInput = z.object({ reason: OptionalReason }).passthrough();
export type UnDnfInput = z.infer<typeof UnDnfInput>;

// ---------------------------------------------------------------------------
// generalized manual status override.
//
// REST input for POST /api/competitions/:id/competitors/:competitorId/status.
// Lets the operator assert any of the five manual states (DNF/DNS/DQ/CANCEL/
// MAX). The legacy /manual-dnf endpoint stays available for back-compat;
// internally both write to the same view.manual_status field.
//
// IOF v3 mapping (apps/edge/src/xml/iofExport.ts):
//   DNF → DidNotFinish | DNS → DidNotStart | DQ → Disqualified
//   CANCEL → Cancelled | MAX → OverTime | MP → MissingPunch
// MP can be set by hand as in MeOS.
// ---------------------------------------------------------------------------

export const ManualStatusInput = z.object({
  status: z.enum(['DNF', 'DNS', 'DQ', 'CANCEL', 'MAX', 'MP']),
  reason: z.string().min(1).max(500),
});
export type ManualStatusInput = z.infer<typeof ManualStatusInput>;

/** Clearing the override takes no body — symmetric with UnDnfInput. Strict
 * so unexpected body fields are rejected (LOW: was passthrough()). */
export const ClearManualStatusInput = z.object({ reason: OptionalReason }).strict();
export type ClearManualStatusInput = z.infer<typeof ClearManualStatusInput>;

// ---------------------------------------------------------------------------
// voided-leg REST inputs.
//
// POST /api/competitions/:id/competitors/:cid/void-leg
//   body: { control_code: number, reason: string }
//   A non-blank reason is required for new waivers (older events may have
//   none). The control is not required for this runner; the running time is not
//   changed, so there is no time cap (SOFT TR 4.20.10: no results built from
//   split times). Strict, so a caller still sending max_seconds gets 400.
//
// POST /api/competitions/:id/competitors/:cid/unvoid-leg
//   body: { control_code: number, reason?: string }
// ---------------------------------------------------------------------------

export const VoidLegInput = z
  .object({
    control_code: z.number().int().positive(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type VoidLegInput = z.infer<typeof VoidLegInput>;

export const UnvoidLegInput = z.object({
  control_code: z.number().int().positive(),
  reason: OptionalReason,
});
export type UnvoidLegInput = z.infer<typeof UnvoidLegInput>;

// ---------------------------------------------------------------------------
// Secretariat corrections (SOFT TR 4.20.6): a reason is required, as for a
// manual status; removing a correction takes no body.
//
// POST /api/competitions/:id/competitors/:cid/manual-finish
//   body: { finish_ms: epoch ms on the competition clock, reason }
// POST /api/competitions/:id/competitors/:cid/clear-manual-finish
// POST /api/competitions/:id/competitors/:cid/manual-punch
//   body: { control_code, reason }  (SOFT TR 8.1.4 kommentar, no time)
// POST /api/competitions/:id/competitors/:cid/remove-manual-punch
//   body: { control_code }
// POST /api/competitions/:id/competitors/:cid/time-addition
//   body: { minutes: 1–5, reason }  (SOFT TR 10.4.2; TR 4.18.14 false start: 1)
// POST /api/competitions/:id/competitors/:cid/clear-time-addition
// ---------------------------------------------------------------------------

export const ManualFinishInput = z
  .object({
    finish_ms: z.number().int().positive(),
    reason: z.string().min(1).max(500),
  })
  .strict();
export type ManualFinishInput = z.infer<typeof ManualFinishInput>;

export const ManualPunchInput = z
  .object({
    control_code: z.number().int().positive(),
    reason: z.string().min(1).max(500),
  })
  .strict();
export type ManualPunchInput = z.infer<typeof ManualPunchInput>;

export const RemoveManualPunchInput = z
  .object({ control_code: z.number().int().positive(), reason: OptionalReason })
  .strict();
export type RemoveManualPunchInput = z.infer<typeof RemoveManualPunchInput>;

export const TimeAdditionInput = z
  .object({
    minutes: z.number().int().min(1).max(5),
    reason: z.string().min(1).max(500),
  })
  .strict();
export type TimeAdditionInput = z.infer<typeof TimeAdditionInput>;

export const ClearCorrectionInput = z.object({ reason: OptionalReason }).strict();
export type ClearCorrectionInput = z.infer<typeof ClearCorrectionInput>;

// ---------------------------------------------------------------------------
// Club — walk-up autocomplete cache.
// ---------------------------------------------------------------------------

export const ClubDTO = z.object({
  name: z.string(),
  last_seen_at_ms: z.number().int().nonnegative(),
});
export type ClubDTO = z.infer<typeof ClubDTO>;

// ---------------------------------------------------------------------------
// Eventor walk-up autocomplete shapes.
//
// GET /api/eventor/lookup?si_card=N → EventorLookupResult (discriminated
//   on hit: true (single) | 'many' (ambiguous) | false (miss)).
// GET /api/eventor/lookup?prefix=S → { suggestions: EventorNameSuggestion[] }.
// GET /api/eventor/status → EventorStatusDTO.
//
// si_card is non-unique in the cache schema (family-shared
// cards, replacement cards, rental pool) so the API can return >1 candidate
// for one number. Callers MUST disambiguate before pre-filling — auto-
// picking one row would silently fill the wrong runner.
// ---------------------------------------------------------------------------

export const EventorLookupCandidate = z.object({
  person_id: z.number().int().positive(),
  family_name: z.string(),
  given_name: z.string(),
  club_id: z.number().int().nullable(),
  club_name: z.string().nullable(),
  /** Birth year from the Eventor cache; null when undisclosed. */
  birth_year: z.number().int().nullable().optional(),
});
export type EventorLookupCandidate = z.infer<typeof EventorLookupCandidate>;

export const EventorLookupHit = EventorLookupCandidate.extend({
  hit: z.literal(true),
  /** Number of alternative Eventor competitors for the same SI card that were
   * NOT selected by the disambiguation algorithm. 0 = unique match (no
   * ambiguity). >0 = resolved by recency/context but alternatives exist.
   * The WalkupModal renders a "+N andra chip" when this is >0. */
  alternatives: z.number().int().min(0),
  /** All candidates including the winner, populated when alternatives > 0.
   * Used by the WalkupModal chip popover without a second round-trip. */
  allCandidates: z.array(EventorLookupCandidate),
});
export type EventorLookupHit = z.infer<typeof EventorLookupHit>;

export const EventorLookupMany = z.object({
  hit: z.literal('many'),
  candidates: z.array(EventorLookupCandidate),
});
export type EventorLookupMany = z.infer<typeof EventorLookupMany>;

export const EventorLookupMiss = z.object({ hit: z.literal(false) });
export type EventorLookupMiss = z.infer<typeof EventorLookupMiss>;

export type EventorLookupResult = EventorLookupHit | EventorLookupMany | EventorLookupMiss;

export const EventorNameSuggestion = z.object({
  person_id: z.number().int().positive(),
  family_name: z.string(),
  given_name: z.string(),
  club_name: z.string().nullable(),
  si_card: z.number().int().nullable(),
  birth_year: z.number().int().nullable().optional(),
});
export type EventorNameSuggestion = z.infer<typeof EventorNameSuggestion>;

/** Federation-club autocomplete row served by GET /api/eventor/clubs?q=.
 * Backed by the eventor_clubs_fts FTS5 mirror — matches across name +
 * short_name + media_name with diacritic folding so "nsk", "norra skogsby",
 * and "skogsby" all resolve to the same row. */
export const EventorClubSuggestion = z.object({
  club_id: z.number().int().positive(),
  name: z.string(),
  short_name: z.string().nullable(),
  media_name: z.string().nullable(),
});
export type EventorClubSuggestion = z.infer<typeof EventorClubSuggestion>;

export const EventorFetchError = z.enum([
  'key_rejected',
  'no_connection',
  'eventor_error',
  'read_failed',
]);
export type EventorFetchError = z.infer<typeof EventorFetchError>;

export const EventorStatusDTO = z.object({
  state: z.enum(['ready', 'stale', 'not_fetched', 'fetching', 'failed', 'no_key']),
  /** Why the last fetch failed; set only when state='failed'. */
  error: EventorFetchError.nullable(),
  /** The asking machine may POST /api/eventor/refresh: it is the operator
   * machine and a key is set. */
  can_refresh: z.boolean(),
  ageDays: z.number().int().nullable(),
  competitorCount: z.number().int().nonnegative(),
  /** Source of the resolved EVENTOR_API_KEY.
   * 'env' = process.env wins (~/.env.lool / CLI export); 'config' = UI
   * wrote it via PUT /api/settings/integrations; 'absent' = neither set
   * (paired with state='no_key'). SettingsView reads this to render the
   * "Värdet kommer från ~/.env.lool …" banner so the operator knows
   * env will trump any UI save on next boot. */
  source: z.enum(['env', 'config', 'absent']),
  lool_dev: z.boolean(),
});
export type EventorStatusDTO = z.infer<typeof EventorStatusDTO>;

// ---------------------------------------------------------------------------
// Hyrbricka (hired card) REST shapes.
//
// GET   /api/competitions/:id/hired-cards
//   → { open: HiredCardRow[], returned: HiredCardRow[] }
//   Backs the admin "Aktiva hyrbrickor" view; ReadoutView reads
//   hired_card_open from /readout instead (single source of truth).
//
// PATCH /api/competitions/:id/hired-cards/:cardNumber/return
//   → 200 { ok: true, returned_at_ms: number, already_returned?: boolean }
//   → 404 { error: 'not_found' }
//   Idempotent: second PATCH preserves the original timestamp.
// ---------------------------------------------------------------------------

export const HiredCardRow = z.object({
  competition_id: UUID,
  card_number: POSITIVE_INT,
  marked_at_ms: z.number().int().nonnegative(),
  returned_at_ms: z.number().int().nonnegative().nullable(),
  /** PII — scrubbed by privacy/retention.ts after 30 days. */
  contact_name: z.string().nullable(),
  /** PII */
  contact_phone: z.string().nullable(),
  /** PII */
  contact_email: z.string().nullable(),
  /** PII — free-form operator note. */
  note: z.string().nullable(),
  /** SOFT TR 4.12.4 — rental fee in kronor fixed when the rental opened;
   * null = none. Optional so older fixtures stay valid. */
  fee: z.number().int().nonnegative().nullable().optional(),
});
export type HiredCardRow = z.infer<typeof HiredCardRow>;

export const HiredCardsListResponse = z.object({
  open: z.array(HiredCardRow),
  returned: z.array(HiredCardRow),
  /** Kronor paid at the desk, per method; other = amount without method. */
  paid_on_site: z
    .object({
      cash: z.number().int(),
      swish: z.number().int(),
      other: z.number().int(),
      total: z.number().int(),
    })
    .optional(),
});
export type HiredCardsListResponse = z.infer<typeof HiredCardsListResponse>;

export const HiredCardReturnResponse = z.object({
  ok: z.literal(true),
  returned_at_ms: z.number().int().nonnegative(),
  already_returned: z.boolean().optional(),
});
export type HiredCardReturnResponse = z.infer<typeof HiredCardReturnResponse>;

/** Per-row payload on the readout history when a card has an open
 * hired_cards entry. Drives the Hyrbricka finish-readout toast. */
export const HiredCardOpen = z.object({
  contact_name: z.string().nullable(),
  contact_phone: z.string().nullable(),
  contact_email: z.string().nullable(),
  note: z.string().nullable(),
});
export type HiredCardOpen = z.infer<typeof HiredCardOpen>;

// ---------------------------------------------------------------------------
// Health baseline plus per-reader status.
// ---------------------------------------------------------------------------

export const ReaderStatusDTO = z.object({
  path: z.string(),
  position: z.string().nullable(),
  connected: z.boolean(),
  /** Epoch-ms of the last card_read event on this reader, or null if none
   * since boot. */
  last_punch_at: z.number().int().nullable(),
});
export type ReaderStatusDTO = z.infer<typeof ReaderStatusDTO>;

export const HealthDTO = z.object({
  status: z.literal('ok'),
  node_id: z.string(),
  uptime_ms: z.number(),
  /** Per-reader status. Empty array when
   * --no-bridge is set. One entry per --serial flag. */
  readers: z.array(ReaderStatusDTO),
});
export type HealthDTO = z.infer<typeof HealthDTO>;
