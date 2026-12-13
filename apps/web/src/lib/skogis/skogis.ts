// Authored for lool. Not ported from upstream.
//
// "Skogis" — procedural collectible critter generator for the Kids receipt
// template.
//
// MOVED to packages/shared-types/src/skogis.ts so the
// apps/edge ESC/POS kids template can consume the same generator. This file
// is now a thin re-export to preserve the original import path:
// `#lib/skogis/skogis.ts` still resolves for Kids.svelte + the determinism
// tests (skogis.test.ts), no source changes needed there.
//
// Consumers that need the type system entry point should prefer importing
// directly from `@lool-ing/shared-types`; this re-export is retained only to
// keep Kids.svelte + tests compiling.
//
// Notes:
// - original home — preserved import path

export {
  skogisFromInput,
  skogisGeometry,
  skogisDisplayName,
  skogisHash,
  skogisRng,
  SKOGIS_INK,
  SKOGIS_PAPER,
  SKOGIS_PALETTES,
  SKOGIS_SPECIES,
} from '@lool-ing/shared-types';
export type {
  SkogisInput,
  SkogisDescriptor,
  SkogisPalette,
  SkogisGeometry,
  SkogisStats,
} from '@lool-ing/shared-types';
