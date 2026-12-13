// Authored for lool. Not ported from upstream.
//
// What lool sends Liveresultat, against the documented JSON upload
// (https://liveresultat.orientering.se/beta/docs).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildUpload } from './upload.ts';
import type { CompetitionState, CompetitorView } from '../../projection/types.ts';

function makeCompetitorView(overrides: Partial<CompetitorView> = {}): CompetitorView {
  return {
    id: 'comp-1',
    name: 'Anna Svensson',
    club: 'OK Täby',
    protected: false,
    class_id: 'cls-1',
    card_number: 1234567,
    status: 'PEND',
    card_read_history: [],
    latest_punches: [],
    latest_start: null,
    latest_finish: null,
    missing_codes: [],
    extra_codes: [],
    out_of_order_codes: [],
    elapsed_time_ms: null,
    manual_dnf_reason: null,
    manual_status: null,
    voided_legs: [],
    start_time_ms: null,
    bib: null,
    no_timing: false,
    missing_start: false,
    suggested_start_ms: null,
    suggested_start_offset_ms: null,
    late_start_ms: null,
    early_start_ms: null,
    manual_finish_ms: null,
    manual_finish_reason: null,
    manual_punches: [],
    time_addition_min: 0,
    time_addition_reason: null,
    ...overrides,
  };
}

function makeState(
  opts: {
    competitionId?: string;
    competitors?: Map<string, CompetitorView>;
  } = {}
): CompetitionState {
  return {
    competition_id: opts.competitionId ?? 'comp-id-1',
    competitors: opts.competitors ?? new Map(),
    results_by_class: new Map(),
    pending_unknown_cards: [],
    check_to_start: { n: 0, median_ms: null, mean_ms: null, offset_ms: 114_000 },
    last_event_seq: 0,
  };
}

const upload = (views: Array<Partial<CompetitorView>>, date = '2026-10-03') =>
  buildUpload({
    state: makeState({
      competitors: new Map(
        views.map((v, i) => {
          const id = v.id ?? `c${i}`;
          return [id, makeCompetitorView({ ...v, id })];
        })
      ),
    }),
    date,
    clockOffsetMin: 120,
    classes: [
      { id: 'cls-1', name: 'H21' },
      { id: 'cls-2', name: 'D21' },
    ],
  });

describe('buildUpload', () => {
  it('is the whole competition: each class someone is in, every runner, and a result once there is one', () => {
    const u = upload([
      {
        name: 'Anna Andersson',
        club: 'OK Täby',
        status: 'OK',
        elapsed_time_ms: 1_800_000,
        start_time_ms: Date.parse('2026-10-03T08:00:00Z'),
      },
      { name: 'Bo Berg', club: null, status: 'PEND' },
    ]);
    const [anna, bo] = u.runners;
    assert.deepEqual(u, {
      mode: 'complete',
      classes: [{ name: 'H21' }],
      runners: [
        // 10:00 on the competition clock, in hundredths.
        { id: anna!.id, name: 'Anna Andersson', club: 'OK Täby', class: 'H21', start: 3_600_000 },
        { id: bo!.id, name: 'Bo Berg', class: 'H21' },
      ],
      results: [{ runnerId: anna!.id, control: 1000, time: 180_000, status: 0 }],
    });
  });

  it('a start after midnight counts from the midnight of the competition date', () => {
    const u = upload([{ start_time_ms: Date.parse('2026-10-03T22:05:00Z') }]);
    assert.equal(u.runners[0]!.start, 8_670_000);
  });

  it("statuses use Liveresultat's codes, without a time; an untimed OK is 20", () => {
    const sent = (v: Partial<CompetitorView>) => {
      const [r] = upload([{ elapsed_time_ms: 60_000, ...v }]).results;
      return [r!.status, r!.time];
    };
    for (const [status, code] of [
      ['DNS', 1],
      ['DNF', 2],
      ['MP', 3],
      ['DQ', 4],
      ['MAX', 5],
      ['CANCEL', 11],
    ] as const)
      assert.deepEqual(sent({ status }), [code, -1], status);
    assert.deepEqual(sent({ status: 'OK', no_timing: true }), [20, -1]);
  });

  it('keeps a number per runner between uploads, whoever is entered later', () => {
    const uuid = (n: number) => `74dfe6da-8619-43dd-b896-00000000000${n}`;
    const ids = (ns: number[]) =>
      new Map(
        upload(ns.map((n) => ({ id: uuid(n), name: String(n) }))).runners.map((r) => [r.name, r.id])
      );
    const before = ids([2, 3]);
    const after = ids([1, 2, 3]);
    assert.equal(new Set(after.values()).size, 3);
    assert.ok([...after.values()].every((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31));
    assert.deepEqual([after.get('2'), after.get('3')], [before.get('2'), before.get('3')]);
  });

  it('leaves out everyone in a class the caller left out', () => {
    const u = upload([{ name: 'Löpare' }, { name: 'Gäst', class_id: 'fika', status: 'CANCEL' }]);
    assert.deepEqual([u.runners.map((r) => r.name), u.results], [['Löpare'], []]);
  });
});
