// Authored for lool. Not ported from upstream.
//
// Classes the organiser hides from the public: Liveresultat leaves them
// out; Eventor's lists keep them, since Eventor invoices
// from the uploaded result list (a coffee class, OLA's "Används ej"). Kept
// in the config table, one JSON list of class ids per competition.

import { eq } from 'drizzle-orm';

import type { DbHandle } from './index.ts';
import { config } from './schema.ts';

const key = (competitionId: string) => `hidden_classes_${competitionId}`;

export function hiddenClassIds(handle: DbHandle, competitionId: string): Set<string> {
  const row = handle.db
    .select({ value: config.value })
    .from(config)
    .where(eq(config.key, key(competitionId)))
    .get();
  return new Set(row ? (JSON.parse(row.value) as string[]) : []);
}

export function setClassHidden(
  handle: DbHandle,
  competitionId: string,
  classId: string,
  hidden: boolean
): void {
  const ids = hiddenClassIds(handle, competitionId);
  if (hidden) ids.add(classId);
  else ids.delete(classId);
  const value = JSON.stringify([...ids]);
  handle.db
    .insert(config)
    .values({ key: key(competitionId), value })
    .onConflictDoUpdate({ target: config.key, set: { value } })
    .run();
}
