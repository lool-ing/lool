// Authored for lool. Not ported from upstream.
import { describe, expect, it } from 'vitest';
import { competitionStatus, localDate } from './competitionStatus.ts';

describe('localDate', () => {
  it('uses the local calendar day, also just after midnight and just before', () => {
    expect(localDate(new Date(2026, 9, 10, 0, 0, 0))).toBe('2026-10-10');
    expect(localDate(new Date(2026, 9, 10, 23, 59, 59))).toBe('2026-10-10');
    expect(localDate(new Date(2026, 0, 5, 12))).toBe('2026-01-05');
  });
});

describe('competitionStatus', () => {
  const noon = new Date(2026, 9, 10, 12);
  it('today is running once the race is started, otherwise today', () => {
    expect(competitionStatus({ date: '2026-10-10', race_started_at_ms: 1 }, noon)).toBe('running');
    expect(competitionStatus({ date: '2026-10-10', race_started_at_ms: null }, noon)).toBe('today');
  });
  it('past is finished and future is upcoming, regardless of start', () => {
    expect(competitionStatus({ date: '2026-10-09', race_started_at_ms: 1 }, noon)).toBe('finished');
    expect(competitionStatus({ date: '2026-10-09', race_started_at_ms: null }, noon)).toBe(
      'finished'
    );
    expect(competitionStatus({ date: '2026-10-11', race_started_at_ms: null }, noon)).toBe(
      'upcoming'
    );
  });
  it('a race started less than 24 hours ago is still running: overnight relays', () => {
    // An overnight relay started 20:30, and a day race started 10:15.
    const relay = {
      date: '2026-10-09',
      race_started_at_ms: new Date(2026, 9, 9, 20, 30).getTime(),
    };
    const day = { date: '2026-10-09', race_started_at_ms: new Date(2026, 9, 9, 10, 15).getTime() };
    expect(competitionStatus(relay, new Date(2026, 9, 10, 8))).toBe('running');
    expect(competitionStatus(relay, new Date(2026, 9, 10, 20, 30))).toBe('finished');
    expect(competitionStatus(day, new Date(2026, 9, 10, 11, 40))).toBe('finished');
    expect(competitionStatus({ ...day, race_started_at_ms: null }, new Date(2026, 9, 10, 3))).toBe(
      'finished'
    );
  });
  it('flips at local midnight', () => {
    const c = { date: '2026-10-10', race_started_at_ms: null };
    expect(competitionStatus(c, new Date(2026, 9, 9, 23, 59, 59))).toBe('upcoming');
    expect(competitionStatus(c, new Date(2026, 9, 10, 0, 0, 0))).toBe('today');
    expect(competitionStatus(c, new Date(2026, 9, 10, 23, 59, 59))).toBe('today');
    expect(competitionStatus(c, new Date(2026, 9, 11, 0, 0, 0))).toBe('finished');
  });
});
