// tests/e2e/helpers/seed.ts
// Authored for lool. Not ported from upstream.
//
// Seed a throwaway competition through the edge API (loopback = operator)
// and simulate card reads. Same calls as readout.spec.ts's setup().
// Synthetic data only: the IOF sample EntryList (Anna Andersson H21
// 7524126, Cia Carlsson D21 1083339) plus a generated course.

import { expect, type APIRequestContext } from '@playwright/test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { longCourseXml } from './long-course.ts';

export const BASE = 'http://localhost:5174';
const ENTRYLIST = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../apps/edge/test/fixtures/iof30-entrylist-sample.xml'
);

async function importXml(
  request: APIRequestContext,
  id: string,
  name: string,
  buffer: Buffer
): Promise<void> {
  const res = await request.post(`${BASE}/api/competitions/${id}/import`, {
    multipart: { file: { name, mimeType: 'application/xml', buffer } },
  });
  expect(res.status(), `${name}: ${await res.text()}`).toBe(201);
}

export async function seedCompetition(
  request: APIRequestContext,
  opts: { controls: number; start?: boolean; name?: string }
): Promise<{ competitionId: string }> {
  const created = await request.post(`${BASE}/api/competitions`, {
    data: { name: opts.name ?? `Designlabb ${Date.now()}`, date: '2026-10-09' },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await importXml(request, id, 'coursedata.xml', Buffer.from(longCourseXml(opts.controls)));
  await importXml(request, id, 'entrylist.xml', await readFile(ENTRYLIST));
  const active = await request.post(`${BASE}/api/sessions/active-competition`, {
    data: { competition_id: id },
  });
  expect(active.status()).toBe(200);
  if (opts.start ?? true) {
    const start = await request.post(`${BASE}/api/competitions/${id}/start-race`);
    expect([200, 201]).toContain(start.status());
  }
  return { competitionId: id };
}

/** Every class takes a drawn start list with the time from the start punch,
 * what a class made without a level got before ADR-0012. A competition made
 * without a level now gives its classes free start; screens that draw say
 * otherwise. */
export async function useDrawnStarts(request: APIRequestContext, id: string): Promise<void> {
  const res = await request.get(`${BASE}/api/competitions/${id}/classes`);
  const { classes } = (await res.json()) as { classes: Array<{ id: string }> };
  for (const c of classes) {
    const patched = await request.patch(`${BASE}/api/competitions/${id}/classes/${c.id}`, {
      data: { start_method: 'start_punch' },
    });
    expect(patched.status(), await patched.text()).toBe(200);
  }
}

const clock = (s: number) => ({ seconds_in_half_day: s, half_day: 0, weekday: null });

/** Punch `codes` in order, 2 min apart, starting 10:00:00 unless given. */
export async function simulateRead(
  request: APIRequestContext,
  competitionId: string,
  card: number,
  codes: number[],
  opts: { start?: number; finish?: number } = {}
): Promise<void> {
  const start = opts.start ?? 10 * 3600;
  const body: Record<string, unknown> = {
    competition_id: competitionId,
    card_number: card,
    card_type: 'SI10',
    punches: codes.map((c, i) => ({ control_code: c, time_ms: (start + 120 * (i + 1)) * 1000 })),
    start: clock(start),
    finish: clock(opts.finish ?? start + 120 * (codes.length + 1)),
  };
  const res = await request.post(`${BASE}/api/__dev/simulate-read`, { data: body });
  expect(res.status(), `simulate-read: ${await res.text()}`).toBe(201);
}

export async function voidControl(
  request: APIRequestContext,
  competitionId: string,
  code: number
): Promise<void> {
  const res = await request.post(
    `${BASE}/api/competitions/${competitionId}/voided-controls/${code}`
  );
  expect([200, 201, 204], await res.text()).toContain(res.status());
}
