// Smooth value noise on the CPU, from the same integer hash as the rest of the generators.
// Used for properties that should change smoothly across groups (hue, variant), not item by item.

import { hashInt, hashInts, unit } from './hash.ts';

/** Noise 0–1 at a point. `cellM` is the blob size in metres. */
export function valueNoise2(x: number, z: number, cellM: number, seed: number): number {
  const gx = x / cellM;
  const gz = z / cellM;
  const i = Math.floor(gx);
  const j = Math.floor(gz);
  let tx = gx - i;
  let tz = gz - j;
  tx = tx * tx * (3 - 2 * tx);
  tz = tz * tz * (3 - 2 * tz);
  const a = unit(hashInts(seed, i, j));
  const b = unit(hashInts(seed, i + 1, j));
  const c = unit(hashInts(seed, i, j + 1));
  const d = unit(hashInts(seed, i + 1, j + 1));
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}

/** Octaves of `fractalNoise2` (the same shape as `FractalNoise3`). */
export type FractalNoise2 = FractalNoise3;

/**
 * Sum of octaves of `valueNoise2`, 0–1 (the weights are normalised): octave k has a blob size of `cellM` /
 * `lacunarity`^k, a weight of `gain`^k, its own seed (`hashInt(seed, k)`) and an offset, so the lattices do not line
 * up. Built from the integer hash and arithmetic: the same input gives the same bits everywhere.
 */
export function fractalNoise2(x: number, z: number, o: FractalNoise2, seed: number): number {
  const lacunarity = o.lacunarity ?? 2;
  const gain = o.gain ?? 0.5;
  let cell = o.cellM;
  let weight = 1;
  let sum = 0;
  let total = 0;
  for (let k = 0; k < o.octaves; k++) {
    sum += weight * valueNoise2(x + k * 131.7, z + k * 197.1, cell, hashInt(seed, k));
    total += weight;
    cell /= lacunarity;
    weight *= gain;
  }
  return total > 0 ? sum / total : 0;
}

// Nearby samples often use the same eight corners. Validate the full key on a
// direct-map hit so that collisions and eviction never affect the noise.
const slots = 1024;
const latticeKeys = new Float64Array(slots * 4).fill(NaN);
const cornerValues = new Float64Array(slots * 8);

/**
 * Noise 0–1 at a point in space. `cellM` is the blob size in metres. Sampled at points of a curved surface it has no
 * seam and no pole: the value depends only on the point, not on how the surface is laid out. Built from the integer
 * hash, `Math.floor` and arithmetic, so the same input gives the same bits everywhere.
 */
export function valueNoise3(x: number, y: number, z: number, cellM: number, seed: number): number {
  const gx = x / cellM;
  const gy = y / cellM;
  const gz = z / cellM;
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const k = Math.floor(gz);
  let tx = gx - i;
  let ty = gy - j;
  let tz = gz - k;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  tz = tz * tz * (3 - 2 * tz);
  const slot = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791) ^ seed) & (slots - 1);
  const key = slot * 4, base = slot * 8;
  if (latticeKeys[key] !== (seed | 0) || latticeKeys[key + 1] !== i || latticeKeys[key + 2] !== j || latticeKeys[key + 3] !== k) {
    latticeKeys[key] = seed | 0;
    latticeKeys[key + 1] = i;
    latticeKeys[key + 2] = j;
    latticeKeys[key + 3] = k;
    const left = hashInt(seed, i), right = hashInt(seed, i + 1);
    const xy00 = hashInt(left, j), xy10 = hashInt(right, j);
    const xy01 = hashInt(left, j + 1), xy11 = hashInt(right, j + 1);
    cornerValues[base] = unit(hashInt(xy00, k));
    cornerValues[base + 1] = unit(hashInt(xy10, k));
    cornerValues[base + 2] = unit(hashInt(xy01, k));
    cornerValues[base + 3] = unit(hashInt(xy11, k));
    cornerValues[base + 4] = unit(hashInt(xy00, k + 1));
    cornerValues[base + 5] = unit(hashInt(xy10, k + 1));
    cornerValues[base + 6] = unit(hashInt(xy01, k + 1));
    cornerValues[base + 7] = unit(hashInt(xy11, k + 1));
  }
  const a = cornerValues[base]!, b = cornerValues[base + 1]!, c = cornerValues[base + 2]!, d = cornerValues[base + 3]!;
  const e = cornerValues[base + 4]!, f = cornerValues[base + 5]!, g = cornerValues[base + 6]!, h = cornerValues[base + 7]!;
  const ab = a + (b - a) * tx;
  const cd = c + (d - c) * tx;
  const ef = e + (f - e) * tx;
  const gh = g + (h - g) * tx;
  const lo = ab + (cd - ab) * ty;
  const hi = ef + (gh - ef) * ty;
  return lo + (hi - lo) * tz;
}

export interface FractalNoise3 {
  /** Blob size of the first octave in metres. */
  cellM: number;
  /** Number of octaves; each is `lacunarity` times finer and `gain` times weaker than the one before. */
  octaves: number;
  /** Default 2. */
  lacunarity?: number;
  /** Default 0.5. */
  gain?: number;
}

/**
 * Sum of octaves of `valueNoise3`, 0–1 (the weights are normalised). Every octave has its own seed and an offset, so
 * the lattices do not line up.
 */
export function fractalNoise3(x: number, y: number, z: number, o: FractalNoise3, seed: number): number {
  const lacunarity = o.lacunarity ?? 2;
  const gain = o.gain ?? 0.5;
  let cell = o.cellM;
  let weight = 1;
  let sum = 0;
  let total = 0;
  for (let k = 0; k < o.octaves; k++) {
    sum += weight * valueNoise3(x + k * 131.7, y + k * 71.3, z + k * 197.1, cell, hashInt(seed, k));
    total += weight;
    cell /= lacunarity;
    weight *= gain;
  }
  return total > 0 ? sum / total : 0;
}
