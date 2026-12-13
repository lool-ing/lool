// Authored for lool. Not ported from upstream.
//
// The Liveresultat API outside the result push (push.ts): create the
// competition, read it, show or hide it. Documented at
// https://liveresultat.orientering.se/beta/docs.

export const LIVERESULTAT_API = 'https://api.orienteering.services';
const TIMEOUT_MS = 15_000;

export interface LiveresultatEvent {
  name: string;
  is_public: boolean;
}

async function call(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const res = await fetch(`${LIVERESULTAT_API}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // The status alone: the body may repeat the email or password sent.
  if (!res.ok) throw new Error(`liveresultat answered ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

const eventOf = (r: Record<string, unknown>): LiveresultatEvent => ({
  name: String(r['name'] ?? ''),
  is_public: r['isPublic'] === true,
});

/** Create a competition. `email` becomes its login to the organizer pages. */
export async function createLiveresultatEvent(input: {
  email: string;
  name: string;
  date: string;
  timezone: string;
  isPublic: boolean;
}): Promise<{ id: string; password: string }> {
  const r = await call('/competitions', { method: 'POST', body: JSON.stringify(input) });
  const id = String(r['eventid'] ?? '');
  const password = String(r['pass'] ?? '');
  // Not the answer itself in the error: it may hold the password.
  if (!/^\d+$/.test(id) || password === '') throw new Error('liveresultat sent no id or password');
  return { id, password };
}

export async function getLiveresultatEvent(id: string): Promise<LiveresultatEvent> {
  return eventOf(await call(`/competitions/${id}`));
}

/** Show or hide the competition in Liveresultat's list. */
export async function setLiveresultatPublic(
  id: string,
  password: string,
  isPublic: boolean
): Promise<LiveresultatEvent> {
  const body = JSON.stringify({ password, isPublic });
  return eventOf(await call(`/competitions/${id}`, { method: 'PUT', body }));
}

/** The competition's own settings page. The link carries the password and
 * needs no sign-in (the documented way to hand it over). */
export function liveresultatAdminUrl(id: string, password: string): string {
  const q = new URLSearchParams({ eventid: id, password });
  return `https://liveresultat.orientering.se/beta/organizer?${q.toString()}`;
}
