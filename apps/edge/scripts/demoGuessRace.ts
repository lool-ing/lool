// Authored for lool. Not ported from upstream.
//
// A "Gissa din tid" race played live (ADR-0019), to look at the screens
// after the start:
//
//   pnpm demo:guess              about 8 minutes, real time
//   pnpm demo:guess --speed 10   the same arrivals, ten times as fast
//
// One edge on a free port with a database in memory. No serial port is ever
// opened: the cards come from a stand-in station on the real SI bridge, as in
// walkWorld.ts. The classes and courses are the day's: Gul (the
// children), Kort, Mellan, Lång and a fika class. Every name and card number
// is invented; nobody has a club.
//
// The card times do not depend on --speed, so the results are the same at any
// speed; above 1 the finish times run ahead of the race clock on the screens.

import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import type { SiMainStation } from '@lool-ing/sportident';
import { COMPETITION_TZ, FIKA_ITEMS, competitionClockOffsetMin } from '@lool-ing/shared-types';

import { openDatabase, type DbHandle } from '../src/db/index.ts';
import { ensureNodeId } from '../src/db/node-id.ts';
import { loadActiveCompetitionId } from '../src/routes/sessions.ts';
import { buildServer } from '../src/server.ts';
import { attachBridge } from '../src/si/bridge.ts';

type Outcome = 'ok' | 'mp' | 'dnf';

/** class, name, guess (s; null = never guessed), run (s), outcome. Times are
 * minutes where the real race has tens of minutes, so the demo is short. */
const RUNNERS: Array<[string, string, number | null, number, Outcome?]> = [
  // Gul, the children: everyone gets a prize, nobody is named furthest away.
  ['Gul', 'Nea Ekfors', 150, 158],
  ['Gul', 'Pim Hedmyr', 165, 140],
  ['Gul', 'My Granlid', 180, 210],
  ['Kort', 'Bo Almfors', 210, 213],
  ['Kort', 'Dag Bergfalk', 180, 247],
  ['Kort', 'Finn Cederhus', 260, 249],
  ['Kort', 'Hugo Dalmyr', 195, 176],
  ['Kort', 'Jon Ekfors', null, 232],
  ['Kort', 'Kaj Furudal', 240, 262, 'mp'],
  ['Kort', 'Alva Granlid', 225, 330],
  ['Mellan', 'Cia Hedmyr', 300, 296],
  ['Mellan', 'Ebba Almfors', 255, 266],
  ['Mellan', 'Gun Bergfalk', 280, 262],
  ['Mellan', 'Ines Cederhus', 270, 301],
  ['Mellan', 'Lo Dalmyr', null, 288],
  ['Mellan', 'Olle Furudal', 240, 330],
  ['Mellan', 'Rut Granlid', 320, 349],
  ['Mellan', 'Sten Hedmyr', 350, 322],
  ['Mellan', 'Tyra Ekfors', 290, 233],
  ['Mellan', 'Ulf Bergfalk', 310, 371, 'mp'],
  ['Mellan', 'Vera Almfors', 260, 402],
  ['Lång', 'Åke Furudal', 345, 346],
  ['Lång', 'Sigge Almfors', 360, 352],
  ['Lång', 'Tove Cederhus', 390, 421],
  ['Lång', 'Ulla Dalmyr', 330, 315],
  ['Lång', 'Viggo Ekfors', null, 340],
  ['Lång', 'Wilma Granlid', 400, 388],
  ['Lång', 'Axel Hedmyr', 420, 405, 'dnf'],
  ['Lång', 'Bea Bergfalk', 380, 430],
  ['Lång', 'Carl Furudal', 300, 455],
  ['Lång', 'Doris Almfors', 440, 449],
];
const GUESTS = [
  'Mormor Granlid',
  'Farfar Hedmyr',
  'Moster Almfors',
  'Morbror Dalmyr',
  'Faster Ekfors',
  'Morfar Bergfalk',
];
/** Who gets the next portion: unevenly, so the fika league has an order. */
const FIKA_TURNS = [0, 1, 0, 2, 1, 0, 3, 2, 0, 4, 1, 5];
/** The courses of the real day: control codes and length. */
const COURSES: Record<string, { codes: number[]; length_m: number }> = {
  Gul: { codes: [41, 42, 43], length_m: 2400 },
  Kort: { codes: [31, 33, 34, 35], length_m: 3300 },
  Mellan: { codes: [31, 32, 33, 34, 35], length_m: 4500 },
  Lång: { codes: [31, 32, 36, 33, 37, 34, 35], length_m: 6900 },
};
const START_IN_MS = 30_000;
const FIKA_EVERY_MS = 12_000;

export interface Demo {
  url: string;
  competitionId: string;
  handle: DbHandle;
  /** Resolves when the last card is read. */
  play(): Promise<void>;
  close(): Promise<void>;
}

export async function openDemo(opts: {
  speed: number;
  staticRoot?: string;
  log?: (line: string) => void;
}): Promise<Demo> {
  const { speed, log = () => {} } = opts;
  const handle = openDatabase(':memory:');
  const nodeId = ensureNodeId(handle);
  const app = await buildServer({
    logger: false,
    dbHandle: handle,
    nodeId,
    printerSink: { isPrinterConnected: async () => false, print: async () => {} },
    ...(opts.staticRoot ? { staticRoot: opts.staticRoot } : {}),
  });
  const closing = new AbortController();
  const close = async (): Promise<void> => {
    closing.abort();
    await app.close();
    handle.close();
  };

  const send = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    body?: object
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> => {
    const res = await app.inject({ method, url, ...(body ? { payload: body } : {}) });
    if (res.statusCode >= 300) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
    return res.json();
  };

  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: COMPETITION_TZ }).format(new Date());
  const offsetMin = competitionClockOffsetMin(date, null);
  /** Seconds since midnight on the competition clock, as a card stores it. */
  const cardSeconds = (ms: number): number =>
    Math.floor(((ms + offsetMin * 60_000) % 86_400_000) / 1000);

  const id = (await send('POST', '/api/competitions', { name: 'Julgissningen (demo)', date }))
    .id as string;
  const base = `/api/competitions/${id}`;
  await send('PATCH', base, { result_form: 'guess_time', theme: 'jul' });

  const classIds: Record<string, string> = {};
  for (const name of [...Object.keys(COURSES), 'Fika']) {
    classIds[name] = (await send('POST', `${base}/classes`, { name })).id;
  }
  await send('PATCH', `${base}/classes/${classIds['Fika']}`, { guesses: false });
  // As on the day: the children are never named furthest from their guess.
  await send('PATCH', `${base}/classes/${classIds['Gul']}`, { counts_worst: false });
  for (const [name, { codes, length_m }] of Object.entries(COURSES)) {
    await send('POST', `${base}/courses`, {
      name: `Bana ${name}`,
      class_id: classIds[name],
      length_m,
      controls: codes.map((control_code, order_idx) => ({ control_code, order_idx })),
    });
  }
  // No club: the day has none, and invented ones looked real.
  const enter = async (cls: string, name: string, card: number): Promise<string> =>
    (
      await send('POST', '/api/competitors', {
        competition_id: id,
        name,
        class_id: classIds[cls],
        card_number: card,
        consent: true,
      })
    ).id as string;

  for (const [i, [cls, name, guess]] of RUNNERS.entries()) {
    const runner = await enter(cls, name, 8_200_001 + i);
    if (guess !== null) {
      await send('POST', `${base}/guesses`, { competitor_id: runner, guess_ms: guess * 1000 });
    }
  }
  const guests: string[] = [];
  for (const [i, name] of GUESTS.entries()) {
    guests.push(await enter('Fika', name, 8_200_101 + i));
  }
  let portions = 0;
  const fika = async (): Promise<void> => {
    const n = portions++;
    await send('POST', `${base}/fika`, {
      competitor_id: guests[FIKA_TURNS[n % FIKA_TURNS.length]!],
      item: FIKA_ITEMS[n % FIKA_ITEMS.length],
    });
  };
  for (let i = 0; i < 6; i++) await fika();

  const station = new EventEmitter();
  attachBridge(station as unknown as SiMainStation, {
    handle,
    nodeId,
    getActiveCompetitionId: () => loadActiveCompetitionId(app),
    broadcast: (channel, envelope) => app.wsBroadcast(channel, envelope as never),
    projectionStore: app.projectionStore,
  });
  await send('POST', '/api/sessions/active-competition', { competition_id: id });

  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const startMs = Math.ceil((Date.now() + START_IN_MS / speed) / 1000) * 1000;
  await send('POST', `${base}/common-start`, { start_time_ms: startMs });

  const play = async (): Promise<void> => {
    const wait = (ms: number) => sleep(Math.max(0, ms), undefined, { signal: closing.signal });
    // A card read before the race has started in the app would not score.
    while ((await send('GET', base)).competition.race_started_at_ms === null) await wait(50);
    log('Starten har gått.');

    const reads = RUNNERS.map((r, i) => ({ r, card: 8_200_001 + i })).sort(
      (a, b) => a.r[3] - b.r[3]
    );
    let fikaAt = FIKA_EVERY_MS;
    for (const { r, card } of reads) {
      const [cls, name, , run, outcome = 'ok'] = r;
      while (fikaAt < run * 1000) {
        await wait(startMs + fikaAt / speed - Date.now());
        await fika();
        fikaAt += FIKA_EVERY_MS;
      }
      await wait(startMs + (run * 1000) / speed - Date.now());
      const codes = COURSES[cls]!.codes;
      // Felstämplat: the second control is missing. Brutit: half the course
      // and no finish punch.
      const punched =
        outcome === 'mp'
          ? codes.filter((_, i) => i !== 1)
          : outcome === 'dnf'
            ? codes.slice(0, Math.ceil(codes.length / 2))
            : codes;
      station.emit('cardRead', {
        cardNumber: card,
        raceResult: {
          cardNumber: card,
          checkTime: cardSeconds(startMs - 60_000),
          ...(outcome === 'dnf' ? {} : { finishTime: cardSeconds(startMs + run * 1000) }),
          punches: punched.map((code, i) => ({
            code,
            time: cardSeconds(startMs + (run * 1000 * (i + 1)) / (codes.length + 1)),
          })),
        },
      });
      log(
        `${cls}: ${name} ${outcome === 'ok' ? 'i mål' : outcome === 'mp' ? 'felstämplat' : 'bröt'}`
      );
    }
  };

  return { url, competitionId: id, handle, play, close };
}

async function main(): Promise<void> {
  // pnpm passes a bare `--` through to the script.
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { speed: { type: 'string', default: '1' } },
  });
  const speed = Number(values.speed);
  // Slower than real time, a card is read so late that its clock means the
  // next day (ADR-0009).
  if (!(speed >= 1)) throw new Error(`--speed must be 1 or more (got: ${values.speed})`);
  const staticRoot = fileURLToPath(new URL('../../web/build', import.meta.url));
  if (!existsSync(staticRoot)) throw new Error('Bygg webben först: pnpm demo:guess gör det.');

  const demo = await openDemo({ speed, staticRoot, log: (line) => console.log(line) });
  // `on`, not `once`: a second SIGINT must not cut the clean-up short.
  let stopping: Promise<void> | undefined;
  process.on('SIGINT', () => (stopping ??= demo.close().then(() => process.exit(0))));

  const at = `${demo.url}/competition/${demo.competitionId}`;
  console.log(`
Storbild       ${at}/storskarm   (även fikatavlan)
Resultat       ${at}/results
Speaker        ${at}/speaker     (välj klasser där)
Gissningsdisk  ${at}/gissa
Fikaknappar    ${at}/fika
Prisutdelning  ${at}/prisutdelning   (klicka fram; sista bilden publicerar)

Start om ${Math.round(START_IN_MS / 1000 / speed)} s. Ctrl-C avslutar; inget sparas.
`);
  try {
    await demo.play();
  } catch (err) {
    // Ctrl-C during the race: the clean-up above ends the process.
    if (stopping) return;
    throw err;
  }
  console.log('Alla är avlästa. Skärmarna ligger kvar tills Ctrl-C.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
