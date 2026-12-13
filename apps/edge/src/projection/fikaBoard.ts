// Authored for lool. Not ported from upstream.
//
// The fika board of a "Gissa din tid" competition (ADR-0019): a joke
// league table for the guests of a fika class, who do not run. Each count
// is a simulated part plus what the staff added by hand. The simulated part
// is a function of the competition, the guest, the item and the clock, so
// every screen shows the same and a reload changes nothing; it never goes
// down. Nothing here touches the real results.

import { FIKA_ITEMS, type FikaBoardDTO, type FikaItem } from '@lool-ing/shared-types';

import type { Event } from '../db/types.ts';
import { UNREAD_DNS_REASON } from '../routes/manual.ts';
import { willStart } from './preRaceCheck.ts';
import type { CompetitorView } from './types.ts';
import type { EventPayload } from '../db/schema.ts';

const BUCKET_MS = 120_000;
const LEAD_MS = 45 * 60_000;
const CHANCE = 0.35;
// The board stops growing six hours after the start: an old one stays cheap.
const MAX_BUCKETS = Math.floor((LEAD_MS + 6 * 3_600_000) / BUCKET_MS);

/** FNV-1a, 32 bits, as a number in [0, 1). */
function unit(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 2 ** 32;
}

/** Portions "eaten" by `now`: one per 120 s since 45 min before the start,
 * up to six hours after it, where the hash of (seed, item, bucket) falls
 * under 0.35. */
export function simulated(
  seed: string,
  item: FikaItem,
  plannedStartMs: number | null,
  nowMs: number
): number {
  if (plannedStartMs === null) return 0;
  const buckets = Math.min(
    Math.floor((nowMs - (plannedStartMs - LEAD_MS)) / BUCKET_MS),
    MAX_BUCKETS
  );
  let n = 0;
  for (let b = 0; b < buckets; b++) if (unit(`${seed}|${item}|${b}`) < CHANCE) n++;
  return n;
}

/** Items added by hand and not undone, by competitor. Folded in write
 * order (local_seq), like the guesses; any input order works. */
export function foldFika(
  events: readonly Event[],
  competitionId: string
): Map<string, Array<{ item: FikaItem; node_id: string; local_seq: number }>> {
  const added = new Map<string, Array<{ item: FikaItem; node_id: string; local_seq: number }>>();
  const inWriteOrder = events.toSorted(
    (a, b) => a.localSeq - b.localSeq || a.nodeId.localeCompare(b.nodeId)
  );
  for (const e of inWriteOrder) {
    if (e.competitionId !== competitionId) continue;
    const p = e.payload as EventPayload;
    if (p.event_type === 'fika_item_added') {
      const list = added.get(p.competitor_id) ?? [];
      list.push({ item: p.item, node_id: e.nodeId, local_seq: e.localSeq });
      added.set(p.competitor_id, list);
    } else if (p.event_type === 'fika_item_undone') {
      const list = added.get(p.competitor_id) ?? [];
      added.set(
        p.competitor_id,
        list.filter((a) => a.node_id !== p.undoes.node_id || a.local_seq !== p.undoes.local_seq)
      );
    }
  }
  return added;
}

/** A guest who has not said no: not Återbud, not set to Ej start by hand.
 * "Ej start" for everyone not read out does not count: a fika guest never
 * reads a card. */
export const comesToFika = (v: CompetitorView | undefined): boolean =>
  v === undefined || willStart(v) || v.manual_dnf_reason === UNREAD_DNS_REASON;

export function fikaBoard(input: {
  competitionId: string;
  plannedStartMs: number | null;
  /** The fika guests, names already through publicIdentity(). */
  guests: ReadonlyArray<{ id: string; name: string }>;
  added: ReadonlyMap<string, ReadonlyArray<{ item: FikaItem }>>;
  nowMs: number;
}): FikaBoardDTO {
  const guests = input.guests.map((g) => {
    const counts = Object.fromEntries(
      FIKA_ITEMS.map((item) => [
        item,
        simulated(`${input.competitionId}|${g.id}`, item, input.plannedStartMs, input.nowMs) +
          (input.added.get(g.id) ?? []).filter((a) => a.item === item).length,
      ])
    ) as Record<FikaItem, number>;
    const total = FIKA_ITEMS.reduce((sum, item) => sum + counts[item], 0);
    return { competitor_id: g.id, name: g.name, counts, total };
  });
  return {
    items: FIKA_ITEMS,
    guests: guests.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'sv')),
  };
}
