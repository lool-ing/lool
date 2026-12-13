// Authored for lool. Not ported from upstream.
//
// The poller runs on the operator machine, so the edge treats it as the
// operator: only the fixed URL list and the field-by-field copy keep
// staff data out of the public snapshot.

import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { raceFixture } from './fixture.ts';
import { pollOnce, pollToFile, pollUrls } from './poll.ts';

const ID = '0b7f6d0e-9a43-4f7e-8f3c-2b1a5d6c7e8f';
const BASE = `/api/competitions/${ID}`;
const START = Date.UTC(2026, 11, 12, 9, 15);

const competitionBody = {
  competition: {
    id: ID,
    name: 'Klubbträning',
    date: '2026-12-12',
    auto_print: true,
    created_at_ms: 1,
    race_started_at_ms: null,
    clock_offset_min: 60,
    eventor_event_id: 4711,
    theme: 'jul',
    planned_start_ms: START,
  },
  classes: [{ id: 'c1', name: 'Kort' }],
  courses: [],
  closing: null,
};
const entrantsBody = [
  {
    competitor_id: 'p1',
    name: 'Test Löpare',
    club: 'Exempelklubben',
    class_id: 'c1',
    class_name: 'Kort',
    card_number: 7654321,
  },
];
const runner = {
  competitor_id: 'p1',
  name: 'Test Löpare',
  club: 'Exempelklubben',
  guess_ms: 1_920_000,
  time_ms: null,
  deviation_s: null,
  place: null,
  winner: false,
  worst: false,
  expected_finish_ms: START + 1_920_000,
  status: 'not_started',
  card_number: 7654321,
};
const publicRunner: Record<string, unknown> = { ...runner };
delete publicRunner['card_number'];
const resultsBody = {
  competition_id: ID,
  name: 'Klubbträning',
  theme: 'jul',
  worst_label: 'Längst ifrån',
  planned_start_ms: START,
  race_started_at_ms: null,
  server_time_ms: 5,
  latest_read: null,
  classes: [
    {
      id: 'c1',
      name: 'Kort',
      guesses: true,
      counts_worst: true,
      finished: [],
      out: [runner],
      other: [],
      no_guess_count: 0,
      secret: 'x',
    },
  ],
};
const fikaBody = {
  items: ['pepparkaka', 'grot', 'glogg', 'mandlar_russin', 'lussebulle'],
  guests: [
    {
      competitor_id: 'g1',
      name: 'Fika Gäst',
      counts: { pepparkaka: 2, grot: 0, glogg: 1, mandlar_russin: 0, lussebulle: 0 },
      total: 3,
      phone: '0700000000',
    },
  ],
};

type Route = { status: number; body?: unknown; headers?: Record<string, string> };

async function fakeEdge(routes: Record<string, Route>) {
  const hits: string[] = [];
  const server = createServer((rq, rs) => {
    hits.push(`${rq.method} ${rq.url}`);
    const r = routes[rq.url ?? ''];
    if (!r) return void rs.writeHead(404).end('{"error":"not found"}');
    rs.writeHead(r.status, { 'content-type': 'application/json', ...r.headers });
    rs.end(r.body === undefined ? '' : JSON.stringify(r.body));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const close = () => new Promise<void>((ok) => server.close(() => ok()));
  return { url: `http://127.0.0.1:${port}`, hits, close };
}

const allRoutes = (): Record<string, Route> => ({
  [BASE]: { status: 200, body: competitionBody },
  [`${BASE}/guess-entrants`]: { status: 200, body: entrantsBody },
  [`${BASE}/guess-results`]: { status: 200, body: resultsBody },
  [`${BASE}/fika-board`]: { status: 200, body: fikaBody },
});

let edge: Awaited<ReturnType<typeof fakeEdge>> | undefined;
afterEach(async () => {
  await edge?.close();
  edge = undefined;
});

describe('poll', () => {
  test('fetches exactly the four fixed public routes, with GET', async () => {
    edge = await fakeEdge(allRoutes());
    await pollOnce(pollUrls(edge.url, ID));
    assert.deepEqual(edge.hits.sort(), [
      `GET ${BASE}`,
      `GET ${BASE}/fika-board`,
      `GET ${BASE}/guess-entrants`,
      `GET ${BASE}/guess-results`,
    ]);
  });

  test('a redirect is not followed, and that round writes nothing', async () => {
    const routes = allRoutes();
    routes[`${BASE}/guess-entrants`] = {
      status: 302,
      headers: { location: `${BASE}/readout` },
    };
    edge = await fakeEdge(routes);
    assert.equal(await pollOnce(pollUrls(edge.url, ID)), null);
    assert.ok(!edge.hits.some((h) => h.includes('/readout')), edge.hits.join(', '));
  });

  test('a fika guest stays marked, so the pre-guess page asks for a count', async () => {
    const routes = allRoutes();
    routes[`${BASE}/guess-entrants`] = {
      status: 200,
      body: [{ ...entrantsBody[0]!, fika: true }],
    };
    edge = await fakeEdge(routes);
    const snap = await pollOnce(pollUrls(edge.url, ID));
    assert.equal(snap?.entrants?.[0]?.fika, true);
  });

  test('a route the edge does not have gives null for that part', async () => {
    const routes = allRoutes();
    delete routes[`${BASE}/fika-board`];
    edge = await fakeEdge(routes);
    const snap = await pollOnce(pollUrls(edge.url, ID));
    assert.equal(snap?.fika, null);
    assert.equal(snap?.entrants?.length, 1);
  });

  test('only the listed fields reach the snapshot, and guesses stay hidden before the start', async () => {
    edge = await fakeEdge(allRoutes());
    const snap = await pollOnce(pollUrls(edge.url, ID), () => 42);
    assert.deepEqual(snap, {
      written_at_ms: 42,
      competition: {
        id: ID,
        name: 'Klubbträning',
        theme: 'jul',
        planned_start_ms: START,
        race_started_at_ms: null,
        clock_offset_min: 60,
      },
      entrants: [
        {
          competitor_id: 'p1',
          name: 'Test Löpare',
          club: 'Exempelklubben',
          class_id: 'c1',
          class_name: 'Kort',
        },
      ],
      results: {
        competition_id: ID,
        name: 'Klubbträning',
        theme: 'jul',
        worst_label: 'Arrangerar nästa år', // the same for every rule
        planned_start_ms: START,
        race_started_at_ms: null,
        server_time_ms: 5,
        latest_read: null,
        classes: [
          {
            id: 'c1',
            name: 'Kort',
            guesses: true,
            counts_worst: true,
            finished: [],
            out: [{ ...publicRunner, guess_ms: null, expected_finish_ms: null }],
            other: [],
          },
        ],
        // An edge without the organisers list gives an empty one.
        organisers: [],
        results_revealed: false,
      },
      fika: {
        items: fikaBody.items,
        guests: [
          {
            competitor_id: 'g1',
            name: 'Fika Gäst',
            counts: fikaBody.guests[0]!.counts,
            total: 3,
          },
        ],
      },
    });
  });

  test('a competition without theme or planned start yet gets the defaults', async () => {
    const routes = allRoutes();
    const older: Record<string, unknown> = { ...competitionBody.competition };
    delete older['theme'];
    delete older['planned_start_ms'];
    routes[BASE] = { status: 200, body: { ...competitionBody, competition: older } };
    edge = await fakeEdge(routes);
    const snap = await pollOnce(pollUrls(edge.url, ID));
    assert.deepEqual(snap?.competition, {
      id: ID,
      name: 'Klubbträning',
      theme: 'none',
      planned_start_ms: null,
      race_started_at_ms: null,
      clock_offset_min: 60,
    });
  });

  test('guesses are shown once the race has started, and the competition says so too', async () => {
    const routes = allRoutes();
    // The results were read just after the start, the competition just before.
    routes[`${BASE}/guess-results`] = {
      status: 200,
      body: { ...resultsBody, race_started_at_ms: START, results_revealed: true },
    };
    edge = await fakeEdge(routes);
    const snap = await pollOnce(pollUrls(edge.url, ID));
    assert.equal(snap?.results?.classes[0]?.out[0]?.guess_ms, 1_920_000);
    assert.equal(snap?.competition?.race_started_at_ms, START);
  });

  test('the organisers list keeps only its listed fields, and only once the race has started', async () => {
    const organiser = {
      competitor_id: 'p1',
      name: 'Test Löpare',
      club: 'Exempelklubben',
      class_id: 'c1',
      class_name: 'Kort',
      guess_ms: 1_920_000,
      time_ms: 2_100_000,
      deviation_s: 180,
      place: 1,
      marked: true,
    };
    const routes = allRoutes();
    // A row without its numbers is left out rather than shown as 0:00.
    const body = {
      ...resultsBody,
      results_revealed: true,
      organisers: [
        { ...organiser, card_number: 7654321 },
        { name: 'Halv Rad', marked: true },
      ],
    };
    routes[`${BASE}/guess-results`] = { status: 200, body: { ...body, race_started_at_ms: START } };
    edge = await fakeEdge(routes);
    assert.deepEqual((await pollOnce(pollUrls(edge.url, ID)))?.results?.organisers, [organiser]);
    routes[`${BASE}/guess-results`] = { status: 200, body };
    assert.deepEqual((await pollOnce(pollUrls(edge.url, ID)))?.results?.organisers, []);
  });

  test('a race in progress keeps every contract field of results and fika', async () => {
    const race = raceFixture(START + 3_600_000);
    const routes = allRoutes();
    routes[`${BASE}/guess-results`] = { status: 200, body: race.results };
    routes[`${BASE}/fika-board`] = { status: 200, body: race.fika };
    edge = await fakeEdge(routes);
    const snap = await pollOnce(pollUrls(edge.url, ID));
    // The count of runners without a guess is staff only.
    const expected = structuredClone(race.results!);
    for (const c of expected.classes) delete c.no_guess_count;
    assert.deepEqual(snap?.results, expected);
    assert.deepEqual(snap?.fika, race.fika);
  });

  describe('until the prize-giving', () => {
    // Place order (k1 k2 k3), finish order (k1 k3 k4 k2) and name order differ.
    const race = raceFixture(START + 3_600_000);
    const snapshotWith = async (flag: unknown) => {
      const rest: Record<string, unknown> = { ...race.results };
      delete rest['results_revealed'];
      const routes = allRoutes();
      routes[`${BASE}/guess-results`] = {
        status: 200,
        body: flag === undefined ? rest : { ...rest, results_revealed: flag },
      };
      edge = await fakeEdge(routes);
      // A fixed clock: written_at_ms must not look like a leaked time.
      return (await pollOnce(pollUrls(edge.url, ID), () => 42))!;
    };

    for (const flag of [false, undefined]) {
      test(`flag ${flag === undefined ? 'missing' : 'off'}: times and places by time, but no guess, deviation, place by deviation, organiser or count in the snapshot`, async () => {
        const snap = await snapshotWith(flag);
        const json = JSON.stringify(snap);
        for (const secret of [
          // The guesses, of the finished and of the runners still out.
          '1500000',
          '1320000',
          '1800000',
          String(40 * 60_000),
          String(33 * 60_000),
          String(55 * 60_000),
          '"winner":true',
          '"worst":true',
          'Cecilia Exempel","club":null,"class_id"',
          'no_guess_count',
        ])
          assert.ok(!json.includes(secret), secret);
        assert.doesNotMatch(json, /"(deviation_s|place|expected_finish_ms)":-?\d/);
        assert.deepEqual(snap.results?.organisers, []);
        assert.equal(snap.results?.results_revealed, false);
        const kort = snap.results!.classes[0]!;
        // A plain result list: by running time, with its place.
        assert.deepEqual(
          kort.finished.map((r) => [r.competitor_id, r.time_place, r.time_ms]),
          [
            ['k1', 1, 1_492_000],
            ['k3', 2, 1_513_000],
            ['k4', 3, 1_700_000],
            ['k2', 4, 1_848_000],
          ]
        );
        for (const r of snap.results!.classes.flatMap((c) => [...c.finished, ...c.out])) {
          assert.deepEqual(
            [r.guess_ms, r.deviation_s, r.place, r.expected_finish_ms],
            [null, null, null, null]
          );
        }
        assert.deepEqual(
          snap.results!.classes[1]!.out.map((r) => r.name),
          ['Greta Långt', 'Hugo Ännu']
        );
      });
    }

    test('flag on: everything as the edge sent it but the count of runners without a guess', async () => {
      const snap = await snapshotWith(true);
      assert.deepEqual(snap.results?.organisers, race.results!.organisers);
      assert.deepEqual(
        snap.results?.classes.map((c) => [c.finished, c.out, c.other]),
        race.results!.classes.map((c) => [c.finished, c.out, c.other])
      );
      assert.ok(!JSON.stringify(snap).includes('no_guess_count'));
    });
  });

  test('refuses a lool url that is not a bare loopback http origin', () => {
    for (const bad of [
      'http://example.com:3200',
      'https://127.0.0.1:3200',
      'http://127.0.0.1:3200/api',
      'http://user:pw@127.0.0.1:3200',
      'http://127.0.0.1:3200/?x=1',
      'http://10.0.0.5:3200',
      'nonsense',
    ]) {
      assert.throws(() => pollUrls(bad, ID), /lool-url/, bad);
    }
    assert.equal(
      pollUrls('http://localhost:3200/', ID).competition,
      `http://localhost:3200${BASE}`
    );
  });

  test('refuses a competition id that is not a uuid', () => {
    for (const bad of [`${ID}/../readout`, `${ID}?x=1`, `x/../../api/settings`, '']) {
      assert.throws(() => pollUrls('http://127.0.0.1:3200', bad), /competition-id/, bad);
    }
  });

  test('a round writes snapshot.json; a failed round leaves the old one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mirror-poll-'));
    const file = path.join(dir, 'snapshot.json');
    edge = await fakeEdge(allRoutes());
    const urls = pollUrls(edge.url, ID);
    assert.equal(await pollToFile(urls, dir, () => 1000), true);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).written_at_ms, 1000);

    writeFileSync(file, JSON.stringify({ written_at_ms: 7 }));
    await edge.close();
    edge = await fakeEdge({ [BASE]: { status: 500, body: { error: 'boom' } } });
    assert.equal(await pollToFile(pollUrls(edge.url, ID), dir, () => 2000), false);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).written_at_ms, 7);
  });
});
