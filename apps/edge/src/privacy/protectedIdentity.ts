// Authored for lool. Not ported from upstream.
//
// Protected identity (skyddad identitet, ADR-0006). The secretariat flags a
// runner `protected`; every public output (results, liveresultat, speaker,
// IOF XML and the Eventor push, MeOS MIP, the WebSocket results feed, a
// slip that lists other runners) then shows PROTECTED_NAME, no club and no
// Eventor person id. The secretariat's own screens keep the real name.

/** Shown instead of a protected runner's name. Not 'Anonymiserad' (the
 * scrub), so the two can be told apart. */
export const PROTECTED_NAME = 'Skyddad identitet';

/** The name and club a public output may show for this runner. */
export function publicIdentity(r: {
  name: string;
  club: string | null;
  protected?: boolean | null;
}): { name: string; club: string | null } {
  return r.protected === true
    ? { name: PROTECTED_NAME, club: null }
    : { name: r.name, club: r.club };
}
