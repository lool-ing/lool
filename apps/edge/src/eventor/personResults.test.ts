// Authored for lool. Not ported from upstream.
//
// parsePersonResults on a synthetic ResultListList in the shape Eventor's
// /api/results/person returns (no course length; KilometreTime when the
// organiser gave one).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fetchPersonResults, parsePersonResults } from './personResults.ts';

const ME = 9000001;
const person = (id: number) =>
  `<Person sex="F"><PersonName><Family>Testsson</Family><Given sequence="1">Tova</Given></PersonName><PersonId>${id}</PersonId></Person>`;
const result = (time: string, status: string, km?: string) =>
  `<Result><Time>${time}</Time><CompetitorStatus value="${status}" />${km ? `<KilometreTime>${km}</KilometreTime>` : ''}</Result>`;
const classResult = (...personResults: string[]) =>
  `<ClassResult><EventClass><Name>Gul 4,0</Name></EventClass>${personResults.join('')}</ClassResult>`;

const XML = `<?xml version="1.0" encoding="utf-8"?><ResultListList><ResultList><Event><EventId>1</EventId><Name>Testtävling</Name></Event>${classResult(
  `<PersonResult>${person(ME)}${result('1:03:16', 'OK', '12:31')}</PersonResult>`,
  `<PersonResult>${person(9000002)}${result('40:00', 'OK', '8:00')}</PersonResult>`
)}</ResultList><ResultList><Event><Name>Utan km-tid och felstämplat</Name></Event>${classResult(
  `<PersonResult>${person(ME)}${result('30:00', 'OK')}</PersonResult>`
)}${classResult(`<PersonResult>${person(ME)}${result('30:00', 'MisPunch', '10:00')}</PersonResult>`)}</ResultList><ResultList><Event eventForm="IndMultiDay"><Name>Flerdagars</Name></Event>${classResult(
  `<PersonResult>${person(ME)}<RaceResult><EventRaceId>1</EventRaceId>${result('25:00', 'OK', '5:00')}</RaceResult><RaceResult><EventRaceId>2</EventRaceId>${result('48:11', 'OK')}</RaceResult></PersonResult>`
)}</ResultList><ResultList><Event eventForm="RelaySingleDay"><Name>Stafett</Name></Event><ClassResult><TeamResult><TeamMemberResult>${person(ME)}${result('50:00', 'OK', '10:00')}</TeamMemberResult></TeamResult></ClassResult></ResultList></ResultListList>`;

test('keeps the OK results with a kilometre time; length is time over pace', () => {
  assert.deepEqual(parsePersonResults(XML, ME), [
    { pace_s_per_km: 751, length_m: 5055 },
    { pace_s_per_km: 300, length_m: 5000 },
  ]);
});

test('another person in the same class is not mine', () => {
  assert.deepEqual(parsePersonResults(XML, 9000002), [{ pace_s_per_km: 480, length_m: 5000 }]);
});

test('an empty list and a person without results give nothing', () => {
  assert.deepEqual(parsePersonResults('<ResultListList />', ME), []);
  assert.deepEqual(parsePersonResults(XML, 9000003), []);
});

test('a page that is not a result list throws, so a refresh keeps what it had', () => {
  assert.throws(() => parsePersonResults('<html><body>Underhåll</body></html>', ME));
  assert.throws(() => parsePersonResults('', ME));
});

test('fetch: GET results/person with the key and the period; non-2xx throws', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const ok = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(XML);
  }) as typeof fetch;
  const runs = await fetchPersonResults({
    apiKey: 'test-key',
    personId: ME,
    fromDate: '2025-12-12',
    toDate: '2026-12-12',
    fetchImpl: ok,
  });
  assert.equal(runs.length, 2);
  const u = new URL(calls[0]!.url);
  assert.equal(u.pathname, '/api/results/person');
  assert.equal(u.searchParams.get('personId'), String(ME));
  assert.equal(u.searchParams.get('fromDate'), '2025-12-12 00:00:00');
  assert.equal(u.searchParams.get('toDate'), '2026-12-12 00:00:00');
  assert.equal(calls[0]!.init?.method, 'GET');
  assert.deepEqual(calls[0]!.init?.headers, { ApiKey: 'test-key' });

  const denied = (async () => new Response('', { status: 403 })) as typeof fetch;
  await assert.rejects(
    fetchPersonResults({
      apiKey: 'k',
      personId: ME,
      fromDate: 'a',
      toDate: 'b',
      fetchImpl: denied,
    }),
    /HTTP 403/
  );
});
