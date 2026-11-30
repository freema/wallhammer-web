// Cases of the patch masks for check:mesh (cases `patch-…`): the noise ranges of gen-core (noise-bound.ts) hold every
// value sampled in their balls and are tight for small balls; the ball of a cube cell (cube-cell-ball.ts) holds every
// point of the cell; and the bound of a patch mask (patch-mask.ts) never says no to a cell where a sampled point has a
// share above 0, over many cells, levels and seeds, while it does say no to a good share of the cells (otherwise it
// would be true and useless). `patch-bound-signed-and-extreme` takes the noises and masks the other cases do not: octaves
// of negative weight (a negative gain), a negative cell or lacunarity, fine weights at 0, 1 and next to them, bands at
// and beyond the ends of the value and of zero or negative width (refused). Every case counts what it saw and fails on
// zero.

import { spawnSync } from 'node:child_process';
import { cubeCellBall } from '../../packages/wallhammer-web/src/gen-core/cube-cell-ball.ts';
import { cubeDirection, cubeGrid } from '../../packages/wallhammer-web/src/gen-core/cube-sphere.ts';
import { hashInts, unit } from '../../packages/wallhammer-web/src/gen-core/hash.ts';
import { fractalNoise3Range, valueNoise3Range } from '../../packages/wallhammer-web/src/gen-core/noise-bound.ts';
import { fractalNoise3, valueNoise3 } from '../../packages/wallhammer-web/src/gen-core/noise.ts';
import type { FractalNoise3 } from '../../packages/wallhammer-web/src/gen-core/noise.ts';
import { patchMaskReaches, patchMaskShare, patchMaskUpper, patchMaskValue } from '../../packages/wallhammer-web/src/gen-core/patch-mask.ts';
import type { PatchMask } from '../../packages/wallhammer-web/src/gen-core/patch-mask.ts';
import { fail, pass, timed } from './timed.ts';
import type { Result } from './timed.ts';

const R = 100_000;
const rnd = (...k: number[]): number => unit(hashInts(0x5eed, ...k));

/** A point within `r` of c, uniform in the ball (and on its surface for every 8th). */
function inBall(c: readonly number[], r: number, k: number[]): [number, number, number] {
  for (let q = 0; ; q++) {
    const x = 2 * rnd(...k, q, 1) - 1;
    const y = 2 * rnd(...k, q, 2) - 1;
    const z = 2 * rnd(...k, q, 3) - 1;
    const l = Math.hypot(x, y, z);
    if (l > 1 || l === 0) continue;
    const s = (k[k.length - 1]! % 8 === 0 ? 1 / l : 1) * r;
    return [c[0]! + x * s, c[1]! + y * s, c[2]! + z * s];
  }
}

export const PATCH_MASK_CASES: [string, () => Result][] = [
  timed('patch-noise-range-holds', 4000, () => {
    let samples = 0;
    let outside = 0;
    let worst = '';
    let tightSum = 0;
    let tightN = 0;
    for (let seed = 1; seed <= 3; seed++) {
      for (let b = 0; b < 200; b++) {
        const cellM = 50 + 5000 * rnd(seed, b, 0);
        // Radii from a hundredth of a cell to three cells.
        const r = cellM * Math.pow(10, -2 + 2.5 * rnd(seed, b, 1));
        const d = cubeDirection(b % 6, 2 * rnd(seed, b, 2) - 1, 2 * rnd(seed, b, 3) - 1);
        const c = [d[0] * R, d[1] * R, d[2] * R];
        const [lo, hi] = valueNoise3Range(c[0]!, c[1]!, c[2]!, r, cellM, seed);
        const fo: FractalNoise3 = { cellM, octaves: 1 + (b % 4), lacunarity: 2.1, gain: 0.5 };
        const [flo, fhi] = fractalNoise3Range(c[0]!, c[1]!, c[2]!, r, fo, seed);
        for (let s = 0; s < 40; s++) {
          const p = inBall(c, r, [seed, b, s]);
          const v = valueNoise3(p[0], p[1], p[2], cellM, seed);
          const f = fractalNoise3(p[0], p[1], p[2], fo, seed);
          samples += 2;
          if (v < lo || v > hi) {
            outside++;
            worst ||= `value ${v} outside [${lo}, ${hi}] (cell ${cellM.toFixed(1)} m, r ${r.toFixed(2)} m)`;
          }
          if (f < flo || f > fhi) {
            outside++;
            worst ||= `fractal ${f} outside [${flo}, ${fhi}] (cell ${cellM.toFixed(1)} m, r ${r.toFixed(2)} m)`;
          }
        }
        if (r < 0.05 * cellM) {
          tightSum += hi - lo;
          tightN++;
        }
      }
    }
    const tight = tightN > 0 ? tightSum / tightN : NaN;
    const detail = `${samples} samples in 600 balls, ${outside} outside their range; mean width ${tight.toFixed(3)} over ${tightN} balls under 5 % of a cell`;
    if (samples === 0 || tightN === 0) return fail(`nothing sampled: ${detail}`);
    if (outside > 0) return fail(`${detail}; ${worst}`);
    // A ball of a few hundredths of a cell must not get a range near [0, 1].
    return tight < 0.3 ? pass(detail) : fail(`range too wide for small balls: ${detail}`);
  }),
  timed('patch-cell-ball-holds-cell', 3000, () => {
    let points = 0;
    let outside = 0;
    let worst = 0;
    let ratio = 0;
    for (let k = 0; k < 600; k++) {
      const level = k % 15;
      const n = 2 ** level;
      const face = k % 6;
      const x = Math.floor(rnd(k, 1) * n);
      const y = Math.floor(rnd(k, 2) * n);
      const ball = cubeCellBall(face, level, x, y, R);
      const edge = R * Math.hypot(...[0, 1, 2].map((c) => cubeDirection(face, cubeGrid(x, n), cubeGrid(y, n))[c]! - cubeDirection(face, cubeGrid(x + 1, n), cubeGrid(y, n))[c]!));
      ratio = Math.max(ratio, ball.radiusM / edge);
      for (let s = 0; s < 120; s++) {
        // Corners and edges as well as the inside.
        let u: number;
        let v: number;
        if (s < 4) [u, v] = [s & 1, s >> 1];
        else if (s < 12) {
          const t = rnd(k, s, 4);
          const e = s % 4;
          [u, v] = e === 0 ? [t, 0] : e === 1 ? [t, 1] : e === 2 ? [0, t] : [1, t];
        } else [u, v] = [rnd(k, s, 3), rnd(k, s, 5)];
        const d = cubeDirection(face, cubeGrid(x + u, n), cubeGrid(y + v, n));
        const m = Math.hypot(d[0] * R - ball.centre[0], d[1] * R - ball.centre[1], d[2] * R - ball.centre[2]);
        points++;
        if (m > ball.radiusM) {
          outside++;
          worst = Math.max(worst, m - ball.radiusM);
        }
      }
    }
    const detail = `${points} points of 600 cells (levels 0–14), ${outside} outside their ball (worst by ${worst.toExponential(2)} m); radius at most ${ratio.toFixed(3)} of the edge`;
    if (points === 0) return fail('no point sampled');
    return outside === 0 && ratio < 1.2 ? pass(detail) : fail(detail);
  }),
  timed('patch-bound-conservative', 8000, () => {
    const masks: PatchMask[] = [];
    for (let seed = 11; seed <= 13; seed++) {
      masks.push({ seed, broad: { cellM: 6000, octaves: 2 }, fine: { cellM: 400, octaves: 2 }, fineWeight: 0.3, from: 0.62, to: 0.7 });
      masks.push({ seed, broad: { cellM: 2500, octaves: 1 }, fine: { cellM: 150, octaves: 1 }, fineWeight: 0, from: 0.55, to: 0.6 });
      masks.push({ seed, broad: { cellM: 9000, octaves: 3, gain: 0.6 }, fine: { cellM: 600, octaves: 3 }, fineWeight: 0.5, from: 0.68, to: 0.72 });
    }
    let cells = 0;
    let saidNo = 0;
    let withPatch = 0;
    let points = 0;
    let wrong = 0;
    let first = '';
    // Cells the bound says no to, by the mask's fine weight (a heavy fine part leaves the broad noise little to rule out).
    const noByWeight = new Map<number, [number, number]>();
    for (let mi = 0; mi < masks.length; mi++) {
      const mask = masks[mi]!;
      for (let k = 0; k < 400; k++) {
        const level = 8 + (k % 5);
        const n = 2 ** level;
        const face = (k + mi) % 6;
        const x = Math.floor(rnd(mi, k, 1) * n);
        const y = Math.floor(rnd(mi, k, 2) * n);
        const ball = cubeCellBall(face, level, x, y, R);
        const reaches = patchMaskReaches(mask, ball.centre[0], ball.centre[1], ball.centre[2], ball.radiusM);
        cells++;
        if (!reaches) saidNo++;
        const w = noByWeight.get(mask.fineWeight) ?? [0, 0];
        noByWeight.set(mask.fineWeight, [w[0] + (reaches ? 0 : 1), w[1] + 1]);
        let any = false;
        for (let s = 0; s < 48; s++) {
          const d = cubeDirection(face, cubeGrid(x + rnd(mi, k, s, 3), n), cubeGrid(y + rnd(mi, k, s, 4), n));
          const p = [d[0] * R, d[1] * R, d[2] * R] as const;
          points++;
          const share = patchMaskShare(mask, p[0], p[1], p[2]);
          if (share > 0) {
            any = true;
            if (!reaches) {
              wrong++;
              first ||= `mask ${mi} cell ${face}/${level}/${x}/${y}: share ${share} at a sampled point, bound ${patchMaskUpper(mask, ball.centre[0], ball.centre[1], ball.centre[2], ball.radiusM)} ≤ from ${mask.from}`;
            }
          }
        }
        if (any) withPatch++;
      }
    }
    const rates = [...noByWeight].sort((a, b) => a[0] - b[0]).map(([w, [no, all]]) => `fine weight ${w}: no to ${((100 * no) / all).toFixed(0)} %`);
    const detail = `${masks.length} masks, ${cells} cells (levels 8–12), ${points} points: bound says no to ${saidNo} (${rates.join(', ')}), ${withPatch} cells have a sampled share above 0, ${wrong} wrong no`;
    if (cells === 0 || points === 0 || withPatch === 0 || saidNo === 0) return fail(`vacuous: ${detail}`);
    if (wrong > 0) return fail(`${detail}; ${first}`);
    // The bound must save work: with a fine weight of at most 0.3 it says no to at least a sixth of the cells (it takes
    // the fine noise at 1, so a heavy fine part leaves it little to rule out; that is measured and shown, not required).
    const light = [...noByWeight].filter(([w]) => w <= 0.3).map(([, v]) => v);
    const saves = light.length > 0 && light.every(([no, all]) => no >= all / 6);
    return saves ? pass(detail) : fail(`the bound says no too rarely to save work: ${detail}`);
  }),
  timed('patch-bound-signed-and-extreme', 6000, () => {
    const pick = (k: number[]): number => rnd(0x51, ...k);
    // Noise ranges: every value sampled in the ball lies in the range, for signed and mirrored octaves.
    const noises: [string, (s: number) => FractalNoise3][] = [
      ['gain 0.5', (s) => ({ cellM: 100 + 4000 * pick([s, 1]), octaves: 1 + (s % 4) })],
      ['negative gain', (s) => ({ cellM: 100 + 4000 * pick([s, 1]), octaves: 2 + (s % 3), gain: -0.3 - 0.9 * pick([s, 2]) })],
      ['gain over 1', (s) => ({ cellM: 100 + 4000 * pick([s, 1]), octaves: 2 + (s % 3), gain: 1.5 })],
      ['negative lacunarity', (s) => ({ cellM: 100 + 4000 * pick([s, 1]), octaves: 2, lacunarity: -2 })],
      ['negative cell', (s) => ({ cellM: -(100 + 4000 * pick([s, 1])), octaves: 2 })],
    ];
    let samples = 0;
    let outside = 0;
    let beyond = 0;
    let first = '';
    for (const [name, make] of noises) {
      for (let s = 0; s < 150; s++) {
        const o = make(s);
        const d = cubeDirection(s % 6, 2 * pick([s, 3]) - 1, 2 * pick([s, 4]) - 1);
        // Points near the origin and on a planet's surface (large coordinates).
        const far = s % 2 === 1 ? 6_400_000 : 1000;
        const l = Math.hypot(d[0], d[1], d[2]);
        const c = [(d[0] / l) * far, (d[1] / l) * far, (d[2] / l) * far];
        const r = Math.abs(o.cellM) * Math.pow(10, -2 + 2 * pick([s, 5]));
        const [lo, hi] = fractalNoise3Range(c[0]!, c[1]!, c[2]!, r, o, s);
        for (let k = 0; k < 24; k++) {
          const p = inBall(c, r, [s, k, 0x77]);
          const v = fractalNoise3(p[0], p[1], p[2], o, s);
          samples++;
          if (v < 0 || v > 1) beyond++;
          if (v < lo || v > hi) {
            outside++;
            first ||= `${name}: ${v} outside [${lo}, ${hi}] (${JSON.stringify(o)})`;
          }
        }
      }
    }
    // Masks: no "cannot reach" where a sampled point has a share above 0.
    const pairs: [string, FractalNoise3, FractalNoise3][] = [
      ['plain', { cellM: 3000, octaves: 2 }, { cellM: 200, octaves: 2 }],
      ['fine of negative gain', { cellM: 3000, octaves: 2 }, { cellM: 200, octaves: 3, gain: -0.8 }],
      ['broad of negative gain', { cellM: 3000, octaves: 3, gain: -0.7 }, { cellM: 200, octaves: 2 }],
    ];
    const weights = [0, 1e-9, 0.5, 1 - 1e-9, 1];
    const froms = [-0.1, 0, 0.3, 0.6, 0.75, 0.9, 0.999, 1, 1.2];
    let balls = 0;
    let saidNo = 0;
    let withShare = 0;
    let wrong = 0;
    for (let s = 0; s < 160; s++) {
      for (const [name, broad, fine] of pairs) {
        for (const w of weights) {
          const from = froms[s % froms.length]!;
          const mask: PatchMask = { seed: s, broad, fine, fineWeight: w, from, to: from + [1e-12, 0.05, 5][s % 3]! };
          const d = cubeDirection((s + 3) % 6, 2 * pick([s, 6]) - 1, 2 * pick([s, 7]) - 1);
          const l = Math.hypot(d[0], d[1], d[2]);
          const c = [(d[0] / l) * R, (d[1] / l) * R, (d[2] / l) * R];
          const r = 50 * Math.pow(10, 2 * pick([s, 8]));
          const reaches = patchMaskReaches(mask, c[0]!, c[1]!, c[2]!, r);
          balls++;
          if (!reaches) saidNo++;
          let any = false;
          for (let k = 0; k < 24; k++) {
            const p = inBall(c, r, [s, k, 0x78]);
            const share = patchMaskShare(mask, p[0], p[1], p[2]);
            if (share > 0) {
              any = true;
              if (!reaches) {
                wrong++;
                first ||= `${name}, fine weight ${w}, band ${from}…${mask.to}: share ${share} where the bound says no`;
              }
            }
          }
          if (any) withShare++;
        }
      }
    }
    // Bands of zero or negative width and weights outside 0–1 are refused rather than bounded.
    let refused = 0;
    const bad: Partial<PatchMask>[] = [{ from: 0.5, to: 0.5 }, { from: 0.6, to: 0.5 }, { fineWeight: -0.2 }, { fineWeight: 1.2 }, { from: Number.NaN }];
    for (const m of bad) {
      try {
        patchMaskReaches({ seed: 1, broad: { cellM: 1000, octaves: 1 }, fine: { cellM: 100, octaves: 1 }, fineWeight: 0.2, from: 0.5, to: 0.6, ...m }, 0, 0, R, 10);
      } catch {
        refused++;
      }
    }
    const detail = `${samples} noise samples (${beyond} beyond 0–1), ${outside} outside their range; ${balls} mask balls, bound says no to ${saidNo}, ${withShare} with a sampled share above 0, ${wrong} wrong no; ${refused}/${bad.length} bad masks refused`;
    if (samples === 0 || beyond === 0 || balls === 0 || saidNo === 0 || withShare === 0) return fail(`vacuous: ${detail}`);
    return outside === 0 && wrong === 0 && refused === bad.length ? pass(detail) : fail(`${detail}; ${first}`);
  }),
  timed('patch-share-values', 1000, () => {
    const mask: PatchMask = { seed: 5, broad: { cellM: 3000, octaves: 2 }, fine: { cellM: 200, octaves: 2 }, fineWeight: 0.25, from: 0.5, to: 0.6 };
    let n = 0;
    let bad = 0;
    let inside = 0;
    for (let k = 0; k < 2000; k++) {
      const d = cubeDirection(k % 6, 2 * rnd(k, 7) - 1, 2 * rnd(k, 8) - 1);
      const p = [d[0] * R, d[1] * R, d[2] * R] as const;
      const v = patchMaskValue(mask, p[0], p[1], p[2]);
      const s = patchMaskShare(mask, p[0], p[1], p[2]);
      n++;
      if (!(v >= 0 && v <= 1 && s >= 0 && s <= 1) || (s > 0) !== (v > mask.from) || s !== patchMaskShare(mask, p[0], p[1], p[2])) bad++;
      if (s > 0 && s < 1) inside++;
    }
    let threw = 0;
    for (const m of [{ ...mask, from: 0.6, to: 0.6 }, { ...mask, fineWeight: 1.5 }]) {
      try {
        patchMaskShare(m, 0, 0, R);
      } catch {
        threw++;
      }
    }
    const detail = `${n} points: ${bad} out of 0–1, not repeatable or above 0 off the band; ${inside} inside the band; ${threw}/2 bad masks refused`;
    return n > 0 && bad === 0 && inside > 0 && threw === 2 ? pass(detail) : fail(detail);
  }),
  // Lattice coordinates at and beyond 2**53, where a lattice index plus one is the same number: the range must return
  // (it runs in a child process with a deadline, so a loop that never ends fails the case instead of hanging the
  // check), stay conservative for points sampled in the ball, and stay tight below the limit (2**52).
  timed('patch-noise-range-huge-lattice', 8000, () => {
    const inputs: [number, number, number, number, number][] = [
      [2 ** 53, 0, 0, 0, 1],
      [2 ** 53, 2 ** 53, 2 ** 53, 3, 1],
      [-(2 ** 53), 5, 7, 0.5, -1],
      [1e7, 0, 0, 0, 1e-9],
      [1e300, 1e300, 0, 1e290, 1],
      [2 ** 52, 3, 4, 0.25, 1],
    ];
    const here = (p: string): string => JSON.stringify(new URL(p, import.meta.url).pathname);
    const src = `
      import { valueNoise3Range } from ${here('../../packages/wallhammer-web/src/gen-core/noise-bound.ts')};
      import { valueNoise3 } from ${here('../../packages/wallhammer-web/src/gen-core/noise.ts')};
      const out = [];
      for (const [x, y, z, r, c] of ${JSON.stringify(inputs)}) {
        const [lo, hi] = valueNoise3Range(x, y, z, r, c, 9);
        let outside = 0;
        for (let k = 0; k < 64; k++) {
          const t = k / 64;
          const v = valueNoise3(x + r * 0.5 * Math.cos(7 * t), y + r * 0.5 * Math.sin(5 * t), z + r * (t - 0.5), c, 9);
          if (v < lo || v > hi) outside++;
        }
        out.push([lo, hi, outside]);
      }
      console.log(JSON.stringify(out));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', src], { timeout: 4000, encoding: 'utf8' });
    if (run.error || run.status !== 0) {
      return fail(`the range did not return within 4 s (${run.error?.message ?? `exit ${run.status}`} ${run.signal ?? ''} ${run.stderr.slice(0, 200)})`);
    }
    const out = JSON.parse(run.stdout) as [number, number, number][];
    const outside = out.reduce((s, o) => s + o[2], 0);
    const bad = out.filter(([lo, hi]) => !(lo >= 0 && hi <= 1 && lo <= hi)).length;
    const [tlo, thi] = out[out.length - 1]!;
    const detail = `${out.length} inputs returned, ${outside} sampled values outside their range, ${bad} ranges not within [0, 1]; width below the limit ${(thi - tlo).toFixed(3)}`;
    return outside === 0 && bad === 0 && thi - tlo < 1 ? pass(detail) : fail(detail);
  }),
];
