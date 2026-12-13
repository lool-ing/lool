// Authored for lool. Not ported from upstream.
//
// The guesses in force (ADR-0019), folded over the event log: each
// guess_set is pushed on the runner's list and a guess_undone takes out the
// guess it names, so the last one left is the guess that counts.

import { and, eq, inArray } from 'drizzle-orm';

import type { DbHandle } from '../db/index.ts';
import type { Event } from '../db/types.ts';
import { events, type EventPayload } from '../db/schema.ts';

type Ref = { node_id: string; local_seq: number };
export type Guess = { guess_ms: number } & Ref;
export type FikaGuess = { fika_count: number } & Ref;

/** Values not undone, by competitor id, oldest first: the last one counts.
 * Folded in write order (local_seq), like the start times: a laptop clock
 * set back must not reorder a guess and its undo. Any input order works. */
function fold<T>(
  events: readonly Event[],
  competitionId: string,
  value: (p: EventPayload) => T | null,
  undoType: 'guess_undone' | 'fika_guess_undone'
): Map<string, Array<T & Ref>> {
  const byCompetitor = new Map<string, Array<T & Ref>>();
  const inWriteOrder = events.toSorted(
    (a, b) => a.localSeq - b.localSeq || a.nodeId.localeCompare(b.nodeId)
  );
  for (const e of inWriteOrder) {
    if (e.competitionId !== competitionId) continue;
    const p = e.payload as EventPayload;
    const set = value(p);
    if (set !== null && 'competitor_id' in p) {
      const list = byCompetitor.get(p.competitor_id!) ?? [];
      list.push({ ...set, node_id: e.nodeId, local_seq: e.localSeq });
      byCompetitor.set(p.competitor_id!, list);
    } else if (p.event_type === undoType) {
      const list = byCompetitor.get(p.competitor_id) ?? [];
      byCompetitor.set(
        p.competitor_id,
        list.filter((g) => g.node_id !== p.undoes.node_id || g.local_seq !== p.undoes.local_seq)
      );
    }
  }
  return byCompetitor;
}

export const foldGuesses = (events: readonly Event[], competitionId: string) =>
  fold(
    events,
    competitionId,
    (p) => (p.event_type === 'guess_set' ? { guess_ms: p.guess_ms } : null),
    'guess_undone'
  );

const read = (handle: DbHandle, competitionId: string, types: string[]) =>
  handle.db
    .select()
    .from(events)
    .where(and(eq(events.competitionId, competitionId), inArray(events.eventType, types)))
    .all();

/** The guesses in force, read from the log (not the debounced projection),
 * so a scan right after a save shows it. */
export function loadGuesses(handle: DbHandle, competitionId: string): Map<string, Guess[]> {
  return foldGuesses(read(handle, competitionId, ['guess_set', 'guess_undone']), competitionId);
}

/** The fika guests' guesses in force. */
export function loadFikaGuesses(handle: DbHandle, competitionId: string): Map<string, FikaGuess[]> {
  return fold(
    read(handle, competitionId, ['fika_guess_set', 'fika_guess_undone']),
    competitionId,
    (p) => (p.event_type === 'fika_guess_set' ? { fika_count: p.fika_count } : null),
    'fika_guess_undone'
  );
}
