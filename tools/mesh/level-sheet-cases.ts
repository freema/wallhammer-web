// Cases of the level sheet of standing water for check:mesh (cases `sheet-…`, gen-core level-sheet.ts), on a sphere of
// 100 km: a bowl whose lowest rim is known in closed form gives that spill level; a sheet below it does not spill, lies
// on the sphere of its level, faces up, covers every point of the grid under the level, keeps its dry corners under
// the ground and is one sound open surface (`meshSoundness`); a sheet above the rim spills; of two hollows only the
// one with the home fills; a dry home gives no sheet; the bytes are the same twice.

import { directionTangents } from '../../packages/wallhammer-web/src/gen-core/cube-sphere.ts';
import { levelSheet, levelSheetSpillM } from '../../packages/wallhammer-web/src/gen-core/level-sheet.ts';
import type { LevelSheetGround } from '../../packages/wallhammer-web/src/gen-core/level-sheet.ts';
import { sphereGroundPlace } from '../../packages/wallhammer-web/src/gen-core/sphere-ground-place.ts';
import { meshSoundness } from '../../packages/wallhammer-web/src/tools/mesh-soundness.ts';
import { fail, pass, timed } from './timed.ts';
import type { Result } from './timed.ts';

const R = 100_000;
const HOME: [number, number, number] = (() => {
  const l = Math.hypot(0.3, 0.8, -0.52);
  return [0.3 / l, 0.8 / l, -0.52 / l];
})();
const { t1: A, t2: B } = directionTangents(HOME);
/** Metres along the two axes of the home of a point of the base sphere (the inverse of the place's walk). */
function alongOf(x: number, y: number, z: number): [number, number] {
  const l = Math.hypot(x, y, z);
  const d = [x / l, y / l, z / l];
  const c = d[0]! * HOME[0] + d[1]! * HOME[1] + d[2]! * HOME[2];
  const ang = Math.acos(Math.min(1, c));
  const ta = d[0]! * A[0] + d[1]! * A[1] + d[2]! * A[2];
  const tb = d[0]! * B[0] + d[1]! * B[1] + d[2]! * B[2];
  const tl = Math.hypot(ta, tb);
  return tl > 0 ? [(ta / tl) * ang * R, (tb / tl) * ang * R] : [0, 0];
}
/** A round bowl: 40 m at the bottom, rising 0.004 m per m² of distance. Its lowest rim in a 100 m square is 80 m. */
const bowl = (x: number, y: number, z: number): number => {
  const [a, b] = alongOf(x, y, z);
  return 40 + 0.004 * (a * a + b * b);
};
/** Two hollows 120 m apart along the first axis, the ridge between them 56.9 m high at 53 m from the home. */
const twin = (x: number, y: number, z: number): number => {
  const [a, b] = alongOf(x, y, z);
  const h1 = 40 + 0.006 * (a * a + b * b);
  const h2 = 30 + 0.006 * ((a - 120) * (a - 120) + b * b);
  return Math.min(h1, h2, 200);
};
const ground = (heightAt: LevelSheetGround['heightAt'], quads = 64, extentM = 100): LevelSheetGround => ({ home: HOME, radiusM: R, extentM, quads, heightAt });

export const LEVEL_SHEET_CASES: [string, () => Result][] = [
  timed('sheet-spill-level', 2000, () => {
    const spill = levelSheetSpillM(ground(bowl));
    const detail = `spill level of the bowl ${spill.toFixed(6)} m (closed form 80 m)`;
    return Math.abs(spill - 80) < 1e-3 ? pass(detail) : fail(detail);
  }),
  timed('sheet-fits-hollow', 3000, () => {
    const g = ground(bowl);
    const level = 70;
    const s = levelSheet({ ...g, levelM: level });
    if (!s) return fail('no sheet for a wet home');
    const v = s.mesh.vertices as Float32Array;
    const I = s.mesh.indices!;
    const nv = v.length / 7;
    let offLevel = 0;
    let dryAbove = 0;
    let wrongDepth = 0;
    for (let k = 0; k < nv; k++) {
      const p = [v[k * 7]! + s.origin[0], v[k * 7 + 1]! + s.origin[1], v[k * 7 + 2]! + s.origin[2]];
      const r = Math.hypot(p[0]!, p[1]!, p[2]!);
      if (Math.abs(r - (R + level)) > 2e-3) offLevel++;
      const h = bowl(p[0]! * (R / r), p[1]! * (R / r), p[2]! * (R / r));
      const depth = v[k * 7 + 6]!;
      if (Math.abs(depth - Math.max(0, level - h)) > 1e-3) wrongDepth++;
      // A dry corner of the sheet lies at or under the ground.
      if (depth === 0 && h < level - 1e-6) dryAbove++;
    }
    let down = 0;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t]! * 7, b = I[t + 1]! * 7, c = I[t + 2]! * 7;
      const e1 = [v[b]! - v[a]!, v[b + 1]! - v[a + 1]!, v[b + 2]! - v[a + 2]!];
      const e2 = [v[c]! - v[a]!, v[c + 1]! - v[a + 1]!, v[c + 2]! - v[a + 2]!];
      const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      if (n[0]! * v[a + 3]! + n[1]! * v[a + 4]! + n[2]! * v[a + 5]! <= 0) down++;
    }
    // Every grid point under the level is wet (the bowl has one hollow).
    let under = 0;
    for (let j = 0; j <= 64; j++) {
      for (let i = 0; i <= 64; i++) {
        const p = sphereGroundPlace({ home: HOME, alongAM: -100 + (200 * i) / 64, alongBM: -100 + (200 * j) / 64, facing: 0, radiusM: R, heightAt: bowl });
        if (p.groundM < level) under++;
      }
    }
    const sound = meshSoundness(v, I, { stride: 7, closed: false, label: 'sheet' });
    const flips = sound.findings.filter((f) => f.kind !== 'open-edge');
    const detail = `${s.quads} quads, ${nv} vertices, ${s.wetPoints} wet points of ${under} under the level, deepest ${s.maxDepthM.toFixed(3)} m; ${offLevel} off the level, ${down} facing down, ${dryAbove} dry corners over the ground, ${wrongDepth} wrong depths; spills ${s.spills}; soundness: ${sound.parts} part(s), ${flips.map((f) => f.detail).join('; ') || 'nothing but its open rim'}`;
    if (s.quads === 0 || nv === 0) return fail(`vacuous: ${detail}`);
    return !s.spills && s.wetPoints === under && offLevel + down + dryAbove + wrongDepth === 0 && Math.abs(s.maxDepthM - 30) < 1e-6 && sound.parts === 1 && flips.length === 0 ? pass(detail) : fail(detail);
  }),
  timed('sheet-spills-over-rim', 2000, () => {
    const g = ground(bowl);
    const below = levelSheet({ ...g, levelM: 79.9 });
    const above = levelSheet({ ...g, levelM: 80.1 });
    const detail = `79.9 m spills ${below?.spills}, 80.1 m spills ${above?.spills}`;
    return below && above && !below.spills && above.spills ? pass(detail) : fail(detail);
  }),
  timed('sheet-one-hollow', 2000, () => {
    const g = ground(twin, 96, 200);
    const s = levelSheet({ ...g, levelM: 52 });
    if (!s) return fail('no sheet');
    // Points under 52 m (the ridge between the hollows is 56.9 m high) in either hollow, against the wet points from the home's.
    let under = 0;
    let underHome = 0;
    for (let j = 0; j <= 96; j++) {
      for (let i = 0; i <= 96; i++) {
        const a = -200 + (400 * i) / 96;
        const p = sphereGroundPlace({ home: HOME, alongAM: a, alongBM: -200 + (400 * j) / 96, facing: 0, radiusM: R, heightAt: twin });
        if (p.groundM < 52) {
          under++;
          if (a < 53) underHome++;
        }
      }
    }
    const detail = `${s.wetPoints} wet points; ${under} grid points under the level in both hollows, ${underHome} in the home's`;
    return s.wetPoints === underHome && under > underHome && !s.spills ? pass(detail) : fail(detail);
  }),
  timed('sheet-even-quads', 500, () => {
    // The grid has a point at the home only with an even count of quads: an odd count is refused by both functions
    // (with 1 quad the flood would start at a corner on the border); even counts are taken.
    const refused = (fn: () => unknown): boolean => {
      try {
        fn();
        return false;
      } catch {
        return true;
      }
    };
    const odd = [1, 3, 7, 63].filter((q) => refused(() => levelSheetSpillM(ground(bowl, q))) && refused(() => levelSheet({ ...ground(bowl, q), levelM: 60 })));
    const even = [2, 4, 64].filter((q) => !refused(() => levelSheetSpillM(ground(bowl, q))) && !refused(() => levelSheet({ ...ground(bowl, q), levelM: 60 })));
    const detail = `odd counts refused: [${odd}] of [1,3,7,63]; even counts taken: [${even}] of [2,4,64]`;
    return odd.length === 4 && even.length === 3 ? pass(detail) : fail(detail);
  }),
  timed('sheet-dry-and-repeatable', 2000, () => {
    const g = ground(bowl);
    const dry = levelSheet({ ...g, levelM: 30 });
    const a = levelSheet({ ...g, levelM: 66 })!;
    const b = levelSheet({ ...g, levelM: 66 })!;
    const va = a.mesh.vertices as Float32Array;
    const vb = b.mesh.vertices as Float32Array;
    let same = va.length === vb.length && a.mesh.indices!.length === b.mesh.indices!.length;
    for (let k = 0; same && k < va.length; k++) if (!Object.is(va[k], vb[k])) same = false;
    for (let k = 0; same && k < a.mesh.indices!.length; k++) if (a.mesh.indices![k] !== b.mesh.indices![k]) same = false;
    const detail = `home above the level gives ${dry === null ? 'no sheet' : 'a sheet'}; two runs ${same ? 'identical' : 'differ'} (${va.length / 7} vertices)`;
    return dry === null && same && va.length > 0 ? pass(detail) : fail(detail);
  }),
];
