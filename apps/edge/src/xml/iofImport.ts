// Authored for lool. Not ported from upstream.
//
// IOF XML 3.0 StartList importer. Parses a StartList document and extracts
// PersonStart entries with start times, returning a structured array for the
// caller to match against local competitors.
//
// T-FILE-IMPORT mitigation (per S-5 /):
// - processEntities: false — billion-laughs cannot expand.
// - DOCTYPE/ENTITY pre-flight rejection in the route (same as parse.ts).
// - The caller caps the body to 5 MB via @fastify/multipart limits.

import { XMLParser } from 'fast-xml-parser';

import { clockToEpochMs } from '../time/competitionClock.ts';

// ---------------------------------------------------------------------------
// Safe parser instance — same config as parse.ts (T-FILE-IMPORT parity).
// ---------------------------------------------------------------------------

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // T-FILE-IMPORT: disable ALL entity expansion (billion-laughs prevention).
  processEntities: false,
  allowBooleanAttributes: true,
  parseAttributeValue: true,
  trimValues: true,
});

// ---------------------------------------------------------------------------
// Internal raw-node helpers (mirrors parse.ts).
// ---------------------------------------------------------------------------

type RawNode = Record<string, unknown> | undefined | null;

function toArray<T>(x: T | T[] | undefined | null): T[] {
  if (x === undefined || x === null) return [];
  return Array.isArray(x) ? x : [x];
}

function asString(x: unknown): string | null {
  if (x === undefined || x === null) return null;
  if (typeof x === 'string') return x.trim().length > 0 ? x.trim() : null;
  if (typeof x === 'number' || typeof x === 'boolean') return String(x);
  return null;
}

function asInt(x: unknown): number | null {
  const s = asString(x);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** xs:dateTime without Z/offset: date, then a time of day. */
const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)$/;

/** Parse an ISO 8601 dateTime string to epoch ms. One without Z/offset is
 * on the competition clock (`clockOffsetMin`, ADR-0009) — not the host's
 * zone, which Date.parse would use. Returns null when parsing fails so the
 * caller can report the entry rather than crash. */
function parseDateTimeMs(raw: unknown, clockOffsetMin: number): number | null {
  const s = asString(raw);
  if (s === null) return null;
  const local = LOCAL_DATE_TIME.exec(s);
  if (local !== null) {
    const [, date, h, m, sec] = local;
    return clockToEpochMs(date!, Number(h) * 3600 + Number(m) * 60 + Number(sec), clockOffsetMin);
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

// ---------------------------------------------------------------------------
// Public output shape.
// ---------------------------------------------------------------------------

export interface ImportedStartEntry {
  /** 1-based PersonStart position in the file (across all ClassStarts). */
  row: number;
  /** IOF-standard "Given Family" display name. */
  name: string;
  givenName: string;
  familyName: string;
  className: string;
  /** <Organisation><Name>, or null if absent. */
  club: string | null;
  /** Epoch ms parsed from the StartList's StartTime element (an offset-free
   * time is on the competition clock); null when missing or unparseable (the
   * route reports the row as skipped). */
  startTimeMs: number | null;
  /** SI card number from PersonRaceStart > ControlCard, if present. */
  siCard: number | null;
  /** Eventor person ID from Person > Id[@type='Eventor'], if present. */
  eventorPersonId: number | null;
  bibNumber: string | null;
}

/** Eventor person ID: Person > Id[@type='Eventor'] (or an untyped Id). */
function eventorPersonIdOf(personNode: RawNode): number | null {
  for (const pid of toArray(personNode?.['Id'] as unknown)) {
    if (!pid) continue;
    let type: string | null = null;
    let text: unknown;
    if (typeof pid === 'object') {
      const p = pid as Record<string, unknown>;
      type = asString(p['@_type']);
      text = p['#text'] ?? p;
    } else {
      text = pid;
    }
    if (type === null || type === 'Eventor') {
      const n = asInt(text);
      if (n !== null) return n;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public API.
// ---------------------------------------------------------------------------

/** Parse an IOF XML 3.0 StartList document and return an array of structured
 * start entries, one per named PersonStart (nothing is
 * dropped silently; entries without a StartTime have startTimeMs=null).
 * A StartTime without Z/offset is read on the competition clock,
 * `clockOffsetMin` minutes from UTC.
 *
 * This function is pure: no IO. The caller is responsible for the DOCTYPE
 * pre-flight and body size cap (import route). */
export function importStartList(xmlSource: string, clockOffsetMin: number): ImportedStartEntry[] {
  let raw: Record<string, unknown>;
  try {
    raw = parser.parse(xmlSource) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`Malformed XML: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }

  const startList = raw['StartList'] as RawNode;
  if (!startList) {
    throw new Error('XML root element is not <StartList>');
  }

  const entries: ImportedStartEntry[] = [];
  let row = 0;

  const classStarts = toArray(startList['ClassStart'] as RawNode | RawNode[]);
  for (const cs of classStarts) {
    if (!cs) continue;
    const classNode = (cs['Class'] ?? {}) as RawNode;
    // A nameless class is kept; the route reports its runners as unknown_class.
    const className = asString(classNode?.['Name']) ?? '';

    const personStarts = toArray(cs['PersonStart'] as RawNode | RawNode[]);
    for (const ps of personStarts) {
      if (!ps) continue;
      row += 1;

      const personNode = (ps['Person'] ?? {}) as RawNode;
      const nameNode = (personNode?.['Name'] ?? {}) as RawNode;
      const givenName = asString(nameNode?.['Given']) ?? '';
      const familyName = asString(nameNode?.['Family']) ?? '';
      const name = `${givenName} ${familyName}`.trim();
      if (name.length === 0) continue;

      const eventorPersonId = eventorPersonIdOf(personNode);

      // Start element (PersonRaceStart). We take the first Start child.
      const startNodes = toArray(ps['Start'] as RawNode | RawNode[]);
      const startNode = (startNodes[0] ?? {}) as RawNode;

      const startTimeMs = parseDateTimeMs(startNode?.['StartTime'], clockOffsetMin);
      const club = asString(((ps['Organisation'] ?? {}) as RawNode)?.['Name']);

      // BibNumber
      const bibNumber = asString(startNode?.['BibNumber']);

      // ControlCard — SI card number (same logic as entryImport).
      let siCard: number | null = null;
      const cards = toArray(startNode?.['ControlCard'] as unknown);
      for (const card of cards) {
        if (!card) continue;
        let punchingSystem: string | null = null;
        let textValue: unknown;
        if (typeof card === 'object') {
          const c = card as Record<string, unknown>;
          punchingSystem = asString(c['@_punchingSystem']);
          textValue = c['#text'] ?? null;
        } else {
          textValue = card;
        }
        if (punchingSystem !== null && punchingSystem !== 'SI') continue;
        const n = asInt(textValue);
        if (n !== null) {
          siCard = n;
          break;
        }
      }

      entries.push({
        row,
        name,
        givenName,
        familyName,
        className,
        club,
        startTimeMs,
        siCard,
        eventorPersonId,
        bibNumber,
      });
    }
  }

  return entries;
}

// ---------------------------------------------------------------------------
// ResultList — an earlier stage's results for a pursuit (SOFT TR 7.4.1).
// ---------------------------------------------------------------------------

export interface ImportedResult {
  /** 1-based PersonResult position in the file (across all ClassResults). */
  row: number;
  name: string;
  className: string;
  club: string | null;
  eventorPersonId: number | null;
  /** Running time in whole seconds, as ms: OverallResult/Time when present
   * (the total over earlier stages), else Result/Time. Null when missing. */
  timeMs: number | null;
  /** IOF ResultStatus of the same element ('OK', 'MissingPunch', …). */
  status: string | null;
}

/** Parse an IOF XML 3.0 ResultList (e.g. day 1 from MeOS or Eventor):
 * one entry per named PersonResult, first Result only. Pure; the caller does
 * the DOCTYPE pre-flight, size cap and XSD validation. */
export function importResultList(xmlSource: string): ImportedResult[] {
  let raw: Record<string, unknown>;
  try {
    raw = parser.parse(xmlSource) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`Malformed XML: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  const resultList = raw['ResultList'] as RawNode;
  if (!resultList) throw new Error('XML root element is not <ResultList>');

  const entries: ImportedResult[] = [];
  let row = 0;
  for (const cr of toArray(resultList['ClassResult'] as RawNode | RawNode[])) {
    if (!cr) continue;
    const className = asString(((cr['Class'] ?? {}) as RawNode)?.['Name']) ?? '';
    for (const pr of toArray(cr['PersonResult'] as RawNode | RawNode[])) {
      if (!pr) continue;
      row += 1;
      const personNode = (pr['Person'] ?? {}) as RawNode;
      const nameNode = (personNode?.['Name'] ?? {}) as RawNode;
      const name =
        `${asString(nameNode?.['Given']) ?? ''} ${asString(nameNode?.['Family']) ?? ''}`.trim();
      if (name.length === 0) continue;
      const result = (toArray(pr['Result'] as RawNode | RawNode[])[0] ?? {}) as RawNode;
      const overall = (result?.['OverallResult'] ?? null) as RawNode;
      const source = overall ?? result;
      const seconds = Number(asString(source?.['Time']));
      entries.push({
        row,
        name,
        className,
        club: asString(((pr['Organisation'] ?? {}) as RawNode)?.['Name']),
        eventorPersonId: eventorPersonIdOf(personNode),
        // SOFT TR 4.20.7: whole seconds.
        timeMs:
          asString(source?.['Time']) !== null && Number.isFinite(seconds)
            ? Math.round(seconds) * 1000
            : null,
        status: asString(source?.['Status']),
      });
    }
  }
  return entries;
}
