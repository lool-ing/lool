// Authored for lool. Not ported from upstream.
//
// Competition clock for apps/edge. The implementation (and the single
// COMPETITION_TZ constant) lives in @lool-ing/shared-types so the web app
// uses the same code; edge modules import it from here. Timing goes through
// the fixed-offset helpers (ADR-0009); localToEpochMs is civil time, for
// the calendar only (event-code expiry).
//
// Notes:
// - docs/decisions/0009-fixed-offset-competition-clock.md

export {
  COMPETITION_TZ,
  localToEpochMs,
  zoneOffsetMs,
  competitionClockOffsetMin,
  clockToEpochMs,
  epochToClockSeconds,
  formatClockTime,
  formatClockDateTime,
} from '@lool-ing/shared-types';
