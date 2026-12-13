// Authored for lool. Not ported from upstream.
//
// What the start clock and the live page share, kept apart from the DOM
// so clock.test.ts can check it. Every time is epoch ms; a device clock
// is corrected by the offset measured against the server.

/** Short beeps 10 s and 5, 4, 3, 2, 1 s before the start, a long one at 0. */
export function beepsAt(plannedStartMs) {
  return [10, 5, 4, 3, 2, 1, 0].map((s) => ({ at_ms: plannedStartMs - s * 1000, long: s === 0 }));
}

/** Server clock minus device clock, from the sample with the shortest
 * round trip: the server stamped its time about halfway through it.
 * A sample is { sent, received } in device time and { server }. */
export function offsetFrom(samples) {
  const rtt = (s) => s.received - s.sent;
  const best = samples.reduce((a, b) => (rtt(b) < rtt(a) ? b : a));
  return best.server + rtt(best) / 2 - best.received;
}

/** Time left until `planned` by the server's clock; negative once passed. */
export const remainingMs = (deviceNow, offset, planned) => planned - (deviceNow + offset);

/** `m:ss`, or `h:mm:ss` from an hour, of whole seconds. */
export function formatSeconds(totalSeconds) {
  const t = Math.abs(totalSeconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** A countdown shows the started second: 0:01 until the start itself. */
export const formatCountdown = (ms) => formatSeconds(Math.ceil(Math.max(0, ms) / 1000));

/** A running time or a time since: whole seconds, rounded down. */
export const formatElapsed = (ms) => formatSeconds(Math.floor(Math.max(0, ms) / 1000));

/** Milliseconds until the shown second changes, for a time left of
 * `remaining` ms (negative once passed): the clock turns on the second. */
export const msToNextChange = (remaining) => ((remaining % 1000) + 1000) % 1000 || 1000;

const DAYS = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];

const pad = (v) => String(v).padStart(2, '0');
/** The competition clock as a Date read in UTC: epoch plus the fixed
 * offset (ADR-0009), never the phone's own time zone. */
const onClock = (ms, offsetMin) => new Date(ms + offsetMin * 60_000);

/** `hh:mm:ss` on the competition clock; null without an offset. */
export function timeOfDay(ms, offsetMin) {
  if (typeof offsetMin !== 'number') return null;
  const d = onClock(ms, offsetMin);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** The start's day ("i dag", "i morgon" or a weekday) and `hh:mm` on the
 * competition clock. Null without an offset. */
export function startWhen(startMs, nowMs, offsetMin) {
  if (typeof offsetMin !== 'number') return null;
  const s = onClock(startMs, offsetMin);
  const n = onClock(nowMs, offsetMin);
  const midnight = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const days = Math.round((midnight(s) - midnight(n)) / 86_400_000);
  return {
    day: days === 0 ? 'i dag' : days === 1 ? 'i morgon' : DAYS[s.getUTCDay()],
    time: timeOfDay(startMs, offsetMin).slice(0, 5),
  };
}

/** Signed deviation: `+0:48` slower than the guess, `−1:05` faster. */
export const formatDeviation = (s) => `${s > 0 ? '+' : s < 0 ? '−' : '±'}${formatSeconds(s)}`;

/** The offset from `n` calls of `serverTime()`, which resolves to the
 * server's clock in ms (GET /api/time). */
export async function measureOffset(serverTime, now = Date.now, n = 5) {
  const samples = [];
  for (let i = 0; i < n; i++) {
    const sent = now();
    const server = await serverTime();
    samples.push({ sent, received: now(), server });
  }
  return offsetFrom(samples);
}

/** Follows /api/stream. The browser reconnects a dropped stream by
 * itself, but not one the server refused (503 at capacity): that one is
 * opened again after 10 s. `onDown` runs on every error. */
export function follow(onState, onDown, Source = EventSource) {
  const source = new Source('/api/stream');
  source.addEventListener('state', (e) => onState(JSON.parse(e.data)));
  source.addEventListener('error', () => {
    onDown();
    if (source.readyState === Source.CLOSED)
      setTimeout(() => follow(onState, onDown, Source), 10_000);
  });
}
