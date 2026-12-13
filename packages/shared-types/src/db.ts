// Authored for lool. Not ported from upstream.
//
// Plain DTO interfaces describing the REST/WS wire shape (snake_case) for
// the subset of schema tables that do NOT yet have a Zod schema in dtos.ts. `packages/shared-types/` is a pure DTO
// package — zero upward imports from `apps/`, zero `drizzle-orm` import.
// Drizzle row types live in `apps/edge/src/db/types.ts`. apps/edge is
// responsible for mapping internal rows to these DTOs at response
// boundaries.
//
// Class / Course / CourseControl / Club moved to Zod schemas (see
// dtos.ts). EventDTO + ControlDTO stay here as plain interfaces; the events
// projection + control management (later) will lift them
// when they need server-side validation.
//
// Notes:
// - shared-types is a publishable DTO package, no upward apps/ imports
// - snake_case at the I/O boundary
// - zero upward apps/ imports, zero drizzle-orm import

/** Event row as exposed over REST. Mirrors the Drizzle `events` table.
 * `payload` is `unknown` here because the discriminated EventPayload
 * union lives in apps/edge/src/db/schema.ts (boundary); consumers
 * narrow the type via the `event_type` discriminator. */
export interface EventDTO {
  node_id: string;
  local_seq: number;
  competition_id: string | null;
  event_type: string;
  event_time_ms: number;
  recorded_at_ms: number;
  payload: unknown;
  /** How the event came in: EVENT_SOURCES in apps/edge/src/db/schema.ts. */
  source: string;
  /** 'local' (operator machine), an event code's id, or null (no person). */
  actor: string | null;
}

/** Control row — physical SI control box record. Not wired to a
 * CRUD route for controls (they are auto-created as side effect of course
 * imports); this DTO exists for future use. */
export interface ControlDTO {
  id: string;
  competition_id: string;
  code: number;
}
