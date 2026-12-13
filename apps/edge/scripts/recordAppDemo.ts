// Authored for lool. Not ported from upstream.
//
// Records the public app demo (apps/web/src/demo/app) from the real server:
//
//   pnpm --filter @lool-ing/edge exec tsx scripts/recordAppDemo.ts <out.json>
//
// One server on an in-memory database, as the walk runs it (walkWorld.ts),
// with a fake SI station on the real bridge, runs the demos' invented day
// (demoDay.ts, the day the speaker demo plays): its classes, runners,
// start lists and results, with invented card numbers and full courses.
// Cards go in one at a time; after each read the script stores what the
// readout screen asks the server for (its GETs) and what the server sent
// it over the WebSocket. The demo page plays these back in the real screen.
//
// Every name, club and card number is invented. The clock and the ids are
// the walk's fakes, so the same code gives the same file.

import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';

import type { SiMainStation } from '@lool-ing/sportident';

import { formatClockTime, resultsChannel } from '@lool-ing/shared-types';

import { openDatabase } from '../src/db/index.ts';
import { ensureNodeId } from '../src/db/node-id.ts';
import { buildServer } from '../src/server.ts';
import { attachBridge } from '../src/si/bridge.ts';
import { insertEvent } from '../src/si/eventInserter.ts';
import { DEMO_SEED, generateSpeakerDay } from './demoDay.ts';
import { fake, flush, installFakes, removeFakes, rng, send, type World } from './walkWorld.ts';

const day = generateSpeakerDay(DEMO_SEED);
const OFFSET_MIN = day.clock_offset_min;
/** Epoch ms of a time in the day (seconds since midnight, competition clock). */
const at = (s: number): number =>
  Date.parse(`${day.date}T00:00:00Z`) - OFFSET_MIN * 60_000 + s * 1000;

type Row = [string, number | null, number, number | null, 0 | 1, number, string, number | null];
const rows = day.runners as Row[];
/** The day has no card numbers; these are invented, one per runner. */
const card = (i: number): number => 2_401_001 + i;

/** A full course per class, 8 to 12 controls, with the class's radio
 * controls about where the day has them (42 % and 78 % of the way, or half
 * way when there is one). */
const courses = day.classes.map((c, ci) => {
  const n = 8 + ((ci * 3) % 5);
  const pool = Array.from({ length: 49 }, (_, k) => 31 + k).filter(
    (x) => !day.radio_controls.includes(x)
  );
  const codes = Array.from({ length: n }, (_, k) => pool[(ci * 7 + k * 11) % pool.length]!);
  const share = c.controls.length === 1 ? [0.5] : [0.42, 0.78];
  c.controls.forEach((code, k) => (codes[Math.round(share[k]! * (n + 1)) - 1] = code));
  return codes;
});

const XMLNS = 'xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0"';
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const EVENT = `<Event><Name>${day.name}</Name></Event>`;
const person = ([name, club]: Row): string => {
  const [given, ...family] = name.split(' ');
  return (
    `<Person><Name><Family>${family.join(' ')}</Family><Given>${given}</Given></Name></Person>` +
    (club === null ? '' : `<Organisation><Name>${day.clubs[club]}</Name></Organisation>`)
  );
};

const courseData = (): string =>
  `${HEAD}<CourseData ${XMLNS}>${EVENT}<RaceCourseData>` +
  [...new Set(courses.flat())].map((c) => `<Control><Id>${c}</Id></Control>`).join('') +
  courses
    .map(
      (codes, ci) =>
        `<Course><Name>${day.classes[ci]!.name}</Name><CourseControl type="Start"><Control>S1</Control></CourseControl>` +
        codes.map((c) => `<CourseControl><Control>${c}</Control></CourseControl>`).join('') +
        `<CourseControl type="Finish"><Control>F1</Control></CourseControl></Course>`
    )
    .join('') +
  day.classes
    .map(
      ({ name }) =>
        `<ClassCourseAssignment><ClassName>${name}</ClassName><CourseName>${name}</CourseName></ClassCourseAssignment>`
    )
    .join('') +
  `</RaceCourseData></CourseData>`;

const entryList = (): string =>
  `${HEAD}<EntryList ${XMLNS}>${EVENT}` +
  rows
    .map(
      (r, i) =>
        `<PersonEntry>${person(r)}<ControlCard punchingSystem="SI">${card(i)}</ControlCard>` +
        `<Class><Name>${day.classes[r[2]]!.name}</Name></Class></PersonEntry>`
    )
    .join('') +
  `</EntryList>`;

/** The classes with a drawn start list; the others start on the card's
 * start punch. */
const startList = (): string =>
  `${HEAD}<StartList ${XMLNS}><Event><Name>${day.name}</Name><StartTime><Date>${day.date}</Date></StartTime></Event>` +
  day.classes
    .map((c, ci) => {
      const drawn = rows.map((r, i) => [r, i] as const).filter(([r]) => r[2] === ci && r[4] === 1);
      if (drawn.length === 0) return '';
      return (
        `<ClassStart><Class><Name>${c.name}</Name></Class>` +
        drawn
          .map(
            ([r, i]) =>
              `<PersonStart>${person(r)}<Start><StartTime>${new Date(at(r[3]!)).toISOString()}</StartTime>` +
              `<ControlCard punchingSystem="SI">${card(i)}</ControlCard></Start></PersonStart>`
          )
          .join('') +
        `</ClassStart>`
      );
    })
    .join('') +
  `</StartList>`;

/** Seconds of the day on the competition clock, as the card has them. */
const cardSeconds = (ms: number): number => Math.floor((ms + OFFSET_MIN * 60_000) / 1000) % 86_400;

/** What runner `i`'s card holds when it comes to the reader: the radio
 * controls at the times the day has for them, the others spread over the
 * run. A missing punch drops the second control; a runner who gave up
 * stopped somewhere out there and has no finish. */
function cardOf(i: number): Record<string, unknown> {
  const [, , ci, start, , known, status, time] = rows[i]!;
  const startMs = at(start!);
  // Given up: the day says when the card came in, not how far the runner got.
  const runMs =
    status === 'OK'
      ? time! * 1000
      : (at(known) - startMs - 120_000) / (status === 'DNF' ? 0.75 : 1);
  const lastMs = status === 'DNF' ? at(known) - 120_000 : startMs + runMs;
  const codes = courses[ci]!;
  const radio = new Map(day.radio.filter((p) => p[1] === i).map((p) => [p[2]!, at(p[3]!)]));
  const punches = codes
    .map((code, k) => ({
      code,
      ms:
        radio.get(code) ??
        startMs + (runMs * (k + 1 + 0.2 * Math.sin(k * 1.7 + i))) / (codes.length + 1),
    }))
    .filter((p, k) => !(status === 'MP' && k === 1) && p.ms < lastMs);
  return {
    cardNumber: card(i),
    raceResult: {
      cardNumber: card(i),
      checkTime: cardSeconds(startMs - 120_000),
      startTime: cardSeconds(startMs),
      ...(status === 'DNF' ? {} : { finishTime: cardSeconds(startMs + runMs) }),
      punches: punches.map((p) => ({ code: p.code, time: cardSeconds(p.ms) })),
    },
  };
}

export interface DemoRecording {
  competition_id: string;
  /** Parts the bodies share: an object or array longer than 60 characters
   * as JSON is stored here once and written `{"$r": n}` where it occurs. */
  nodes: unknown[];
  /** Every distinct answer and envelope once; the steps point into it. */
  bodies: unknown[];
  steps: Array<{
    /** Competition time of the step, epoch ms. */
    at_ms: number;
    /** What GET <url> answered at this step: status, and its body in `bodies`. */
    get: Record<string, [number, number]>;
    /** What the server sent over the WebSocket for this step, as on the
     * wire, in `bodies`. */
    ws: number[];
  }>;
}

/** `cards`: stop after that many reads; the test records a part of the
 * day, the demo all of it. */
export async function recordAppDemo(cards = Infinity): Promise<DemoRecording> {
  installFakes();
  // Courses, entries and start list go in the evening before, as a club
  // does it; the race starts in the morning, before the first start.
  fake.now = at(-4 * 3600);
  fake.ints = rng(1);
  fake.ids = { stream: 0, n: 0 };
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId,
    projectionDebounceMs: 0,
    printerSink: { isPrinterConnected: async () => true, print: async () => {} },
  });
  try {
    await app.ready();
    const sent: Array<Record<string, unknown>> = [];
    const toClients = app.wsBroadcast;
    // The server sends every class's results on each recompute; a class
    // whose rows did not change does nothing on a screen, so only changed
    // ones are kept.
    const lastRows = new Map<string, string>();
    app.wsBroadcast = (channel, envelope) => {
      toClients(channel, envelope);
      if (envelope.type === 'results_update') {
        const { class_id, rows } = envelope.payload as { class_id: string; rows: unknown };
        const json = JSON.stringify(rows);
        if (lastRows.get(class_id) === json) return;
        lastRows.set(class_id, json);
      }
      sent.push({ ...envelope, channel });
    };
    let competitionId = '';
    const station = new EventEmitter();
    attachBridge(station as unknown as SiMainStation, {
      handle,
      nodeId,
      getActiveCompetitionId: () => competitionId,
      broadcast: (channel, envelope) => app.wsBroadcast(channel, envelope as never),
      projectionStore: app.projectionStore,
    });
    // What the installed app says once the reader is open (bin/lool.ts).
    app.bridgeState = 'open';

    const w = { app, trace: [] } as unknown as World;
    const must = async (p: ReturnType<typeof send>): Promise<Awaited<ReturnType<typeof send>>> => {
      const s = await p;
      if (s.status >= 300)
        throw new Error(`${s.method} ${s.url}: ${s.status} ${JSON.stringify(s.json)}`);
      return s;
    };
    competitionId = (
      (await must(send(w, 'POST', '/api/competitions', { name: day.name, date: day.date })))
        .json as { id: string }
    ).id;
    const base = `/api/competitions/${competitionId}`;
    await must(send(w, 'POST', `${base}/import`, undefined, { xml: courseData() }));
    await must(send(w, 'POST', `${base}/import`, undefined, { xml: entryList() }));
    await must(send(w, 'POST', `${base}/import/startlist`, undefined, { xml: startList() }));
    await must(
      send(w, 'POST', '/api/sessions/active-competition', { competition_id: competitionId })
    );
    fake.now = at(9 * 3600 + 30 * 60);
    await must(send(w, 'POST', `${base}/start-race`));

    const { competitors } = (await must(send(w, 'GET', `${base}/competitors`))).json as {
      competitors: Array<{ id: string; card_number: number | null }>;
    };
    // The operator confirms the publication notice at a runner's first read
    // (ADR-0006), as the screen asks. A demo can save nothing, so it is done
    // here, before the day, and the screen is not covered by the question.
    for (const c of competitors)
      await must(
        send(w, 'PATCH', `/api/competitors/${c.id}`, {
          consent_status: 'confirmed_on_read',
          consent_at_ms: fake.now,
        })
      );
    // What the app's screens ask for, found by walking every screen of the
    // built demo (each runner's corrections are added below).
    const urls = [
      base,
      ...[
        'readout',
        'competitors',
        'radio/status',
        'hired-cards',
        'voided-controls',
        'classes',
        'classes/kinds',
        'fees',
        'reset-race/undo',
        'runner-status',
        'start-times/history',
        'pre-race-check',
        'missing-starts',
        'results',
        'speaker',
        'export/preview?status=Final',
        'event-codes',
        'liveresultat/credentials',
        'station-clock',
        // The runner card looks up the runner's guess.
        'guesses',
      ].map((u) => `${base}/${u}`),
      '/api/eventor/status',
      '/api/bridge/status',
      '/api/competitions',
      '/api/sessions/active-competition',
      '/api/settings/integrations',
      '/api/settings/meos',
      // The draw screen loads each class's start list.
      ...(
        (await must(send(w, 'GET', `${base}/classes`))).json as { classes: Array<{ id: string }> }
      ).classes.map((c) => `${base}/lottning/${c.id}`),
    ];
    // The export preview takes the server longer than all the rest; it is
    // asked for again every SLOW_EVERY cards and at the last, and in
    // between answers as it last did.
    const slow = `${base}/export/preview?status=Final`;
    const SLOW_EVERY = 30;
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 20; i++) await flush();
    };
    const recording: DemoRecording = {
      competition_id: competitionId,
      nodes: [],
      bodies: [],
      steps: [],
    };
    const nodeIds = new Map<string, number>();
    const share = (v: unknown): unknown => {
      if (v === null || typeof v !== 'object') return v;
      const e = Array.isArray(v)
        ? v.map(share)
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, share(x)]));
      const json = JSON.stringify(e);
      if (json.length <= 60) return e;
      let n = nodeIds.get(json);
      if (n === undefined) {
        n = recording.nodes.push(e) - 1;
        nodeIds.set(json, n);
      }
      return { $r: n };
    };
    const seen = new Map<string, number>();
    const keep = (body: unknown): number => {
      const key = JSON.stringify(body);
      let n = seen.get(key);
      if (n === undefined) {
        n = recording.bodies.push(share(body)) - 1;
        seen.set(key, n);
      }
      return n;
    };
    const results = resultsChannel(competitionId);
    const answer = async (url: string): Promise<[number, number]> => {
      const res = await app.inject({ method: 'GET', url });
      return [res.statusCode, keep(JSON.parse(res.body) as unknown)];
    };
    /** Each runner's corrections, as the edit dialog loads them: before the
     * day, and again at the runner's read; nothing later changes them. */
    const corrections: DemoRecording['steps'][number]['get'] = {};
    const correctionsUrl = (id: string): string => `${base}/competitors/${id}/corrections`;
    for (const c of competitors)
      corrections[correctionsUrl(c.id)] = await answer(correctionsUrl(c.id));
    const snapshot = async (last: boolean): Promise<void> => {
      await settle();
      const get: DemoRecording['steps'][number]['get'] = {};
      const n = recording.steps.length;
      for (const url of urls)
        get[url] =
          url !== slow || n % SLOW_EVERY === 0 || last
            ? await answer(url)
            : recording.steps[n - 1]!.get[url]!;
      Object.assign(get, corrections);
      recording.steps.push({
        at_ms: fake.now,
        get,
        ws: sent.splice(0).map(keep),
      });
    };
    // Radio punches, as the ROC poller stores them, each when it came in.
    const radio = [...day.radio];
    const radioUntil = (ms: number): void => {
      while (radio.length > 0 && at(radio[0]![0]!) <= ms) {
        const [received, i, code, time] = radio.shift()!;
        insertEvent(
          app.loolDb,
          app.loolNodeId,
          'radio_punch',
          at(time!),
          {
            event_type: 'radio_punch',
            source: 'roc',
            idempotency_key: `demo:${card(i!)}:${code}:${time}`,
            roc_id: 0,
            card_number: card(i!),
            control_code: code!,
            time_of_day: formatClockTime(at(time!), OFFSET_MIN),
            received_at_ms: at(received!),
            roc_date: day.date,
            date_mismatch: false,
          },
          competitionId,
          { source: 'radio', actor: null }
        );
        app.wsBroadcast(results, { type: 'radio_punch', payload: {} });
      }
    };

    const reads = rows
      .map((r, i) => ({ i, known: r[5] }))
      .filter(({ i }) => rows[i]![6] !== 'DNS')
      .sort((a, b) => a.known - b.known || a.i - b.i)
      .slice(0, cards);

    fake.now = at(reads[0]!.known) - 120_000;
    radioUntil(fake.now);
    sent.length = 0;
    await snapshot(false);
    for (const [k, { i, known }] of reads.entries()) {
      fake.now = at(known);
      radioUntil(fake.now);
      station.emit('cardRead', cardOf(i));
      await settle();
      const runner = competitors.find((c) => c.card_number === card(i))!;
      corrections[correctionsUrl(runner.id)] = await answer(correctionsUrl(runner.id));
      await snapshot(k === reads.length - 1);
    }
    return recording;
  } finally {
    await app.close();
    handle.close();
    removeFakes();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: recordAppDemo.ts <out.json>');
  writeFileSync(out, `${JSON.stringify(await recordAppDemo())}\n`);
}
