// Authored for lool. Not ported from upstream.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Event } from '../db/types.ts';
import type { EventPayload } from '../db/schema.ts';
import { foldGuesses } from './guesses.ts';

const ev = (localSeq: number, eventTimeMs: number, payload: EventPayload) =>
  ({ nodeId: 'n', localSeq, eventTimeMs, competitionId: 'c', payload }) as Event;

test('guesses fold in write order: a laptop clock set back does not reorder them', () => {
  const folded = foldGuesses(
    [
      ev(1, 10_000, { event_type: 'guess_set', competitor_id: 'r1', guess_ms: 1_800_000 }),
      ev(2, 20_000, { event_type: 'guess_set', competitor_id: 'r1', guess_ms: 2_100_000 }),
      // The clock went back between the save and its undo.
      ev(3, 5_000, {
        event_type: 'guess_undone',
        competitor_id: 'r1',
        undoes: { node_id: 'n', local_seq: 2 },
      }),
    ].toReversed(),
    'c'
  );
  assert.deepEqual(
    folded.get('r1')?.map((g) => g.guess_ms),
    [1_800_000]
  );
});
