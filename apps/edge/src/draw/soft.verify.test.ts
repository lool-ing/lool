// Authored for lool. Not ported from upstream.
//
// Exact verification of the SOFT draw in ./soft.ts, with no statistics:
//   - count oracle: patternCounts / fewestPatterns against oracles written
//     from the specification, without reading the table code;
//   - randomBelow against its injected-rng contract;
//   - exact distribution: drawSOFT and samplePattern walked over every rng
//     outcome. That walk groups the large BigInt draws, which relies on how
//     soft.ts draws (see below), so it is not independent of the code.
//
// Oracles for the count:
//   EXH  exhaustive enumeration of every distinct word (n <= 10)
//   RUNS runs decomposition + Smirnov inclusion-exclusion, polynomial in n
//   POS  position-by-position memoised DP over (remaining counts, last club)
// Seam derivation for RUNS: put the fixed seam letters into the word, i.e.
// count words of the multiset counts + [before] + [after] whose first letter
// is `before` and last letter is `after`. The cost of that longer word is
// exactly the cost of the original word with seams. Run-lengths are chosen
// without regard to the fixed ends (the fixed letter is just the first or
// last letter of its run). Inclusion-exclusion over the block words then
// counts arrangements of T blocks with a given first/last club: instead of
// T!/prod(t_i!) it is (T-1)!/prod(t_i!) * t_b (one end), or
// (T-2)!/prod(t_i!) * t_b*t_e (two ends, b != e), or
// (T-2)!/prod(t_i!) * t_b*(t_b-1) (two ends, b == e, T >= 2; for T = 1 both
// ends sit in the one block, which only a single-club word can have, and the
// count is then 1). Each is
// M * w / (T or T(T-1)) with M = T!/prod(t_i!) and w a product of per-club
// weights, so it folds into the per-club DP and divides exactly at the end.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { drawSOFT, patternCounts, fewestPatterns, randomBelow, samplePattern } from './soft.ts';
import type { DrawRunner, DrawSlot, RngFn } from './types.ts';

// ---------------------------------------------------------------------------
// Helpers for the count oracle
// ---------------------------------------------------------------------------

/** mulberry32 seeded PRNG, returns floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const factCache: bigint[] = [1n];
function fact(n: number): bigint {
  while (factCache.length <= n)
    factCache.push(factCache[factCache.length - 1]! * BigInt(factCache.length));
  return factCache[n]!;
}
function binom(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  return fact(n) / (fact(k) * fact(n - k));
}
function multinomial(counts: readonly number[]): bigint {
  let r = fact(counts.reduce((a, b) => a + b, 0));
  for (const c of counts) r /= fact(c);
  return r;
}

/** Drop trailing zeros so differently padded arrays compare equal. */
function trim(a: readonly bigint[]): bigint[] {
  const r = [...a];
  while (r.length > 0 && r[r.length - 1] === 0n) r.pop();
  return r;
}

function addInto(dst: bigint[], src: readonly bigint[], shift = 0): void {
  for (let i = 0; i < src.length; i++) {
    while (dst.length <= i + shift) dst.push(0n);
    dst[i + shift] = dst[i + shift]! + src[i]!;
  }
}

function fewestOf(hist: readonly bigint[]): { fewest: number; count: bigint } {
  const d = hist.findIndex((x) => x > 0n);
  return { fewest: d, count: hist[d]! };
}

function closedFormFewest(counts: readonly number[], b: number, e: number): number {
  const n = counts.reduce((a, c) => a + c, 0);
  let best = 0;
  counts.forEach((c, a) => {
    best = Math.max(best, 2 * c + (b === a ? 1 : 0) + (e === a ? 1 : 0) - n - 1);
  });
  return best;
}

/** EXH: one pass over all distinct words, histogram by (first, last, internal cost). */
function exhaustive(counts: readonly number[]): (b: number, e: number) => bigint[] {
  const K = counts.length;
  const n = counts.reduce((a, c) => a + c, 0);
  const rem = [...counts];
  const hist: number[][] = Array.from({ length: K * K }, () => new Array<number>(n).fill(0));
  const rec = (pos: number, first: number, last: number, cost: number): void => {
    if (pos === n) {
      hist[first * K + last]![cost]!++;
      return;
    }
    for (let j = 0; j < K; j++) {
      if (rem[j]! === 0) continue;
      rem[j]!--;
      rec(pos + 1, pos === 0 ? j : first, j, cost + (j === last ? 1 : 0));
      rem[j]!++;
    }
  };
  rec(0, -1, -1, 0);
  return (b, e) => {
    const out: bigint[] = new Array<bigint>(n + 2).fill(0n);
    for (let f = 0; f < K; f++)
      for (let l = 0; l < K; l++)
        hist[f * K + l]!.forEach((cnt, internal) => {
          const d = internal + (b === f ? 1 : 0) + (e === l ? 1 : 0);
          out[d] = out[d]! + BigInt(cnt);
        });
    return out;
  };
}

/** RUNS: runs decomposition with Smirnov inclusion-exclusion (see header). */
function runsOracle(counts: readonly number[], b: number, e: number): bigint[] {
  const c = [...counts];
  if (b >= 0) c[b]!++;
  if (e >= 0) c[e]!++;
  const weight = (club: number, t: number): bigint => {
    if (club === b && club === e) return BigInt(t * (t - 1));
    if (club === b || club === e) return BigInt(t);
    return 1n;
  };
  // state[T] = polynomial in x (exponent = cost) of
  //   sum over (t_1..t_i) with sum T of  M * prod(weights * g_i)
  let state = new Map<number, bigint[]>([[0, [1n]]]);
  c.forEach((ci, club) => {
    const next = new Map<number, bigint[]>();
    for (let t = 1; t <= ci; t++) {
      // g(t)(x) = sum_s C(ci-1,s-1) (-1)^(s-t) C(s-1,t-1) x^(ci-s)
      const g: bigint[] = new Array<bigint>(ci).fill(0n);
      for (let s = t; s <= ci; s++) {
        const term = binom(ci - 1, s - 1) * binom(s - 1, t - 1) * weight(club, t);
        g[ci - s] = g[ci - s]! + ((s - t) % 2 === 0 ? term : -term);
      }
      for (const [T, poly] of state) {
        const m = binom(T + t, t);
        const dst = next.get(T + t) ?? [];
        for (let i = 0; i < poly.length; i++) {
          if (poly[i] === 0n) continue;
          for (let k = 0; k < g.length; k++) {
            if (g[k] === 0n) continue;
            while (dst.length <= i + k) dst.push(0n);
            dst[i + k] = dst[i + k]! + poly[i]! * g[k]! * m;
          }
        }
        next.set(T + t, dst);
      }
    }
    state = next;
  });
  const ends = (b >= 0 ? 1 : 0) + (e >= 0 ? 1 : 0);
  const out: bigint[] = [];
  for (const [T, poly] of state) {
    if (ends === 2 && T < 2) {
      assert.ok(poly.every((x) => x === 0n));
      // One block holds both fixed ends: only a single-club word (b == e).
      if (c.length === 1) {
        const ci = c[0]!;
        const one: bigint[] = new Array<bigint>(ci).fill(0n);
        for (let s = 1; s <= ci; s++) one[ci - s] = (s % 2 === 1 ? 1n : -1n) * binom(ci - 1, s - 1);
        addInto(out, one);
      }
      continue;
    }
    const div = ends === 0 ? 1n : ends === 1 ? BigInt(T) : BigInt(T * (T - 1));
    for (const x of poly) assert.equal(x % div, 0n, 'inexact division in RUNS oracle');
    addInto(
      out,
      poly.map((x) => x / div)
    );
  }
  return out;
}

/** POS: memoised position-by-position DP, exponential in K (use K <= 5). */
function posOracle(counts: readonly number[], b: number, e: number): bigint[] {
  const memo = new Map<string, bigint[]>();
  const go = (rem: number[], last: number): bigint[] => {
    if (rem.every((r) => r === 0)) return e >= 0 && last === e ? [0n, 1n] : [1n];
    const key = `${rem.join(',')}|${last}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const out: bigint[] = [];
    for (let j = 0; j < rem.length; j++) {
      if (rem[j]! === 0) continue;
      rem[j]!--;
      addInto(out, go(rem, j), j === last ? 1 : 0);
      rem[j]!++;
    }
    memo.set(key, out);
    return out;
  };
  return go([...counts], b);
}

function partitions(n: number, max = n): number[][] {
  if (n === 0) return [[]];
  const out: number[][] = [];
  for (let first = Math.min(n, max); first >= 1; first--)
    for (const rest of partitions(n - first, first)) out.push([first, ...rest]);
  return out;
}

function seamChoices(K: number): [number, number][] {
  const r: [number, number][] = [[-1, -1]];
  for (let i = 0; i < K; i++) {
    r.push([i, -1], [-1, i]);
    for (let j = 0; j < K; j++) r.push([i, j]);
  }
  return r;
}

function checkImpl(counts: readonly number[], b: number, e: number, want: bigint[]): void {
  const label = `counts=[${counts}] before=${b} after=${e}`;
  assert.deepEqual(trim(patternCounts(counts, b, e)), trim(want), `patternCounts ${label}`);
  const f = fewestPatterns(counts, b, e);
  const w = fewestOf(want);
  assert.equal(f.fewest, w.fewest, `fewest ${label}`);
  assert.equal(f.count, w.count, `fewest count ${label}`);
  assert.equal(f.fewest, closedFormFewest(counts, b, e), `closed form ${label}`);
}

// ---------------------------------------------------------------------------
// Count oracle
// ---------------------------------------------------------------------------

describe('count oracle', () => {
  // All partitions of n = 1..10 (138 of them), every seam choice; clubs are
  // labelled by index and a partition is listed once in non-increasing order.
  // n = 10 is covered fully (no subset needed).
  for (let n = 1; n <= 10; n++) {
    for (const counts of partitions(n)) {
      test(`exhaustive vs RUNS vs POS vs impl, counts=[${counts}]`, () => {
        const exh = exhaustive(counts);
        for (const [b, e] of seamChoices(counts.length)) {
          const want = trim(exh(b, e));
          assert.deepEqual(trim(runsOracle(counts, b, e)), want, `RUNS [${counts}] ${b},${e}`);
          if (counts.length <= 5)
            assert.deepEqual(trim(posOracle(counts, b, e)), want, `POS [${counts}] ${b},${e}`);
          checkImpl(counts, b, e, want);
        }
      });
    }
  }

  // Fixed-seed compositions up to n = 60.
  const fixed: number[][] = [
    [40, 5, 3, 2, 1], // one dominant club
    [40, 1, 1, 1],
    [30, 30], // two big equal clubs
    [20, 20, 20],
    [25, 25, 5, 3, 2],
    [31, 29],
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], // singletons
    [
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      1, 1, 1, 1, 1, 1, 1, 1, 1, 5, 5,
    ],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
    [10, 9, 8, 7, 6, 5, 4, 3],
    [59, 1],
    [30, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  ];
  const rng = mulberry32(20240607);
  const randomComps: number[][] = [];
  for (let i = 0; i < 24; i++) {
    const K = 2 + Math.floor(rng() * 7); // 2..8
    const n = Math.max(K, Math.floor(rng() * 61)); // up to 60
    const comp = new Array<number>(K).fill(1);
    for (let r = K; r < n; r++) comp[Math.floor(rng() * K * rng())]!++; // skewed towards low indexes
    randomComps.push(comp);
  }
  const bigComps = [...fixed, ...randomComps];

  // Seams: none, dominant, another club, both the same club, both different.
  const bigSeams = (counts: readonly number[]): [number, number][] => {
    const K = counts.length;
    const dom = counts.indexOf(Math.max(...counts));
    const o1 = (dom + 1) % K;
    const o2 = (dom + 2) % K;
    const s: [number, number][] = [
      [-1, -1],
      [dom, -1],
      [-1, dom],
      [dom, dom],
      [dom, o1],
      [o1, dom],
      [o1, -1],
      [-1, o1],
      [o1, o1],
    ];
    if (K >= 3) s.push([o1, o2]);
    return s;
  };

  for (const counts of bigComps) {
    const n = counts.reduce((a, c) => a + c, 0);
    test(`impl vs RUNS and sum invariant, n=${n} counts=[${counts}]`, () => {
      const total = multinomial(counts);
      for (const [b, e] of bigSeams(counts)) {
        const want = runsOracle(counts, b, e);
        checkImpl(counts, b, e, want);
        // Invariant: every word has exactly one cost.
        assert.equal(
          patternCounts(counts, b, e).reduce((a, x) => a + x, 0n),
          total,
          `sum [${counts}] ${b},${e}`
        );
        assert.equal(
          want.reduce((a, x) => a + x, 0n),
          total,
          `oracle sum [${counts}] ${b},${e}`
        );
      }
    });
  }

  // The two independent oracles agree where POS is feasible (K <= 5), beyond
  // the exhaustive range.
  const crossComps = [
    [14, 3],
    [12, 6, 2],
    [9, 9, 9],
    [10, 5, 3, 2],
    [8, 6, 5, 4, 3],
    [20, 1, 1],
    [15, 15],
  ];
  for (const counts of crossComps) {
    test(`RUNS vs POS cross-check, counts=[${counts}]`, () => {
      for (const [b, e] of bigSeams(counts))
        assert.deepEqual(
          trim(runsOracle(counts, b, e)),
          trim(posOracle(counts, b, e)),
          `[${counts}] ${b},${e}`
        );
    });
  }
});

// ---------------------------------------------------------------------------
// randomBelow
// ---------------------------------------------------------------------------

type Call = [number, number];

/** rng that records every call and replays scripted results in order. */
function scriptedRng(script: readonly number[]): {
  rng: (min: number, max: number) => number;
  calls: Call[];
} {
  const calls: Call[] = [];
  let i = 0;
  return {
    calls,
    rng: (min, max) => {
      calls.push([min, max]);
      assert.ok(i < script.length, 'rng called more often than scripted');
      const v = script[i++]!;
      assert.ok(
        Number.isInteger(v) && v >= min && v < max,
        `scripted ${v} outside [${min},${max})`
      );
      return v;
    },
  };
}

/** Expected number of random bits: smallest `bits` with 2^bits >= n. */
function bitsFor(n: bigint): number {
  let bits = 0;
  while (1n << BigInt(bits) < n) bits++;
  return bits;
}

/** Digits (most significant first) of v in the mixed radix `ranges`. */
function digitsOf(v: bigint, ranges: readonly number[]): number[] {
  const d: number[] = [];
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = BigInt(ranges[i]!);
    d[i] = Number(v % r);
    v /= r;
  }
  assert.equal(v, 0n);
  return d;
}

function undigits(d: readonly number[], ranges: readonly number[]): bigint {
  return d.reduce((acc, x, i) => acc * BigInt(ranges[i]!) + BigInt(x), 0n);
}

describe('randomBelow', () => {
  // Small n: a single rng(0, n) call; enumerate every outcome. The map
  // outcome -> value is the identity, so each value has probability exactly 1/n.
  for (const n of [1, 2, 3, 5, 7, 100, 1000, 65535, 65536]) {
    test(`n=${n}: one call rng(0,n), every outcome maps to itself`, () => {
      const seen = new Set<bigint>();
      for (let r = 0; r < n; r++) {
        const { rng, calls } = scriptedRng([r]);
        const v = randomBelow(BigInt(n), rng);
        assert.deepEqual(calls, [[0, n]]);
        assert.equal(v, BigInt(r));
        seen.add(v);
      }
      assert.equal(seen.size, n);
    });
  }

  // Up to 2^32 one call rng(0,n) suffices (identity at the extremes).
  for (const n of [2n ** 32n - 1n, 2n ** 32n]) {
    test(`n=${n}: single call rng(0,n), identity on extremes`, () => {
      const N = Number(n);
      for (const r of [0, 1, 2, 65535, 65536, N - 2, N - 1]) {
        const { rng, calls } = scriptedRng([r]);
        assert.equal(randomBelow(n, rng), BigInt(r));
        assert.deepEqual(calls, [[0, N]]);
      }
    });
  }

  // Above 2^32: draw exactly bits = ceil(log2 n) random bits in chunks, as
  // mixed-radix digits of ranges that are powers of two with product 2^bits.
  // The accepted result is the big-endian mixed-radix value of the digits.
  const bigNs = [
    2n ** 32n + 1n,
    2n ** 33n - 1n,
    2n ** 33n,
    2n ** 33n + 1n,
    2n ** 64n,
    2n ** 64n + 1n,
    3n ** 40n,
  ];
  for (const n of bigNs) {
    test(`n=${n}: call ranges exact, tuple->value bijection, rejection`, () => {
      const bits = bitsFor(n);

      // Discover the call ranges with an all-zero tuple (value 0 is always accepted).
      const probe: Call[] = [];
      const zero = randomBelow(n, (min, max) => (probe.push([min, max]), min));
      assert.equal(zero, 0n);
      // (i) every call starts at 0 with a power-of-two range, and the ranges
      // multiply to exactly 2^bits: no wasted bits and no modulo bias.
      const ranges = probe.map(([min, max]) => {
        assert.equal(min, 0);
        assert.ok(max >= 2 && max <= 2 ** 32 && Number.isInteger(Math.log2(max)), `range ${max}`);
        return max;
      });
      // The draw space is a power of two >= n. Minimality (== 2^bits) is
      // checked by the separate test below, so uniformity is verified either way.
      const space = ranges.reduce((a, r) => a * BigInt(r), 1n);
      assert.ok(space >= n && (space & (space - 1n)) === 0n);
      assert.ok(ranges.length >= 2);

      const run = (script: number[]): { v: bigint; calls: Call[] } => {
        const s = scriptedRng(script);
        return { v: randomBelow(n, s.rng), calls: s.calls };
      };
      const accepted = (v: bigint): boolean => v < n;
      const expectCalls = ranges.map((r): Call => [0, r]);

      // (ii) structured tuples: all-zero, all-max, single bit set, n-1, n, n+1.
      const structured: bigint[] = [0n, space - 1n, n - 1n, n, n + 1n];
      for (let j = 0; j < bits; j++) structured.push(1n << BigInt(j));
      // an always-accepted fallback tuple, used to end the redraw loop
      const fallback = digitsOf(1n, ranges);
      for (const v of structured) {
        if (v >= space) continue;
        const digits = digitsOf(v, ranges);
        assert.equal(undigits(digits, ranges), v); // tuple <-> value is a bijection
        if (accepted(v)) {
          const r = run(digits);
          assert.equal(r.v, v, `tuple of ${v}`);
          assert.deepEqual(r.calls, expectCalls);
        } else {
          // (iii) values >= n are rejected; the whole tuple is redrawn.
          const r = run([...digits, ...fallback]);
          assert.equal(r.v, 1n, `rejected ${v} then 1`);
          assert.deepEqual(r.calls, [...expectCalls, ...expectCalls]);
        }
      }

      // Seeded sweep: random values of the whole outcome space, round trip.
      const rnd = mulberry32(Number(n % 1000003n) + 7);
      const seenAccepted = new Set<bigint>();
      for (let i = 0; i < 300; i++) {
        let v = 0n;
        for (let k = 0; k < bits; k += 24) v = (v << 24n) | BigInt(Math.floor(rnd() * 2 ** 24));
        v %= space;
        const digits = digitsOf(v, ranges);
        if (accepted(v)) {
          assert.equal(run(digits).v, v);
          seenAccepted.add(v);
        } else {
          const r = run([...digits, ...fallback]);
          assert.equal(r.v, 1n);
          assert.equal(r.calls.length, 2 * ranges.length);
        }
      }

      // Repeated rejection: three rejects, then accepted.
      const rej = digitsOf(space - 1n, ranges);
      if (!accepted(space - 1n)) {
        const r = run([...rej, ...rej, ...rej, ...digitsOf(n - 1n, ranges)]);
        assert.equal(r.v, n - 1n);
        assert.equal(r.calls.length, 4 * ranges.length);
      }
    });
  }

  // Exact powers of two need no extra bit: n = 2^k is covered by k bits.
  for (const k of [33n, 64n]) {
    test(`n=2^${k}: draws exactly ${k} bits (no wasted bit / rejection)`, () => {
      const probe: Call[] = [];
      randomBelow(2n ** k, (min, max) => (probe.push([min, max]), min));
      assert.equal(
        probe.reduce((a, [, max]) => a * BigInt(max), 1n),
        2n ** k
      );
    });
  }

  test('n=2^64+1: 65 bits as ranges [2^32, 2^32, 2]; digit weights are 2^33, 2, 1', () => {
    const n = 2n ** 64n + 1n;
    const s = scriptedRng([0, 0, 1]);
    assert.equal(randomBelow(n, s.rng), 1n);
    assert.deepEqual(s.calls, [
      [0, 2 ** 32],
      [0, 2 ** 32],
      [0, 2],
    ]);
    const t = scriptedRng([1, 0, 0]);
    assert.equal(randomBelow(n, t.rng), 2n ** 33n);
    const u = scriptedRng([0, 1, 0]);
    assert.equal(randomBelow(n, u.rng), 2n);
  });
});

// ---------------------------------------------------------------------------
// Exact distribution of drawSOFT
// ---------------------------------------------------------------------------
//
// exactDistribution runs drawSOFT under an injected rng that walks the whole
// tree of rng outcomes depth first (replaying the prefix each time). A leaf's
// probability is the product of 1/(max − min) over its calls: exact BigInt
// fractions. A walk with only one value per call would be astronomically large
// (the club-pattern sampler draws BigInts up to the number of patterns, e.g.
// 8! for eight one-runner clubs), so a call with a range above `lumpAbove`
// is split into maximal runs of values with the same continuation, found by
// bisection on the output plus the later call ranges under a fixed future
// (all later calls at their minimum).
// That is sound when the outcome of such a call only selects one of
// consecutive buckets (soft.ts walks cumulative weights) and distinct buckets
// give distinct outputs; the 'lumping agrees with the plain walk' test checks
// it on small classes. samplePattern is walked alone for n ≤ 8 (the
// within-club shuffles would multiply the tree by Π c!), drawSOFT as a whole
// at runner level for n ≤ 6; without SOFT_VERIFY_FULL=1 up to 6 and 4.

type Frac = readonly [bigint, bigint];
function gcdBig(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcdBig(b, a % b);
}
function addFrac([a, b]: Frac, [c, d]: Frac): Frac {
  const n = a * d + c * b;
  const m = b * d;
  const g = gcdBig(n, m);
  return [n / g, m / g];
}

function exactDistribution(run: (rng: RngFn) => string, lumpAbove: number): Map<string, Frac> {
  type Step = { v: number; hi: number; min: number; max: number };
  const dist = new Map<string, Frac>();
  const path: Step[] = [];

  // Output and later call ranges with call `at` forced to v, prefix replayed,
  // every later call at its minimum.
  const signature = (at: number, v: number): string => {
    const later: number[] = [];
    let i = 0;
    const out = run((min, max) => {
      const r = i < at ? path[i]!.v : i === at ? v : min;
      if (i > at) later.push(min, max);
      i++;
      return r;
    });
    return `${out}|${later.join(',')}`;
  };
  // The step for value v at call `at`, with the end of its run of values.
  const stepAt = (at: number, v: number, min: number, max: number): Step => {
    if (max - min <= lumpAbove) return { v, hi: v + 1, min, max };
    // From 2^32 on randomBelow draws in several calls, and a high chunk's
    // bucket then depends on the low chunks: grouping would be wrong.
    assert.ok(max - min < 2 ** 32, 'grouping needs one rng call per BigInt draw');
    const base = signature(at, v);
    let lo = v;
    let hi = max;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (signature(at, mid) === base) lo = mid;
      else hi = mid;
    }
    return { v, hi: lo + 1, min, max };
  };

  for (;;) {
    let i = 0;
    const out = run((min, max) => {
      assert.ok(Number.isInteger(min) && Number.isInteger(max) && max > min, `range ${min},${max}`);
      if (i < path.length) {
        const s = path[i]!;
        assert.ok(s.min === min && s.max === max, 'replay diverged');
      } else path.push(stepAt(i, min, min, max));
      return path[i++]!.v;
    });
    assert.equal(i, path.length, 'replay used fewer calls');
    let num = 1n;
    let den = 1n;
    for (const s of path) {
      num *= BigInt(s.hi - s.v);
      den *= BigInt(s.max - s.min);
    }
    dist.set(out, addFrac(dist.get(out) ?? [0n, 1n], [num, den]));
    while (path.length > 0 && path[path.length - 1]!.hi >= path[path.length - 1]!.max) path.pop();
    if (path.length === 0) return dist;
    const s = path.pop()!;
    path.push(stepAt(path.length, s.hi, s.min, s.max));
  }
}

// Only the pattern sampler's BigInt draws may be lumped. Every other call
// (shuffles, gap and cut picks, vacancy gaps) has a range of at most n + 3
// (a word of n letters and two seams has n + 3 gaps), and a pick's values do
// not form buckets: two values can give the same output under one future
// and different ones under another.
const lumpAbove = (n: number) => n + 3;

const NONE = '-';
const NEW = 'NEW'; // a club before/after the block with no runner in it

/** Runners for club sizes (clubs A, B, …) plus `nulls` runners without club. */
function classOf(sizes: readonly number[], nulls = 0): DrawRunner[] {
  const runners: DrawRunner[] = sizes.flatMap((c, k) =>
    Array.from({ length: c }, (_, i) => ({
      id: `${String.fromCharCode(65 + k)}${i}`,
      club: String.fromCharCode(65 + k),
    }))
  );
  for (let i = 0; i < nulls; i++) runners.push({ id: `n${i}`, club: null });
  return runners;
}

// Tokens: club name, `~id` for a runner without club (never equal to
// anything), '_' for a vacancy.
const token = (s: DrawSlot): string => (s === null ? '_' : (s.club ?? `~${s.id}`));
const runnerKey = (o: readonly DrawSlot[]) => o.map((s) => (s === null ? '_' : s.id)).join(' ');

/** Same-club neighbours of a slot sequence with the seams. Reading 'across':
 * a vacancy does not separate (vacancies are skipped); 'separates': only
 * slots that touch count, and a vacancy at an end hides the seam. */
function cost(
  tokens: readonly string[],
  before: string,
  after: string,
  reading: 'across' | 'separates'
): number {
  const seq = [before, ...(reading === 'across' ? tokens.filter((t) => t !== '_') : tokens), after];
  let d = 0;
  for (let i = 0; i + 1 < seq.length; i++) {
    const [x, y] = [seq[i]!, seq[i + 1]!];
    if (x === y && x !== NONE && x !== NEW && x !== '_' && !x.startsWith('~')) d++;
  }
  return d;
}

/** Every distinct arrangement of a multiset of tokens. */
function arrangements(items: readonly string[]): string[][] {
  const counts = new Map<string, number>();
  for (const t of items) counts.set(t, (counts.get(t) ?? 0) + 1);
  const out: string[][] = [];
  const cur: string[] = [];
  const rec = () => {
    if (cur.length === items.length) return void out.push([...cur]);
    for (const [t, c] of counts) {
      if (c === 0) continue;
      counts.set(t, c - 1);
      cur.push(t);
      rec();
      cur.pop();
      counts.set(t, c);
    }
  };
  rec();
  return out;
}

/** The orders with the fewest neighbours, by brute force. */
function optimal(
  items: readonly string[],
  before: string,
  after: string,
  reading: 'across' | 'separates'
) {
  const all = arrangements(items);
  const costs = all.map((a) => cost(a, before, after, reading));
  const best = Math.min(...costs);
  return { best, keys: new Set(all.filter((_, i) => costs[i] === best).map((a) => a.join(' '))) };
}

/** Exactly 1/|optimal| on each optimal key and nothing elsewhere. */
function assertUniformOn(dist: Map<string, Frac>, opt: Set<string>, label: string): void {
  const want: Frac = [1n, BigInt(opt.size)];
  const wrong: string[] = [];
  for (const k of opt) {
    const p = dist.get(k) ?? [0n, 1n];
    if (p[0] !== want[0] || p[1] !== want[1]) wrong.push(`${k}: ${p[0]}/${p[1]}`);
  }
  for (const [k, p] of dist) if (!opt.has(k)) wrong.push(`${k} (not optimal): ${p[0]}/${p[1]}`);
  assert.deepEqual(wrong.slice(0, 8), [], `${label}: ${wrong.length} orders off 1/${opt.size}`);
}

/** Clubs for a seam: the first two of each size (sizes non-increasing), so
 * before and after can be one club or two of one size. Any other choice is
 * one of these with clubs of equal size relabelled. */
const seamIndexes = (sizes: readonly number[]) =>
  [...sizes.keys()].filter((k) => k < 2 || sizes[k - 2] !== sizes[k]);

/** Seam choices for a class: none, a new club, or a club in it. */
function seamClubs(sizes: readonly number[]): string[] {
  return [NONE, NEW, ...seamIndexes(sizes).map((k) => String.fromCharCode(65 + k))];
}

function drawOnce(
  runners: DrawRunner[],
  before: string,
  after: string,
  vacantSlots: number,
  rng: RngFn
) {
  const boundary = {
    before: before === NONE ? null : before,
    after: after === NONE ? null : after,
  };
  const r = drawSOFT(runners, { rngFn: rng, vacantSlots, boundary });
  // adjacencyCount counts inside the returned order only, across vacancies.
  assert.equal(r.adjacencyCount, cost(r.order.map(token), NONE, NONE, 'across'), 'adjacencyCount');
  return r.order;
}

const nameOf = (sizes: readonly number[], nulls = 0) =>
  `clubs=[${sizes}]${nulls ? ` +${nulls} without club` : ''}`;
const product = (xs: readonly number[]) => xs.reduce((a, c) => a * c, 1);
const factorial = (k: number): number => (k <= 1 ? 1 : k * factorial(k - 1));

/** The distribution of a key under a map of the outcomes (a marginal). */
function marginal(dist: Map<string, Frac>, f: (key: string) => string): Map<string, Frac> {
  const out = new Map<string, Frac>();
  for (const [k, p] of dist) out.set(f(k), addFrac(out.get(f(k)) ?? [0n, 1n], p));
  return out;
}

/** Failures of one drawSOFT case at runner level, both vacancy readings. */
function runnerLevelCase(
  sizes: readonly number[],
  nulls: number,
  before: string,
  after: string,
  vac: number
) {
  const runners = classOf(sizes, nulls);
  const tokenOf = new Map(runners.map((r) => [r.id, token(r)]));
  const toPattern = (k: string) =>
    k
      .split(' ')
      .map((id) => (id === '_' ? '_' : tokenOf.get(id)!))
      .join(' ');
  const draw = (rng: RngFn) => runnerKey(drawOnce(runners, before, after, vac, rng));
  const joint = exactDistribution(draw, lumpAbove(runners.length));
  const across: string[] = [];

  // 'across': runner order (vacancies dropped) uniform on the optimal orders:
  // |optimal patterns| · Π c! orders, each the same probability.
  const stripped = (k: string) => k.replace(/_ ?/g, '').trim();
  const order = marginal(joint, stripped);
  const opt = optimal(runners.map(token), before, after, 'across');
  const orders = opt.keys.size * product(sizes.map(factorial));
  if (order.size !== orders) across.push(`${order.size} orders drawn, ${orders} optimal`);
  for (const [k, p] of order) {
    if (!opt.keys.has(toPattern(k))) across.push(`${k} not optimal`);
    else if (p[0] !== 1n || p[1] !== BigInt(orders))
      across.push(`${k}: ${p[0]}/${p[1]} ≠ 1/${orders}`);
  }
  // Vacancies given the order: uniform over the gap choices that put no two
  // vacancies together and split the most club-mate pairs (vacancies.ts).
  const spread = arrangements([...Array(runners.length).fill('R'), ...Array(vac).fill('_')])
    .map((a) => a.join(' '))
    .filter((a) => !a.includes('_ _'));
  for (const [o, po] of order) {
    const ids = o.split(' ');
    const fill = (a: string) => {
      let i = 0;
      return a.replace(/R/g, () => ids[i++]!);
    };
    const sepCost = (a: string) => cost(toPattern(fill(a)).split(' '), before, after, 'separates');
    const best = Math.min(...spread.map(sepCost));
    const want = spread.filter((a) => sepCost(a) === best).map(fill);
    const got = [...joint.keys()].filter((k) => stripped(k) === o);
    if (got.length !== want.length || want.some((k) => !joint.has(k)))
      across.push(`${o}: placements ${got.join(' | ')}, want ${want.join(' | ')}`);
    for (const k of want) {
      const p = joint.get(k);
      if (p && p[0] * BigInt(want.length) * po[1] !== po[0] * p[1])
        across.push(`${k}: not 1/${want.length} of its order`);
    }
  }

  // 'separates': a vacancy breaks a neighbour pair and hides a seam. Only
  // optimality is checked: the order is drawn uniformly among the optimal
  // ones under 'across', so not among every optimal slot sequence here.
  const sep = optimal([...runners.map(token), ...Array(vac).fill('_')], before, after, 'separates');
  const separates: string[] = [];
  for (const [k, p] of marginal(joint, toPattern))
    if (!sep.keys.has(k))
      separates.push(
        `${k} (${cost(k.split(' '), before, after, 'separates')} > ${sep.best}): ${p[0]}/${p[1]}`
      );
  return { across, separates };
}

// pnpm test walks the classes up to the first bound in seconds; set
// SOFT_VERIFY_FULL=1 for the full walk (about six and a half minutes).
const full = process.env.SOFT_VERIFY_FULL === '1';
const maxPattern = full ? 8 : 6;
const maxRunners = full ? 6 : 4;

/** Classes for the runner-level cases: every shape, with 0 to n club-less runners. */
const small: { sizes: number[]; nulls: number }[] = [];
for (let n = 1; n <= maxRunners; n++)
  for (let nulls = 0; nulls <= n; nulls++)
    for (const sizes of partitions(n - nulls)) small.push({ sizes, nulls });

describe('drawSOFT exact distribution', () => {
  test('lumping agrees with the plain walk', () => {
    for (const [sizes, before, vac] of [
      [[2, 1], 'A', 0],
      [[2, 2, 1], NONE, 1],
      [[3, 2], 'B', 0],
      [[2, 1, 1], 'A', 2],
      [[1, 1, 1, 1], 'A', 0],
      [[2, 2, 2], NONE, 0],
      [[2, 2], 'A', 0],
    ] as const) {
      const runners = classOf(sizes);
      const run = (rng: RngFn) => runnerKey(drawOnce(runners, before, NONE, vac, rng));
      const plain = exactDistribution(run, Infinity);
      assert.deepEqual(
        exactDistribution(run, lumpAbove(runners.length)),
        plain,
        `[${sizes}] ${before} ${vac}`
      );
    }
  });

  // The club-pattern sampler alone (drawSOFT minus the within-club shuffles
  // and vacancies), every class n ≤ 8 and every seam: −1 or a club, also
  // two different clubs of one size (seamIndexes). Each optimal pattern
  // exactly 1/|optimal|, every other one 0.
  for (let n = 1; n <= maxPattern; n++)
    for (const sizes of partitions(n)) {
      test(`samplePattern uniform on the optimum, ${nameOf(sizes)}, every seam`, () => {
        const seams = [-1, ...seamIndexes(sizes)];
        const items = sizes.flatMap((c, k) => Array<string>(c).fill(String(k)));
        for (const b of seams)
          for (const e of seams) {
            const draw = (rng: RngFn) => samplePattern(sizes, b, e, rng).join(' ');
            const dist = exactDistribution(draw, lumpAbove(n));
            const opt = optimal(
              items,
              b < 0 ? NONE : String(b),
              e < 0 ? NONE : String(e),
              'across'
            );
            assertUniformOn(dist, opt.keys, `${nameOf(sizes)} before=${b} after=${e}`);
          }
      });
    }

  // drawSOFT as a black box at runner level, 0–2 vacancies (Mixed). n ≤ 5:
  // every seam (none, a club not in the class, seamIndexes); n = 6:
  // seams none or the largest club only, to keep the run short.
  for (const { sizes, nulls } of small) {
    const seams = sizes.reduce((a, c) => a + c, nulls) <= 5 ? seamClubs(sizes) : [NONE, 'A'];
    let memo: { across: string[]; separates: string[] } | undefined;
    const cases = () => {
      if (memo) return memo;
      memo = { across: [], separates: [] };
      for (const before of seams)
        for (const after of seams)
          for (let vac = 0; vac <= 2; vac++) {
            const r = runnerLevelCase(sizes, nulls, before, after, vac);
            const at = `before=${before} after=${after} vac=${vac}`;
            if (r.across.length)
              memo.across.push(`${at}: ${r.across.length} off, e.g. ${r.across[0]}`);
            if (r.separates.length)
              memo.separates.push(
                `${at}: ${r.separates.length} not optimal, e.g. ${r.separates[0]}`
              );
          }
      return memo;
    };
    test(`drawSOFT runner orders uniform on the optimum, vacancy counted across, ${nameOf(sizes, nulls)}`, () => {
      const failed = cases().across;
      assert.deepEqual(failed.slice(0, 6), [], `${failed.length} cases fail`);
    });
    // TR 7.5.1 does not say whether a vacant place separates two runners
    // (question for SOFT): the draw has the fewest neighbours either way.
    test(`drawSOFT never draws a non-optimal order, vacancy separates, ${nameOf(sizes, nulls)}`, () => {
      const failed = cases().separates;
      assert.deepEqual(failed.slice(0, 6), [], `${failed.length} cases fail`);
    });
  }

  // Larger classes at runner level, no vacancies: the within-club shuffles
  // stay uniform and independent of the pattern.
  for (const [sizes, before, after] of [
    [[3, 3, 1], 'A', NONE],
    [[4, 2, 1], 'A', 'A'],
    [[2, 2, 2, 1], 'B', NEW],
    [[5, 2, 1], NONE, NONE],
  ] as const)
    test(`drawSOFT runner orders uniform on the optimum, ${nameOf(sizes)} before=${before} after=${after}`, () => {
      const r = runnerLevelCase(sizes, 0, before, after, 0);
      assert.deepEqual(r.across.slice(0, 6), [], `${r.across.length} off`);
    });
});
