// Conservative ranges of the value noise over a ball: the least and the largest value `valueNoise3` (or
// `fractalNoise3`) can take at any point within a radius of a centre, without sampling the ball. A generator streamed by
// cell asks it to learn that a field cannot pass a threshold anywhere in a cell, and skips the cell's work.
//
// Two bounds of one octave are taken and the tighter one kept:
// - the slope: the noise is a trilinear blend of lattice values in [0, 1) with smoothstep weights, so along each axis
//   it changes at most 1.5 per lattice cell (the largest slope of smoothstep times the largest difference of two
//   values), and its gradient is at most 1.5·√3 / cellM; the value at the centre ± that times the radius bounds it;
// - the lattice: every value is a convex blend of the values at the corners of its lattice cell, so the least and the
//   largest lattice value of the cells the ball's box touches bound it (only while there are at most 216 of them).
// A small slack covers the rounding of the blend. A negative lattice size (a negative `cellM` or `lacunarity`) mirrors
// the lattice and is bounded as such; a negative octave weight (a negative `gain`) swaps that octave's ends, and the
// fractal may then leave [0, 1]. Pure: the hash, Math.floor / sqrt / min / max and arithmetic.

import { hashInt, hashInts, unit } from './hash.ts';
import { valueNoise3 } from './noise.ts';
import type { FractalNoise3 } from './noise.ts';

/** Largest gradient of `valueNoise3` per metre times the cell: 1.5 · √3. */
const SLOPE = 1.5 * Math.sqrt(3);
/** Lattice points read at most for the lattice bound (6³). */
const LATTICE_MAX = 216;
/** Slack added to each side of a range for the rounding of the blend. */
const SLACK = 1e-12;

/**
 * The range [least, largest] `valueNoise3(px, py, pz, cellM, seed)` can take at any point within `radiusM` of
 * (x, y, z): conservative, never narrower than the true range, within [0, 1].
 */
export function valueNoise3Range(x: number, y: number, z: number, radiusM: number, cellM: number, seed: number): [number, number] {
  // A lattice of no finite, nonzero size: nothing is known but the noise's own range.
  if (!(Number.isFinite(cellM) && cellM !== 0)) return [0, 1];
  const r = Math.max(0, radiusM);
  const v = valueNoise3(x, y, z, cellM, seed);
  const k = (SLOPE * r) / Math.abs(cellM);
  let lo = v - k;
  let hi = v + k;
  // The lattice cells the ball's box touches, one step wider where the division may round across a lattice line. A
  // negative cell mirrors the lattice: the box's ends swap.
  const i0 = Math.floor(Math.min((x - r) / cellM, (x + r) / cellM) - 1e-9);
  const j0 = Math.floor(Math.min((y - r) / cellM, (y + r) / cellM) - 1e-9);
  const k0 = Math.floor(Math.min((z - r) / cellM, (z + r) / cellM) - 1e-9);
  const i1 = Math.floor(Math.max((x - r) / cellM, (x + r) / cellM) + 1e-9) + 1;
  const j1 = Math.floor(Math.max((y - r) / cellM, (y + r) / cellM) + 1e-9) + 1;
  const k1 = Math.floor(Math.max((z - r) / cellM, (z + r) / cellM) + 1e-9) + 1;
  // Only while every index and its successor are distinct safe integers: beyond 2**53 an index plus one is the same
  // number (the loop would never end) and the lattice cannot be enumerated; the slope bound and [0, 1] remain.
  const safe = Number.isSafeInteger(i0) && Number.isSafeInteger(j0) && Number.isSafeInteger(k0)
    && Number.isSafeInteger(i1 + 1) && Number.isSafeInteger(j1 + 1) && Number.isSafeInteger(k1 + 1);
  if (safe && (i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1) <= LATTICE_MAX) {
    let a = 1;
    let b = 0;
    for (let kk = k0; kk <= k1; kk++) {
      for (let jj = j0; jj <= j1; jj++) {
        for (let ii = i0; ii <= i1; ii++) {
          const u = unit(hashInts(seed, ii, jj, kk));
          if (u < a) a = u;
          if (u > b) b = u;
        }
      }
    }
    lo = Math.max(lo, a);
    hi = Math.min(hi, b);
  }
  return [Math.max(0, lo - SLACK), Math.min(1, hi + SLACK)];
}

/**
 * The range [least, largest] `fractalNoise3(px, py, pz, o, seed)` can take at any point within `radiusM` of
 * (x, y, z): the weighted ranges of its octaves (the same offsets, seeds and weights), conservative. Within [0, 1]
 * while every octave weight is at least 0; a negative `gain` gives octaves of negative weight, whose ends swap, and a
 * fractal that may leave [0, 1].
 */
export function fractalNoise3Range(x: number, y: number, z: number, radiusM: number, o: FractalNoise3, seed: number): [number, number] {
  const lacunarity = o.lacunarity ?? 2;
  const gain = o.gain ?? 0.5;
  let cell = o.cellM;
  let weight = 1;
  let lo = 0;
  let hi = 0;
  let total = 0;
  let signed = false;
  for (let k = 0; k < o.octaves; k++) {
    const [a, b] = valueNoise3Range(x + k * 131.7, y + k * 71.3, z + k * 197.1, radiusM, cell, hashInt(seed, k));
    if (weight >= 0) {
      lo += weight * a;
      hi += weight * b;
    } else {
      lo += weight * b;
      hi += weight * a;
      signed = true;
    }
    total += weight;
    cell /= lacunarity;
    weight *= gain;
  }
  // `fractalNoise3` gives 0 where the weights do not sum above 0.
  if (!(total > 0)) return [0, 0];
  if (signed) return [lo / total - SLACK * (1 + Math.abs(lo / total)), hi / total + SLACK * (1 + Math.abs(hi / total))];
  return [Math.max(0, lo / total - SLACK), Math.min(1, hi / total + SLACK)];
}
