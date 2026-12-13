// Authored for lool. Not ported from upstream.

import { describe, it, expect } from 'vitest';
import type { GuessClassDTO, GuessRunnerDTO } from '@lool-ing/shared-types';
import {
  classLines,
  pageLines,
  overviewGrid,
  overviewQuery,
  readOverview,
} from './guess-overview.ts';

const q = (s: string) => new URLSearchParams(s);

describe('overview settings in the address', () => {
  it('no parameters: every class, fika, columns by themselves, Christmas as the competition says', () => {
    expect(readOverview(q(''))).toEqual({
      classIds: null,
      fika: true,
      organisers: false,
      cols: null,
      jul: null,
    });
  });

  it('reads classes in order, fika off, the organisers on, a column count and Christmas on or off', () => {
    expect(readOverview(q('klasser=l,k&fika=0&arrangorer=1&kolumner=3&jul=0'))).toEqual({
      classIds: ['l', 'k'],
      fika: false,
      organisers: true,
      cols: 3,
      jul: false,
    });
    expect(readOverview(q('jul=1')).jul).toBe(true);
    // Out of range or not a number: by themselves.
    expect(readOverview(q('kolumner=9')).cols).toBeNull();
    expect(readOverview(q('kolumner=x')).cols).toBeNull();
    // Wider than three panels, a name has no room.
    expect(readOverview(q('kolumner=4')).cols).toBeNull();
    // The same class twice is shown once.
    expect(readOverview(q('klasser=k,l,k')).classIds).toEqual(['k', 'l']);
    // Beside the fika board a third column does not fit: by themselves.
    expect(readOverview(q('kolumner=3')).cols).toBeNull();
    expect(readOverview(q('fika=0&kolumner=3')).cols).toBe(3);
  });

  it('writes only what differs from the default, and reads back the same', () => {
    expect(
      overviewQuery({ classIds: null, fika: true, organisers: false, cols: null, jul: null })
    ).toBe('');
    const s = { classIds: ['l', 'k'], fika: false, organisers: true, cols: 2, jul: true };
    expect(overviewQuery(s)).toBe('?klasser=l%2Ck&fika=0&arrangorer=1&kolumner=2&jul=1');
    expect(readOverview(q(overviewQuery(s)))).toEqual(s);
  });
});

describe('overview grid', () => {
  it('two columns beside the fika panel, three without it; never more than the classes', () => {
    expect(overviewGrid(1, null, true)).toEqual({ cols: 1, rows: 1, perPage: 1 });
    expect(overviewGrid(2, null, true)).toEqual({ cols: 2, rows: 1, perPage: 2 });
    expect(overviewGrid(3, null, false)).toEqual({ cols: 3, rows: 1, perPage: 3 });
    expect(overviewGrid(2, 4, true)).toEqual({ cols: 2, rows: 1, perPage: 2 });
  });

  it('at most two rows of panels; more classes turn in groups', () => {
    expect(overviewGrid(4, null, true)).toEqual({ cols: 2, rows: 2, perPage: 4 });
    expect(overviewGrid(7, 2, true)).toEqual({ cols: 2, rows: 2, perPage: 4 });
    expect(overviewGrid(3, 1, true)).toEqual({ cols: 1, rows: 2, perPage: 2 });
    // Beside the fika board, a third column leaves a name no room.
    expect(overviewGrid(6, 3, true)).toEqual({ cols: 2, rows: 2, perPage: 4 });
    expect(overviewGrid(6, 3, false)).toEqual({ cols: 3, rows: 2, perPage: 6 });
    // Filled column by column: four classes take two full columns, not three.
    expect(overviewGrid(4, null, false)).toEqual({ cols: 2, rows: 2, perPage: 6 });
  });
});

describe('class lines', () => {
  const r = (id: string, over: Partial<GuessRunnerDTO> = {}): GuessRunnerDTO => ({
    competitor_id: id,
    name: id,
    club: null,
    guess_ms: 32 * 60_000,
    time_ms: null,
    deviation_s: null,
    place: null,
    winner: false,
    worst: false,
    expected_finish_ms: null,
    status: 'PEND',
    ...over,
  });
  const c: GuessClassDTO = {
    id: 'k',
    name: 'Kort',
    guesses: true,
    counts_worst: true,
    finished: [r('a', { place: 1, status: 'OK' })],
    out: [r('b')],
    other: [r('c', { status: 'DNF' })],
    no_guess_count: 0,
  };

  it('placed first, then a heading and those still out, then other statuses', () => {
    expect(
      classLines(c, true).map((l) => [l.kind, l.kind === 'head' ? l.text : l.r.competitor_id])
    ).toEqual([
      ['placed', 'a'],
      ['head', 'out'],
      ['out', 'b'],
      ['other', 'c'],
    ]);
    expect(classLines(c, false)[1]).toEqual({ kind: 'head', text: 'waiting' });
  });

  it('pages them, and a heading never ends a page', () => {
    const kinds = (pages: ReturnType<typeof pageLines>) => pages.map((p) => p.map((l) => l.kind));
    const lines = classLines(c, true);
    expect(kinds(pageLines(lines, 3))).toEqual([['placed', 'head', 'out'], ['other']]);
    // Room for two: the heading moves to the next page with its runner.
    expect(kinds(pageLines(lines, 2))).toEqual([['placed'], ['head', 'out'], ['other']]);
    expect(kinds(pageLines([], 4))).toEqual([[]]);
    // One line a page: no turn shows a heading alone.
    expect(kinds(pageLines(lines, 1))).toEqual([['placed'], ['out'], ['other']]);
  });
});
