// Authored for lool. Not ported from upstream.
//
// node:test coverage for the Eventor read-only lookup module
// Validates four behaviors:
//
//   - lookupBySiCard returns a hit shape with the JOIN-resolved club_name
//     for the seeded SI card.
//   - lookupBySiCard returns the miss shape for an unseeded SI card.
//   - lookupByNamePrefix returns up to N suggestions ordered by family_name
//     prefix match, with club_name resolved via LEFT JOIN.
//   - lookupByNamePrefix returns [] for an empty prefix (caller is expected
//     to gate on minLength 2).
//
// Notes:
// - re-uses the same competitors-sample.xml fixture seeded via ingestEventorCache

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDatabase, type DbHandle } from '../db/index.ts';
import { eventorCompetitors } from '../db/schema.ts';
import { ingestEventorCache } from './cache.ts';
import {
  lookupBySiCard,
  lookupByNamePrefix,
  searchCompetitorsByName,
  searchClubsByName,
  type EventorLookupHit,
  type EventorLookupMany,
} from './lookup.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIX_DIR = path.join(__dirname, '__fixtures__');
const COMPETITORS_XML = path.join(FIX_DIR, 'competitors-sample.xml');
const CLUBS_XML = path.join(FIX_DIR, 'clubs-sample.xml');

function withSeededDb(fn: (handle: DbHandle) => void | Promise<void>): Promise<void> {
  const handle = openDatabase(':memory:');
  return (async () => {
    await ingestEventorCache(handle, COMPETITORS_XML, CLUBS_XML, 1_700_000_000_000);
    try {
      await fn(handle);
    } finally {
      handle.close();
    }
  })();
}

describe('eventor lookup module', () => {
  test('lookupBySiCard returns hit shape with JOIN-resolved club_name', async () => {
    await withSeededDb((handle) => {
      const res = lookupBySiCard(handle, 8999902, null);
      assert.equal(res.hit, true);
      const hit = res as EventorLookupHit;
      assert.equal(hit.person_id, 1001);
      assert.equal(hit.family_name, 'Testsson');
      assert.equal(hit.given_name, 'Erik');
      assert.equal(hit.club_id, 637);
      assert.equal(hit.club_name, 'Norra Skogsby OK');
    });
  });

  test('lookupBySiCard returns miss shape for unseeded card', async () => {
    await withSeededDb((handle) => {
      const res = lookupBySiCard(handle, 99999999, null);
      assert.equal(res.hit, false);
    });
  });

  test('lookupBySiCard returns hit with alternatives:1 when duplicate si_card resolved by recency', async () => {
    // Schema tolerates duplicate si_card values (family-shared, replacement,
    // rental pool — schema.ts eventor_competitors). Lookup adds
    // context-aware disambiguation: recency rule picks the winner when no
    // competition context is supplied, and the WalkupModal shows +N andra chip.
    await withSeededDb((handle) => {
      // Anna gets an older modifyDateMs than Erik (2024-12-12 fixture) so
      // Erik wins the recency rule.
      handle.db
        .insert(eventorCompetitors)
        .values({
          personId: 9_999_999,
          familyName: 'Testsson',
          givenName: 'Anna',
          clubId: 637,
          siCard: 8999902,
          emitCard: null,
          modifyDateMs: 1_700_000_000_000, // 2023-11-15 — older than Erik
        })
        .run();

      const res = lookupBySiCard(handle, 8999902, null);
      // Erik (2024-12-12) has a higher modifyDateMs → wins recency rule.
      assert.equal(res.hit, true);
      const hit = res as EventorLookupHit;
      assert.equal(hit.given_name, 'Erik', 'Erik wins recency over Anna');
      assert.equal(hit.alternatives, 1, 'one alternative exists (Anna)');
      assert.equal(hit.club_name, 'Norra Skogsby OK');
    });
  });

  test("lookupBySiCard returns 'many' shape for exact recency-tie duplicates", async () => {
    // When two candidates share the same modifyDateMs (exact tie), the
    // recency rule cannot pick a winner → return 'many' to force operator pick.
    await withSeededDb((handle) => {
      // Erik fixture has modifyDateMs from "2024-12-12T09:46:45Z" — use
      // the same value for Anna to create a tie.
      const erikMsRow = handle.sqlite
        .prepare<[], { v: number }>(
          `SELECT modify_date_ms AS v FROM eventor_competitors WHERE person_id = 1001`
        )
        .get();
      const erikMs = erikMsRow?.v ?? 0;
      handle.db
        .insert(eventorCompetitors)
        .values({
          personId: 9_999_999,
          familyName: 'Testsson',
          givenName: 'Anna',
          clubId: 637,
          siCard: 8999902,
          emitCard: null,
          modifyDateMs: erikMs, // exact tie → 'many'
        })
        .run();

      const res = lookupBySiCard(handle, 8999902, null);
      assert.equal(res.hit, 'many');
      const many = res as EventorLookupMany;
      assert.equal(many.candidates.length, 2);
      // Family-name asc, given-name asc — deterministic ordering.
      assert.equal(many.candidates[0]!.given_name, 'Anna');
      assert.equal(many.candidates[1]!.given_name, 'Erik');
      assert.equal(many.candidates[0]!.club_name, 'Norra Skogsby OK');
      assert.equal(many.candidates[1]!.club_name, 'Norra Skogsby OK');
    });
  });

  test('lookupByNamePrefix returns Östtest row with resolved club_name', async () => {
    await withSeededDb((handle) => {
      const rows = lookupByNamePrefix(handle, 'Östt', 20);
      const osttest = rows.find((r) => r.family_name === 'Östtest');
      assert.ok(osttest, 'expected Östtest row in suggestions');
      assert.equal(osttest.given_name, 'Pär');
      assert.equal(osttest.club_name, 'Norra Skogsby OK');
      assert.equal(osttest.si_card, null);
    });
  });

  test('lookupByNamePrefix returns [] for empty prefix', async () => {
    await withSeededDb((handle) => {
      const rows = lookupByNamePrefix(handle, '', 20);
      assert.deepEqual(rows, []);
    });
  });
});

describe('eventor lookup FTS5 — searchCompetitorsByName', () => {
  test('matches given name as a leading prefix (Erik → Testsson, Erik)', async () => {
    await withSeededDb((handle) => {
      const rows = searchCompetitorsByName(handle, 'erik', 20);
      const hit = rows.find((r) => r.family_name === 'Testsson');
      assert.ok(hit, 'expected Testsson row matching given_name prefix');
      assert.equal(hit.given_name, 'Erik');
    });
  });

  test('matches across given AND family in either word order (erik tes, tes erik)', async () => {
    await withSeededDb((handle) => {
      const a = searchCompetitorsByName(handle, 'erik tes', 20);
      const b = searchCompetitorsByName(handle, 'tes erik', 20);
      assert.ok(a.find((r) => r.family_name === 'Testsson' && r.given_name === 'Erik'));
      assert.ok(b.find((r) => r.family_name === 'Testsson' && r.given_name === 'Erik'));
    });
  });

  test('"Given Family", "Family Given" and parts of both find the person', async () => {
    await withSeededDb((handle) => {
      handle.db
        .insert(eventorCompetitors)
        .values({
          personId: 9_999_801,
          familyName: 'Klasson',
          givenName: 'Rikard',
          clubId: 637,
          siCard: null,
          emitCard: null,
          modifyDateMs: 1_700_000_000_000,
        })
        .run();
      for (const q of [
        'Rikard Klasson',
        'Klasson Rikard',
        'rik klas',
        'klas rik',
        'Klasson, Rikard',
      ]) {
        const rows = searchCompetitorsByName(handle, q, 20);
        assert.ok(
          rows.some((r) => r.person_id === 9_999_801),
          `${q}: ${JSON.stringify(rows.map((r) => r.person_id))}`
        );
      }
    });
  });

  test('folds diacritics (osttest → Östtest, par → Pär)', async () => {
    await withSeededDb((handle) => {
      const a = searchCompetitorsByName(handle, 'osttest', 20);
      assert.ok(a.find((r) => r.family_name === 'Östtest'));
      const b = searchCompetitorsByName(handle, 'par', 20);
      assert.ok(b.find((r) => r.given_name === 'Pär'));
    });
  });

  test('returns [] for whitespace-only / sanitised-empty query', async () => {
    await withSeededDb((handle) => {
      assert.deepEqual(searchCompetitorsByName(handle, '', 20), []);
      assert.deepEqual(searchCompetitorsByName(handle, '   ', 20), []);
      assert.deepEqual(searchCompetitorsByName(handle, '* ( )', 20), []);
    });
  });

  test('limit clamps the result count', async () => {
    await withSeededDb((handle) => {
      // All 3 fixture competitors share club_name 'Norra Skogsby OK' — the
      // FTS5 club_name column matches every row for the 'norra' token.
      // limit=2 must clamp the 3-match set down to 2.
      const rows = searchCompetitorsByName(handle, 'norra', 2);
      assert.equal(rows.length, 2);
    });
  });

  test('club_id filter narrows the result set to that federation club', async () => {
    await withSeededDb((handle) => {
      // 'norra' matches both Testsson (club 637) and Östtest (club 637)
      // via their club_name column. Provsson (no club) does not match.
      const all = searchCompetitorsByName(handle, 'norra', 20);
      assert.equal(all.length, 2);

      const inNSK = searchCompetitorsByName(handle, 'norra', 20, 637);
      assert.equal(inNSK.length, 2);
      assert.ok(inNSK.every((r) => r.club_name === 'Norra Skogsby OK'));

      const inOther = searchCompetitorsByName(handle, 'norra', 20, 999_999);
      assert.equal(inOther.length, 0);
    });
  });

  test('splits on commas/semicolons so "Testsson, Erik" matches the same row as "Testsson Erik"', async () => {
    await withSeededDb((handle) => {
      const a = searchCompetitorsByName(handle, 'Testsson, Erik', 20);
      const b = searchCompetitorsByName(handle, 'Testsson Erik', 20);
      assert.deepEqual(
        a.map((r) => r.person_id),
        b.map((r) => r.person_id)
      );
      assert.ok(a.find((r) => r.family_name === 'Testsson' && r.given_name === 'Erik'));
    });
  });
});

describe('eventor lookup FTS5 — searchClubsByName', () => {
  test('matches by short_name (NSK → Norra Skogsby OK)', async () => {
    await withSeededDb((handle) => {
      const rows = searchClubsByName(handle, 'nsk', 10);
      assert.ok(rows.find((r) => r.name === 'Norra Skogsby OK'));
    });
  });

  test('matches by full name token (skogsby → Norra Skogsby OK)', async () => {
    await withSeededDb((handle) => {
      const rows = searchClubsByName(handle, 'skogsby', 10);
      assert.ok(rows.find((r) => r.name === 'Norra Skogsby OK'));
    });
  });

  test('matches across both word splits (norra skogsby AND skogsby norra)', async () => {
    await withSeededDb((handle) => {
      const a = searchClubsByName(handle, 'norra skogsby', 10);
      const b = searchClubsByName(handle, 'skogsby norra', 10);
      assert.ok(a.find((r) => r.name === 'Norra Skogsby OK'));
      assert.ok(b.find((r) => r.name === 'Norra Skogsby OK'));
    });
  });

  test('returns [] for empty / sanitised-empty query', async () => {
    await withSeededDb((handle) => {
      assert.deepEqual(searchClubsByName(handle, '', 10), []);
      assert.deepEqual(searchClubsByName(handle, '   ', 10), []);
    });
  });
});
