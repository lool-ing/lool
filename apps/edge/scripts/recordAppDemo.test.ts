// Authored for lool. Not ported from upstream.
//
// The app demo's recording (recordAppDemo.ts) comes out of the real
// server: the same every time, every GET the demo page plays back
// answered, one card read per step, and for every runner the status and
// time the speaker demo shows for the same invented day (demoDay.ts).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { DEMO_SEED, generateSpeakerDay } from './demoDay.ts';
import { recordAppDemo, type DemoRecording } from './recordAppDemo.ts';

/** A body with its shared parts put back. */
const expand = (r: DemoRecording, v: unknown): unknown => {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => expand(r, x));
  const ref = (v as { $r?: unknown }).$r;
  if (typeof ref === 'number') return expand(r, r.nodes[ref]);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(r, x)]));
};
const bodyAt = (r: DemoRecording, i: number, url: string): unknown =>
  expand(r, r.bodies[r.steps[i]!.get[url]![1]]);
const readAt = (
  r: DemoRecording,
  i: number
): { card_number: number; status: string; elapsed_time_ms: number | null } =>
  (
    bodyAt(r, i, `/api/competitions/${r.competition_id}/readout`) as {
      history: Array<{ card_number: number; status: string; elapsed_time_ms: number | null }>;
    }
  ).history[0]!;

describe('recordAppDemo', () => {
  // The first 20 cards of the day hold every status (OK, MP, DNF).
  test('records the same file twice, with every GET answered and one read per step', async () => {
    const a = await recordAppDemo(20);
    const b = await recordAppDemo(20);
    assert.equal(JSON.stringify(b), JSON.stringify(a));

    assert.deepEqual(a.steps[0]!.ws, []);
    for (const [i, step] of a.steps.entries()) {
      for (const [url, [status]] of Object.entries(step.get))
        assert.equal(status, 200, `${i} ${url}`);
      const types = step.ws.map((n) => (expand(a, a.bodies[n]) as { type: string }).type);
      if (i > 0) assert.equal(types.filter((t) => t === 'card_read').length, 1, `step ${i}`);
    }

    // Each card read gets the speaker demo's result, and every status shows.
    const day = generateSpeakerDay(DEMO_SEED);
    assert.equal(a.steps.length - 1, 20);
    const seen = new Set<string>();
    for (let i = 1; i < a.steps.length; i++) {
      const read = readAt(a, i);
      const row = day.runners[read.card_number - 2_401_001]!;
      assert.equal(read.status, row[6], `card ${read.card_number}`);
      seen.add(read.status);
      if (row[6] === 'OK') assert.equal(read.elapsed_time_ms, (row[7] as number) * 1000);
    }

    assert.deepEqual([...seen].sort(), ['DNF', 'MP', 'OK']);

    // The speaker screen shows the day's radio passings, at the day's times.
    const board = bodyAt(a, 20, `/api/competitions/${a.competition_id}/speaker`) as {
      classes: Array<{
        class_name: string;
        controls: number[];
        runners: Array<{
          name: string;
          start_ms: number | null;
          passings: Array<{ elapsed_ms: number } | null>;
        }>;
      }>;
    };
    const atMs = (s: number): number =>
      Date.parse(`${day.date}T00:00:00Z`) - day.clock_offset_min * 60_000 + s * 1000;
    let passings = 0;
    for (const c of board.classes)
      for (const r of c.runners)
        r.passings.forEach((p, k) => {
          if (p === null) return;
          const i = day.runners.findIndex(
            (x) => x[0] === r.name && day.classes[x[2] as number]!.name === c.class_name
          );
          const punch = day.radio.find((x) => x[1] === i && x[2] === c.controls[k]);
          assert.ok(punch, `${r.name} at ${c.controls[k]}`);
          assert.equal(
            p.elapsed_ms,
            atMs(punch[3]!) - r.start_ms!,
            `${r.name} at ${c.controls[k]}`
          );
          passings++;
        });
    assert.ok(passings > 10, `${passings} passings`);

    const last = a.steps.length - 1;
    assert.equal((bodyAt(a, last, '/api/eventor/status') as { lool_dev: boolean }).lool_dev, false);
    assert.deepEqual(bodyAt(a, last, '/api/bridge/status'), { state: 'open' });
  });
});
