// Authored for lool. Not ported from upstream.
//
// Builds the events.payload column body for `card_read` events. It carries the
// same decoded fields as `NdjsonEmitter.card_read` (@lool-ing/sportident,
// src/output/ndjson.ts). `raw` is the sanitized capture stored here only; the
// NDJSON's `raw_pages` is unsanitized and is never stored.
//
// The prior stub dropped
// start/finish/check/clear/card_holder/punch_count, so the reducer then
// reasoned "start = punch with code=1 OR 4" — wrong, because those special
// codes are control-station punches in the reader layer's surface, not start/finish
// events. This helper produces the FULL CardReadEvent shape so the reducer reads
// `payload.start` / `payload.finish` directly with no punch-code guessing.
//
// T-PAYLOAD-DRIFT mitigation: the return type is the schema's `card_read`
// discriminated union arm (Extract<EventPayload, { event_type: 'card_read' }>),
// which in turn imports `StoredPunch` + `HalfDayClock` from @lool-ing/sportident.
// Any future field rename / removal in the reader layer's types surfaces here as a TS
// compile error.
//
// Notes:
// - full CardReadEvent shape — top-level start/finish/check/clear, card_holder, punch_count
// - @lool-ing/sportident, src/output/ndjson.ts (primary source of truth:
//   toHalfDayClock, the emitter body and its top-level field assignment)
// - card_read payload shape preserved end-to-end
// - plus `raw`: the fetched pages with the personal ranges zeroed, kept only
//   when a fresh decode of them finds the same race fields
//   (docs/raw-card-pages.md, ADR-0006)

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BaseSiCard, RawLayout } from '@lool-ing/sportident';
import {
  RAW_BLOCK_SIZE,
  RAW_LAYOUTS,
  VERSION as SPORTIDENT_VERSION,
  dayOfWeekFromRaw,
  decodeRawPages,
  toHalfDayClock,
} from '@lool-ing/sportident';
import type { StoredPunch } from '@lool-ing/shared-types';
import type { EventPayload } from '../db/schema.ts';
import { cardTypeFromNumber } from './cardType.ts';

/** The events.payload union arm produced for `card_read` events. */
export type CardReadPayload = Extract<EventPayload, { event_type: 'card_read' }>;

/** Optional fields carried by ModernSiCard / SiCard5 instances but not present
 * on BaseSiCard's static surface. Matches NdjsonEmitter's `WithCounts` cast in
 * @lool-ing/sportident's src/output/ndjson.ts. */
type WithExtras = BaseSiCard & {
  punchCount?: number;
};

/**
 * Construct a `card_read` events.payload body from a reader-layer BaseSiCard.
 *
 * The returned shape omits NdjsonEmitter's `_base()` fields
 * (schema_version, ts_ms, device_path, device_serial) — those are NDJSON-
 * stream specific. The events row already carries equivalent metadata
 * (recorded_at_ms, node_id) via its outer columns. The discriminant
 * `event_type: 'card_read'` is included so the EventPayload union narrows.
 *
 * Drift detection: the return type is the schema's `card_read` union arm
 * which imports HalfDayClock + StoredPunch from @lool-ing/sportident. A field
 * rename in reader-layer fails the assignment at TS-compile time
 * (T-PAYLOAD-DRIFT mitigation).
 */
export function buildCardReadPayload(card: BaseSiCard): CardReadPayload {
  const raceResult = card.raceResult;
  const c = card as WithExtras;
  const punches: StoredPunch[] = (raceResult.punches ?? []).map((p) => {
    const clock = toHalfDayClock(p.time);
    // SI5 punches 31-36 are code only: keep the code, store no time.
    return {
      code: p.code,
      seconds_in_half_day: clock?.seconds_in_half_day ?? null,
      half_day: clock?.half_day ?? null,
      // The day stands on its own: a punch without a valid time keeps it.
      weekday: p.weekdayRaw === undefined ? null : dayOfWeekFromRaw(p.weekdayRaw),
      ...(p.weekdayRaw !== undefined && { weekday_raw: p.weekdayRaw }),
    };
  });
  const cardNumber = raceResult.cardNumber ?? card.cardNumber;
  const payload: CardReadPayload = {
    event_type: 'card_read',
    card_type: cardTypeFromNumber(cardNumber),
    card_number: cardNumber,
    start: toHalfDayClock(
      raceResult.startTime,
      raceResult.startCode,
      raceResult.startSubsec256,
      raceResult.startWeekdayRaw
    ),
    finish: toHalfDayClock(
      raceResult.finishTime,
      raceResult.finishCode,
      raceResult.finishSubsec256,
      raceResult.finishWeekdayRaw
    ),
    check: toHalfDayClock(
      raceResult.checkTime,
      raceResult.checkCode,
      undefined,
      raceResult.checkWeekdayRaw
    ),
    clear: toHalfDayClock(raceResult.clearTime, undefined, undefined, raceResult.clearWeekdayRaw),
    punch_count: c.punchCount ?? punches.length,
    punches,
    // ADR-0006: no card holder data and no chip UID in the event (bridge
    // keeps the name in memory).
  };
  const startFirst = toHalfDayClock(
    raceResult.startFirstTime,
    raceResult.startFirstCode,
    raceResult.startFirstSubsec256
  );
  if (raceResult.startFirstTime !== undefined) payload.start_first = startFirst;
  const finishFirst = toHalfDayClock(
    raceResult.finishFirstTime,
    raceResult.finishFirstCode,
    raceResult.finishFirstSubsec256
  );
  if (raceResult.finishFirstTime !== undefined) payload.finish_first = finishFirst;
  if (raceResult.batteryDate !== undefined) payload.battery_date = raceResult.batteryDate;
  if (card.cardSeriesByte !== undefined) payload.card_series_byte = card.cardSeriesByte;
  return { ...payload, ...rawPages(card) };
}

/** A stored event as the screens get it: the raw pages stay in the log.
 * Live broadcasts and WebSocket replay both go through here. */
export function withoutRawPages<T extends object>(payload: T): Omit<T, 'raw' | 'raw_dropped'> {
  const rest: Partial<T> & { raw?: unknown; raw_dropped?: unknown } = { ...payload };
  delete rest.raw;
  delete rest.raw_dropped;
  return rest as Omit<T, 'raw' | 'raw_dropped'>;
}

/** Names the mask: first 8 hex characters of the sha256 of the zeroed ranges
 * as `[kind, from, to]`, sorted, in JSON. A changed range is a new id. */
const sanitizerId = (layout: RawLayout): string => {
  const ranges = [...layout.personal]
    .sort((a, b) => a.from - b.from || a.to - b.to)
    .map((r) => [r.kind, r.from, r.to]);
  return createHash('sha256').update(JSON.stringify(ranges)).digest('hex').slice(0, 8);
};

/** Everything the decoder read except the card holder (zeroed on purpose). */
const raceFields = (card: BaseSiCard): unknown => {
  const result = { ...card.raceResult };
  delete result.cardHolder;
  return { result, punchCount: (card as WithExtras).punchCount };
};

/**
 * The fetched pages with the personal ranges zeroed (docs/raw-card-pages.md),
 * or null with a reason. Guard: a fresh decoder reads the zeroed copy and must
 * find every race field the read found. Never throws: the read is stored
 * either way.
 */
function rawPages(card: BaseSiCard): Pick<CardReadPayload, 'raw' | 'raw_dropped'> {
  const type = card.cardType as keyof typeof RAW_LAYOUTS;
  const layout = RAW_LAYOUTS[type] as RawLayout | undefined;
  if (layout?.personalRangesVerified !== true) {
    return { raw: null, raw_dropped: 'layout_not_verified' };
  }
  try {
    const { blocks } = card.rawPages();
    const image = new Array<number | undefined>(0x400).fill(undefined);
    for (const b of blocks) image.splice(b.block * RAW_BLOCK_SIZE, RAW_BLOCK_SIZE, ...b.bytes);
    for (const r of layout.personal) {
      for (let a = r.from; a <= r.to; a++) if (image[a] !== undefined) image[a] = 0;
    }
    const fresh = decodeRawPages({
      cardType: type,
      layout: layout.layout,
      blocks: blocks.map(({ block }) => ({
        block,
        bytes: Uint8Array.from(
          image.slice(block * RAW_BLOCK_SIZE, (block + 1) * RAW_BLOCK_SIZE) as number[]
        ),
      })),
    });
    if (!isDeepStrictEqual(raceFields(fresh), raceFields(card))) {
      // No card number: with a race it is personal data (ADR-0006).
      console.warn(`raw pages dropped: ${type} decodes differently once sanitized`);
      return { raw: null, raw_dropped: 'guard_mismatch' };
    }
    return {
      raw: {
        v: 1,
        card_type: type,
        layout: layout.layout,
        decoder: SPORTIDENT_VERSION,
        sanitizer: sanitizerId(layout),
        blocks: blocks.map(({ block }) => {
          const at = block * RAW_BLOCK_SIZE;
          const bytes = image.slice(at, at + RAW_BLOCK_SIZE) as number[];
          return { block, b64: Buffer.from(bytes).toString('base64') };
        }),
      },
    };
  } catch (err) {
    console.warn(`raw pages dropped: ${type} sanitizer failed (${(err as Error).name})`);
    return { raw: null, raw_dropped: 'sanitizer_error' };
  }
}
