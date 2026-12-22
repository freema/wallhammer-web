// Cases of `check:render` for the per-frame work that a still or a moving view should not repeat or allocate:
//   - `frame-garbage-free-key`: `FreeRig.key()` makes no new text while nothing in it changed (no `toFixed` call on
//     a second call), and after a change of any of its numbers (position, origin, heading, pitch, clearance, width,
//     height, field of view, roll) equals the text the key was always made of. The planted fault is a key that does
//     not look at the width and the field of view: the same comparison sees the stale text.
//   - `frame-garbage-free-rays`: `FreeRig.cornerRays(out)`, `cullVolume(out)` and `axes(out)` write into `out` and
//     return it, with numbers bit-equal to the allocating calls, also with a roll and on a sphere.
//   - `frame-garbage-light-key`: the shadow areas' light key in numbers (`quantizeLightKey`) equals
//     `Number(x.toFixed(4))` bit for bit (`Object.is`, so −0 too) over values near every rounding tie, tiny and
//     negative values. The planted fault is a plain `Math.round(x * 1e4) / 1e4`: the same comparison sees it differ.
// Each case states its numbers, so a pass is never empty.

import type { Vec3 } from '../../packages/wallhammer-web/src/base/math.ts';
import { newCornerRays, newOrthoFrame } from '../../packages/wallhammer-web/src/base/view.ts';
import type { CullFrustum } from '../../packages/wallhammer-web/src/base/view.ts';
import { FreeRig } from '../../packages/wallhammer-web/src/camera/free.ts';
import * as rendererModule from '../../packages/wallhammer-web/src/render/renderer.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

/** The key's text as `FreeRig.key()` has always made it (0.12.1), from the rig's fields. */
function keyText(r: FreeRig): string {
  r.up();
  const p = r.position;
  const o = r.origin;
  const t = (r as unknown as { tangent: Vec3 }).tangent;
  return `free|${p[0].toFixed(3)},${p[1].toFixed(3)},${p[2].toFixed(3)}|${o[0]},${o[1]},${o[2]}|${t[0].toFixed(5)},${t[1].toFixed(5)},${t[2].toFixed(5)}|${r.pitchRad.toFixed(5)}|${r.clearance.toFixed(2)}|${r.width}x${r.height}|${r.setup.fovYDeg}${r.rollRad === 0 ? '' : `|r${r.rollRad.toFixed(5)}`}`;
}

/** Counts the calls of `Number.prototype.toFixed` while `f` runs. */
function toFixedCalls(f: () => void): number {
  const proto = Number.prototype as unknown as { toFixed: (d?: number) => string };
  const orig = proto.toFixed;
  let n = 0;
  proto.toFixed = function (this: number, d?: number): string {
    n++;
    return orig.call(this, d);
  };
  try {
    f();
  } finally {
    proto.toFixed = orig;
  }
  return n;
}

/** The planted fault: a key cache that does not look at the width and the field of view. */
function plantedKey(r: FreeRig, memo: { nums: number[]; text: string }): string {
  r.up();
  const p = r.position;
  const o = r.origin;
  const t = (r as unknown as { tangent: Vec3 }).tangent;
  const nums = [p[0], p[1], p[2], o[0], o[1], o[2], t[0], t[1], t[2], r.pitchRad, r.clearance, r.height, r.rollRad];
  if (memo.nums.length === nums.length && nums.every((v, i) => Object.is(v, memo.nums[i]))) return memo.text;
  memo.nums = nums;
  memo.text = keyText(r);
  return memo.text;
}

function freeRig(): FreeRig {
  const r = new FreeRig({ fovYDeg: 55 }, { heightAbove: (p) => p[1], state: { position: [12.25, 40, -7.5], yawDeg: 30, pitchDeg: 12 } });
  r.width = 1600;
  r.height = 900;
  r.origin = [10, 0, -10];
  return r;
}

/** The changes the key must show, each applied to the rig before the next. */
const CHANGES: [string, (r: FreeRig) => void][] = [
  ['position x', (r) => (r.position[0] += 0.25)],
  ['position y', (r) => (r.position[1] += 0.25)],
  ['position z', (r) => (r.position[2] -= 0.25)],
  ['origin', (r) => (r.origin = [r.origin[0] + 64, r.origin[1], r.origin[2]])],
  ['origin in place', (r) => (r.origin[2] -= 64)],
  ['heading', (r) => r.turn(0.01, 0)],
  ['pitch', (r) => (r.pitchRad += 0.01)],
  ['clearance', (r) => (r.clearance = 33.5)],
  ['width', (r) => (r.width = 1280)],
  ['height', (r) => (r.height = 720)],
  ['fov', (r) => ((r.setup as { fovYDeg: number }).fovYDeg = 60)],
  ['roll', (r) => (r.rollRad = 0.05)],
  ['roll back', (r) => (r.rollRad = 0)],
];

function freeKey(): Result {
  // The key of a rig that does not change is made once.
  const r = freeRig();
  const first = r.key();
  let again = '';
  const calls = toFixedCalls(() => {
    for (let i = 0; i < 10; i++) again = r.key();
  });
  if (calls !== 0) return fail(`10 calls of key() on an unchanged rig call toFixed ${calls} times (the text is made anew each call)`);
  if (again !== first || first !== keyText(r)) return fail(`the kept key ${again} differs from ${first} or from the text ${keyText(r)}`);
  // After every change the key equals the text of its numbers and differs from the key before.
  const seen: string[] = [];
  for (const [name, change] of CHANGES) {
    const before = r.key();
    change(r);
    const k = r.key();
    if (k !== keyText(r)) return fail(`after a change of the ${name} the key ${k} is not the text ${keyText(r)}`);
    if (k === before) return fail(`a change of the ${name} left the key at ${k}`);
    seen.push(name);
  }
  // The planted fault: the same comparison catches a key that ignores the width and the field of view.
  const p = freeRig();
  const memo = { nums: [] as number[], text: '' };
  const caught: string[] = [];
  for (const [name, change] of CHANGES) {
    change(p);
    if (plantedKey(p, memo) !== keyText(p)) caught.push(name);
  }
  if (caught.join() !== 'width,fov') return fail(`the planted key without width and fov was caught at [${caught.join(', ')}], expected [width, fov]`);
  return pass(`an unchanged rig: 10 calls, 0 toFixed, one text; ${seen.length} changes (${seen.join(', ')}) each give the key its text; the planted key without width and fov is caught at width and fov`);
}

const bits = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

function freeRays(): Result {
  const sphere = { upAt: (p: Vec3): Vec3 => { const l = Math.hypot(p[0], p[1] + 6000, p[2]); return [p[0] / l, (p[1] + 6000) / l, p[2] / l]; } };
  const rigs: [string, FreeRig][] = [['flat', freeRig()], ['flat with roll', freeRig()], ['sphere', new FreeRig({}, { shape: sphere, state: { position: [300, 120, -80], yawDeg: -70, pitchDeg: -20 } })]];
  rigs[1]![1].rollRad = -0.3;
  rigs[2]![1].width = 1024;
  rigs[2]![1].height = 1024;
  rigs[2]![1].origin = [256, 0, 0];
  const rays = newCornerRays();
  const frame = newOrthoFrame();
  const cull: CullFrustum = { kind: 'frustum', planes: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] };
  let compared = 0;
  for (const [name, r] of rigs) {
    for (let step = 0; step < 3; step++) {
      const ref = r.cornerRays();
      const got = r.cornerRays(rays);
      if (got !== rays) return fail(`${name}: cornerRays(out) did not return out`);
      for (let i = 0; i < 4; i++) {
        if (!bits(got[i]!.origin, ref[i]!.origin) || !bits(got[i]!.dir, ref[i]!.dir)) return fail(`${name}: ray ${i} written into out differs from the allocated one`);
        compared += 6;
      }
      const refAxes = r.axes();
      const gotAxes = (r.axes as (out?: typeof frame) => typeof frame)(frame);
      if (gotAxes !== frame) return fail(`${name}: axes(out) did not return out`);
      for (const k of ['right', 'up', 'forward'] as const) if (!bits(gotAxes[k], refAxes[k])) return fail(`${name}: axes(out).${k} differs from axes().${k}`);
      compared += 9;
      const refCull = r.cullVolume();
      const gotCull = (r.cullVolume as (out?: CullFrustum) => CullFrustum)(cull);
      if (gotCull !== cull) return fail(`${name}: cullVolume(out) did not return out`);
      for (let i = 0; i < 5; i++) if (!bits(gotCull.planes[i]!, refCull.planes[i]!)) return fail(`${name}: plane ${i} written into out differs from the allocated one`);
      compared += 20;
      r.turn(0.37, -0.11);
      r.position[0] += 3.5;
    }
  }
  return pass(`cornerRays(out), axes(out) and cullVolume(out) return out, ${compared} numbers bit-equal to the allocating calls over ${rigs.length} rigs × 3 views`);
}

function lightKey(): Result {
  const q = (rendererModule as unknown as { quantizeLightKey?: (x: number) => number }).quantizeLightKey;
  if (!q) return fail('render/renderer.ts exports no quantizeLightKey (the light key is text)');
  const values: number[] = [0, -0, 1, -1, 1e-9, -1e-9, 4e-5, -4e-5, 5e-5, -5e-5, 6e-5, -6e-5];
  // Around every tie k + 0.5 of x·1e4 for a spread of k, and a deterministic sweep of unit vectors' components.
  for (let k = -10000; k <= 10000; k += 7) {
    const tie = (k + 0.5) / 1e4;
    values.push(tie, -tie, tie - Number.EPSILON * Math.abs(tie), tie + Number.EPSILON * Math.abs(tie), tie * (1 - 1e-12), tie * (1 + 1e-12));
  }
  let s = 12345;
  for (let i = 0; i < 200000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    values.push((s / 2 ** 32) * 2 - 1);
  }
  const ref = (x: number): number => Number(x.toFixed(4));
  const planted = (x: number): number => Math.round(x * 1e4) / 1e4;
  let differ = 0;
  let plantedDiffer = 0;
  for (const x of values) {
    if (!Object.is(q(x), ref(x))) {
      differ++;
      if (differ === 1) console.log(`  light key: ${x} gives ${q(x)}, toFixed gives ${ref(x)}`);
    }
    if (!Object.is(planted(x), ref(x))) plantedDiffer++;
  }
  if (differ > 0) return fail(`${differ} of ${values.length} values differ from Number(x.toFixed(4))`);
  if (plantedDiffer === 0) return fail(`the planted Math.round(x * 1e4) / 1e4 is not caught over ${values.length} values: the measure is blind`);
  return pass(`${values.length} values (ties, ±0, tiny, a sweep) equal Number(x.toFixed(4)) bit for bit; the planted Math.round(x * 1e4) / 1e4 differs at ${plantedDiffer}`);
}

export const FRAME_GARBAGE_CASES: [string, () => Result][] = [
  ['frame-garbage-free-key', freeKey],
  ['frame-garbage-free-rays', freeRays],
  ['frame-garbage-light-key', lightKey],
];
