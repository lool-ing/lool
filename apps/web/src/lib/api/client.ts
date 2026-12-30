// Authored for lool. Not ported from upstream.
//
// Typed REST client wrapper for the v1 edge<->web contract. Functions
// are 1:1 with the Fastify route handlers in apps/edge/src/routes/*; the
// shapes come from @lool-ing/shared-types so a wire-side change forces a
// type error here before the form sees runtime garbage.
//
// JSON-only by default (`apiFetch`). The single multipart caller —
// `importCompetitionFile` — bypasses the helper and uses FormData so the
// browser sets the Content-Type boundary itself.
//
// Errors: any non-2xx response throws `ApiError` carrying the parsed JSON
// body when available. Callers can `instanceof ApiError` to distinguish
// from network failures (which surface as raw fetch errors).
//
// Notes:
// - snake_case at the I/O boundary
// - Endpoint surface from apps/edge/src/routes/ (verified 2026-05-14)

import type { FirstLast } from '#lib/screens/readout-types.ts';
import type {
  CompetitionDTO,
  CompetitionPatchInput,
  CompetitorDTO,
  CompetitorCreateInput,
  ClassDTO,
  ClassKind,
  CompetitionDistance,
  CompetitionLevel,
  ClassKindSource,
  StartMethod,
  CourseDTO,
  ClubDTO,
  EventorLookupResult,
  EventorNameSuggestion,
  EventorClubSuggestion,
  EventorStatusDTO,
  HiredCardsListResponse,
  HiredCardReturnResponse,
  LoseResult,
  RadioStatus,
  SpeakerBoard,
  GuessEntrantDTO,
  GuessResultsDTO,
  FikaBoardDTO,
  FikaItem,
  PrognosDTO,
  FikaPacesDTO,
} from '@lool-ing/shared-types';

// ---------------------------------------------------------------------------
// Error surface
// ---------------------------------------------------------------------------

/** Thrown on any non-2xx response. `body` is the parsed JSON if the server
 * returned one; `text` is the raw response text as a fallback. Callers can
 * branch on `status` for 404 vs 422 vs 5xx without re-parsing. */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
  constructor(status: number, message: string, body: unknown, text: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.text = text;
  }
}

/** A card change the server refused because it takes the runner's result
 * away (409 has_result, edge routes/_cardResult.ts): the runner's name and
 * what is lost. Sent back unchanged as `lose_result`, it confirms the
 * change. Null for any other error. */
export function hasResultOf(e: unknown): { name: string; lose_result: LoseResult } | null {
  const body = e instanceof ApiError ? (e.body as { error?: string } | null) : null;
  return body?.error === 'has_result' ? (body as { name: string; lose_result: LoseResult }) : null;
}

// ---------------------------------------------------------------------------
// Base helper
// ---------------------------------------------------------------------------

interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  /** false: a staff panel on a public screen; without a code it hides
   * instead of sending the viewer to /access. */
  accessRedirect?: false;
}

/** Compose a URL with query string when params are supplied. */
function withQuery(path: string, query?: ApiFetchOptions['query']): string {
  if (!query) return path;
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    usp.set(k, String(v));
  }
  const qs = usp.toString();
  return qs ? `${path}?${qs}` : path;
}

/** JSON fetch wrapper. Throws ApiError on non-2xx, returns parsed JSON on 2xx,
 * returns `undefined as T` on 204 No Content. */
async function apiFetch<T>(path: string, opts: ApiFetchOptions = {}): Promise<T> {
  const url = withQuery(path, opts.query);
  const init: RequestInit = {
    method: opts.method ?? 'GET',
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
  };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);

  const res = await fetch(url, init);
  const text = await res.text();
  let parsed: unknown;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }

  if (!res.ok) {
    const message =
      (parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : null) ?? `HTTP ${res.status} on ${opts.method ?? 'GET'} ${path}`;
    // A LAN helper without a code on a staff screen: send them to enter
    // one (ADR-0007).
    // Not SvelteKit's goto: the demo build has no SvelteKit runtime.
    if (
      init.method === 'GET' &&
      res.status === 403 &&
      message === 'event_code_required' &&
      opts.accessRedirect !== false
    )
      window.location.assign('/access');
    throw new ApiError(res.status, message, parsed, text);
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// Competitions
// ---------------------------------------------------------------------------

export function listCompetitions(
  signal?: AbortSignal
): Promise<{ competitions: CompetitionDTO[] }> {
  return apiFetch<{ competitions: CompetitionDTO[] }>('/api/competitions', signal ? { signal } : {});
}

/** SOFT TR 4.16.3, TR 4.22.1: when the finish closes (epoch ms); null when
 * nobody has a start time or a starter has no max time. */
export interface ClosingTime {
  closing_time_ms: number | null;
  last_start_ms: number | null;
}

export function getCompetition(id: string): Promise<{
  competition: CompetitionDTO;
  classes: ClassDTO[];
  courses: CourseDTO[];
  closing: ClosingTime;
  /** SOFT TR 4.21.2: the max time can no longer be changed. */
  max_time_locked: boolean;
}> {
  return apiFetch(`/api/competitions/${encodeURIComponent(id)}`);
}

/** Control codes voided course-wide (MeOS "Bad" control). */
export function listVoidedControls(competitionId: string): Promise<{ control_codes: number[] }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/voided-controls`);
}

/** POST voids `code` for every course in the competition; DELETE unvoids it. */
export function setControlVoided(
  competitionId: string,
  code: number,
  voided: boolean
): Promise<{ local_seq: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/voided-controls/${code}`,
    { method: voided ? 'POST' : 'DELETE' }
  );
}

export function patchCompetition(id: string, body: CompetitionPatchInput): Promise<CompetitionDTO> {
  return apiFetch<CompetitionDTO>(`/api/competitions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body,
  });
}

/** Delete a competition with no events (409 competition_has_events or
 * retention_hold otherwise). */
export function deleteCompetition(id: string): Promise<void> {
  return apiFetch(`/api/competitions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** SOFT TR 4.21.1 — set (seconds) or clear (null) the competition's max
 * time, the same for all classes. 409 max_time_locked after the first start
 * (TR 4.21.2). */
export function setCompetitionMaxTime(
  id: string,
  maxTimeSec: number | null
): Promise<CompetitionDTO> {
  return apiFetch<CompetitionDTO>(`/api/competitions/${encodeURIComponent(id)}/max-time`, {
    method: 'PATCH',
    body: { max_time_sec: maxTimeSec },
  });
}

/** PUT …/retention-hold: hold the competition's personal data as evidence
 * (a reason is required) or release the hold (ADR-0006). */
export function setRetentionHold(
  competitionId: string,
  hold: boolean,
  reason?: string
): Promise<{ retention_hold_since_ms: number | null }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/retention-hold`, {
    method: 'PUT',
    body: reason === undefined ? { hold } : { hold, reason },
  });
}

/** flip the race-phase gate. Idempotent: returns the existing
 * competition row (with race_started_at_ms already set) on a duplicate
 * call instead of resetting the start time. */
export function startRace(id: string, replacesStartMs?: number): Promise<CompetitionDTO> {
  return apiFetch<CompetitionDTO>(`/api/competitions/${encodeURIComponent(id)}/start-race`, {
    method: 'POST',
    body: replacesStartMs === undefined ? {} : { replaces_start_ms: replacesStartMs },
  });
}

/** rollback the race-phase gate. Operator hits this when the
 * race was started by mistake (testing, demo). Idempotent: already-in-pre-
 * race returns the same row without writing a new event.
 *
 * `startedAtMs` is the start the operator confirmed the reset for; the edge
 * answers 409 { error: 'start_changed' } when the race has another start
 * now. When cards have been read since the start (or a runner is scored
 * from a finish entered by hand) it answers 409
 * { error: 'reads_since_start', reads, started_at_ms } unless `force` is
 * set, with the start from that warning. */
export function resetRace(
  id: string,
  startedAtMs: number | null,
  force = false,
  reason = ''
): Promise<CompetitionDTO> {
  return apiFetch<CompetitionDTO>(`/api/competitions/${encodeURIComponent(id)}/reset-race`, {
    method: 'POST',
    body: {
      ...(startedAtMs !== null ? { started_at_ms: startedAtMs } : {}),
      ...(force ? { force: true } : {}),
      ...(reason.trim() !== '' ? { reason: reason.trim() } : {}),
    },
  });
}

/** What undoing the reset would do: the start it restores and how many
 * read-outs (and finishes entered by hand) that reset took away. */
export interface ResetRaceUndo {
  /** The reset the undo goes back to; sent back when the undo is confirmed. */
  node_id: string;
  local_seq: number;
  started_at_ms: number;
  reads: number;
}

/** null when there is no reset to undo (none, undone, or it took no
 * read-outs away). */
export function getResetRaceUndo(id: string): Promise<{ undo: ResetRaceUndo | null }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(id)}/reset-race/undo`);
}

/** Undo the reset the operator was shown. The edge answers 409
 * { error: 'undo_changed' } when that is no longer the undo on offer, and
 * does nothing more when it is already undone. */
export function undoResetRace(
  id: string,
  target: Pick<ResetRaceUndo, 'node_id' | 'local_seq'>,
  reason = ''
): Promise<CompetitionDTO> {
  return apiFetch<CompetitionDTO>(`/api/competitions/${encodeURIComponent(id)}/reset-race/undo`, {
    method: 'POST',
    body: {
      node_id: target.node_id,
      local_seq: target.local_seq,
      ...(reason.trim() !== '' ? { reason: reason.trim() } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Wizard atomic create + XML ingest
// ---------------------------------------------------------------------------
//
// The three-click wizard fires ONE POST to /api/competitions/from-wizard.
// HTTP requests cannot share a SQL transaction, so
// the old two-call shape (createCompetition + importCompetitionFile) was
// eligible for partial commit — an XSD failure after the competition
// INSERT would leave an orphan row. The atomic endpoint wraps both
// operations in one SQLite transaction; on any failure NO orphan row
// persists. wizard.spec.ts test 2 is the e2e regression gate.

export interface CreateFromWizardInput {
  name: string;
  date: string;
  /** Absent: the competition only; the entry list import creates its classes. */
  xml_file?: { name: string; content_base64: string };
  /** Optional Eventor event ID to link on creation. */
  eventor_event_id?: number | null;
  /** ADR-0012 — stored before the courses import; sets the classes' start choice. */
  level?: CompetitionLevel | null;
  distance?: CompetitionDistance | null;
}

export interface CreateFromWizardOk {
  competition_id: string;
  /** null: created without a file. */
  kind: 'CourseData' | 'EntryList' | null;
  classes_created?: number;
  controls_created?: number;
  courses_created?: number;
  competitors_created?: number;
  classes_missing?: string[];
  [extra: string]: unknown;
}

export interface CreateFromWizardErr {
  error: string;
  message?: string;
  errors?: Array<{ line?: number; column?: number; message: string }>;
  detail?: string;
}

/** Wizard endpoint: ONE atomic POST that creates the competition
 * and ingests the XML in a single SQL transaction. Returns a
 * tagged union so callers branch on `ok` without `instanceof ApiError`
 * (the regression gate cares about the body shape, not the exception). */
export async function createCompetitionFromWizard(
  input: CreateFromWizardInput
): Promise<
  { ok: true; data: CreateFromWizardOk } | { ok: false; status: number; data: CreateFromWizardErr }
> {
  const res = await fetch('/api/competitions/from-wizard', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    parsed = { error: 'parse_failed', detail: text };
  }
  if (res.status >= 200 && res.status < 300) {
    return { ok: true, data: parsed as CreateFromWizardOk };
  }
  return { ok: false, status: res.status, data: parsed as CreateFromWizardErr };
}

// ---------------------------------------------------------------------------
// Classes + Courses (per-competition)
// ---------------------------------------------------------------------------

export function listClasses(competitionId: string): Promise<{ classes: ClassDTO[] }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/classes`);
}

/** One class's kind and the suggestion for it (GET …/classes/kinds,
 * SOFT TR 3.4.2): Eventor's ClassTypeId when linked, else the SOFT name. */
export interface ClassKindItem {
  class_id: string;
  name: string;
  class_kind: ClassKind | null;
  age_class: number | null;
  class_kind_source: ClassKindSource | null;
  suggestion: {
    class_kind: ClassKind;
    age_class: number | null;
    source: 'eventor' | 'name';
  } | null;
}

export interface ClassKindsResponse {
  eventor: 'used' | 'not_linked' | 'no_key' | 'failed';
  items: ClassKindItem[];
}

export function getClassKinds(competitionId: string): Promise<ClassKindsResponse> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/classes/kinds`);
}

/** The operator confirms or changes class kinds (source 'operator'). All or
 * nothing: 400 age_class_required / class_not_in_competition with class_id. */
export function putClassKinds(
  competitionId: string,
  items: Array<{ class_id: string; class_kind: ClassKind; age_class: number | null }>
): Promise<{ updated: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/classes/kinds`, {
    method: 'PUT',
    body: { items },
  });
}

/** One class's fees (GET …/fees, SOFT TR 4.12.6). Kronor; null = not set. */
export interface ClassFeeItem {
  class_id: string;
  name: string;
  class_kind: ClassKind | null;
  entry_fee: number | null;
  youth_entry_fee: number | null;
  late_fee_pct: number | null;
}

export interface FeesResponse {
  /** The competition date: before it an entry is late, on it a walk-up. */
  date: string;
  card_fee: number | null;
  classes: ClassFeeItem[];
}

export function getFees(competitionId: string): Promise<FeesResponse> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/fees`);
}

/** Set the card fee and class fees. All or nothing; a part left out is
 * left as it is. */
export function putFees(
  competitionId: string,
  body: {
    card_fee?: number | null;
    classes?: Array<Omit<ClassFeeItem, 'name' | 'class_kind'>>;
  }
): Promise<{ updated: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/fees`, {
    method: 'PUT',
    body,
  });
}

/** Copy the class fees of the linked Eventor event. 409 eventor_unavailable
 * with eventor 'not_linked' | 'no_key' | 'failed'. */
export function feesFromEventor(competitionId: string): Promise<{ updated: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/fees/from-eventor`, {
    method: 'POST',
  });
}

// ---------------------------------------------------------------------------
// Competitors (walk-up)
// ---------------------------------------------------------------------------

export function listCompetitors(competitionId: string): Promise<{ competitors: CompetitorDTO[] }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/competitors`);
}

/** Lookup the (at most one) competitor bound to a given SI card in this
 * competition. Returns an empty competitors[] when no binding exists. The
 * partial unique index on (competition_id, card_number) WHERE card_number
 * IS NOT NULL guarantees at most one match. */
export function lookupCompetitorByCard(
  competitionId: string,
  cardNumber: number
): Promise<{ competitors: CompetitorDTO[] }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors?card_number=${encodeURIComponent(cardNumber)}`
  );
}

export function getCompetitor(competitionId: string, competitorId: string): Promise<CompetitorDTO> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}`
  );
}

/** Walk-up create + replace-card share this entry point; the
 * `replace_card_for_competitor_id` field switches mode server-side.
 *
 * Level-A mobile resilience (2026-05-17): on a raw network failure
 * (TypeError from fetch — wifi dropped, DNS hiccup, AP roam) do ONE
 * automatic retry with a 1500 ms back-off. We never retry on an ApiError
 * (the server got it and responded — 4xx is deterministic, 5xx is a real
 * bug). The form survives the failure either way; this just absorbs the
 * common case where the operator wouldn't otherwise notice the blip.
 *
 * A durable outbox with server-side idempotency would close the gap for
 * good. */
export async function createCompetitor(body: CompetitorCreateInput): Promise<CompetitorDTO> {
  try {
    return await apiFetch<CompetitorDTO>('/api/competitors', { method: 'POST', body });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // Raw fetch failure — wait briefly then retry once.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return apiFetch<CompetitorDTO>('/api/competitors', { method: 'POST', body });
  }
}

/** An entered runner who has not read out, ranked for an unknown card
 * (GET /api/competitions/:id/cards/:card/entries). */
export interface EnteredRunner {
  competitor_id: string;
  name: string;
  club: string | null;
  class_id: string;
  class_name: string;
  card_number: number | null;
  start_time_ms: number | null;
  missing: number | null;
  extra: number | null;
  start_diff_ms: number | null;
  /** The class course fits the card's punches. */
  suggested: boolean;
}

export function getEnteredRunners(
  competitionId: string,
  cardNumber: number
): Promise<{ card_number: number; clock_offset_min: number; runners: EnteredRunner[] }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/cards/${cardNumber}/entries`
  );
}

/** A logged card replacement: what to show and what undo needs. */
export interface CardRebind {
  competitor_id: string;
  name: string;
  card_number: number;
  card_event: { node_id: string; local_seq: number; previous_card_number: number | null };
}

/** Give an entered runner a new card (POST /api/competitors replace mode). */
export function replaceCard(body: {
  competition_id: string;
  competitor_id: string;
  card_number: number;
  hired_card: boolean;
  hired_contact: CompetitorCreateInput['hired_contact'];
}): Promise<CardRebind> {
  return apiFetch<CompetitorDTO & Pick<CardRebind, 'card_event'>>('/api/competitors', {
    method: 'POST',
    body: {
      competition_id: body.competition_id,
      card_number: body.card_number,
      replace_card_for_competitor_id: body.competitor_id,
      hired_card: body.hired_card,
      hired_contact: body.hired_contact,
    },
  }).then((r) => ({
    competitor_id: r.id,
    name: r.name,
    card_number: body.card_number,
    card_event: r.card_event,
  }));
}

/** Undo a card replacement: the runner gets the old card back. */
export function undoCardRebind(
  competitionId: string,
  event: { node_id: string; local_seq: number }
): Promise<{ competitor_id: string; card_number: number | null; local_seq: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/card-binds/undo`, {
    method: 'POST',
    body: { node_id: event.node_id, local_seq: event.local_seq },
  });
}

/** Edit name / club / class / card on an existing competitor row. Distinct
 * from `confirmConsent` (different PATCH path); operator-driven correction
 * surface. All fields optional; an empty body is a no-op 200. */
export interface CompetitorProfilePatch {
  name?: string;
  club?: string | null;
  class_id?: string;
  card_number?: number | null;
  /** SOFT TR 7.5.4: '' or null clears it. */
  bib?: string | null;
  /** Whole kronor paid at the desk; 0 = nothing. */
  paid_amount?: number;
  /** Protected identity: public outputs show a placeholder (ADR-0006). */
  protected?: boolean;
  /** With card_number: confirms the result the change takes away, as the
   * 409 has_result named it (hasResultOf). */
  lose_result?: LoseResult;
}

export function editCompetitorProfile(
  competitorId: string,
  body: CompetitorProfilePatch
): Promise<{ ok: true; competitor: CompetitorDTO }> {
  return apiFetch<{ ok: true; competitor: CompetitorDTO }>(
    `/api/competitors/${encodeURIComponent(competitorId)}/profile`,
    { method: 'PATCH', body }
  );
}

// ---------------------------------------------------------------------------
// Consent confirmation — PATCH /api/competitors/:id
// ---------------------------------------------------------------------------
//
// One-time consent confirmation flip for EntryList-imported competitors
// (consent_status='pending_first_read' → 'confirmed_on_read'). Returns a
// tagged union so the toast component can branch without `instanceof
// ApiError` — the surface is intentionally narrow (200 ok / non-2xx with
// JSON body).

export async function confirmConsent(
  competitorId: string
): Promise<
  | { ok: true; data: { ok: true; competitor_id: string } }
  | { ok: false; status: number; data: { error: string; message?: string; current?: string } }
> {
  const res = await fetch(`/api/competitors/${encodeURIComponent(competitorId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      consent_status: 'confirmed_on_read',
      consent_at_ms: Date.now(),
    }),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    parsed = { error: 'parse_failed' };
  }
  if (res.status === 200) {
    return { ok: true, data: parsed as { ok: true; competitor_id: string } };
  }
  return {
    ok: false,
    status: res.status,
    data: parsed as { error: string; message?: string; current?: string },
  };
}

// ---------------------------------------------------------------------------
// Manual DNF + un-DNF
// ---------------------------------------------------------------------------

export function manualDnf(
  competitionId: string,
  competitorId: string,
  reason: string
): Promise<{ local_seq: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}/manual-dnf`,
    { method: 'POST', body: { reason } }
  );
}

export function unDnf(competitionId: string, competitorId: string): Promise<{ local_seq: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}/un-dnf`,
    { method: 'POST', body: {} }
  );
}

// ---------------------------------------------------------------------------
// generalized manual-status override (DNS/DQ/CANCEL/MAX + DNF).
// The legacy manualDnf() above stays for back-compat; new operator UI should
// call setManualStatus() so the operator can pick any of the five states.
// ---------------------------------------------------------------------------

export type ManualStatus = 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP';

export function setManualStatus(
  competitionId: string,
  competitorId: string,
  status: ManualStatus,
  reason: string
): Promise<{ local_seq: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}/status`,
    { method: 'POST', body: { status, reason } }
  );
}

export function clearManualStatus(
  competitionId: string,
  competitorId: string
): Promise<{ local_seq: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}/clear-status`,
    { method: 'POST', body: {} }
  );
}

// ---------------------------------------------------------------------------
// Secretariat corrections (apps/edge/src/routes/manual.ts): each is one event
// with a reason and is removed by a compensating one.
// ---------------------------------------------------------------------------

/** GET …/competitors/:cid/corrections: the corrections in force and the
 * result they give (CompetitorView fields). */
export interface CorrectionsDTO {
  status: 'PEND' | 'OK' | 'MP' | 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX';
  elapsed_time_ms: number | null;
  /** The start the running time runs from (class start method, latest
   * read); null when there is none. */
  start_ms: number | null;
  /** The latest scan of the card, a pre-race one included (epoch ms); null
   * without one. `latest_read.read_at_ms` is the read-out. */
  read_at_ms: number | null;
  /** The drawn start (epoch ms); null when none is drawn. */
  drawn_start_ms: number | null;
  /** Start punch more than 60 s after the drawn start (ms); null when not
   * late, and always null in a class timed from the start punch. */
  late_start_ms: number | null;
  /** Read-outs the card has made in this competition (a scan before the race
   * started is not one). */
  read_count: number;
  /** Which start `start_ms` is: the drawn time or the start punch. */
  start_source: 'drawn' | 'punch' | null;
  /** The latest read-out as the card gave it; null when none. */
  latest_read: {
    punches: Array<{ code: number; seconds_in_half_day: number | null; half_day: number | null }>;
    start: { seconds_in_half_day: number; half_day: number } | null;
    finish: { seconds_in_half_day: number; half_day: number } | null;
    card_type: string;
    /** When it was read (epoch ms). */
    read_at_ms: number;
    /** The card's start and finish clocks as epoch ms (null when absent). */
    start_ms: number | null;
    finish_ms: number | null;
    /** ADR-0013 step 2: first and last start/finish where they differ. */
    first_last: FirstLast;
  } | null;
  missing_codes: number[];
  manual_finish_ms: number | null;
  manual_finish_reason: string | null;
  manual_punches: Array<{ control_code: number; reason: string }>;
  time_addition_min: number;
  time_addition_reason: string | null;
  /** The class's start method; start_punch and free_start take no false-start addition (TR 4.18.14). */
  start_method: StartMethod;
}

const competitorPath = (competitionId: string, competitorId: string): string =>
  `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}`;

export function getCorrections(
  competitionId: string,
  competitorId: string
): Promise<CorrectionsDTO> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/corrections`);
}

/** SOFT TR 4.20.6: finish time by hand (epoch ms on the competition clock). */
export function setManualFinish(
  competitionId: string,
  competitorId: string,
  finishMs: number,
  reason: string
): Promise<{ local_seq: number }> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/manual-finish`, {
    method: 'POST',
    body: { finish_ms: finishMs, reason },
  });
}

/** SOFT TR 8.1.4 (kommentar): a control punched by hand (no time). */
export function addManualPunch(
  competitionId: string,
  competitorId: string,
  controlCode: number,
  reason: string
): Promise<{ local_seq: number }> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/manual-punch`, {
    method: 'POST',
    body: { control_code: controlCode, reason },
  });
}

export function removeManualPunch(
  competitionId: string,
  competitorId: string,
  controlCode: number
): Promise<{ local_seq: number }> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/remove-manual-punch`, {
    method: 'POST',
    body: { control_code: controlCode },
  });
}

/** SOFT TR 10.4.2: a time addition of 1–5 whole minutes (TR 4.18.14:
 * one for a false start). Replaces any earlier one. */
export function setTimeAddition(
  competitionId: string,
  competitorId: string,
  minutes: number,
  reason: string
): Promise<{ local_seq: number }> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/time-addition`, {
    method: 'POST',
    body: { minutes, reason },
  });
}

export function clearTimeAddition(
  competitionId: string,
  competitorId: string
): Promise<{ local_seq: number }> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/clear-time-addition`, {
    method: 'POST',
    body: {},
  });
}

export function clearManualFinish(
  competitionId: string,
  competitorId: string
): Promise<{ local_seq: number }> {
  return apiFetch(`${competitorPath(competitionId, competitorId)}/clear-manual-finish`, {
    method: 'POST',
    body: {},
  });
}

// ---------------------------------------------------------------------------
// Import (multipart) — Course XML + IOF XML 3.0 entries
// ---------------------------------------------------------------------------

export async function importCompetitionFile(
  competitionId: string,
  file: File
): Promise<{ kind: 'CourseData' | 'EntryList'; [k: string]: unknown }> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api/competitions/${encodeURIComponent(competitionId)}/import`, {
    method: 'POST',
    body: form,
  });
  const text = await res.text();
  const parsed: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const message =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status} on import`;
    throw new ApiError(res.status, message, parsed, text);
  }
  return parsed as { kind: 'CourseData' | 'EntryList'; [k: string]: unknown };
}

/** What POST …/import/previous-results did: results in the file, runners
 * matched, and the runners of the file's classes that were not found (they
 * start in the pursuit's restart block). */
export interface PreviousResultsImport {
  results: number;
  matched: number;
  unmatched: Array<{
    competitor_id: string;
    name: string;
    club: string | null;
    class_name: string;
  }>;
}

/** An earlier stage's IOF XML 3.0 ResultList for a pursuit (SOFT TR 7.4.1).
 * Multipart like importCompetitionFile. 400 xsd_invalid / parse_failed /
 * no_file, 413 file_too_large. */
export async function importPreviousResults(
  competitionId: string,
  file: File
): Promise<PreviousResultsImport> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/import/previous-results`,
    { method: 'POST', body: form }
  );
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!res.ok) {
    const message =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status} on previous-results import`;
    throw new ApiError(res.status, message, parsed, text);
  }
  return parsed as PreviousResultsImport;
}

// ---------------------------------------------------------------------------
// Readout + Results (projection-store reads)
// ---------------------------------------------------------------------------

/** Readout view payload — typed by the readout view; the client keeps the shape
 * unknown to stay free of view internals. */
/** The latest 12 reads, or every read with `all`. */
export function getReadout(competitionId: string, all = false): Promise<unknown> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/readout${all ? '?all=1' : ''}`
  );
}

export function getResults(competitionId: string): Promise<unknown> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/results`);
}

/** The speaker board: radio places, finish, expected finish, events strip. */
export function getSpeakerBoard(competitionId: string): Promise<SpeakerBoard> {
  return apiFetch<SpeakerBoard>(`/api/competitions/${encodeURIComponent(competitionId)}/speaker`);
}

// ---------------------------------------------------------------------------
// Print — ESC/POS thermal print for the 6 receipt templates.
// ---------------------------------------------------------------------------

export type ReceiptTemplateId = 'classic' | 'standing' | 'detailed' | 'top4' | 'minimal' | 'kids';

/** POST /api/competitions/:id/print-receipt — queue an ESC/POS print job
 * (template defaults to competition.receipt_template when omitted). The
 * server resolves the projection / placeContext / skogisStats; the
 * client never carries any of that. Returns the queue position so the
 * UI can show a toast that distinguishes "printing" from "queued behind
 * N prints". */
export function printReceipt(
  competitionId: string,
  competitorId: string,
  template?: ReceiptTemplateId
): Promise<{ queued: boolean; queue_position: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/print-receipt`, {
    method: 'POST',
    body: {
      competitor_id: competitorId,
      ...(template !== undefined ? { template } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Export — IOF XML 3.0 ResultList preview + download URL.
// ---------------------------------------------------------------------------
//
// The preview endpoint returns a JSON summary of the validation pass; the
// UI uses it to populate the green check / red error box on the export
// page. The download URL is the GET that the browser navigates to so the
// `Content-Disposition: attachment` header triggers a native file save.

export type ExportStatus = 'Final' | 'Provisional';

export interface ExportPreviewSummary {
  class_count: number;
  person_result_count: number;
  /** Runners left out: no result yet (never read out). SOFT TA till TR 7.8.2. */
  pending_count: number;
  status: ExportStatus;
}

export interface ExportPreviewError {
  line?: number | null;
  column?: number | null;
  message: string;
}

export type ExportPreviewResult =
  { valid: true; summary: ExportPreviewSummary } | { valid: false; errors: ExportPreviewError[] };

/** Preview the IOF XML 3.0 export for a competition. Returns valid=true
 * with summary counts on XSD pass, or valid=false with line-numbered
 * errors. The download CTA is gated on valid=true. */
export function exportPreview(
  competitionId: string,
  status: ExportStatus
): Promise<ExportPreviewResult> {
  return apiFetch<ExportPreviewResult>(
    `/api/competitions/${encodeURIComponent(competitionId)}/export/preview`,
    { query: { status } }
  );
}

/** SOFT TA till TR 7.8.2: "Sätt ej utlästa till Ej start" — DNS for every
 * runner with no read-out and no status (MeOS "Sätt okända löpare utan
 * registrering till <Ej Start>"); `undo` clears exactly those. */
export function setUnreadDns(competitionId: string, undo = false): Promise<{ count: number }> {
  return apiFetch<{ count: number }>(
    `/api/competitions/${encodeURIComponent(competitionId)}/unread-dns${undo ? '/undo' : ''}`,
    { method: 'POST', body: {} }
  );
}

/** Build the download URL for the IOF XML 3.0 export. The browser handles
 * the actual download via Content-Disposition: attachment; the UI just
 * navigates to this URL on the CTA click. */
export function exportDownloadUrl(competitionId: string, status: ExportStatus): string {
  return `/api/competitions/${encodeURIComponent(competitionId)}/export?format=iof30&status=${status}`;
}

// ---------------------------------------------------------------------------
// Clubs (walk-up autocomplete cache)
// ---------------------------------------------------------------------------

export function listClubs(prefix?: string, limit?: number): Promise<{ clubs: ClubDTO[] }> {
  return apiFetch('/api/clubs', {
    ...(prefix !== undefined
      ? { query: { prefix, ...(limit !== undefined ? { limit } : {}) } }
      : {}),
  });
}

// ---------------------------------------------------------------------------
// Eventor walk-up autocomplete.
// ---------------------------------------------------------------------------

/** GET /api/eventor/lookup?si_card=N — cache lookup for the bricka-scan
 * pre-fill flow. Returns { hit: true, alternatives: N, ... } for a resolved
 * match (unique or recency/context resolved), { hit: 'many', candidates } when
 * same-competition disambiguation is needed, or { hit: false }.
 *
 * Pass `competitionId` to enable context-aware disambiguation: the backend will
 * prefer a runner registered in that competition and return 'many' if multiple
 * are registered for the same card. */
export function lookupEventorBySiCard(
  siCard: number,
  competitionId?: string | null
): Promise<EventorLookupResult> {
  return apiFetch<EventorLookupResult>('/api/eventor/lookup', {
    query: competitionId ? { si_card: siCard, competition_id: competitionId } : { si_card: siCard },
  });
}

/** GET /api/eventor/lookup?prefix=S&limit=K — name-prefix autocomplete
 * for the operator-types-name flow. Caller MUST enforce minLength 2 on
 * the prefix (the 252k-row scan blows the autocomplete UX otherwise);
 * the API tolerates shorter prefixes but UI patterns reject them. */
export function lookupEventorByPrefix(
  prefix: string,
  limit: number = 20
): Promise<{ suggestions: EventorNameSuggestion[] }> {
  return apiFetch<{ suggestions: EventorNameSuggestion[] }>('/api/eventor/lookup', {
    query: { prefix, limit },
  });
}

/** FTS5-backed competitor search. Folds diacritics, matches across
 * family + given + club_name in any word order. Use this for new code
 * (the Lägg-till sheet) — `lookupEventorByPrefix` stays for back-compat
 * with WalkupModal.
 *
 * When `clubId` is supplied, the result set is hard-narrowed to that
 * federation club. The Lägg-till sheet passes this once the operator
 * has picked a club so a common name like "Per Karlsson" returns the
 * in-club match instead of being ranked-out by homonyms from other
 * clubs. */
export function searchEventorCompetitors(
  q: string,
  limit: number = 20,
  clubId?: number
): Promise<{ suggestions: EventorNameSuggestion[] }> {
  const query: Record<string, string | number> = { q, limit };
  if (clubId !== undefined) query['club_id'] = clubId;
  return apiFetch<{ suggestions: EventorNameSuggestion[] }>('/api/eventor/lookup', {
    query,
  });
}

/** GET /api/eventor/clubs?q= — federation-club search backed by FTS5.
 * Matches name + short_name + media_name in any word order with
 * diacritic folding, so "nsk" / "norra skogsby" / "skogsby" all hit
 * Norra Skogsby OK. */
export function searchEventorClubs(
  q: string,
  limit: number = 20
): Promise<{ suggestions: EventorClubSuggestion[] }> {
  return apiFetch<{ suggestions: EventorClubSuggestion[] }>('/api/eventor/clubs', {
    query: { q, limit },
  });
}

/** GET /api/eventor/status — current cache health for the settings-page
 * Eventor status line. lool_dev is server-side-derived from process.env at
 * request time so the UI's admin-button gate is correct in production
 * builds (import.meta.env.DEV would be bundler-time and always false). */
export function getEventorStatus(): Promise<EventorStatusDTO> {
  return apiFetch<EventorStatusDTO>('/api/eventor/status');
}

// ---------------------------------------------------------------------------
// Eventor event-based import. Two-step:
//   1. listEventorEvents — show events on a given date so the operator
//      can confirm they're picking the right one (not just typing an ID)
//   2. importEntriesFromEventor — fetch + ingest the EntryList for the
//      chosen event ID
// ---------------------------------------------------------------------------

export interface EventorEventListItem {
  eventId: number;
  name: string;
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM:SS — null for multi-day events. */
  clock: string | null;
}

/** GET /api/eventor/events/:id — fetch metadata for a single Eventor event.
 *
 * Used by the wizard Eventor quickstart to validate a typed event ID and
 * prefill name + date. Returns structured event metadata on success.
 * Throws ApiError on 400 (invalid id), 403 (forbidden), 404 (not found),
 * 502 (eventor down), 503 (no API key). */
export interface EventorEventMeta {
  eventId: number;
  name: string;
  /** ISO date YYYY-MM-DD. */
  startDate: string;
  /** Organising club/organisation name; may be null. */
  organisation: string | null;
  /** What the event type and race in Eventor give; null = nothing to preselect. */
  level: CompetitionLevel | null;
  distance: CompetitionDistance | null;
}

export function getEventorEvent(eventId: number): Promise<EventorEventMeta> {
  return apiFetch<EventorEventMeta>(`/api/eventor/events/${encodeURIComponent(String(eventId))}`);
}

export function listEventorEvents(opts: {
  fromDate: string;
  toDate?: string;
  organisationIds?: string;
}): Promise<{ events: EventorEventListItem[] }> {
  const query: Record<string, string> = { fromDate: opts.fromDate };
  if (opts.toDate !== undefined) query['toDate'] = opts.toDate;
  if (opts.organisationIds !== undefined) query['organisationIds'] = opts.organisationIds;
  return apiFetch<{ events: EventorEventListItem[] }>('/api/eventor/events', { query });
}

export interface EventorImportResult {
  kind: 'EntryList';
  competitors_created: number;
  /** Classes the entry list created (a competition without courses). */
  classes_created: number;
  classes_missing: string[];
  /** Server count of runners that were there already. Surfaced separately from
   * competitors_created so the operator who re-clicks Importera sees
   * "X redan importerade" instead of a confusing bare "0 löpare". */
  competitors_skipped_duplicate: number;
  /** Every skipped entry; `duplicate_name` gets its own line. */
  skipped?: { reason: string; name: string }[];
  auto_bound: string[];
}

export function importEntriesFromEventor(
  competitionId: string,
  eventId: number
): Promise<EventorImportResult> {
  return apiFetch<EventorImportResult>(`/api/competitions/${competitionId}/eventor-import`, {
    method: 'POST',
    body: { eventId },
  });
}

// ---------------------------------------------------------------------------
// Settings — integration API keys.
// ---------------------------------------------------------------------------

export type IntegrationSource = 'env' | 'config' | 'absent';

export interface IntegrationStatus {
  key: string;
  set: boolean;
  source: IntegrationSource;
}

/** GET /api/settings/integrations — list every allowlisted integration
 * with its current { set, source } status. The `value` field is NEVER
 * returned by the API (write-only secret, OWASP A02:2021). The UI
 * masks the row to `••••••••` when set or shows the "Inte
 * konfigurerad" placeholder when set=false. */
export function listIntegrations(): Promise<{ integrations: IntegrationStatus[] }> {
  return apiFetch<{ integrations: IntegrationStatus[] }>('/api/settings/integrations');
}

/** PUT /api/settings/integrations — upsert the secret. Empty-string
 * value deletes the row (server treats both null and "" the same).
 * Server re-resolves env precedence on the response so the caller
 * knows whether the freshly-written config row will actually take
 * effect or if process.env still wins. */
export function setIntegration(
  key: string,
  value: string
): Promise<{ ok: true; key: string; set: boolean; source: IntegrationSource }> {
  return apiFetch('/api/settings/integrations', {
    method: 'PUT',
    body: { key, value },
  });
}

/** MeOS integration (GET /mip, POST /mop) access. The password is never
 * returned, only whether one is set (revised 2026-10-05). */
export interface MeosSettings {
  has_meos_password: boolean;
  meos_allow_without_password: boolean;
}

/** GET /api/settings/meos. */
export function getMeosSettings(): Promise<MeosSettings> {
  return apiFetch<MeosSettings>('/api/settings/meos');
}

/** PUT /api/settings/meos — empty meos_password clears it. Operator machine
 * only. */
export function setMeosSettings(body: {
  meos_password?: string;
  meos_allow_without_password?: boolean;
}): Promise<MeosSettings> {
  return apiFetch<MeosSettings>('/api/settings/meos', { method: 'PUT', body });
}

// ---------------------------------------------------------------------------
// Hired cards (Hyrbricka)
// ---------------------------------------------------------------------------

/** GET /api/competitions/:id/hired-cards — list open + returned rentals.
 * Backs the admin "Aktiva hyrbrickor" view; the Hyrbricka finish-readout
 * toast in ReadoutView reads hired_card_open from the /readout response
 * instead (single source of truth). */
export function listHiredCards(competitionId: string): Promise<HiredCardsListResponse> {
  return apiFetch<HiredCardsListResponse>(
    `/api/competitions/${encodeURIComponent(competitionId)}/hired-cards`
  );
}

/** PATCH /api/competitions/:id/hired-cards/:cardNumber/return — mark the
 * rental returned. Idempotent: the second call returns
 * `already_returned: true` with the original timestamp. */
export function returnHiredCard(
  competitionId: string,
  cardNumber: number
): Promise<HiredCardReturnResponse> {
  return apiFetch<HiredCardReturnResponse>(
    `/api/competitions/${encodeURIComponent(competitionId)}/hired-cards/${encodeURIComponent(
      String(cardNumber)
    )}/return`,
    { method: 'PATCH' }
  );
}

/** PATCH /api/competitions/:id/hired-cards/:cardNumber — change the contact
 * of a rental. The edge applies the same phone/e-mail rules as the walk-up. */
export function updateHiredContact(
  competitionId: string,
  cardNumber: number,
  contact: {
    /** The rental the form was opened on (marked_at_ms): a re-hire makes the edit stale. */
    marked_at_ms: number;
    name: string | null;
    phone: string | null;
    email: string | null;
    note: string | null;
  }
): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>(
    `/api/competitions/${encodeURIComponent(competitionId)}/hired-cards/${encodeURIComponent(
      String(cardNumber)
    )}`,
    { method: 'PATCH', body: contact }
  );
}

// ---------------------------------------------------------------------------
// Lottning — start-time draw (routes)
// ---------------------------------------------------------------------------

export type DrawMode = 'SOFT' | 'Simultaneous' | 'Seeded' | 'Pursuit' | 'ReversePursuit';
/** 'All' draws the whole class; the others place only the runners without
 * a start time (late entrants, SOFT TR 7.5.7/7.5.8). */
export type DrawType = 'All' | 'RemainingBefore' | 'RemainingAfter' | 'RemainingVacant';
export type VacantPosition = 'Mixed' | 'First' | 'Last';

/** Mirrors the edge LottningInput schema (routes/lottning.ts). */
export interface LottningBody {
  mode: DrawMode;
  /** Epoch ms of the first start (all start times are epoch ms). Required
   * for drawType 'All'. */
  firstStartMs?: number;
  intervalSec?: number;
  vacantSlots?: number;
  vacantPosition?: VacantPosition;
  drawType?: DrawType;
  /** Seeded: strongest group starts first (default last). */
  bestFirst?: boolean;
  /** Pursuit: epoch ms of the restart block (omstart). */
  restartMs?: number;
  /** Pursuit: runners this far behind the leader start in the restart block. */
  maxBehindSec?: number;
  /** Pursuit: time factor. Default 1. */
  scale?: number;
  /** SOFT TA till TR 6.5.1: draw despite a class on the same course
   * starting the same minute, with the operator's reason. */
  allowStartClash?: boolean;
  startClashReason?: string;
}

/** Another class starting the same minute as the drawn one (SOFT TA till
 * TR 6.5.1 / TR 7.5.3): 'same_course' refuses the draw (409 start_clash),
 * 'same_first_control' is a warning. Minutes are HH:MM on the clock. */
export interface StartClashWith {
  kind?: 'same_course' | 'same_first_control';
  class_id: string;
  class_name: string;
  minutes: string[];
}

/** What a draw did; a pursuit adds who restarts and who had no result. */
export interface LottningResult {
  drawn: number;
  restarted?: number;
  without_result?: number;
  /** SOFT TR 4.16.3: the closing time (epoch ms) before and after the draw. */
  previous_closing_time_ms?: number | null;
  closing_time_ms?: number | null;
  /** Classes starting the same minute (SOFT TA till TR 6.5.1). */
  warnings?: StartClashWith[];
}

export interface StartListEntry {
  id: string;
  name: string;
  club: string | null;
  card_number: number | null;
  /** Epoch ms; null = not drawn. */
  start_time_ms: number | null;
  /** Seeding group (1 = strongest, SOFT TR 7.4.5); null = unseeded. */
  seed_group: number | null;
  /** Bib (startnummer, SOFT TR 7.5.4); null = none. */
  bib: string | null;
  /** Why the start is what it is: set by hand or from a missing start,
   * placed as a late entrant, in a pursuit's restart block; null = none. */
  marker: 'new_time' | 'late_entrant' | 'restart' | null;
}

export interface LottningResponse {
  class: {
    id: string;
    name: string;
    /** Epoch ms. */
    first_start_ms: number | null;
    start_interval_sec: number | null;
    max_time_sec: number | null;
    class_kind?: ClassKind | null;
    /** SOFT TA till TR 7.4.4: the class's interval, else the distance's norm. */
    suggested_interval_sec?: number | null;
    /** SOFT TR 7.4.2: free start time banned (false while the kind is
     * unconfirmed or the level unset). */
    free_start_banned?: boolean | null;
    free_start_required?: boolean | null;
    start_method?: StartMethod | null;
    /** Named runners of the class without a start time. */
    without_start_time?: number;
    /** SOFT TR 7.5.4: bib numbering, start place and course length. */
    bib_prefix: string | null;
    bib_base: number | null;
    start_name: string | null;
    course_length_m: number | null;
  };
  start_list: StartListEntry[];
  /** Stored seeding groups of every runner in the class, drawn or not. */
  seeding: Array<{ id: string; seed_group: number }>;
  /** Previous-stage results stored for the class's runners (pursuit). */
  previous_results: { results: number; ok: number };
}

/** POST /api/competitions/:id/lottning/:classId — draw start times for a class.
 * Returns { drawn: N } where N is the number of competitors assigned times. */
export function postLottning(
  competitionId: string,
  classId: string,
  body: LottningBody
): Promise<LottningResult> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/lottning/${encodeURIComponent(classId)}`,
    { method: 'POST', body }
  );
}

/** PUT …/lottning/:classId/seeding — the class's seeding groups, competitor
 * ids per group, strongest first (SOFT TR 7.4.5). Replaces the old groups. */
export function putSeeding(
  competitionId: string,
  classId: string,
  groups: string[][]
): Promise<{ seeded: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/lottning/${encodeURIComponent(classId)}/seeding`,
    { method: 'PUT', body: { groups } }
  );
}

/** POST …/lottning/:classId/bibs — number the class's bibs from the base in
 * start order and store the numbering on the class (SOFT TR 7.5.4). 409
 * bib_taken when a bib belongs to a runner in another class. */
export function postBibs(
  competitionId: string,
  classId: string,
  body: { bib_prefix: string | null; bib_base: number }
): Promise<{ numbered: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/lottning/${encodeURIComponent(classId)}/bibs`,
    { method: 'POST', body }
  );
}

/** GET /api/competitions/:id/lottning/:classId — fetch the current start list
 * for a class, sorted by start_time_ms ascending. */
export function getLottning(competitionId: string, classId: string): Promise<LottningResponse> {
  return apiFetch<LottningResponse>(
    `/api/competitions/${encodeURIComponent(competitionId)}/lottning/${encodeURIComponent(classId)}`
  );
}

/** PATCH /api/competitions/:id/classes/:classId — update class settings
 * (name, max_time_sec, no_timing, start_method). The client only consumes it. */
export function patchClass(
  competitionId: string,
  classId: string,
  body: {
    name?: string;
    maxTimeSec?: number | null;
    no_timing?: boolean;
    start_method?: StartMethod;
    start_name?: string | null;
    /** ADR-0019: the class guesses (false: a fika class) and names its
     * largest deviation; 409 race_started once the race has started. */
    guesses?: boolean;
    counts_worst?: boolean;
    /** Refused with 409 class_has_results unless the server still offers it. */
    only_if_offered?: boolean;
  }
): Promise<{ ok: true }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/classes/${encodeURIComponent(classId)}`,
    { method: 'PATCH', body }
  );
}

/** PATCH /api/competitions/:id/competitors/:competitorId/start-time —
 * update a competitor's individual start_time_ms (epoch ms, null clears;
 * per-runner edit). Returns the updated competitor. */
export function patchCompetitorStartTime(
  competitionId: string,
  competitorId: string,
  startTimeMs: number | null
): Promise<CompetitorDTO> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/competitors/${encodeURIComponent(competitorId)}/start-time`,
    { method: 'PATCH', body: { start_time_ms: startTimeMs } }
  );
}

/** One runner without a start (GET …/missing-starts).
 * Times are epoch ms; shown on the competition clock (clock_offset_min). */
export interface MissingStartItem {
  competitor_id: string;
  name: string;
  club: string | null;
  class_id: string;
  class_name: string;
  card_number: number | null;
  status: string;
  check_ms: number | null;
  suggested_start_ms: number | null;
  finish_ms: number;
}

/** The day's check → start numbers + the runners without a start. */
export interface MissingStartsResponse {
  n: number;
  median_ms: number | null;
  mean_ms: number | null;
  offset_ms: number;
  /** The competition clock's UTC offset in minutes (ADR-0009). */
  clock_offset_min: number;
  items: MissingStartItem[];
}

/** GET /api/competitions/:id/missing-starts. */
export function listMissingStarts(competitionId: string): Promise<MissingStartsResponse> {
  // Shown on the public results screen too.
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/missing-starts`, {
    accessRedirect: false,
  });
}

/** POST /api/competitions/:id/missing-starts/apply — all or nothing. */
export function applyMissingStarts(
  competitionId: string,
  items: Array<{ competitor_id: string; start_time_ms: number }>
): Promise<{ updated: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/missing-starts/apply`, {
    method: 'POST',
    body: { items },
  });
}

/** One runner in a "Kontroll inför tävlingen" list (GET …/pre-race-check). */
export interface PreRaceRunner {
  competitor_id: string;
  name: string;
  club: string | null;
  class_id: string;
  class_name: string;
  card_number: number | null;
}

/** What is still wrong before the first start (edge projection/preRaceCheck.ts). */
export interface PreRaceCheck {
  no_card: PreRaceRunner[];
  /** `free_start_offer`: "Fri start" may be set from Kontroll (nothing of the class can be rescored). */
  no_start_time: Array<PreRaceRunner & { free_start_offer: boolean }>;
  /** Classes whose stored start choice the rules now refuse (ADR-0012). */
  start_choice_conflicts: PreRaceStartChoiceConflict[];
  no_club: PreRaceRunner[];
  no_name: PreRaceRunner[];
  card_too_small: Array<PreRaceRunner & { capacity: number; controls: number }>;
  /** Soft warning: the course fits, but splits after `timed` are missing. */
  splits_missing: Array<PreRaceRunner & { timed: number; controls: number }>;
  classes_without_course: Array<{ class_id: string; class_name: string; runners: number }>;
  /** SOFT TA till TR 6.5.1 / TR 7.5.3: two classes on one course starting
   * the same minute (HH:MM); the first-control list is a warning. */
  start_clashes: PreRaceStartClash[];
  first_control_clashes: PreRaceStartClash[];
}

export interface PreRaceStartChoiceConflict {
  class_id: string;
  class_name: string;
  runners: number;
  reason: 'free_start_forbidden' | 'free_start_required';
  free_start_offer: boolean;
}

export interface PreRaceStartClash {
  class_id: string;
  class_name: string;
  other_class_id: string;
  other_class_name: string;
  minutes: string[];
}

/** One runner's projected state (GET …/runner-status). */
export interface RunnerStatus {
  competitor_id: string;
  status: 'PEND' | 'OK' | 'MP' | 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX';
  manual_status: 'DNF' | 'DNS' | 'DQ' | 'CANCEL' | 'MAX' | 'MP' | null;
  missing_start: boolean;
}

/** GET /api/competitions/:id/runner-status — each runner's projected state
 * for the Anmälda status filters. */
export function getRunnerStatus(competitionId: string): Promise<{ runners: RunnerStatus[] }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/runner-status`);
}

/** GET /api/competitions/:id/pre-race-check. */
export function getPreRaceCheck(competitionId: string): Promise<PreRaceCheck> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/pre-race-check`);
}

// ---------------------------------------------------------------------------
// Start-time history and undo (routes/startTimes.ts; ADR-0011 rule 2)
// ---------------------------------------------------------------------------

export type StartTimeCause =
  | 'draw'
  | 'late_entrants'
  | 'manual'
  | 'missing_starts'
  | 'start_list_import'
  | 'clock_shift'
  | 'undo';

/** One start_times_set event: what changed start times, newest first. */
export interface StartTimeHistoryItem {
  node_id: string;
  local_seq: number;
  /** Epoch ms of the change. */
  at_ms: number;
  cause: StartTimeCause;
  /** The class drawn, or null for a change across classes. */
  class_id: string | null;
  /** How many runners' start times it changed. */
  changed: number;
  /** How many card numbers and bibs it changed with them (a start-list
   * import and its undo). */
  cards: number;
  bibs: number;
  undone: boolean;
}

/** GET …/start-times/history — the latest 50 changes, newest first. */
export function getStartTimeHistory(
  competitionId: string
): Promise<{ items: StartTimeHistoryItem[] }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/start-times/history`);
}

/** POST …/start-times/undo — puts back the start times one change replaced
 * (and the card numbers and bibs of a start-list import), all or nothing.
 * 409 with competitor_ids: start_changed_since, card_changed_since,
 * bib_changed_since, card_taken, bib_taken, has_result (a runner has read
 * out with the card the import gave); 409 already_undone,
 * grid_changed_since, clock_shift_not_undoable; 404 when it is gone. */
export function undoStartTimes(
  competitionId: string,
  ref: { node_id: string; local_seq: number }
): Promise<{ local_seq: number | null; changed: number; cards: number; bibs: number }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/start-times/undo`, {
    method: 'POST',
    body: ref,
  });
}

// ---------------------------------------------------------------------------
// "Gissa din tid" (ADR-0019) — the desk; staff routes
// ---------------------------------------------------------------------------

export interface GuessDesk {
  competitor: {
    id: string;
    name: string;
    club: string | null;
    class_name: string;
    /** False: the competition is not in the guess form. */
    guesses: boolean;
    /** A fika guest: guesses a number of portions, in *_count. */
    fika?: true;
  } | null;
  guess_ms: number | null;
  /** The pre-guess from outside, a suggestion only; null once a guess exists. */
  draft_ms: number | null;
  /** The same two for a fika guest. */
  fika_count?: number | null;
  draft_count?: number | null;
}

export interface GuessRunner {
  competitor_id: string;
  name: string;
  club: string | null;
  class_id: string;
  class_name: string;
  card_number: number | null;
  /** The guess in force, or null. */
  guess_ms: number | null;
  /** Until there is a guess: the web pre-guess and when it came in. */
  draft: { guess_ms?: number; fika_count?: number; at_ms: number | null } | null;
  /** A fika guest: guess_ms is null, the guess is a count. */
  fika?: true;
  fika_count?: number | null;
}

export interface GuessRef {
  node_id: string;
  local_seq: number;
}

const guessBase = (competitionId: string) =>
  `/api/competitions/${encodeURIComponent(competitionId)}`;

/** GET …/guess-desk?card=N — the card's runner, the guess and the draft. */
export function getGuessDesk(competitionId: string, card: number): Promise<GuessDesk> {
  return apiFetch(`${guessBase(competitionId)}/guess-desk`, { query: { card } });
}

/** GET …/guess-entrants — public: the runners of the guessing classes,
 * names through publicIdentity(). */
export function getGuessEntrants(competitionId: string): Promise<GuessEntrantDTO[]> {
  return apiFetch(`${guessBase(competitionId)}/guess-entrants`);
}

/** GET …/guesses — every runner in a guessing class with the guess in force. */
export function getGuesses(competitionId: string): Promise<{ runners: GuessRunner[] }> {
  return apiFetch(`${guessBase(competitionId)}/guesses`);
}

/** POST …/guesses — 409 not_guessing, 409 guess_locked after the start. */
export function postGuess(
  competitionId: string,
  body: { competitor_id: string } & ({ guess_ms: number } | { fika_count: number })
): Promise<GuessRef> {
  return apiFetch(`${guessBase(competitionId)}/guesses`, { method: 'POST', body });
}

/** POST …/guess-slip — prints the runner's guess on a slip with nothing
 * that names them. The same guess within a minute prints nothing unless
 * `again`. 409 no_guess, race_started, printing_off; 503 printer errors. */
export function printGuessSlip(
  competitionId: string,
  competitorId: string,
  again = false
): Promise<{ printed: boolean }> {
  return apiFetch(`${guessBase(competitionId)}/guess-slip`, {
    method: 'POST',
    body: { competitor_id: competitorId, ...(again ? { again: true } : {}) },
  });
}

/** POST …/guesses/undo — takes back the latest guess; returns the one now in
 * force. 409 stale_undo when it is not the latest. */
export function undoGuess(
  competitionId: string,
  ref: GuessRef
): Promise<GuessRef & { guess_ms?: number | null; fika_count?: number | null }> {
  return apiFetch(`${guessBase(competitionId)}/guesses/undo`, { method: 'POST', body: ref });
}

/** POST …/common-start — every class gets start method start time and
 * every runner this start; again with a new time moves it. 409
 * not_guess_time for a standard competition. */
export function postCommonStart(
  competitionId: string,
  startTimeMs: number,
  replacesStartMs?: number
): Promise<{ planned_start_ms: number; changed: number }> {
  return apiFetch(`${guessBase(competitionId)}/common-start`, {
    method: 'POST',
    body: { start_time_ms: startTimeMs, replaces_start_ms: replacesStartMs },
  });
}

/** GET …/guess-results — public: each class ranked by the deviation from
 * the guess; until results_revealed only who has finished and who is out.
 * Read again on a message on results:<id>. */
export function getGuessResults(competitionId: string): Promise<GuessResultsDTO> {
  return apiFetch(`${guessBase(competitionId)}/guess-results`);
}

/** GET …/guess-results/full — staff: the results, never hidden, for the
 * prize-giving. */
export function getGuessResultsFull(competitionId: string): Promise<GuessResultsDTO> {
  return apiFetch(`${guessBase(competitionId)}/guess-results/full`);
}

/** GET …/fika-board — public; not broadcast, so read it again now and then. */
export function getFikaBoard(competitionId: string): Promise<FikaBoardDTO> {
  return apiFetch(`${guessBase(competitionId)}/fika-board`);
}

/** POST …/fika — one more portion for a fika guest; 409 not_fika_guest. */
export function postFika(
  competitionId: string,
  body: { competitor_id: string; item: FikaItem }
): Promise<GuessRef> {
  return apiFetch(`${guessBase(competitionId)}/fika`, { method: 'POST', body });
}

/** POST …/fika/undo — takes that portion back; 409 already_undone. */
export function undoFika(competitionId: string, ref: GuessRef): Promise<unknown> {
  return apiFetch(`${guessBase(competitionId)}/fika/undo`, { method: 'POST', body: ref });
}

/** GET …/prognos — the staff prognosis page (Eventor-based estimates). */
export function getPrognos(competitionId: string): Promise<PrognosDTO> {
  return apiFetch(`${guessBase(competitionId)}/prognos`);
}

/** GET …/prognos/fika — staff: the fika guests' paces and the start. The
 * desk's board is public, so a missing code does not send it away. */
export function getFikaPaces(competitionId: string): Promise<FikaPacesDTO> {
  return apiFetch(`${guessBase(competitionId)}/prognos/fika`, { accessRedirect: false });
}

/** POST …/prognos/fetch — fetch from Eventor in the background; 503 eventor_no_key. */
export function fetchPrognos(competitionId: string): Promise<{ started: boolean }> {
  return apiFetch(`${guessBase(competitionId)}/prognos/fetch`, { method: 'POST', body: {} });
}

// ---------------------------------------------------------------------------
// Eventor push
// ---------------------------------------------------------------------------

export function postEventorPushResults(competitionId: string): Promise<{ url: string }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/eventor/push-results`, {
    method: 'POST',
    body: {},
  });
}

export function postEventorPushStartlist(competitionId: string): Promise<{ url: string }> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/eventor/push-startlist`, {
    method: 'POST',
    body: {},
  });
}

// ---------------------------------------------------------------------------
// Sessions (active competition pointer + bridge reconnect)
// ---------------------------------------------------------------------------

// The layout polls these, one request of each at a time: one that hangs must end.
const POLL_TIMEOUT_MS = 5000;

export function getActiveCompetition(): Promise<{ competition_id: string | null }> {
  return apiFetch('/api/sessions/active-competition', {
    signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
  });
}

export function setActiveCompetition(competitionId: string): Promise<{ competition_id: string }> {
  return apiFetch('/api/sessions/active-competition', {
    method: 'POST',
    body: { competition_id: competitionId },
    signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
  });
}

/** Take the readers only if no competition has them; answers who has them. */
export function claimActiveCompetition(competitionId: string): Promise<{ competition_id: string }> {
  return apiFetch('/api/sessions/active-competition', {
    method: 'POST',
    body: { competition_id: competitionId, only_if_unset: true },
    signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
  });
}

export function reconnectBridge(): Promise<{ status: string }> {
  return apiFetch('/api/sessions/reconnect-bridge', { method: 'POST' });
}

export function getBridgeStatus(): Promise<{ state: 'opening' | 'open' | 'closed' | 'error' }> {
  return apiFetch('/api/bridge/status', { signal: AbortSignal.timeout(POLL_TIMEOUT_MS) });
}

// ---------------------------------------------------------------------------
// Checkunit snapshot (kvar-i-skogen)
// ---------------------------------------------------------------------------

export interface CheckunitSnapshotResult {
  /** SI card numbers read from the check-unit backup memory (started). */
  cardNumbers: number[];
  /** SI card numbers that have physically returned (card_read with finish
   * punch). NOT based on computed status — only physical finish reads. */
  returnedCardNumbers: number[];
  /** True when the check-unit's backup memory wrapped around (older records
   * may be missing). The UI warns the operator when this flag is set. */
  overflow: boolean;
  /** Total number of card numbers returned (convenience field). */
  readCount: number;
  // The fields below come from the in-forest list. All optional: an older
  // edge omits them.
  /** Where each card was seen, by card number. */
  sources?: Record<
    string,
    Array<{ kind: 'checkunit' } | { kind: 'radio'; code: number } | { kind: 'read' }>
  >;
  /** Seen by radio or a read but not at the check. */
  noCheckCardNumbers?: number[];
  /** Out by a hand-set status; not in returnedCardNumbers. */
  outCardNumbers?: number[];
  /** 'read' = just read; 'stored' = an earlier read; 'unavailable' = no check-unit read at all. */
  checkunit?: 'read' | 'stored' | 'unavailable';
  updated?: {
    checkunit_read_at_ms: number | null;
    radio_enabled: boolean;
    radio_last_punch_at_ms: number | null;
    roc_last_success_at: number | null;
  };
}

/** POST /api/competitions/:id/checkunit/snapshot
 * Reads the BSF8 check-unit backup memory via the active SI bridge reader.
 * Optional `reader` query param selects which reader to use when multiple are
 * connected (defaults to the first available reader). */
export function postCheckunitSnapshot(
  competitionId: string,
  opts: { reader?: string } = {}
): Promise<CheckunitSnapshotResult> {
  const query: Record<string, string> = {};
  if (opts.reader !== undefined) query['reader'] = opts.reader;
  return apiFetch<CheckunitSnapshotResult>(
    `/api/competitions/${encodeURIComponent(competitionId)}/checkunit/snapshot`,
    { method: 'POST', body: {}, ...(Object.keys(query).length > 0 ? { query } : {}) }
  );
}

// ---------------------------------------------------------------------------
// Control clocks (edge routes/stationClock.ts)
// ---------------------------------------------------------------------------

/** A check or set of a control's clock. Offsets are the station minus the
 * competition clock at `clock_offset_min`; `at_ms` is when it was recorded. */
export type StationClockEntry = {
  /** Null when a set lost track of the unit (outcome 'unknown'). */
  station_code: number | null;
  /** The unit: absent in entries recorded before LooL read it, null when
   * the station gave no more. `mode` is the raw mode byte. */
  serial_number?: number | null;
  mode?: number | null;
  offset_ms: number | null;
  uncertainty_ms: number | null;
  clock_offset_min: number;
  at_ms: number;
} & (
  | { event_type: 'station_clock_checked' }
  | {
      event_type: 'station_clock_set';
      offset_before_ms: number | null;
      /** Another unit laid on during the set: it too may have taken the time. */
      found_serial_number?: number;
      found_station_code?: number | null;
      /** 'unverified': confirmed, not read back; 'unknown': not confirmed. */
      outcome: 'set' | 'unverified' | 'unknown';
    }
);

/** A new round: checks and sets before it are earlier. */
export interface StationClockRound {
  event_type: 'station_clock_round_started';
  at_ms: number;
}

export function listStationClocks(competitionId: string): Promise<{
  /** Oldest first, rounds among them. */
  entries: (StationClockEntry | StationClockRound)[];
  clock_offset_min: number;
  /** The codes on the competition's courses, each once, in order. */
  course_controls: number[];
  /** The edge's clock as it answered: entries are timed by it. */
  now_ms?: number;
}> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/station-clock`);
}

/** Start a new round of setting the control clocks. */
export function startStationClockRound(competitionId: string): Promise<StationClockRound> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/station-clock/round`, {
    method: 'POST',
    body: {},
  });
}

/** Read (check) or set the clock of the control lying on the reader; a set
 * with `expect` writes only to that unit, at that competition clock. `reader_mode_unknown`: the
 * reader may still forward to the control. `clock_offset_min_now`: the
 * competition clock after the operation (it may have moved meanwhile). */
export function postStationClock(
  competitionId: string,
  action: 'check' | 'set',
  expect?: { serial: number; clockOffsetMin: number }
): Promise<StationClockEntry & { reader_mode_unknown: boolean; clock_offset_min_now?: number }> {
  return apiFetch(
    `/api/competitions/${encodeURIComponent(competitionId)}/station-clock/${action}`,
    {
      method: 'POST',
      body: expect
        ? { expect_serial: expect.serial, expect_clock_offset_min: expect.clockOffsetMin }
        : {},
    }
  );
}

/** Which unit lies on the reader and its offset. `doneSerials`: units set
 * this run; the edge records the read of one whose clock no longer agrees,
 * and then answers with the entry (event_type, at_ms, clock_offset_min_now). */
export function probeStationClock(
  competitionId: string,
  doneSerials: number[] = []
): Promise<{
  event_type?: 'station_clock_checked';
  at_ms?: number;
  clock_offset_min_now?: number;
  station_code: number;
  serial_number: number;
  mode: number;
  /** Null: the unit answered, but its clock cannot be read. */
  offset_ms: number | null;
  uncertainty_ms: number | null;
  clock_offset_min: number;
  reader_mode_unknown: boolean;
}> {
  return apiFetch(`/api/competitions/${encodeURIComponent(competitionId)}/station-clock/probe`, {
    method: 'POST',
    body: { done_serials: doneSerials },
  });
}

// ---------------------------------------------------------------------------
// Event codes — admin surface
// ---------------------------------------------------------------------------

export interface EventCodeSummary {
  /** UUID of the event code row. */
  id: string;
  /** Masked preview, e.g. `sän****27`. Full plaintext NEVER returned by GET. */
  masked_code: string;
  /** Epoch ms when this code expires. */
  expires_at_ms: number;
  /** Epoch ms when the operator revoked this code; null = still active. */
  revoked_at_ms: number | null;
  /** What the code may do (ADR-0007). */
  role: EventCodeRole;
}

/** registration: walk-up, entries, card binds, hired cards, readout;
 * secretariat: also results, timing, the draw and settings. */
export type EventCodeRole = 'registration' | 'secretariat';

export interface GeneratedEventCode {
  id: string;
  /** Full plaintext code — returned ONCE at generation time only. */
  code: string;
  role: EventCodeRole;
  expires_at_ms: number;
}

/** POST /api/competitions/:id/event-codes — generate a fresh code.
 * Returns the plaintext code exactly once; re-fetching is not possible. */
export function generateEventCode(
  competitionId: string,
  role: EventCodeRole
): Promise<GeneratedEventCode> {
  return apiFetch<GeneratedEventCode>(
    `/api/competitions/${encodeURIComponent(competitionId)}/event-codes`,
    { method: 'POST', body: { role } }
  );
}

/** GET /api/competitions/:id/event-codes — list masked codes for the competition. */
export function listEventCodes(competitionId: string): Promise<{ codes: EventCodeSummary[] }> {
  return apiFetch<{ codes: EventCodeSummary[] }>(
    `/api/competitions/${encodeURIComponent(competitionId)}/event-codes`
  );
}

/** POST /api/competitions/:id/event-codes/:codeId/revoke — revoke an active code. */
export function revokeEventCode(competitionId: string, codeId: string): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>(
    `/api/competitions/${encodeURIComponent(competitionId)}/event-codes/${encodeURIComponent(codeId)}/revoke`,
    { method: 'POST', body: {} }
  );
}

// ---------------------------------------------------------------------------
// Liveresultat credentials (SOFT TR 7.7.1). The password is write-only: the
// API answers with has_password, never the password.
// ---------------------------------------------------------------------------

export interface LiveresultatCredentials {
  liveresultat_id: string | null;
  has_password: boolean;
}

/** The competition as Liveresultat has it. */
export interface LiveresultatEvent {
  name: string;
  is_public: boolean;
}

export interface LiveresultatStatus {
  lastSuccessAt: number | null;
  lastError: string | null;
}

function liveresultatUrl(competitionId: string, what = 'credentials'): string {
  return `/api/competitions/${encodeURIComponent(competitionId)}/liveresultat/${what}`;
}

/** Create the competition on Liveresultat and link it; pushing starts. */
export function createLiveresultat(
  competitionId: string,
  email: string,
  isPublic: boolean
): Promise<LiveresultatCredentials> {
  return apiFetch<LiveresultatCredentials>(liveresultatUrl(competitionId, 'create'), {
    method: 'POST',
    body: { email, is_public: isPublic },
  });
}

export function getLiveresultatEvent(competitionId: string): Promise<LiveresultatEvent> {
  return apiFetch<LiveresultatEvent>(liveresultatUrl(competitionId, 'event'));
}

export function setLiveresultatPublic(
  competitionId: string,
  isPublic: boolean
): Promise<LiveresultatEvent> {
  return apiFetch<LiveresultatEvent>(liveresultatUrl(competitionId, 'event'), {
    method: 'PATCH',
    body: { is_public: isPublic },
  });
}

export function getLiveresultatStatus(competitionId: string): Promise<LiveresultatStatus> {
  return apiFetch<LiveresultatStatus>(liveresultatUrl(competitionId, 'status'));
}

export function pushLiveresultat(competitionId: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(liveresultatUrl(competitionId, 'push'), {
    method: 'POST',
    body: {},
  });
}

/** The organizer's page; the address holds the password. */
export function getLiveresultatAdminLink(competitionId: string): Promise<{ url: string }> {
  return apiFetch<{ url: string }>(liveresultatUrl(competitionId, 'admin-link'), {
    method: 'POST',
    body: {},
  });
}

export function getLiveresultatCredentials(
  competitionId: string
): Promise<LiveresultatCredentials> {
  return apiFetch<LiveresultatCredentials>(liveresultatUrl(competitionId));
}

/** Set the id and password; the server then starts pushing. */
export function setLiveresultatCredentials(
  competitionId: string,
  liveresultatId: string,
  password: string
): Promise<LiveresultatCredentials> {
  return apiFetch<LiveresultatCredentials>(liveresultatUrl(competitionId), {
    method: 'PATCH',
    body: { liveresultat_id: liveresultatId, liveresultat_pwd: password },
  });
}

/** Clear both; pushing stops. */
export function clearLiveresultatCredentials(
  competitionId: string
): Promise<LiveresultatCredentials> {
  return apiFetch<LiveresultatCredentials>(liveresultatUrl(competitionId), { method: 'DELETE' });
}

// ---------------------------------------------------------------------------
// Radio controls (ROC input + watchdog).
// ---------------------------------------------------------------------------

/** GET /api/competitions/:id/radio/status */
export function getRadioStatus(competitionId: string): Promise<RadioStatus> {
  return apiFetch<RadioStatus>(
    `/api/competitions/${encodeURIComponent(competitionId)}/radio/status`
  );
}

/** PATCH /api/competitions/:id/radio/settings — answers with the new status. */
export function setRadioSettings(
  competitionId: string,
  body: {
    enabled?: boolean;
    roc_competition_id?: string | null;
    start_id?: number | null;
    radio_controls?: number[];
    start_codes?: number[];
    check_codes?: number[];
    finish_codes?: number[];
  }
): Promise<RadioStatus> {
  return apiFetch<RadioStatus>(
    `/api/competitions/${encodeURIComponent(competitionId)}/radio/settings`,
    { method: 'PATCH', body }
  );
}

/** POST /access — authenticate with an event code; sets a signed HttpOnly cookie. */
export function postAccess(competitionId: string, code: string): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>('/access', {
    method: 'POST',
    body: { competition_id: competitionId, code },
  });
}

// ---------------------------------------------------------------------------
// Dev — Simulate read (gated by LOOL_DEV=1 server-side)
// ---------------------------------------------------------------------------

export interface SimulateReadPayload {
  competition_id: string;
  card_number: number;
  card_type: string;
  punches: Array<{ control_code: number; time_ms: number | null }>;
}

export function devSimulateRead(payload: SimulateReadPayload): Promise<unknown> {
  return apiFetch('/api/__dev/simulate-read', { method: 'POST', body: payload });
}
