// Authored for lool. Not ported from upstream.
//
// Thin re-export of the reader layer's card-number → card-type inference helper. Lives
// here so apps/edge consumers (bridge + cardReadPayload) don't reach into
// `@lool-ing/sportident`'s SiCard subtree directly — single import surface keeps
// the boundary clean.
//
// reader-layer exports the function as `inferCardType` (from
// `src/SiCard/cardTypeFromNumber.ts` in @lool-ing/sportident). The spec
// names the binding `cardTypeFromNumber` because that's also the source
// filename and the more conventional name. We rename on re-export so apps/edge
// reads as the spec writes — the reader-layer surface still exports both names.
//
// Notes:
// - "cardType.ts — reused from @lool-ing/sportident src/SiCard/cardTypeFromNumber.ts (re-export only)"
// - single source of truth for card-number → card-type mapping

export { inferCardType as cardTypeFromNumber } from '@lool-ing/sportident';
