// Authored for lool. Not ported from upstream.
//
// Svelte 5 runes store mirroring bridgeStatus.svelte.ts. Backs the
// settings-page Eventor status line.
//
//   getEventorStatus() returns the current snapshot (state, ageDays,
//   error, competitorCount, can_refresh, lool_dev). On mount
//   the status line calls refreshEventorStatus() once to prime the
//   line, and again while state is 'fetching'. Saving the key and the
//   "Uppdatera" button call triggerEventorRefresh().
//
// Soft-fail semantics:
//   - refreshEventorStatus keeps the last known state when the bridge
//     cannot be reached.
//   - triggerEventorRefresh catches network errors so a click on the
//     button never throws into the global error boundary.
//
// Notes:
// - warn-and-run; never block UI on cache absence

import type { EventorFetchError, EventorStatusDTO } from '@lool-ing/shared-types';
import { getEventorStatus as fetchEventorStatus } from '#lib/api/client.ts';

export type EventorStatusVisible = 'unknown' | EventorStatusDTO['state'];

export interface EventorStatusState {
  state: EventorStatusVisible;
  ageDays: number | null;
  competitorCount: number;
  error: EventorFetchError | null;
  /** Gates the "Uppdatera" button. */
  can_refresh: boolean;
  /** Mirrors the server's lool_dev (ReadoutView's simulate button). */
  lool_dev: boolean;
}

let _state = $state<EventorStatusState>({
  state: 'unknown',
  ageDays: null,
  competitorCount: 0,
  error: null,
  can_refresh: false,
  lool_dev: false,
});

/** Returns the current snapshot. Reactive consumers (Svelte components)
 * MUST destructure inside a $derived(...) so the rune dependency is
 * tracked. */
export function getEventorStatus(): EventorStatusState {
  return _state;
}

/** Soft setter for tests + the admin refresh trigger. NOT exported as
 * part of the public store surface in production paths. */
export function _setEventorStatus(next: Partial<EventorStatusState>): void {
  _state = { ..._state, ...next };
}

/** Fetch the latest status from /api/eventor/status. A failure keeps the
 * last known state, so the UI never hard-fails and polling goes on. */
export async function refreshEventorStatus(): Promise<void> {
  try {
    const r = await fetchEventorStatus();
    _state = {
      state: r.state,
      ageDays: r.ageDays,
      competitorCount: r.competitorCount,
      error: r.error,
      can_refresh: r.can_refresh,
      lool_dev: r.lool_dev,
    };
  } catch {
    // The bridge indicator already says the server is unreachable.
  }
}

/** POST /api/eventor/refresh (operator machine). The server replies at once
 * and fetches in the background. */
export async function triggerEventorRefresh(): Promise<void> {
  _state = { ..._state, state: 'fetching' };
  try {
    await fetch('/api/eventor/refresh', { method: 'POST' });
  } catch {
    // Server down: the status refresh below keeps what we know.
  } finally {
    await refreshEventorStatus();
  }
}
