// Authored for lool. Not ported from upstream.
//
// The speaker demo's day is invented from a seed (apps/edge/scripts/demoDay.ts), not taken
// from a recorded competition: the same seed gives the same day, every
// class shown from the start has radio passings and finishes, and the
// playback has something to show every few seconds at ten times the speed.

import { describe, expect, it } from 'vitest';
import { DEMO_CLASSES } from './dataset.ts';
import { boardAt, demoMs, eventTimes, firstFinishMs } from './playback.ts';
import { DEMO_SEED, generateSpeakerDay } from '../../../edge/scripts/demoDay.ts';

const day = generateSpeakerDay(DEMO_SEED);

describe('generateSpeakerDay', () => {
  it('gives the same day for the same seed and another day for another seed', () => {
    expect(generateSpeakerDay(DEMO_SEED)).toEqual(day);
    expect(generateSpeakerDay(DEMO_SEED + 1).runners).not.toEqual(day.runners);
  });

  it('gives every runner a unique name', () => {
    const names = day.runners.map((r) => r[0]);
    expect(new Set(names).size).toBe(names.length);
  });

  it('shows radio passings and finishes in every class shown from the start', () => {
    const board = boardAt(day, eventTimes(day).at(-1)!);
    for (const name of DEMO_CLASSES) {
      const cls = board.classes.find((c) => c.class_name === name)!;
      expect(cls.controls.length, name).toBeGreaterThan(0);
      expect(
        cls.runners.some((r) => r.passings.some((p) => p !== null)),
        name
      ).toBe(true);
      expect(
        cls.runners.some((r) => r.finish !== null),
        name
      ).toBe(true);
    }
  });

  it('has runners who did not get an OK, as on a real day', () => {
    const statuses = new Set(day.runners.map((r) => r[6]));
    for (const s of ['OK', 'MP', 'DNF', 'DNS']) expect(statuses.has(s), s).toBe(true);
  });

  it('receives no radio punch made inside a radio outage', () => {
    expect(day.radio_outages.length).toBeGreaterThan(0);
    for (const [from, to] of day.radio_outages)
      expect(day.radio.filter((p) => p[3]! >= from! && p[3]! <= to!)).toEqual([]);
  });

  it('has something new at least every 60 s of competition time from the first finish on', () => {
    // At ten times the speed, 60 s of competition time is 6 s on screen.
    const from = firstFinishMs(day, DEMO_CLASSES)!;
    const ahead = eventTimes(day).filter((t) => t >= from && t <= from + 30 * 60_000);
    const gaps = ahead.slice(1).map((t, i) => t - ahead[i]!);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60_000);
  });

  it('starts the day in the morning and is over by the afternoon', () => {
    const times = eventTimes(day);
    const hour = (ms: number): number => (ms - demoMs(day, 0)) / 3_600_000;
    expect(hour(times[0]!)).toBeGreaterThanOrEqual(9);
    expect(hour(times.at(-1)!)).toBeLessThanOrEqual(16);
  });
});
