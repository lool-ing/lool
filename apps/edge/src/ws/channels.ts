// Authored for lool. Not ported from upstream.
//
// Pure channel-name parsing + validation for the WS plugin. Two channel
// kinds in v1: `readout:<competitionId>` (raw event stream — receives
// every per-station event live + a hello-time replay of missed events) and
// `results:<competitionId>` (projection stream — receives `results_full`
// snapshots and `results_update` deltas).
//
// The channel-kind discriminator lets the
// hello handler branch per kind so raw event `replay` envelopes are
// EXCLUSIVE to `readout:` channels. Results clients never receive `replay`;
// that branch emits `results_full`. The
// branch lives in ws/index.ts; this module only ships the predicate.

import type { ChannelName } from '@lool-ing/shared-types';

export type { ChannelName };
export type ChannelKind = 'readout' | 'results';

/** Type guard for ChannelName at the WS message boundary. Returns true
 * only when `s` is a string with one of the two locked prefixes. */
export function isValidChannel(s: unknown): s is ChannelName {
  return typeof s === 'string' && (s.startsWith('readout:') || s.startsWith('results:'));
}

/** Discriminator for per-channel-kind dispatch. The hello handler
 * branches on this so raw event `replay` envelopes are emitted ONLY on
 * `readout:` channels. */
export function channelKind(channel: ChannelName): ChannelKind {
  return channel.startsWith('readout:') ? 'readout' : 'results';
}

/** Sanitise the client's `last_seen_seq` field. Negative values, NaN, and
 * non-integers all return false (T-EVENT-REPLAY mitigation — replay
 * iteration is skipped). */
export function isValidSeq(s: unknown): s is number {
  return typeof s === 'number' && Number.isInteger(s) && s >= 0;
}
