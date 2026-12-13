// Authored for lool. Not ported from upstream.
//
// NDJSON event types re-exported from @lool-ing/sportident — intentional
// drift-prevention per
// §"shared-types/src/events.ts". The reader-layer NDJSON contract IS the
// contract that the SQLite `events.payload` stores, so the type
// surface is shared rather than duplicated. This may add
// event types (e.g. `card_bound`, `manual_dnf`) alongside; the reader-layer
// types remain frozen and exported through this module.
//
// Snake_case at the I/O boundary is already locked in the
// upstream reader-layer types — no transform needed here.
//
// EVENT_SCHEMA_VERSION is a runtime const that downstream consumers pin
// against (e.g. WS hello message includes `event_schema_version`, refuses
// to subscribe if it disagrees). It's deliberately separate from
// `NdjsonBase.schema_version: 1` (the literal-type discriminator on every
// event) so non-event payloads can also pin to the same major version.

import type { NdjsonPunch } from '@lool-ing/sportident';

export type {
  NdjsonEvent,
  NdjsonBase,
  CardType,
  HalfDayClock,
  NdjsonPunch,
  ConnectionChangedEvent,
  CardInsertedEvent,
  CardReadEvent,
  CardRemovedEvent,
  FrameErrorEvent,
} from '@lool-ing/sportident';

/** A stored `card_read` punch. SI5 punches 31-36 are code only: the time
 * fields are null, not 0 (which would read as a real punch at midnight). */
export type StoredPunch = Omit<NdjsonPunch, 'seconds_in_half_day' | 'half_day'> & {
  seconds_in_half_day: number | null;
  half_day: 0 | 1 | null;
};

/** Bumped when the NDJSON event shape changes incompatibly. Pinned at 1
 * for reader-layer + v1. */
export const EVENT_SCHEMA_VERSION = 1 as const;
