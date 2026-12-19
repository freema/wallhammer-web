// Self-checks of small engine helpers, run by golden.ts before any recipe (they add no hash): the vector functions of
// base on tuples and typed arrays, `MinHeap` of gen-core against a plain sort and a naive queue, and the loop of the
// precipitation clock of env. A failure throws and stops the run.

import { add, cross, crossInto, distance, distanceSq, dot, length, lengthSq, normalize, scale, sub } from '../../../packages/wallhammer-web/src/base/index.ts';
import type { Vec3 } from '../../../packages/wallhammer-web/src/base/index.ts';
import { MinHeap, hashInts, unit } from '../../../packages/wallhammer-web/src/gen-core/index.ts';
import { RAIN_FALL, SNOW_FALL, precipitationClock, precipitationLoopLife } from '../../../packages/wallhammer-web/src/env/index.ts';

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`helper checks: ${what}`);
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** The vector functions read tuples, read-only tuples and typed arrays alike, change no input and keep their arithmetic. */
function vectors(): void {
  const a: Vec3 = [1.5, -2.25, 3.125];
  const b: readonly [number, number, number] = [-0.5, 4, 0.75];
  const fa = Float64Array.from(a);
  const fb = new Float32Array(b);
  const bb: Vec3 = [b[0], b[1], Math.fround(b[2])];
  check(same(sub(a, b), [a[0] - b[0], a[1] - b[1], a[2] - b[2]]), 'sub');
  check(same(add(fa, fb), add(a, bb)) && same(sub(fa, fb), sub(a, bb)) && same(cross(fa, fb), cross(a, bb)), 'typed arrays read as tuples');
  check(dot(fa, fb) === dot(a, bb) && same(scale(fa, 2), scale(a, 2)) && same(normalize(fa), normalize(a)), 'dot, scale, normalize on a typed array');
  check(length([3, 4, 12]) === 13 && length(a) === Math.hypot(a[0], a[1], a[2]), 'length');
  check(lengthSq(a) === dot(a, a) && lengthSq([3, 4, 12]) === 169, 'lengthSq');
  check(distance(a, b) === length(sub(a, b)) && distance(fa, fb) === distance(a, bb), 'distance');
  const d = sub(a, b);
  check(distanceSq(a, b) === d[0] * d[0] + d[1] * d[1] + d[2] * d[2], 'distanceSq');
  const n = normalize(a);
  check(Math.abs(length(n) - 1) < 1e-15 && same(normalize([0, 0, 0]), [0, 0, 0]), 'normalize to unit length, zero stays zero');
  const out: Vec3 = [0, 0, 0];
  check(crossInto(a, b, out) === out && same(out, cross(a, b)), 'crossInto');
  check(same(a, [1.5, -2.25, 3.125]) && same(b, [-0.5, 4, 0.75]) && same(fa, a), 'no input changed');
}

/** Pops come in (key, id) order whatever the order of pushes, interleaved or not, and the heap grows from one slot. */
function heap(): void {
  const n = 3000;
  const pairs: [number, number][] = [];
  // Many equal keys, ids in a hashed order.
  for (let i = 0; i < n; i++) pairs.push([Math.floor(unit(hashInts(17, i)) * 40) * 0.25, Math.floor(unit(hashInts(18, i)) * 1e6)]);
  const sorted = [...pairs].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  for (const order of [pairs, [...pairs].reverse(), sorted, [...sorted].reverse()]) {
    const h = new MinHeap(1);
    for (const [k, id] of order) h.push(k, id);
    check(h.size === n && h.minKey === sorted[0]![0] && h.minId === sorted[0]![1], 'min of a full heap');
    for (let i = 0; i < n; i++) {
      const id = h.pop();
      check(id === sorted[i]![1] && h.poppedKey === sorted[i]![0], `pop ${i} of ${n} out of (key, id) order`);
    }
    check(h.size === 0, 'heap left non-empty');
  }
  // Pushes and pops interleaved, against a queue that searches its least pair every time.
  const h = new MinHeap();
  const naive: [number, number][] = [];
  for (let i = 0; i < 4000; i++) {
    const r = unit(hashInts(19, i));
    if (r < 0.6 || naive.length === 0) {
      const p: [number, number] = [Math.floor(unit(hashInts(20, i)) * 16), i % 97];
      h.push(p[0], p[1]);
      naive.push(p);
    } else {
      let m = 0;
      for (let j = 1; j < naive.length; j++) {
        const q = naive[j]!, b = naive[m]!;
        if (q[0] < b[0] || (q[0] === b[0] && q[1] < b[1])) m = j;
      }
      const [k, id] = naive.splice(m, 1)[0]!;
      const got = h.pop();
      check(got === id && h.poppedKey === k, `interleaved pop ${i}: (${h.poppedKey}, ${got}) instead of (${k}, ${id})`);
    }
    check(h.size === naive.length, 'interleaved size');
  }
  h.clear();
  let threw = false;
  try {
    h.pop();
  } catch {
    threw = true;
  }
  check(h.size === 0 && threw, 'pop from an empty heap throws');
}

/** Without a loop the clock is as it was; with one the drops' clock repeats every pass and runs on over the seam. */
function precipitationLoop(): void {
  for (const fall of [RAIN_FALL, SNOW_FALL]) {
    for (const t of [0, 0.3, 17.25, 1234.5, -3.5]) {
      const a = precipitationClock(t, fall.lifeS);
      const b = precipitationClock(t, fall.lifeS, undefined);
      check(a[0] === b[0] && a[1] === b[1], 'the clock without a loop changed');
    }
    for (const loopS of [6, 10, 12.5, 0.5]) {
      const life = precipitationLoopLife(fall.lifeS, loopS);
      const lives = Math.round(loopS / life);
      check(Math.abs(lives * life - loopS) < 1e-9 && lives === Math.max(1, Math.round(loopS / fall.lifeS)), `loop life ${life} for ${loopS} s`);
      for (let i = 0; i < 50; i++) {
        const t = (i + 0.37) * (loopS / 50);
        const c = precipitationClock(t, life, loopS);
        check(c[1] >= 0 && c[1] < lives && c[0] >= 0 && c[0] < 1, `loop clock out of range at ${t}`);
        // The plain clock of the fitted life, inside the first pass.
        const plain = precipitationClock(t, life);
        check(plain[1] === c[1] && Math.abs(plain[0] - c[0]) < 1e-9, `loop clock differs from the plain one inside a pass at ${t}`);
        for (const pass of [1, 2, 7, -1]) {
          const r = precipitationClock(t + pass * loopS, life, loopS);
          check(r[1] === c[1] && Math.abs(r[0] - c[0]) < 1e-9, `pass ${pass} differs at ${t}`);
        }
      }
      // Over the seam: the last life of a pass runs into the first of the next.
      const end = precipitationClock(loopS - 1e-7, life, loopS);
      const start = precipitationClock(loopS + 1e-7, life, loopS);
      check(end[1] === lives - 1 && end[0] > 0.999 && start[1] === 0 && start[0] < 0.001, 'seam of the loop');
    }
  }
}

export function checkHelpers(): void {
  vectors();
  heap();
  precipitationLoop();
}
