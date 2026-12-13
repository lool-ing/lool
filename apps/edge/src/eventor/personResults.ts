// Authored for lool. Not ported from upstream.
//
// One person's results in Eventor for a period, boiled down to what the
// prognosis page needs: the pace and the course length of each OK race.
//
// GET /api/results/person?personId=&fromDate=&toDate= returns Eventor's
// own ResultListList. It has no course length, but an individual result
// often carries <KilometreTime> (Eventor's own min/km), so the length is
// Time / KilometreTime. Results without it, and relays (TeamResult), are
// left out. Multi-day events have a RaceResult per stage.

import { XMLParser } from 'fast-xml-parser';

/** One OK race: pace in seconds per km, course length in metres. */
export interface PastRun {
  pace_s_per_km: number;
  length_m: number;
}

const DEFAULT_BASE_URL = 'https://eventor.orientering.se/api/';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ['ResultList', 'ClassResult', 'PersonResult', 'RaceResult'].includes(name),
});

/** "1:03:16" or "48:11" → seconds; null when not a clock time. */
function seconds(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d+(:\d{1,2}){1,2}$/.test(v)) return null;
  return v.split(':').reduce((s, p) => s * 60 + Number(p), 0);
}

type Node = Record<string, unknown>;
const list = (v: unknown): Node[] => (Array.isArray(v) ? (v as Node[]) : []);

/** Throws on anything but a ResultListList (a maintenance page, an empty
 * body), so a refresh never mistakes it for a year without races. */
export function parsePersonResults(xml: string, personId: number): PastRun[] {
  const doc = parser.parse(xml) as Node;
  if (!('ResultListList' in doc)) throw new Error('eventor results/person: not a ResultListList');
  const root = doc['ResultListList'] as Node | undefined;
  const runs: PastRun[] = [];
  for (const rl of list(root?.['ResultList']))
    for (const cr of list(rl['ClassResult']))
      for (const pr of list(cr['PersonResult'])) {
        if (String((pr['Person'] as Node | undefined)?.['PersonId']) !== String(personId)) continue;
        const results = [pr['Result'], ...list(pr['RaceResult']).map((r) => r['Result'])];
        for (const r of results as Array<Node | undefined>) {
          if (r === undefined || (r['CompetitorStatus'] as Node)?.['@_value'] !== 'OK') continue;
          const time = seconds(r['Time']);
          const pace = seconds(r['KilometreTime']);
          if (time === null || pace === null || time === 0 || pace === 0) continue;
          runs.push({ pace_s_per_km: pace, length_m: Math.round((time / pace) * 1000) });
        }
      }
  return runs;
}

export async function fetchPersonResults(opts: {
  apiKey: string;
  personId: number;
  /** 'YYYY-MM-DD', inclusive. */
  fromDate: string;
  /** 'YYYY-MM-DD', exclusive. */
  toDate: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}): Promise<PastRun[]> {
  const q = new URLSearchParams({
    personId: String(opts.personId),
    fromDate: `${opts.fromDate} 00:00:00`,
    toDate: `${opts.toDate} 00:00:00`,
  });
  const res = await (opts.fetchImpl ?? fetch)(
    `${opts.baseUrl ?? DEFAULT_BASE_URL}results/person?${q}`,
    { method: 'GET', headers: { ApiKey: opts.apiKey }, signal: AbortSignal.timeout(60_000) }
  );
  if (!res.ok) throw new Error(`eventor results/person: HTTP ${res.status}`);
  return parsePersonResults(await res.text(), opts.personId);
}
