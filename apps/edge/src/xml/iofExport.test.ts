// Authored for lool. Not ported from upstream.
//
// node:test coverage for the IOF XML 3.0 ResultList builder.
//
// Eight tests cover the locked surfaces:
//   1. Frozen fixture byte-equality round-trip (deterministic createTime).
//   2. validateAndBuild on the seeded scenario → valid=true via the bundled XSD.
//   3. W-4 @status enum regression gate: Final→Complete, Provisional→Snapshot.
//   4. Class with zero non-PEND rows is omitted from the output.
//   5. W-5 empty competition VALID — zero ClassResult children, validateXml
//      accepts, @status still emitted.
//   6. Competitor with null club has no Organisation element.
//   7. Status mapping for OK/MP/DNF (PEND omitted from every list and
//      counted as pending: unread is not "not started", SOFT TA till TR
//      7.8.2).
//   8. Round-trip parse via fast-xml-parser confirms structural fields.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';

import {
  buildResultListXml,
  validateAndBuild,
  splitName,
  statusForXml,
  resultListStatusFor,
  buildStartListXml,
  validateAndBuildStartList,
  type ExportInput,
  type StartListInput,
} from './iofExport.ts';
import type { CompetitionState, CompetitorView, ResultView } from '../projection/types.ts';
import { softStatus, type CompetitionDTO, type ClassDTO } from '@lool-ing/shared-types';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// HERE-based path resolution. The frozen-fixture lives next to
// the bundled IOF.xsd under apps/edge/test/fixtures (one directory up from
// src/xml/, then test/fixtures/).
const FIXTURE_PATH = path.resolve(
  HERE,
  '..',
  '..',
  'test',
  'fixtures',
  'iof30-resultlist-expected.xml'
);

// ---------------------------------------------------------------------------
// Fixture builder — the seed scenario
// ---------------------------------------------------------------------------

const FIXED_CREATE_TIME = new Date('2026-05-19T18:30:00.000Z');

function makeCompetition(): CompetitionDTO {
  return {
    id: 'comp-klubbtraning-tisdag',
    name: 'Klubbträning Tisdag',
    date: '2026-05-19',
    receipt_template: 'classic',
    auto_print: false,
    created_at_ms: 1_716_120_000_000,
    race_started_at_ms: null,
    timing_format: 'seconds',
    clock_offset_min: 120,
  };
}

function makeClasses(): ClassDTO[] {
  return [
    {
      id: 'cls-h21',
      competition_id: 'comp-klubbtraning-tisdag',
      name: 'H21',
      short_name: null,
      no_timing: false,
      start_method: 'auto',
    },
    {
      id: 'cls-d21',
      competition_id: 'comp-klubbtraning-tisdag',
      name: 'D21',
      short_name: null,
      no_timing: false,
      start_method: 'auto',
    },
  ];
}

function makeCompetitorView(
  partial: Partial<CompetitorView> & {
    id: string;
    name: string;
    class_id: string;
    status: CompetitorView['status'];
    elapsed_time_ms: number | null;
  }
): CompetitorView {
  return {
    id: partial.id,
    name: partial.name,
    club: partial.club ?? null,
    protected: false,
    class_id: partial.class_id,
    card_number: partial.card_number ?? null,
    status: partial.status,
    card_read_history: [],
    latest_punches: [],
    latest_start: null,
    latest_finish: null,
    missing_codes: [],
    extra_codes: [],
    out_of_order_codes: [],
    elapsed_time_ms: partial.elapsed_time_ms,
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
  };
}

interface SeedRow {
  competitor: CompetitorView;
  place: number | null;
}

/** Build a CompetitionState manually so the fixture test does not depend on
 * the reducer. Two classes, three competitors, one OK + one MP + one DNF. */
function makeSeededState(): CompetitionState {
  const anna = makeCompetitorView({
    id: 'cmp-anna',
    name: 'Anna Andersson',
    club: 'Skogsby OK',
    class_id: 'cls-h21',
    card_number: 7524126,
    status: 'OK',
    elapsed_time_ms: 720_000, // 12 minutes
  });
  const bo = makeCompetitorView({
    id: 'cmp-bo',
    name: 'Bo Berg',
    club: 'Skogsby OK',
    class_id: 'cls-h21',
    card_number: 1083339,
    status: 'MP',
    elapsed_time_ms: 800_000, // 13 min 20 s
  });
  const cia = makeCompetitorView({
    id: 'cmp-cia',
    name: 'Cia Carlsson',
    club: null,
    class_id: 'cls-d21',
    card_number: 320541,
    status: 'DNF',
    elapsed_time_ms: null,
  });

  const h21Rows: ResultView[] = [rowFor(anna, 1), rowFor(bo, null)];
  const d21Rows: ResultView[] = [rowFor(cia, null)];

  const competitors = new Map<string, CompetitorView>();
  competitors.set(anna.id, anna);
  competitors.set(bo.id, bo);
  competitors.set(cia.id, cia);

  const results_by_class = new Map<string, ResultView[]>();
  results_by_class.set('cls-h21', h21Rows);
  results_by_class.set('cls-d21', d21Rows);

  return {
    competition_id: 'comp-klubbtraning-tisdag',
    competitors,
    results_by_class,
    pending_unknown_cards: [],
    check_to_start: { n: 0, median_ms: null, mean_ms: null, offset_ms: 114_000 },
    last_event_seq: 0,
  };
}

function rowFor(c: CompetitorView, place: number | null): ResultView {
  return {
    competitor_id: c.id,
    name: c.name,
    club: c.club,
    status: c.status,
    elapsed_time_ms: c.elapsed_time_ms,
    place,
    behind_leader_ms: null,
    soft_status: softStatus(c.status),
  };
}

// `_seedRowsTouched`-style helper retained for clarity; SeedRow type kept so
// future tests can extend the seed without re-discovering the shape.
const _SEED_INTERFACE_PROBE: SeedRow | null = null;
void _SEED_INTERFACE_PROBE;

function makeInput(overrides: Partial<ExportInput> = {}): ExportInput {
  return {
    competition: makeCompetition(),
    classes: makeClasses(),
    courses: [],
    state: makeSeededState(),
    status: 'Final',
    creator: 'LooL test v0.0',
    now: () => FIXED_CREATE_TIME,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('buildResultListXml — frozen fixture + structural guarantees', () => {
  test('test 1: byte-equal output matches the frozen fixture (seeded scenario)', () => {
    const { xml } = buildResultListXml(makeInput());
    const expected = readFileSync(FIXTURE_PATH, 'utf8');
    // Normalize trailing newline so an editor's auto-append never breaks
    // the assertion. The builder emits no trailing \n; the committed
    // fixture also has none.
    assert.equal(xml.replace(/\s+$/, ''), expected.replace(/\s+$/, ''));
  });

  test('test 2: validateAndBuild on the seeded scenario → valid=true', async () => {
    const result = await validateAndBuild(makeInput());
    if (!result.valid) {
      const messages = result.errors.map((e) => `${e.line ?? '?'}: ${e.message}`).join('\n');
      assert.fail(`Expected validateAndBuild to pass; got errors:\n${messages}`);
    }
    assert.equal(result.build.summary.class_count, 2);
    assert.equal(result.build.summary.person_result_count, 3);
    assert.equal(result.build.summary.status, 'Final');
  });

  test('test 3: @status enum regression gate — Final→Complete, Provisional→Snapshot', () => {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      parseAttributeValue: false,
    });
    // Locked enum per the bundled IOF.xsd ResultListStatus restriction.
    const ALLOWED = new Set(['Complete', 'Delta', 'Snapshot']);

    for (const status of ['Final', 'Provisional'] as const) {
      const { xml } = buildResultListXml(makeInput({ status }));
      const parsed = parser.parse(xml) as { ResultList: { '@_status': string } };
      const got = parsed.ResultList['@_status'];
      assert.ok(
        ALLOWED.has(got),
        `@status="${got}" must be in {Complete, Delta, Snapshot}; got: ${got}`
      );
      assert.equal(got, status === 'Final' ? 'Complete' : 'Snapshot');
    }
  });

  test('test 4: a class with zero non-PEND rows is omitted from output', () => {
    const state = makeSeededState();
    // Replace D21's lone DNF row with a PEND so the whole class becomes
    // unexportable.
    const pendCia = makeCompetitorView({
      id: 'cmp-cia',
      name: 'Cia Carlsson',
      club: null,
      class_id: 'cls-d21',
      card_number: 320541,
      status: 'PEND',
      elapsed_time_ms: null,
    });
    state.competitors.set(pendCia.id, pendCia);
    state.results_by_class.set('cls-d21', [rowFor(pendCia, null)]);

    // Provisional: PEND may still be out in the forest (Final reports it
    // as DidNotStart, see the SOFT TA till TR 7.8.2 test).
    const { xml, summary } = buildResultListXml(makeInput({ state, status: 'Provisional' }));
    assert.equal(summary.class_count, 1);
    assert.ok(xml.includes('<Name>H21</Name>'));
    assert.ok(!xml.includes('<Name>D21</Name>'));
  });

  test('test 5: empty competition emits a VALID empty ResultList (W-5 gate)', async () => {
    // No competitor views, no class rows — just the two empty classes.
    const emptyState: CompetitionState = {
      competition_id: 'comp-klubbtraning-tisdag',
      competitors: new Map(),
      results_by_class: new Map(),
      pending_unknown_cards: [],
      check_to_start: { n: 0, median_ms: null, mean_ms: null, offset_ms: 114_000 },
      last_event_seq: 0,
    };
    const { xml, summary } = buildResultListXml(makeInput({ state: emptyState }));
    assert.equal(summary.class_count, 0);
    assert.equal(summary.person_result_count, 0);

    // XSD-valid via the bundled IOF.xsd.
    const result = await validateAndBuild(makeInput({ state: emptyState }));
    assert.equal(result.valid, true, 'empty-competition export must be XSD-valid');

    // Parse and verify zero ClassResult children + status present.
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
    const parsed = parser.parse(xml) as {
      ResultList: { '@_status': string; ClassResult?: unknown };
    };
    assert.equal(parsed.ResultList['@_status'], 'Complete');
    assert.equal(parsed.ResultList.ClassResult, undefined);

    // The default-status path (no `status` override) under Provisional also
    // round-trips clean — provisional empties still emit a single root
    // element with a Snapshot status.
    const provResult = await validateAndBuild(
      makeInput({ state: emptyState, status: 'Provisional' })
    );
    assert.equal(provResult.valid, true);
    if (provResult.valid) {
      const provParsed = parser.parse(provResult.build.xml) as {
        ResultList: { '@_status': string };
      };
      assert.equal(provParsed.ResultList['@_status'], 'Snapshot');
    }
  });

  test('test 6: competitor with null club has no <Organisation> element', () => {
    const { xml } = buildResultListXml(makeInput());
    // Cia (D21) is club=null → her PersonResult is the only one in D21,
    // so the entire D21 ClassResult block is the easiest place to assert.
    const ciaSlice = xml.slice(xml.indexOf('Carlsson') - 200, xml.indexOf('Carlsson') + 400);
    assert.ok(!ciaSlice.includes('Organisation'), 'club=null must not emit <Organisation>');
    // Anna (H21, club non-null) DOES emit Organisation with type="Club".
    assert.ok(xml.includes('<Organisation type="Club">'));
    assert.ok(xml.includes('Skogsby OK'));
  });

  test('DNS/DQ/CANCEL/MAX rows round-trip into XSD-valid IOF XML', async () => {
    const state = makeSeededState();
    const cmps: Array<['DNS' | 'DQ' | 'CANCEL' | 'MAX', string, string]> = [
      ['DNS', 'cmp-dns', 'Erik Eriksson'],
      ['DQ', 'cmp-dq', 'Fia Forsberg'],
      ['CANCEL', 'cmp-cancel', 'Gustav Gren'],
      ['MAX', 'cmp-max', 'Hanna Provsson'],
    ];
    for (const [status, id, name] of cmps) {
      const view = makeCompetitorView({
        id,
        name,
        club: 'Skogsby OK',
        class_id: 'cls-h21',
        card_number: 9000000 + state.competitors.size,
        status,
        elapsed_time_ms: status === 'MAX' ? 9_000_000 : null,
      });
      state.competitors.set(view.id, view);
      state.results_by_class.get('cls-h21')!.push(rowFor(view, null));
    }
    const res = await validateAndBuild(makeInput({ state }));
    assert.equal(res.valid, true, `XSD-invalid output: ${JSON.stringify(res)}`);
    if (res.valid) {
      assert.ok(res.build.xml.includes('<Status>DidNotStart</Status>'));
      assert.ok(res.build.xml.includes('<Status>Disqualified</Status>'));
      assert.ok(res.build.xml.includes('<Status>Cancelled</Status>'));
      assert.ok(res.build.xml.includes('<Status>OverTime</Status>'));
    }
  });

  test('test 7: per-competitor status mapping — OK/MP/DNF emitted, PEND omitted', () => {
    const state = makeSeededState();
    // Add a PEND row to H21 (extra competitor with no card read yet).
    const dani = makeCompetitorView({
      id: 'cmp-dani',
      name: 'Dani Danielsson',
      club: 'Skogsby OK',
      class_id: 'cls-h21',
      card_number: 8888888,
      status: 'PEND',
      elapsed_time_ms: null,
    });
    state.competitors.set(dani.id, dani);
    const h21Rows = state.results_by_class.get('cls-h21')!;
    h21Rows.push(rowFor(dani, null));

    const { xml, summary } = buildResultListXml(makeInput({ state, status: 'Provisional' }));
    // PEND not emitted → total person_result_count unchanged from the seed (3).
    assert.equal(summary.person_result_count, 3);
    assert.ok(!xml.includes('Danielsson'), 'PEND competitor must not appear');
    assert.ok(xml.includes('<Status>OK</Status>'));
    assert.ok(xml.includes('<Status>MissingPunch</Status>'));
    assert.ok(xml.includes('<Status>DidNotFinish</Status>'));
  });

  test('SOFT TA till TR 7.8.2: unread is not "not started" — the final ResultList leaves an unread runner out and counts them; only an operator DNS is DidNotStart', async () => {
    const state = makeSeededState();
    const unread = (id: string, name: string, status: CompetitorView['status']) => {
      const v = makeCompetitorView({
        id,
        name,
        club: 'Skogsby OK',
        class_id: 'cls-h21',
        card_number: null,
        status,
        elapsed_time_ms: null,
      });
      state.competitors.set(v.id, v);
      state.results_by_class.get('cls-h21')!.push(rowFor(v, null));
    };
    unread('cmp-dani', 'Dani Danielsson', 'PEND');
    unread('cmp-eva', 'Eva Eriksson', 'DNS');

    const res = await validateAndBuild(makeInput({ state, status: 'Final' }));
    assert.equal(res.valid, true, `XSD-invalid output: ${JSON.stringify(res)}`);
    if (!res.valid) return;
    assert.ok(!res.build.xml.includes('Danielsson'), 'an unread runner is not published');
    assert.equal(res.build.summary.pending_count, 1);
    assert.equal(res.build.summary.person_result_count, 4);
    const evaXml = res.build.xml.slice(res.build.xml.indexOf('Eriksson'));
    assert.match(
      evaXml.slice(0, evaXml.indexOf('</PersonResult>')),
      /<Status>DidNotStart<\/Status>/
    );
    // The other IOF statuses are unchanged.
    assert.ok(res.build.xml.includes('<Status>MissingPunch</Status>'));
    assert.ok(res.build.xml.includes('<Status>DidNotFinish</Status>'));
  });

  test('SOFT TA till TR 7.8.3: the ResultList carries Eventor person ids, course length and start/finish times, and validates against IOF.xsd', async () => {
    const state = makeSeededState();
    // Anna (OK) read out: drawn start 10:00:00, finish punch 10:12:00 local
    // (2026-05-19, CEST = UTC+2), read at 10:15.
    const readAt = Date.parse('2026-05-19T08:15:00Z');
    const anna = {
      ...state.competitors.get('cmp-anna')!,
      start_time_ms: Date.parse('2026-05-19T08:00:00Z'),
      card_read_history: [
        {
          event_time_ms: readAt,
          card_number: 7524126,
          card_type: 'SI10',
          punches: [],
          start: null,
          finish: { seconds_in_half_day: 10 * 3600 + 12 * 60, half_day: 0 as const, weekday: null },
        },
      ],
    };
    state.competitors.set(anna.id, anna);
    const course = {
      id: 'crs-a',
      competition_id: 'comp-klubbtraning-tisdag',
      name: 'Bana A',
      class_id: null,
      length_m: 4200,
      climb_m: 85,
      controls: [
        { control_code: 31, order_idx: 0 },
        { control_code: 32, order_idx: 1 },
      ],
    };
    const classes = makeClasses().map((c) =>
      c.id === 'cls-h21' ? { ...c, course_id: 'crs-a' } : c
    );
    const res = await validateAndBuild(
      makeInput({
        state,
        classes,
        courses: [course],
        eventorPersonIds: new Map([['cmp-anna', 12345]]),
      })
    );
    if (!res.valid) assert.fail(`XSD-invalid: ${JSON.stringify(res.errors)}`);
    const xml = res.build.xml;
    // Person > Id (type "Sweden", as Eventor writes it) before Name.
    assert.match(xml, /<Person>\s*<Id type="Sweden">12345<\/Id>\s*<Name>\s*<Family>Andersson/);
    // Only runners with a known id get one.
    assert.equal(xml.match(/<Id /g)?.length, 1);
    // TR 7.8.2: the class's course with its length.
    assert.match(
      xml,
      /<Course>\s*<Name>Bana A<\/Name>\s*<Length>4200<\/Length>\s*<Climb>85<\/Climb>\s*<NumberOfControls>2<\/NumberOfControls>\s*<\/Course>/
    );
    // D21 has no course: no Course element for it.
    assert.equal(xml.match(/<Course>/g)?.length, 1);
    // Start and finish as xsd:dateTime.
    assert.match(
      xml,
      /<StartTime>2026-05-19T10:00:00\+02:00<\/StartTime>\s*<FinishTime>2026-05-19T10:12:00\+02:00<\/FinishTime>\s*<Time>720<\/Time>/
    );
  });

  test('SOFT TR 4.20.6: a finish entered by hand is the FinishTime, with or without a read-out', () => {
    const state = makeSeededState();
    const start = Date.parse('2026-05-19T08:00:00Z');
    const manual = Date.parse('2026-05-19T08:11:30Z');
    const anna = state.competitors.get('cmp-anna')!;
    const read = {
      event_time_ms: Date.parse('2026-05-19T08:15:00Z'),
      card_number: 7524126,
      card_type: 'SI10',
      punches: [],
      start: null,
      finish: { seconds_in_half_day: 10 * 3600 + 12 * 60, half_day: 0 as const, weekday: null },
    };
    for (const history of [[read], []]) {
      state.competitors.set(anna.id, {
        ...anna,
        start_time_ms: start,
        manual_finish_ms: manual,
        card_read_history: history,
      });
      const { xml } = buildResultListXml(makeInput({ state }));
      assert.match(xml, /<FinishTime>2026-05-19T10:11:30\+02:00<\/FinishTime>/);
    }
  });

  test('SOFT TR 4.12.4, 4.12.6, 4.12.9: fees LooL charged go out as AssignedFee (Normal, Late, with the Eventor fee id) and a RentalCard ServiceRequest, XSD-valid', async () => {
    const res = await validateAndBuild(
      makeInput({
        fees: new Map([
          ['cmp-anna', { entry: 180, late: 180, card: 30, entryFeeId: 234128, lateFeeId: 234132 }],
          ['cmp-bo', { entry: null, late: null, card: 30 }],
          ['cmp-cia', { entry: 90, late: 0, card: null }],
        ]),
      })
    );
    if (!res.valid) assert.fail(`XSD-invalid: ${JSON.stringify(res.errors)}`);
    const xml = res.build.xml;
    const person = (family: string) =>
      new RegExp(`<Family>${family}</Family>[\\s\\S]*?</PersonResult>`).exec(xml)![0];
    const anna = person('Andersson');
    assert.match(
      anna,
      /<Status>OK<\/Status>\s*<AssignedFee>\s*<Fee type="Normal">\s*<Id>234128<\/Id>\s*<Name>Anmälningsavgift<\/Name>\s*<Amount currency="SEK">180<\/Amount>\s*<\/Fee>\s*<PaidAmount currency="SEK">0<\/PaidAmount>\s*<\/AssignedFee>\s*<AssignedFee>\s*<Fee type="Late">\s*<Id>234132<\/Id>\s*<Name>Efteranmälningsavgift<\/Name>\s*<Amount currency="SEK">180<\/Amount>/
    );
    assert.match(
      anna,
      /<ServiceRequest>\s*<Service type="RentalCard">\s*<Name>Hyrbricka<\/Name>\s*<\/Service>\s*<RequestedQuantity>1<\/RequestedQuantity>\s*<AssignedFee>\s*<Fee>\s*<Name>Brickhyra<\/Name>\s*<Amount currency="SEK">30<\/Amount>/
    );
    // A pre-entry with a hired card: only the rental, no entry fee.
    const bo = person('Berg');
    assert.doesNotMatch(bo, /<AssignedFee>\s*<Fee type=/);
    assert.match(bo, /<Service type="RentalCard">/);
    // No surcharge, no Late fee; own card, no ServiceRequest.
    const cia = person('Carlsson');
    assert.equal(cia.match(/<AssignedFee>/g)?.length, 1);
    // No Eventor fee id: no Fee/Id.
    assert.doesNotMatch(cia, /<Fee type="Normal">\s*<Id>/);
    assert.doesNotMatch(cia, /ServiceRequest/);
  });

  test('SOFT TR 4.12.4: paid on site goes out as PaidAmount (MeOS semantics: card rental first, then class fee, then late fee), XSD-valid', async () => {
    const res = await validateAndBuild(
      makeInput({
        fees: new Map([
          // Paid everything: 180 + 90 + 30 card.
          ['cmp-anna', { entry: 180, late: 90, card: 30, paid: 300 }],
          // A walk-up paid the class fee only.
          ['cmp-bo', { entry: 180, late: 0, card: null, paid: 180 }],
          // Paid less than the card rental: nothing marked paid on the card.
          ['cmp-cia', { entry: 180, late: 0, card: 30, paid: 20 }],
        ]),
      })
    );
    if (!res.valid) assert.fail(`XSD-invalid: ${JSON.stringify(res.errors)}`);
    const xml = res.build.xml;
    const person = (family: string) =>
      new RegExp(`<Family>${family}</Family>[\\s\\S]*?</PersonResult>`).exec(xml)![0];
    const paidOf = (block: string) =>
      [...block.matchAll(/<PaidAmount currency="SEK">(\d+)<\/PaidAmount>/g)].map((m) =>
        Number(m[1])
      );
    // Class fee 180, late fee 90, rental 30, all paid: 180, 90 and 30.
    assert.deepEqual(paidOf(person('Andersson')), [180, 90, 30]);
    assert.deepEqual(paidOf(person('Berg')), [180]);
    assert.deepEqual(paidOf(person('Carlsson')), [20]);
    // PaidAmount comes right after Fee inside AssignedFee (XSD order).
    assert.match(
      person('Berg'),
      /<\/Fee>\s*<PaidAmount currency="SEK">180<\/PaidAmount>\s*<\/AssignedFee>/
    );
  });

  test('test 8: round-trip parse confirms structural fields', () => {
    const { xml } = buildResultListXml(makeInput());
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      parseAttributeValue: false,
    });
    const parsed = parser.parse(xml) as {
      ResultList: {
        '@_iofVersion': string;
        '@_status': string;
        Event: { Name: string; StartTime: { Date: string } };
        ClassResult:
          | Array<{
              Class: { Name: string };
              PersonResult:
                | Array<{
                    Person: { Name: { Family: string; Given: string } };
                    Result: { Status: string; Time?: number; Position?: number };
                  }>
                | {
                    Person: { Name: { Family: string; Given: string } };
                    Result: { Status: string; Time?: number; Position?: number };
                  };
            }>
          | {
              Class: { Name: string };
              PersonResult: unknown;
            };
      };
    };

    assert.equal(parsed.ResultList['@_iofVersion'], '3.0');
    assert.equal(parsed.ResultList['@_status'], 'Complete');
    assert.equal(parsed.ResultList.Event.Name, 'Klubbträning Tisdag');
    assert.equal(parsed.ResultList.Event.StartTime.Date, '2026-05-19');

    const classResultArr = Array.isArray(parsed.ResultList.ClassResult)
      ? parsed.ResultList.ClassResult
      : [parsed.ResultList.ClassResult];
    assert.equal(classResultArr.length, 2);
    assert.equal(classResultArr[0]!.Class.Name, 'H21');
    assert.equal(classResultArr[1]!.Class.Name, 'D21');

    // H21 PersonResult is an array of 2 entries; D21 is a single object.
    const h21Persons = Array.isArray(classResultArr[0]!.PersonResult)
      ? classResultArr[0]!.PersonResult
      : [classResultArr[0]!.PersonResult];
    assert.equal(h21Persons.length, 2);
    const anna = h21Persons.find(
      (p: { Person: { Name: { Family: string } } }) => p.Person.Name.Family === 'Andersson'
    ) as {
      Person: { Name: { Family: string; Given: string } };
      Result: { Status: string; Time?: number; Position?: number };
    };
    assert.equal(anna.Person.Name.Given, 'Anna');
    assert.equal(anna.Result.Status, 'OK');
    assert.equal(anna.Result.Time, 720);
    assert.equal(anna.Result.Position, 1);
  });
});

// ---------------------------------------------------------------------------
// Pure-helper unit tests — splitName, statusForXml, resultListStatusFor.
// ---------------------------------------------------------------------------

describe('iofExport — helper functions', () => {
  test('splitName splits on the LAST space (Swedish convention)', () => {
    assert.deepEqual(splitName('Anna Andersson'), { family: 'Andersson', given: 'Anna' });
    assert.deepEqual(splitName('Sven Olof Karlsson'), {
      family: 'Karlsson',
      given: 'Sven Olof',
    });
    assert.deepEqual(splitName('Madonna'), { family: 'Madonna', given: '' });
    assert.deepEqual(splitName(''), { family: '', given: '' });
    assert.deepEqual(splitName('  Bo Berg  '), { family: 'Berg', given: 'Bo' });
  });

  test('statusForXml maps the projection PunchStatus to the IOF ResultStatus enum', () => {
    assert.equal(statusForXml('OK'), 'OK');
    assert.equal(statusForXml('MP'), 'MissingPunch');
    assert.equal(statusForXml('DNF'), 'DidNotFinish');
    assert.equal(statusForXml('PEND'), null);
    // the four operator-asserted states. Each maps
    // to an enumeration value present in apps/edge/src/xml/IOF.xsd (lines
    // 2994 / 2931 / 3008 / 2959). The validator gate stays on byte-for-byte
    // (`validateAndBuild` keeps the build/validate contract); these asserts
    // only check the wire-level mapping is in sync with the XSD enum.
    assert.equal(statusForXml('DNS'), 'DidNotStart');
    assert.equal(statusForXml('DQ'), 'Disqualified');
    assert.equal(statusForXml('CANCEL'), 'Cancelled');
    assert.equal(statusForXml('MAX'), 'OverTime');
  });

  test('resultListStatusFor maps the export-status toggle to the IOF @status enum', () => {
    assert.equal(resultListStatusFor('Final'), 'Complete');
    assert.equal(resultListStatusFor('Provisional'), 'Snapshot');
  });
});

// ---------------------------------------------------------------------------
// buildStartListXml tests
// ---------------------------------------------------------------------------

function makeStartListInput(overrides: Partial<StartListInput> = {}): StartListInput {
  return {
    competition: {
      id: 'comp-klubbtraning-tisdag',
      name: 'Klubbträning Tisdag',
      date: '2026-05-19',
      receipt_template: 'classic',
      auto_print: false,
      created_at_ms: 1_716_120_000_000,
      race_started_at_ms: null,
      timing_format: 'seconds',
      clock_offset_min: 120,
    },
    classes: [
      {
        name: 'H21',
        competitors: [
          {
            name: 'Anna Andersson',
            club: 'Skogsby OK',
            startTimeMs: 1_716_148_200_000,
            bibNumber: '101',
          },
          {
            name: 'Bo Berg',
            club: 'Skogsby OK',
            startTimeMs: 1_716_148_260_000,
            bibNumber: '102',
          },
          { name: 'Cia Carlsson', club: null, startTimeMs: 1_716_148_320_000 },
        ],
      },
      {
        name: 'D21',
        competitors: [
          { name: 'Dani Danielsson', club: 'FK Hök', startTimeMs: 1_716_148_200_000 },
          { name: 'Erik Eriksson', club: null, startTimeMs: 1_716_148_260_000 },
          { name: 'Fia Forsberg', club: 'Skogsby OK', startTimeMs: 1_716_148_320_000 },
        ],
      },
    ],
    status: 'Final',
    creator: 'LooL test v0.0',
    now: () => new Date('2026-05-19T18:30:00.000Z'),
    ...overrides,
  };
}

describe('buildStartListXml — IOF XML 3.0 StartList builder', () => {
  test('test 1: produces valid IOF XML 3.0 with ClassStart and PersonStart elements', () => {
    const { xml } = buildStartListXml(makeStartListInput());
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      parseAttributeValue: false,
    });
    const parsed = parser.parse(xml) as {
      StartList: {
        '@_iofVersion': string;
        Event: { Name: string };
        ClassStart: unknown;
      };
    };
    assert.equal(parsed.StartList['@_iofVersion'], '3.0');
    assert.equal(parsed.StartList.Event.Name, 'Klubbträning Tisdag');
    assert.ok(
      xml.includes('<ClassStart>') || xml.includes('<ClassStart ') || xml.includes('ClassStart'),
      'must have ClassStart elements'
    );
    assert.ok(xml.includes('PersonStart'), 'must have PersonStart elements');
  });

  test('test 2: StartTime values carry the competition clock offset (ADR-0009)', () => {
    const { xml } = buildStartListXml(makeStartListInput());
    // Extract all StartTime values from the XML
    const startTimeRegex = /<StartTime>([^<]+)<\/StartTime>/g;
    const matches = [...xml.matchAll(startTimeRegex)];
    assert.ok(matches.length > 0, 'must have at least one StartTime element');
    for (const match of matches) {
      const val = match[1]!;
      assert.ok(val.endsWith('+02:00'), `StartTime "${val}" must end with +02:00`);
    }
  });

  test('test 3: validateXml returns valid=true against bundled IOF.xsd', async () => {
    const { xml } = buildStartListXml(makeStartListInput());
    const v = await import('./validate.ts').then((m) => m.validateXml(xml));
    if (!v.valid) {
      const msgs = v.errors.map((e) => `${e.line ?? '?'}: ${e.message}`).join('\n');
      assert.fail(`StartList XML failed XSD validation:\n${msgs}`);
    }
    assert.equal(v.valid, true);
  });

  test('test 4: competitor with null startTimeMs is excluded from the StartList', () => {
    const input = makeStartListInput({
      classes: [
        {
          name: 'H21',
          competitors: [
            { name: 'Anna Andersson', startTimeMs: 1_716_148_200_000 },
            { name: 'Bo Berg', startTimeMs: null }, // not drawn
          ],
        },
      ],
    });
    const { xml, summary } = buildStartListXml(input);
    assert.ok(!xml.includes('Berg'), 'null startTimeMs competitor must not appear in output');
    assert.ok(xml.includes('Andersson'), 'drawn competitor must appear');
    assert.equal(summary.person_start_count, 1);
  });

  test('test 5: competitor with club is wrapped in Organisation element with type="Club"', () => {
    const { xml } = buildStartListXml(makeStartListInput());
    assert.ok(xml.includes('<Organisation type="Club">'), 'must have Organisation type="Club"');
    assert.ok(xml.includes('Skogsby OK'), 'must include club name');
  });

  test('test 6: CANCEL competitor is excluded from StartList (IOF XSD has no Status in PersonRaceStart)', () => {
    // NOTE: The IOF XML 3.0 PersonRaceStart element does NOT include a Status
    // child (unlike PersonRaceResult). Including <Status>Cancelled</Status> in
    // PersonRaceStart would fail XSD validation. The correct behavior for a
    // CANCEL competitor in a StartList is exclusion — the competitor is not
    // announced at all. This mirrors how PEND is excluded from ResultList.
    //
    // (CANCEL → Cancelled) applies only to buildResultListXml, not
    // buildStartListXml. The existing test already covers
    // the ResultList.
    const input = makeStartListInput({
      classes: [
        {
          name: 'H21',
          competitors: [
            { name: 'Anna Andersson', startTimeMs: 1_716_148_200_000, status: 'CANCEL' },
            { name: 'Bo Berg', startTimeMs: 1_716_148_260_000 },
          ],
        },
      ],
    });
    const { xml, summary } = buildStartListXml(input);
    assert.ok(!xml.includes('Andersson'), 'CANCEL competitor must not appear in StartList');
    assert.ok(xml.includes('Berg'), 'non-cancelled competitor must still appear');
    assert.equal(summary.person_start_count, 1, 'only 1 non-cancelled drawn competitor');
  });

  test('test 6b: buildResultListXml CANCEL maps to Cancelled (regression)', async () => {
    // This is already covered in the manual-status test above but we re-assert
    // the specific wording.
    const state = makeSeededState();
    const cancel = makeCompetitorView({
      id: 'cmp-cancel-d14',
      name: 'Gustav Gren',
      club: null,
      class_id: 'cls-h21',
      card_number: 9000001,
      status: 'CANCEL',
      elapsed_time_ms: null,
    });
    state.competitors.set(cancel.id, cancel);
    state.results_by_class.get('cls-h21')!.push(rowFor(cancel, null));
    const res = await validateAndBuild(makeInput({ state }));
    assert.equal(res.valid, true);
    if (res.valid) {
      assert.ok(
        res.build.xml.includes('<Status>Cancelled</Status>'),
        'CANCEL must emit Cancelled in ResultList too'
      );
    }
  });

  test('validateAndBuildStartList returns valid=true for a well-formed StartList', async () => {
    const res = await validateAndBuildStartList(makeStartListInput());
    if (!res.valid) {
      const msgs = res.errors
        .map((e: { line: number | null; message: string }) => `${e.line ?? '?'}: ${e.message}`)
        .join('\n');
      assert.fail(`validateAndBuildStartList failed:\n${msgs}`);
    }
    assert.equal(res.valid, true);
    if (res.valid) {
      assert.equal(res.build.summary.class_count, 2);
      assert.equal(res.build.summary.person_start_count, 6);
    }
  });

  test('SOFT TR 7.5.4: ClassStart carries the course length and start place, PersonStart the bib; XSD-valid', async () => {
    const base = makeStartListInput();
    const res = await validateAndBuildStartList({
      ...base,
      classes: [
        {
          ...base.classes[0]!,
          course: { name: 'Bana 1', lengthM: 5400, climbM: 120 },
          startName: 'Start 1',
        },
        { ...base.classes[1]!, course: { name: 'Bana 2', lengthM: null, climbM: null } },
      ],
    });
    if (!res.valid) assert.fail(res.errors.map((e) => e.message).join('\n'));
    const parsed = new XMLParser({ parseTagValue: false }).parse(res.build.xml) as {
      StartList: {
        ClassStart: Array<{
          Course: { Name: string; Length?: string; Climb?: string };
          StartName?: string;
          PersonStart: Array<{ Start: { BibNumber?: string } }>;
        }>;
      };
    };
    const [h21, d21] = parsed.StartList.ClassStart;
    assert.deepEqual(h21!.Course, { Name: 'Bana 1', Length: '5400', Climb: '120' });
    assert.equal(h21!.StartName, 'Start 1');
    assert.deepEqual(
      h21!.PersonStart.map((p) => p.Start.BibNumber),
      ['101', '102', undefined]
    );
    assert.deepEqual(d21!.Course, { Name: 'Bana 2' });
    assert.equal(d21!.StartName, undefined);
  });
});

// An untimed class mirrors Eventor's ResultList:
// <Class resultListMode="UnorderedNoTimes">, no Time / Position per runner.
describe('buildResultListXml — class without timing', () => {
  function noTimingInput(): ExportInput {
    const state = makeSeededState();
    const cia = makeCompetitorView({
      id: 'cmp-cia',
      name: 'Cia Carlsson',
      class_id: 'cls-d21',
      status: 'OK',
      elapsed_time_ms: 900_000,
    });
    state.competitors.set(cia.id, cia);
    // Place 1 on purpose: the export itself must drop it for this class.
    state.results_by_class.set('cls-d21', [rowFor(cia, 1)]);
    const classes = makeClasses().map((c) => (c.id === 'cls-d21' ? { ...c, no_timing: true } : c));
    return makeInput({ state, classes });
  }

  test('untimed class gets resultListMode and no Time/Position; timed class keeps them', async () => {
    const input = noTimingInput();
    const result = await validateAndBuild(input);
    if (!result.valid) assert.fail(result.errors.map((e) => e.message).join('\n'));
    const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' }).parse(
      result.build.xml
    ) as {
      ResultList: {
        ClassResult: Array<{
          Class: { Name: string; '@_resultListMode'?: string };
          PersonResult:
            { Result: Record<string, unknown> } | Array<{ Result: Record<string, unknown> }>;
        }>;
      };
    };
    const byName = new Map(parsed.ResultList.ClassResult.map((c) => [c.Class.Name, c]));
    const d21 = byName.get('D21')!;
    assert.equal(d21.Class['@_resultListMode'], 'UnorderedNoTimes');
    const ciaResult = (d21.PersonResult as { Result: Record<string, unknown> }).Result;
    assert.equal(ciaResult.Time, undefined);
    assert.equal(ciaResult.Position, undefined);
    assert.equal(ciaResult.Status, 'OK');

    const h21 = byName.get('H21')!;
    assert.equal(h21.Class['@_resultListMode'], undefined);
    const anna = (h21.PersonResult as Array<{ Result: Record<string, unknown> }>)[0]!.Result;
    assert.equal(anna.Time, 720);
    assert.equal(anna.Position, 1);
  });
});
