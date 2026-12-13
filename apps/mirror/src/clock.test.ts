// Authored for lool. Not ported from upstream.
//
// The start clock follows the server's clock, not the phone's: a phone
// that runs fast or slow still beeps at the real start.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  beepsAt,
  follow,
  formatCountdown,
  formatDeviation,
  formatElapsed,
  measureOffset,
  msToNextChange,
  offsetFrom,
  remainingMs,
  startWhen,
  timeOfDay,
} from '../public/clock.js';

const P = Date.UTC(2026, 11, 12, 9, 15);

test('beepsAt gives seven beeps: 10 s, 5 to 1 s, and a long one at the start', () => {
  assert.deepEqual(beepsAt(P), [
    { at_ms: P - 10_000, long: false },
    { at_ms: P - 5_000, long: false },
    { at_ms: P - 4_000, long: false },
    { at_ms: P - 3_000, long: false },
    { at_ms: P - 2_000, long: false },
    { at_ms: P - 1_000, long: false },
    { at_ms: P, long: true },
  ]);
});

test('remainingMs is right with a phone clock 90 s fast', async () => {
  const serverNow = P - 30_000;
  let phone = serverNow + 90_000;
  // Each call to the server takes 200 ms; the server stamps it halfway.
  const offset = await measureOffset(
    async () => {
      phone += 100;
      const stamp = phone - 90_000;
      phone += 100;
      return stamp;
    },
    () => phone
  );
  assert.equal(offset, -90_000);
  assert.equal(remainingMs(phone, offset, P), P - (phone - 90_000));
  assert.equal(remainingMs(serverNow + 90_000, offset, P), 30_000);
});

test('the offset comes from the sample with the shortest round trip', () => {
  const offset = offsetFrom([
    { sent: 0, received: 2_000, server: 5_000 },
    { sent: 10_000, received: 10_040, server: 15_020 },
    { sent: 20_000, received: 20_900, server: 25_000 },
  ]);
  assert.equal(offset, 5_000);
});

test('the countdown shows 0:01 until the start, then time since counts up', () => {
  assert.equal(formatCountdown(10_000), '0:10');
  assert.equal(formatCountdown(9_001), '0:10');
  assert.equal(formatCountdown(1), '0:01');
  assert.equal(formatCountdown(0), '0:00');
  assert.equal(formatCountdown(3_600_000), '1:00:00');
  assert.equal(formatElapsed(61_999), '1:01');
});

test('a deviation is signed m:ss', () => {
  assert.equal(formatDeviation(48), '+0:48');
  assert.equal(formatDeviation(-65), '−1:05');
  assert.equal(formatDeviation(0), '±0:00');
});

test('follow opens the stream again after the server closed it, and not before', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opened: FakeSource[] = [];
  class FakeSource extends EventTarget {
    static CLOSED = 2;
    readyState = 0;
    url: string;
    constructor(url: string) {
      super();
      this.url = url;
      opened.push(this);
    }
  }
  let downs = 0;
  const states: unknown[] = [];
  follow(
    (s: unknown) => states.push(s),
    () => downs++,
    FakeSource as unknown as typeof EventSource
  );
  // A network blip: the browser reconnects by itself.
  opened[0]!.dispatchEvent(new Event('error'));
  t.mock.timers.tick(60_000);
  assert.equal(opened.length, 1);
  // Refused, for example 503 at capacity: the source is closed for good.
  opened[0]!.readyState = FakeSource.CLOSED;
  opened[0]!.dispatchEvent(new Event('error'));
  t.mock.timers.tick(10_000);
  assert.equal(opened.length, 2);
  assert.equal(opened[1]!.url, '/api/stream');
  opened[1]!.dispatchEvent(new MessageEvent('state', { data: '{"stale":false}' }));
  assert.deepEqual(states, [{ stale: false }]);
  assert.equal(downs, 2);
});

test("startWhen names the day and time on the competition clock, not the phone's", () => {
  // 09:15 UTC is 10:15 on a +60 min competition clock, on Saturday 12 December.
  assert.deepEqual(startWhen(P, P - 3_600_000, 60), { day: 'i dag', time: '10:15' });
  assert.deepEqual(startWhen(P, P - 20 * 3_600_000, 60), { day: 'i morgon', time: '10:15' });
  assert.deepEqual(startWhen(P, P - 2 * 86_400_000, 60), { day: 'lördag', time: '10:15' });
  // 00:30 local on Friday is still "i morgon" for a Saturday start, though UTC says Thursday.
  const fridayHalfPastMidnight = Date.UTC(2026, 11, 10, 23, 30);
  assert.deepEqual(startWhen(P, fridayHalfPastMidnight, 60), { day: 'i morgon', time: '10:15' });
  // A snapshot from before the offset was carried has none: no guessing at UTC.
  assert.equal(startWhen(P, P - 3_600_000, null), null);
  assert.equal(startWhen(P, P - 3_600_000, undefined), null);
});

test('msToNextChange lands the next tick exactly on the next whole second left', () => {
  assert.equal(msToNextChange(10_000), 1_000);
  assert.equal(msToNextChange(9_001), 1);
  assert.equal(msToNextChange(9_999), 999);
  assert.equal(msToNextChange(-250), 750);
});

test('timeOfDay reads hh:mm:ss off the competition clock, and nothing without an offset', () => {
  assert.equal(timeOfDay(Date.UTC(2026, 11, 12, 9, 14, 59, 999), 60), '10:14:59');
  assert.equal(timeOfDay(Date.UTC(2026, 11, 12, 23, 30, 5), 60), '00:30:05');
  assert.equal(timeOfDay(Date.UTC(2026, 11, 12, 9, 14, 59), null), null);
});
