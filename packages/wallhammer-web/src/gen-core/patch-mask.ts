// Patches over a map: a share 0–1 of a place in a patch, from a broad noise that sets where patches lie and a finer
// one that makes their edges ragged, passed through a band (`from` … `to`, smoothstep). Several masks with their own
// seeds lay several kinds of patches over one map.
//
// The value is `(1 − fineWeight) · broad + fineWeight · fine`; the share is `smoothstep(from, to, value)`, so it is
// above 0 only where the value is above `from`. `patchMaskReaches` answers from the broad noise alone whether a ball
// (a cell's middle and a radius that holds the cell) can hold a place with a share above 0: the broad noise's largest
// value over the ball (`fractalNoise3Range`) with the fine noise taken at its largest anywhere (1, or more where the
// fine noise has octaves of negative weight). The answer is conservative:
// it never says no where some place of the ball has a share above 0, so a streamed generator may skip every anchor of a
// cell it says no to. Pure: the noise, its bound and arithmetic.

import { hashInts } from './hash.ts';
import { fractalNoise3 } from './noise.ts';
import type { FractalNoise3 } from './noise.ts';
import { fractalNoise3Range } from './noise-bound.ts';

/** One kind of patch over a map. Points are in metres in space (on a sphere: points of its surface). */
export interface PatchMask {
  seed: number;
  /** The broad noise: where the patches lie. */
  broad: FractalNoise3;
  /** The finer noise: how ragged their edges are. */
  fine: FractalNoise3;
  /** Share of the finer noise in the value, 0–1. */
  fineWeight: number;
  /** The band of the value over which the share rises from 0 to 1 (`from` < `to`). */
  from: number;
  to: number;
}

const broadSeed = (m: PatchMask): number => hashInts(m.seed, 0x70617463, 1);
const fineSeed = (m: PatchMask): number => hashInts(m.seed, 0x70617463, 2);

/** Throws on a mask whose band or weight cannot work. */
function checkMask(m: PatchMask): void {
  if (!(m.to > m.from)) throw new Error(`patch mask: the band needs from < to (got ${m.from} … ${m.to})`);
  if (!(m.fineWeight >= 0 && m.fineWeight <= 1)) throw new Error(`patch mask: fineWeight must lie in 0–1 (got ${m.fineWeight})`);
}

/** The value of the mask at a point, before the band: `(1 − fineWeight) · broad + fineWeight · fine`, 0–1 (or beyond, where a noise has a negative `gain`). */
export function patchMaskValue(m: PatchMask, x: number, y: number, z: number): number {
  checkMask(m);
  const w = m.fineWeight;
  const broad = fractalNoise3(x, y, z, m.broad, broadSeed(m));
  const fine = w > 0 ? fractalNoise3(x, y, z, m.fine, fineSeed(m)) : 0;
  return (1 - w) * broad + w * fine;
}

/** The share 0–1 of the patch at a point: `smoothstep(from, to, patchMaskValue)`. */
export function patchMaskShare(m: PatchMask, x: number, y: number, z: number): number {
  const t = Math.min(1, Math.max(0, (patchMaskValue(m, x, y, z) - m.from) / (m.to - m.from)));
  return t * t * (3 - 2 * t);
}

/**
 * The largest value (`patchMaskValue`) any point within `radiusM` of (x, y, z) can have, from the broad noise alone
 * (the fine noise counts at its largest anywhere: 1 while its octave weights are at least 0). Conservative.
 */
export function patchMaskUpper(m: PatchMask, x: number, y: number, z: number, radiusM: number): number {
  checkMask(m);
  const w = m.fineWeight;
  const [, hi] = fractalNoise3Range(x, y, z, radiusM, m.broad, broadSeed(m));
  return w > 0 ? (1 - w) * hi + w * fineCeiling(m.fine) : hi;
}

/** The largest value `fractalNoise3` with these octaves can take anywhere: its positive weights over their sum. */
function fineCeiling(o: FractalNoise3): number {
  const gain = o.gain ?? 0.5;
  let weight = 1;
  let up = 0;
  let total = 0;
  for (let k = 0; k < o.octaves; k++) {
    if (weight > 0) up += weight;
    total += weight;
    weight *= gain;
  }
  if (!(total > 0)) return 0;
  // Positive weights only: exactly 1 (the noise stays below it), as before.
  return up === total ? 1 : up / total + 1e-12 * (1 + up / total);
}

/**
 * Whether any point within `radiusM` of (x, y, z) can have a share above 0. False only where no point of the ball has
 * one: a generator can skip the ball's work. True does not promise a patch.
 */
export function patchMaskReaches(m: PatchMask, x: number, y: number, z: number, radiusM: number): boolean {
  return patchMaskUpper(m, x, y, z, radiusM) > m.from;
}
