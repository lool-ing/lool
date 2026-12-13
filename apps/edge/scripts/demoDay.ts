// Authored for lool. Not ported from upstream.
//
// The demos' competition day, invented from a seed: the speaker demo
// (apps/web/src/demo) plays it, and the app demo's recorder
// (recordAppDemo.ts) runs it through the real server. Nothing here
// comes from a recorded competition: the event, clubs, names, classes,
// start lists and every time are made up from the constants below and a
// seeded random generator. The same seed always gives the same day, and
// the shape of the day cannot point at a real event, as a recorded one can.

export interface SpeakerDemoData {
  name: string;
  date: string;
  clock_offset_min: number;
  radio_controls: number[];
  finish_codes: number[];
  /** [from, to]: runners passed a radio control but no punch came in. */
  radio_outages: number[][];
  clubs: string[];
  /** By name; `controls` = the course's radio controls in course order. */
  classes: Array<{ name: string; controls: number[] }>;
  /** [name, club, class, start, start known from the morning (1) or only
   * from the card (0), when the result became known, final status,
   * running time if OK]. */
  runners: Array<Array<string | number | null>>;
  /** [received, runner, control code, punch time], in the order received. */
  radio: number[][];
}

export const DEMO_SEED = 20260516;

const FIRST_START = 10 * 3600;
const START_INTERVAL = 120;
const RADIO = [50, 90];
const FINISH = 100;
const OUTAGE = [11 * 3600 + 25 * 60, 11 * 3600 + 31 * 60];

/** name, runners [min, max], the winner's time in minutes, radio controls,
 * drawn start list (else the start comes from the card's start punch). */
const CLASSES: Array<[string, [number, number], number, number[], boolean]> = [
  ['D10', [5, 9], 18, [], false],
  ['D12', [6, 10], 24, [50], true],
  ['D14', [8, 12], 30, [50], true],
  ['D16', [8, 14], 38, RADIO, true],
  ['D18', [6, 12], 44, RADIO, true],
  ['D21', [12, 20], 55, RADIO, true],
  ['D35', [5, 9], 45, RADIO, true],
  ['D45', [6, 10], 42, RADIO, true],
  ['D55', [5, 9], 40, [50], true],
  ['D65', [4, 8], 38, [50], true],
  ['H10', [5, 9], 17, [], false],
  ['H12', [6, 10], 22, [50], true],
  ['H14', [8, 12], 28, [50], true],
  ['H16', [8, 14], 36, RADIO, true],
  ['H18', [6, 12], 45, RADIO, true],
  ['H21', [14, 22], 62, RADIO, true],
  ['H35', [6, 10], 50, RADIO, true],
  ['H45', [6, 12], 47, RADIO, true],
  ['H55', [5, 10], 44, [50], true],
  ['H65', [4, 8], 40, [50], true],
];

const CLUBS = [
  'OK Lingonriset',
  'IF Kottebacken',
  'SK Mossmyren',
  'OK Stigfinnarna',
  'Lodjurens IK',
  'Tallkottens OK',
  'IK Granbarren',
  'OK Älgstigen',
  'SK Blåbärsbacken',
  'OK Myrstacken',
  'IF Gläntan',
  'OK Kompassrosen',
];

const GIVEN_D = [
  'Alva',
  'Astrid',
  'Ebba',
  'Elin',
  'Ella',
  'Freja',
  'Hanna',
  'Ida',
  'Ines',
  'Julia',
  'Klara',
  'Linnea',
  'Maja',
  'Moa',
  'Nora',
  'Sara',
  'Selma',
  'Signe',
  'Tilda',
  'Vera',
  'Agnes',
  'Lova',
  'Majken',
  'Stina',
];
const GIVEN_H = [
  'Albin',
  'Anton',
  'Axel',
  'Elias',
  'Emil',
  'Erik',
  'Filip',
  'Gustav',
  'Hugo',
  'Isak',
  'Jonatan',
  'Lukas',
  'Melker',
  'Nils',
  'Oskar',
  'Otto',
  'Sixten',
  'Ture',
  'Viktor',
  'Vilgot',
  'Arvid',
  'Edvin',
  'Ivar',
  'Love',
];
const FAMILY = [
  'Ahlström',
  'Berglund',
  'Dahlberg',
  'Ekholm',
  'Forsell',
  'Granlund',
  'Hedlund',
  'Holmqvist',
  'Isaksson',
  'Jonsson',
  'Krantz',
  'Lindgren',
  'Lundmark',
  'Mossberg',
  'Nordin',
  'Ottosson',
  'Palm',
  'Rydberg',
  'Sandell',
  'Sjöberg',
  'Strand',
  'Tallberg',
  'Viklund',
  'Åkesson',
];

/** mulberry32: small, fast and the same in every browser. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function generateSpeakerDay(seed: number): SpeakerDemoData {
  const rnd = random(seed);
  const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(list: T[]): T => list[Math.floor(rnd() * list.length)]!;
  const inOutage = (s: number): boolean => s >= OUTAGE[0]! && s <= OUTAGE[1]!;

  const used = new Set<string>();
  const nameFor = (women: boolean): string => {
    for (;;) {
      const name = `${pick(women ? GIVEN_D : GIVEN_H)} ${pick(FAMILY)}`;
      if (!used.has(name)) return (used.add(name), name);
    }
  };

  const runners: SpeakerDemoData['runners'] = [];
  const radio: number[][] = [];
  let lastStart = FIRST_START;

  CLASSES.forEach(([name, [min, max], winnerMin, controls, drawn], cls) => {
    const firstStart = FIRST_START + int(0, 20) * 60;
    const count = int(min, max);
    for (let i = 0; i < count; i++) {
      const start = firstStart + i * START_INTERVAL;
      lastStart = Math.max(lastStart, start);
      // The first runner sets the pace; the rest spread out behind.
      const time = Math.round(
        winnerMin * 60 * (i === 0 ? 1 + rnd() * 0.05 : 1 + 0.65 * rnd() ** 1.4)
      );
      const roll = rnd();
      const status = roll < 0.04 ? 'DNS' : roll < 0.08 ? 'DNF' : roll < 0.12 ? 'MP' : 'OK';
      const ran = status === 'DNF' ? Math.round(time * 0.75) : time;
      const known = status === 'DNS' ? 0 : start + ran + int(20, 240);
      const runner = runners.length;
      runners.push([
        nameFor(name.startsWith('D')),
        rnd() < 0.03 ? null : int(0, CLUBS.length - 1),
        cls,
        status === 'DNS' && !drawn ? null : start,
        drawn ? 1 : 0,
        known,
        status,
        status === 'OK' ? time : null,
      ]);
      if (status === 'DNS') continue;
      const fractions = controls.length === 1 ? [0.5] : [0.42, 0.78];
      controls.forEach((code, k) => {
        const punch = start + Math.round(time * (fractions[k]! + (rnd() - 0.5) * 0.08));
        if (punch < start + ran && !inOutage(punch))
          radio.push([punch + int(1, 15), runner, code, punch]);
      });
      // The finish unit sends most finishes; drawn classes only, as the
      // board needs a start to place them.
      const finish = start + time;
      if (drawn && status !== 'DNF' && rnd() < 0.92 && !inOutage(finish))
        radio.push([finish + int(2, 8), runner, FINISH, finish]);
    }
  });

  // Non-starters are marked when the last starter has gone.
  for (const r of runners) if (r[6] === 'DNS') r[5] = lastStart + int(300, 900);
  radio.sort((a, b) => a[0]! - b[0]!);

  return {
    name: 'Demotävlingen',
    date: '2026-05-16',
    clock_offset_min: 120,
    radio_controls: RADIO,
    finish_codes: [FINISH],
    radio_outages: [OUTAGE],
    clubs: CLUBS,
    classes: CLASSES.map(([name, , , controls]) => ({ name, controls })),
    runners,
    radio,
  };
}
