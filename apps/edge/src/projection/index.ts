// Authored for lool. Not ported from upstream.
//
// Public barrel for the projection layer. (WS results channel),
// (web client wire types), and (IOF XML export) all
// consume the reducer through this surface.

export * from './types.ts';
export { reduce } from './reduce.ts';
export type { ReduceInput, CourseWithControlCodes } from './reduce.ts';
export { detectStatus } from './dnfMp.ts';
export type { DetectInput, StatusResult } from './dnfMp.ts';
export { matchCardToCompetitor, buildCardIndex } from './matching.ts';
export type { CardIndex } from './matching.ts';
export { halfDayClockToMs } from './halfDayClockMath.ts';
