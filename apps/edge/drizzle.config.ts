// Authored for lool. Not ported from upstream.
//
// drizzle-kit configuration for the @lool-ing/edge package. Dev-only — this
// file is read by `pnpm db:generate`. Runtime migrator
// (apps/edge/src/db/migrate.ts) does NOT read this file; it resolves the
// migrations folder relative to import.meta.url so the published tarball
// works without a drizzle.config.ts on disk.
//
// Notes:
// - migrations are hand-written (ADR-0004); drizzle-kit's schema-as-TS has no trigger or FTS5 primitive, so `db:generate` output is a draft at most

import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './drizzle',
  casing: 'snake_case',
});
