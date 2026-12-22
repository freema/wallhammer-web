// Cases of `check:render` for shadows that hold still: what keeps the texels of the shadow map in place on the ground
// while nothing in the scene moves. Run with a renderer over a stand-in device that records every draw of the shadow
// pass (its matrix, its rectangle of the map, the target, the layer), no GPU. The scene is a place on a sphere of
// 100 km whose centre is the world origin, so the origin is far from everything the view sees.
//   - `shadow-steady-light-turn`: a light that turns by 1e-4 in every frame moves the texel grid under the ground
//     near the view by millimetres, in every mode (the grid turns about the view's focus). The same measure at the
//     world origin, where the grid was pinned before, sees metres: it is not blind.
//   - `shadow-steady-light-step`: with `lightStepDeg` a slowly turning light draws the map once per step, not once per
//     change of the direction; a jump is followed in its frame; the setting reads back and can be changed.
//   - `shadow-steady-turning-view`: a camera that turns in place draws nothing anew in the mode `'cascades'`, and in
//     the mode `'single'` keeps the size of its texels from the second turn on (the kept square and `'snapped'` take
//     a few held steps in a turn). A reach that doubles does change the texel.
//   - `shadow-steady-moving-casters`: in the modes with areas a layer of moving casters is drawn over a kept map of
//     the static ones in every frame, in every area, and the static casters are drawn once.
//   - `shadow-steady-area-steps`: with `lightStepTexels` each area follows the light by itself, the fine one often and
//     the coarse ones seldom; the kinds `'full'` and `'static'` take it by default; bad settings are refused.
//   - `shadow-steady-kinds`: the kinds `'off'` and `'blob'` never draw a shadow map; `'static'` leaves the moving
//     layer out of its map; `'full'` draws it over the kept map; which discs a `BlobShadowLayer` shows per kind.
//   - `shadow-steady-light-fade`: with `lightFadeS` an area that takes a new light direction copies its part of the
//     map into the map before and blends from it: the weight runs from 1 to 0 in even steps, the second lookup is off
//     outside a fade, the map before is read with the matrix the area was drawn with, the moving casters go into
//     both maps, a step that falls due in a fade waits for its end, a fade of one area leaves the others alone. The
//     planted fault is the fade set to 0: the same measure then sees the whole change in one frame.
//   - `shadow-steady-disc-slope`: a disc of a `BlobShadowLayer` given the ground's normal lies on a slope of 30°
//     (every corner the lift over the slope's plane), by the vertex shader's twin on the CPU, which is compared with
//     the shader's own lines. The planted fault is the disc without its normal: it floats and sinks by half its radius.
//   - `shadow-steady-static-sets`: an `InstanceSetLayer` made with `shadowCasters: 'static'` is drawn into the map of
//     the kind `'static'`, an upload of its records (a moved render origin) draws no shadow, a casting set that comes
//     or goes does. The planted fault is the same layer left dynamic: the kind `'static'` never draws it.
//   - `shadow-steady-cascade-reach`: `setShadows({ reachM, firstReachM })` in the mode `'cascades'` gives the areas
//     new reaches and draws them all once; a still view then draws nothing. The planted fault is the same call
//     without new reaches: the reach read from the Frame block stays.
// Each case states its numbers, so a pass is never empty.

import type { Vec3 } from '../../packages/wallhammer-web/src/base/math.ts';
import { newCornerRays } from '../../packages/wallhammer-web/src/base/view.ts';
import type { View } from '../../packages/wallhammer-web/src/base/view.ts';
import type { Device } from '../../packages/wallhammer-web/src/gpu/index.ts';
import { PerspectiveOrbitRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { Renderer } from '../../packages/wallhammer-web/src/render/renderer.ts';
import type { Layer, ShadowOptions } from '../../packages/wallhammer-web/src/render/renderer.ts';
import { BLOB_SHADOW_FLOATS, BLOB_SHADOW_LIFT_M, BLOB_SHADOW_MATERIAL, blobShadowCorner, blobShadowsShown, packBlobShadows } from '../../packages/wallhammer-web/src/render/blob-shadows.ts';
import type { BlobShadow } from '../../packages/wallhammer-web/src/render/blob-shadows.ts';
import { InstanceSetLayer, instanceSet } from '../../packages/wallhammer-web/src/render/instance-sets.ts';
import { litMaterial } from '../../packages/wallhammer-web/src/render/lit-material.ts';
import { definePalette } from '../../packages/wallhammer-web/src/core/index.ts';
import { createEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import { SHADOW_PREV_UNIT, shadowAreaFloats } from '../../packages/wallhammer-web/src/render/shadow-glsl.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

const R = 100_000;
const MAP_PX = 2048;
const DEG = Math.PI / 180;

interface MapDraw {
  m: Float32Array;
  vp: [number, number, number, number];
  target: unknown;
  frame: number;
  who: 'static' | 'dynamic';
}

interface Rec {
  renderer: Renderer;
  orbit: PerspectiveOrbitRig;
  /** Draws of the shadow pass in the frame just rendered. */
  draws: MapDraw[];
  /** Copies of one depth target into another in that frame. */
  copies: number;
  /** Copies of a rectangle of one depth target into another in that frame (the light fade's). */
  rectCopies: { from: unknown; to: unknown; rect: [number, number, number, number] }[];
  /** The depth targets in the order they were made. */
  targets: unknown[];
  /** The texture held on a unit in that frame. */
  held(unit: number): unknown;
  /** The Frame block as uploaded in that frame. */
  block: Float32Array;
  /** The target made first: the map the main passes sample. */
  sampled: unknown;
  frame(): void;
  dynamic: { dirty: boolean; layer: Layer };
  staticLayer: { stale: boolean };
}

/** A renderer at the top of the sphere with one static layer and, with `moving`, one layer of moving casters. */
function scene(shadows: ShadowOptions, moving = false): Rec {
  const state = { viewport: [0, 0, 0, 0] as [number, number, number, number], target: null as unknown, frameNo: 0 };
  const targets: unknown[] = [];
  const rec = { draws: [] as MapDraw[], copies: 0, rectCopies: [] as Rec['rectCopies'], held: new Map<number, unknown>(), block: new Float32Array(0) };
  const known: Record<string, unknown> = {
    lost: false,
    depthMode: 'standard',
    setDepthMode: (m: string) => m,
    // The first block made is the Frame block.
    uniformBlock: (_binding: number, _data: Float32Array, dynamic: boolean) => ({ update: (f: Float32Array) => void (dynamic && (rec.block = Float32Array.from(f))) }),
    depthTarget: () => {
      const t = { texture: {} };
      targets.push(t);
      return t;
    },
    pixelTexture: () => ({}),
    target: (t: unknown) => void (state.target = t),
    viewport: (x: number, y: number, w: number, h: number) => void (state.viewport = [x, y, w, h]),
    copyDepth: () => void rec.copies++,
    copyDepthRect: (from: unknown, to: unknown, x: number, y: number, w: number, h: number) => void rec.rectCopies.push({ from, to, rect: [x, y, w, h] }),
    holdTexture: (unit: number, tex: unknown) => void rec.held.set(unit, tex),
  };
  const device = new Proxy(known, { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : () => undefined) }) as unknown as Device;
  const renderer = new Renderer(device, { palette: new Float32Array(4), shadows: { mapSizePx: MAP_PX, softnessM: 0.9, ...shadows } });
  const note = (who: 'static' | 'dynamic'): Layer['draw'] => (ctx) => {
    if (ctx.pass === 'shadow') rec.draws.push({ m: Float32Array.from(ctx.lightRender), vp: [...state.viewport], target: state.target, frame: state.frameNo, who });
  };
  const staticLayer = { stale: false };
  renderer.add({ cull: () => 0, cullStale: () => staticLayer.stale, draw: note('static') });
  const dynamic: { dirty: boolean; layer: Layer } = { dirty: true, layer: { shadowCasters: 'dynamic', shadowDirty: () => dynamic.dirty, cull: () => 0, draw: note('dynamic') } };
  if (moving) renderer.add(dynamic.layer);
  renderer.bounds = { min: [-3000, R - 100, -3000], max: [3000, R + 400, 3000] };
  renderer.lightDirection = light(0);
  const orbit = new PerspectiveOrbitRig({ maxDistanceM: 1e5, fovYDeg: 60 }, { state: { target: [0, R, 0], yawDeg: 30, pitchDeg: 20, distance: 60 } });
  orbit.width = 1600;
  orbit.height = 900;
  return {
    renderer,
    orbit,
    get draws(): MapDraw[] {
      return rec.draws;
    },
    get copies(): number {
      return rec.copies;
    },
    get rectCopies(): Rec['rectCopies'] {
      return rec.rectCopies;
    },
    targets,
    held: (unit) => rec.held.get(unit),
    get block(): Float32Array {
      return rec.block;
    },
    get sampled(): unknown {
      return targets[0];
    },
    frame(): void {
      state.frameNo++;
      rec.draws = [];
      rec.copies = 0;
      rec.rectCopies = [];
      rec.held.clear();
      renderer.render(orbit as View);
    },
    dynamic,
    staticLayer,
  };
}

/** A light 44° high that has moved by `rad` on a slanted arc, as a sun does: both its height and its bearing change. */
function light(rad: number): Vec3 {
  const height = 44 * DEG + rad * Math.SQRT1_2;
  const bearing = 45 * DEG + (rad * Math.SQRT1_2) / Math.cos(44 * DEG);
  return [Math.cos(height) * Math.cos(bearing), Math.sin(height), Math.cos(height) * Math.sin(bearing)];
}

const transform = (m: ArrayLike<number>, p: Vec3): Vec3 => [m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!, m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!, m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!];
/** The edge of one texel of a draw, metres (its matrix maps half the rectangle's edge to 1). */
const texelOf = (d: MapDraw): number => 2 / Math.hypot(d.m[0]!, d.m[4]!, d.m[8]!) / d.vp[2];
/** Where a point lies on the texel grid of a draw, in texels (the draw's grid continued beyond its rectangle). */
const gridAt = (d: MapDraw, p: Vec3): [number, number] => {
  const c = transform(d.m, p);
  return [d.vp[0] + (c[0] * 0.5 + 0.5) * d.vp[2], d.vp[1] + (c[1] * 0.5 + 0.5) * d.vp[3]];
};
/** The finest draw of a frame (the first area in the modes with areas, the one map otherwise). */
const finest = (draws: MapDraw[]): MapDraw => draws.reduce((a, b) => (texelOf(b) < texelOf(a) ? b : a));
/** How far a place between texels moved from one grid to another, metres: the shift of its fraction of a texel, the shorter way round. */
function phaseShift(a: MapDraw, b: MapDraw, p: Vec3): number {
  const ga = gridAt(a, p);
  const gb = gridAt(b, p);
  const part = (x: number): number => {
    const f = Math.abs(x - Math.round(x));
    return f;
  };
  return Math.hypot(part(gb[0] - ga[0]), part(gb[1] - ga[1])) * texelOf(b);
}

const MODES: [string, ShadowOptions][] = [
  ['single', { mode: 'single', distanceM: 400 }],
  ['single kept', { mode: 'single', distanceM: 400, reuse: true }],
  ['snapped', { mode: 'snapped', reachM: 400 }],
  ['cascades', { mode: 'cascades', cascades: 4, firstReachM: 48, reachM: 800 }],
];

/** One turn of the light in `lightTurn`, radians: enough to change the direction's fourth decimal in every frame. */
const TURN = 3e-4;

/** A light turning by `TURN` a frame: the grid's move under the ground near the view, and as far away as the world origin. */
async function lightTurn(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  // Ground within 30 m of the orbit's target, and points as far to the side as the world origin is below.
  const near: Vec3[] = Array.from({ length: 24 }, (_, i): Vec3 => [Math.cos(i * 2.4) * (4 + i), R, Math.sin(i * 2.4) * (4 + i)]);
  const far: Vec3[] = near.map((p): Vec3 => [p[0] + R, R, p[2]]);
  for (const [name, shadows] of MODES) {
    const s = scene(shadows);
    s.frame();
    let before = finest(s.draws);
    let worstNear = 0;
    let sumFar = 0;
    let turns = 0;
    for (let k = 1; k <= 40; k++) {
      s.renderer.lightDirection = light(k * TURN);
      s.frame();
      if (s.draws.length === 0) {
        problems.push(`${name}: the turned light drew nothing in frame ${k}`);
        break;
      }
      const now = finest(s.draws);
      if (Math.abs(texelOf(now) - texelOf(before)) > 1e-4 * texelOf(now)) problems.push(`${name}: the texel changed from ${texelOf(before).toFixed(4)} to ${texelOf(now).toFixed(4)} m in frame ${k}`);
      for (const p of near) worstNear = Math.max(worstNear, phaseShift(before, now, p));
      for (const p of far) sumFar += phaseShift(before, now, p) / texelOf(now);
      before = now;
      turns++;
    }
    const meanFar = sumFar / Math.max(1, turns * far.length);
    // Up to 100 m from the eye, turned by 3e-4: 3 cm (it was 30 m with the grid pinned to the world origin).
    const bound = 0.05;
    if (!(worstNear <= bound)) problems.push(`${name}: the grid moved ${worstNear.toFixed(4)} m under the ground near the view in one turn (bound ${bound.toFixed(4)} m)`);
    // The far points lose their place (0.38 of a texel on average for a place at random), or the measure would see nothing.
    if (!(meanFar > 0.2)) problems.push(`${name}: the measure sees no move 100 km away (${meanFar.toFixed(3)} texels)`);
    told.push(`${name} (texel ${texelOf(before).toFixed(3)} m): ${(worstNear * 1000).toFixed(1)} mm near the view, ${meanFar.toFixed(2)} texels 100 km away`);
  }
  const detail = `40 turns of 3e-4 rad, the world origin 100 km away, the worst move of the texel grid in a turn: ${told.join('; ')}`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** `lightStepDeg`: draws of a slowly turning light, a jump, the setting. */
async function lightStep(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  const FRAMES = 600;
  const PER_FRAME = 0.002 * DEG;
  const STEP = 0.1;
  for (const [name, shadows] of MODES) {
    const count = (stepDeg: number): number => {
      const s = scene({ ...shadows, ...(stepDeg > 0 ? { lightStepDeg: stepDeg } : {}) });
      s.frame();
      let drew = 0;
      for (let k = 1; k <= FRAMES; k++) {
        s.renderer.lightDirection = light(k * PER_FRAME);
        s.frame();
        if (s.draws.length > 0) drew++;
      }
      return drew;
    };
    const held = count(STEP);
    const free = count(0);
    // The light moves 1.2° of arc: 12 steps of 0.1°.
    if (!(held >= 10 && held <= 13)) problems.push(`${name}: ${held} frames drew with a step of ${STEP}°`);
    if (!(free > 10 * held)) problems.push(`${name}: without a step only ${free} frames drew (${held} with it)`);
    // A jump of 5° is drawn in its frame, and nothing after it while the light rests.
    const s = scene({ ...shadows, lightStepDeg: STEP });
    s.frame();
    s.renderer.lightDirection = light(5 * DEG);
    s.frame();
    const jump = s.draws.length;
    s.frame();
    if (jump === 0 || s.draws.length !== 0) problems.push(`${name}: a jump of the light drew ${jump} then ${s.draws.length}`);
    told.push(`${name} ${held} against ${free}`);
  }
  const r = scene({ mode: 'cascades', lightStepDeg: 0.25 }).renderer;
  if (Math.abs(r.shadows.lightStepDeg - 0.25) > 1e-12) problems.push(`shadows.lightStepDeg reads ${r.shadows.lightStepDeg}`);
  r.setShadows({ lightStepDeg: 0 });
  if (r.shadows.lightStepDeg !== 0) problems.push('setShadows did not set the step to 0');
  r.setShadows(r.shadows);
  let refused = 0;
  for (const bad of [-1, 11, Number.NaN, '0.1' as unknown as number]) {
    try {
      r.setShadows({ lightStepDeg: bad });
    } catch (e) {
      if (e instanceof RangeError) refused++;
    }
  }
  if (refused !== 4) problems.push(`${refused} of 4 bad steps refused`);
  if (scene({}).renderer.shadows.lightStepDeg !== 0) problems.push('the default step is not 0');
  const detail = `a light turning ${(FRAMES * 0.002).toFixed(1)}° in ${FRAMES} frames, frames that drew the map with lightStepDeg ${STEP} against 0: ${told.join('; ')}; a jump of 5° drawn in its frame; the setting reads back, 4 bad values refused, default 0`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/**
 * The areas' keys (`planAreas`): the light in steps of 1e-4 per component and the depth range. A change of one
 * component by one step (also from −0.0000 to 0.0000, as the text the key was before tells them apart), or of the
 * depth range, draws every area whole, as many texels as the first frame; a drift inside a step draws nothing.
 */
async function areaKeys(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  const texels = (draws: MapDraw[]): number => draws.filter((d) => d.who === 'static').reduce((a, d) => a + d.vp[2] * d.vp[3], 0);
  // A light whose components sit 0.3 of a step above a step of 1e-4, so that a drift of 1e-6 stays inside it.
  const base: Vec3 = [0.4120 + 3e-5, 0.6950 + 3e-5, 0.5890 + 3e-5];
  for (const [name, shadows] of MODES.filter(([, o]) => o.mode === 'snapped' || o.mode === 'cascades')) {
    const s = scene(shadows);
    s.renderer.lightDirection = [base[0], base[1], base[2]];
    s.frame();
    const whole = texels(s.draws);
    const steps: [string, () => void, boolean][] = [
      ['a drift of 1e-6 in z', () => (s.renderer.lightDirection = [base[0], base[1], base[2] + 1e-6]), false],
      ['a step of z', () => (s.renderer.lightDirection = [base[0], base[1], base[2] + 1e-4]), true],
      ['a step of x', () => (s.renderer.lightDirection = [base[0] + 1e-4, base[1], base[2] + 1e-4]), true],
      ['x at −0.00001', () => (s.renderer.lightDirection = [-1e-5, base[1], base[2]]), true],
      ['x from −0.0000 to 0.0000', () => (s.renderer.lightDirection = [1e-5, base[1], base[2]]), true],
      ['a drift inside 0.0000', () => (s.renderer.lightDirection = [2e-5, base[1], base[2]]), false],
      ['the scene 64 m higher', () => (s.renderer.bounds = { min: [-3000, R - 100, -3000], max: [3000, R + 464, 3000] }), true],
      ['nothing', () => undefined, false],
    ];
    const seen: string[] = [];
    for (const [what, change, redraw] of steps) {
      change();
      s.frame();
      const got = texels(s.draws);
      if (redraw ? got !== whole : got !== 0) problems.push(`${name}: ${what} drew ${got} texels, expected ${redraw ? whole : 0}`);
      seen.push(`${what} ${got}`);
    }
    told.push(`${name} (whole ${whole}): ${seen.join(', ')}`);
  }
  const detail = `texels drawn after each change: ${told.join('; ')}`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** A camera turning twice about a still scene. */
async function turningView(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  for (const [name, shadows] of MODES) {
    const s = scene(shadows);
    s.frame();
    let last = texelOf(finest(s.draws));
    const eyeOf = (): Vec3 => {
      const o = s.orbit.cornerRays(newCornerRays())[0]!.origin;
      return [o[0], o[1], o[2]];
    };
    const eye = eyeOf();
    const changes = [0, 0];
    const drew = [0, 0];
    for (let turn = 0; turn < 2; turn++) {
      for (let k = 0; k < 180; k++) {
        s.orbit.yawRad += 2 * DEG;
        // The pitch sways too, as a hand on the mouse does.
        s.orbit.pitchRad = (20 + 12 * Math.sin((turn * 180 + k) * 0.11)) * DEG;
        // The eye stays where it is: the camera turns in place.
        const e = eyeOf();
        s.orbit.target = [s.orbit.target[0] + eye[0] - e[0], s.orbit.target[1] + eye[1] - e[1], s.orbit.target[2] + eye[2] - e[2]];
        s.frame();
        if (s.draws.length === 0) continue;
        drew[turn]!++;
        const t = texelOf(finest(s.draws));
        if (Math.abs(t - last) > 1e-4 * t) changes[turn]!++;
        last = t;
      }
    }
    // `'cascades'` does not depend on where the camera looks. The fitted map holds its size from the second turn on.
    // The kept square (`reuse`) and `'snapped'` follow the view's footprint in their own held steps: a few in a turn.
    if (shadows.mode === 'cascades' && drew[0]! + drew[1]! !== 0) problems.push(`${name}: a turning camera drew the map in ${drew[0]! + drew[1]!} frames`);
    if (shadows.mode === 'single' && !shadows.reuse && changes[1] !== 0) problems.push(`${name}: the texel changed ${changes[1]} times in the second turn`);
    if (changes[0]! > 6 || changes[1]! > 6) problems.push(`${name}: the texel changed ${changes[0]} and ${changes[1]} times in a turn`);
    told.push(`${name} ${changes[0]} then ${changes[1]} texel sizes, drew in ${drew[0]} then ${drew[1]} frames`);
  }
  // The measure sees a texel that must change: a reach that doubles.
  const s = scene({ mode: 'single', distanceM: 400 });
  s.frame();
  const t0 = texelOf(finest(s.draws));
  s.renderer.setShadows({ distanceM: 800 });
  s.frame();
  const t1 = s.draws.length ? texelOf(finest(s.draws)) : t0;
  if (!(t1 > t0 * 1.3)) problems.push(`a doubled reach left the texel at ${t1.toFixed(3)} m (${t0.toFixed(3)} m before)`);
  const detail = `two turns of 360° in place with a swaying pitch, first then second: ${told.join('; ')}; a doubled reach takes the texel from ${t0.toFixed(3)} to ${t1.toFixed(3)} m`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** Moving casters in the modes with areas: over a kept map of the static ones. */
async function movingCasters(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  for (const [name, shadows] of MODES.filter(([, o]) => o.mode !== 'single')) {
    const areas = shadows.mode === 'cascades' ? 4 : 1;
    const px = shadows.mode === 'cascades' ? MAP_PX / 2 : MAP_PX;
    const s = scene(shadows, true);
    s.frame();
    const first = s.draws.filter((d) => d.who === 'static').length;
    if (first === 0 || s.draws.some((d) => d.who === 'static' && d.target === s.sampled)) problems.push(`${name}: the static casters of the first frame went into the sampled map (${first} draws)`);
    let staticDraws = 0;
    let dynamicFrames = 0;
    let covered = true;
    for (let k = 0; k < 60; k++) {
      s.frame();
      staticDraws += s.draws.filter((d) => d.who === 'static').length;
      const dyn = s.draws.filter((d) => d.who === 'dynamic');
      if (dyn.length > 0 && s.copies === 1 && dyn.every((d) => d.target === s.sampled)) dynamicFrames++;
      // The moving casters' draws cover every area whole.
      if (dyn.reduce((sum, d) => sum + d.vp[2] * d.vp[3], 0) !== areas * px * px) covered = false;
    }
    if (staticDraws !== 0) problems.push(`${name}: the static casters were drawn ${staticDraws} times in 60 frames of moving casters`);
    if (dynamicFrames !== 60) problems.push(`${name}: the moving casters were drawn over a copy of the static map in ${dynamicFrames} of 60 frames`);
    if (!covered) problems.push(`${name}: the moving casters' draws do not cover the ${areas} area(s)`);
    // Casters at rest draw nothing; a static layer whose selection is stale is drawn again (the measure sees it).
    s.dynamic.dirty = false;
    s.frame();
    const rest = s.draws.length;
    s.staticLayer.stale = true;
    s.frame();
    const again = s.draws.filter((d) => d.who === 'static').length;
    s.staticLayer.stale = false;
    if (rest !== 0 || again === 0) problems.push(`${name}: at rest ${rest} draws, a stale static layer ${again}`);
    // The last moving layer gone: everything into the sampled map again.
    s.renderer.remove(s.dynamic.layer);
    s.frame();
    if (s.draws.length === 0 || s.draws.some((d) => d.target !== s.sampled)) problems.push(`${name}: without the moving layer the map was not drawn whole into the sampled map`);
    told.push(`${name}: ${first} static draws at first, 0 in 60 frames, the moving casters over a copy in ${dynamicFrames}`);
  }
  const detail = told.join('; ');
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** `lightStepTexels`: each area follows the light by itself, the fine one often, the coarse ones seldom. */
async function areaSteps(): Promise<Result> {
  const problems: string[] = [];
  const FRAMES = 900;
  const run = (shadows: ShadowOptions): { perArea: number[]; frames: number; most: number } => {
    const s = scene(shadows);
    s.frame();
    const perArea = [0, 0, 0, 0];
    let frames = 0;
    let most = 0;
    for (let k = 1; k <= FRAMES; k++) {
      s.renderer.lightDirection = light(k * 0.002 * DEG);
      s.frame();
      if (s.draws.length === 0) continue;
      frames++;
      const areas = new Set(s.draws.map((d) => (d.vp[0] >= MAP_PX / 2 ? 1 : 0) + (d.vp[1] >= MAP_PX / 2 ? 2 : 0)));
      for (const a of areas) perArea[a]!++;
      most = Math.max(most, areas.size);
    }
    return { perArea, frames, most };
  };
  const cascades: ShadowOptions = { mode: 'cascades', cascades: 4, firstReachM: 48, reachM: 800 };
  const stepped = run({ ...cascades, lightStepTexels: 0.35 });
  const every = run(cascades);
  // The finer the area, the more often it follows; the coarsest follows far less often than the light changes.
  const p = stepped.perArea;
  if (!(p[0]! > p[1]! && p[1]! > p[2]! && p[2]! >= p[3]!)) problems.push(`the areas followed ${p.join(', ')} times, not the finer the more often`);
  if (!(p[3]! * 4 < every.perArea[3]!)) problems.push(`the coarsest area followed ${p[3]} times against ${every.perArea[3]} without a step`);
  if (every.most !== 4 || every.perArea.some((x) => x !== every.frames)) problems.push(`without a step the areas were not all drawn together (${every.perArea.join(', ')} of ${every.frames})`);
  // Texels drawn: the sum over the areas, each area the same size in the map.
  const share = p.reduce((a, b) => a + b, 0) / every.perArea.reduce((a, b) => a + b, 0);
  if (!(share < 0.7)) problems.push(`with steps ${(share * 100).toFixed(0)} % of the area draws of a map without steps`);
  // The kinds: full and static take the step by default, a kind's settings read back.
  const full = scene({ kind: 'full' }).renderer.shadows;
  const stat = scene({ kind: 'static' }).renderer.shadows;
  if (full.kind !== 'full' || full.mode !== 'cascades' || full.cascades !== 4 || full.lightStepTexels !== 0.35) problems.push(`kind full reads ${JSON.stringify(full)}`);
  if (stat.kind !== 'static' || stat.mode !== 'cascades' || stat.cascades !== 2 || stat.lightStepTexels !== 0.35) problems.push(`kind static reads ${JSON.stringify(stat)}`);
  let refused = 0;
  for (const bad of [{ kind: 'soft' }, { kind: 'blob', mode: 'cascades' }, { kind: 'full', mode: 'single' }, { lightStepTexels: -1 }, { lightStepHeightM: 0 }] as unknown as ShadowOptions[]) {
    try {
      scene(bad);
    } catch (e) {
      if (e instanceof RangeError) refused++;
    }
  }
  if (refused !== 5) problems.push(`${refused} of 5 bad settings refused`);
  const detail = `a light moving 1.8° in ${FRAMES} frames, cascades with lightStepTexels 0.35: the areas followed ${p.join(', ')} times (finest first) in ${stepped.frames} frames, against ${every.perArea[0]} each without a step (${(share * 100).toFixed(0)} % of the area draws); kinds full and static read back, 5 bad settings refused`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** The kinds without a map, the static kind's moving casters, and which discs a kind shows. */
async function kinds(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  for (const kind of ['off', 'blob'] as const) {
    const s = scene({ kind }, true);
    let draws = 0;
    for (let k = 0; k < 30; k++) {
      s.renderer.lightDirection = light(k * 0.01 * DEG);
      s.orbit.yawRad += 3 * DEG;
      s.frame();
      draws += s.draws.length;
    }
    if (draws !== 0) problems.push(`kind ${kind} drew ${draws} times into a shadow map`);
    if (s.renderer.shadows.mapSizePx !== 16) problems.push(`kind ${kind} keeps a map of ${s.renderer.shadows.mapSizePx} px`);
    told.push(`${kind}: 0 draws in 30 frames of a moving light and a turning camera, a map of 16 px`);
  }
  {
    // Static: the moving layer never goes into the map, and its moving draws nothing.
    const s = scene({ kind: 'static' }, true);
    s.frame();
    const first = s.draws.length;
    let dyn = s.draws.filter((d) => d.who === 'dynamic').length;
    let later = 0;
    for (let k = 0; k < 30; k++) {
      s.frame();
      later += s.draws.length;
      dyn += s.draws.filter((d) => d.who === 'dynamic').length;
    }
    if (first === 0 || dyn !== 0 || later !== 0 || s.copies !== 0) problems.push(`kind static: ${first} draws at first, ${dyn} of the moving layer, ${later} in 30 frames of its moving`);
    told.push(`static: ${first} draws at first, none of the moving layer, 0 while it moves`);
  }
  {
    // Full: the moving layer over the kept map, as in the mode it is made of.
    const s = scene({ kind: 'full' }, true);
    s.frame();
    s.frame();
    const dyn = s.draws.filter((d) => d.who === 'dynamic').length;
    const stat = s.draws.filter((d) => d.who === 'static').length;
    if (dyn === 0 || stat !== 0 || s.copies !== 1) problems.push(`kind full: ${dyn} draws of the moving layer, ${stat} of the static, ${s.copies} copies in a frame of its moving`);
    told.push(`full: the moving layer over a copy of the kept map`);
  }
  // The discs: packed with the moving ones first; all in the kind blob, the moving ones in static, none otherwise.
  const F = BLOB_SHADOW_FLOATS;
  const out = new Float32Array(4 * F);
  const packed = packBlobShadows([{ position: [1, 0, 0], radiusM: 2 }, { position: [2, 0, 0], radiusM: 1, moving: true }, { position: [3, 0, 0], radiusM: 1 }, { position: [4, 0, 0], radiusM: 1, moving: true }, { position: [5, 0, 0], radiusM: 1 }], out);
  if (packed.count !== 4 || packed.moving !== 2 || out[0] !== 2 || out[F] !== 4 || out[2 * F] !== 1 || out[3 * F] !== 3 || Math.abs(out[4]! - 0.45) > 1e-6) problems.push(`discs packed as ${packed.count} with ${packed.moving} moving, first places ${[out[0], out[F], out[2 * F], out[3 * F]].join(', ')}`);
  const shown = (['blob', 'static', 'full', 'off', null] as const).map((k) => blobShadowsShown('auto', k, 4, 2));
  if (shown.join() !== '4,2,0,0,0' || blobShadowsShown('always', 'full', 4, 2) !== 4 || blobShadowsShown('never', 'blob', 4, 2) !== 0) problems.push(`discs shown by kind: ${shown.join(', ')}`);
  told.push(`discs: 4 of 5 fit a layer of 4, the 2 moving ones first; shown ${shown.join(', ')} in blob, static, full, off and without a kind`);
  const detail = told.join('; ');
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** Which area of a 2 × 2 map a draw or a copy went into, by its rectangle. */
const areaOf = (vp: readonly number[]): number => (vp[0]! >= MAP_PX / 2 ? 1 : 0) + (vp[1]! >= MAP_PX / 2 ? 2 : 0);
/** The direction along the light of a draw's matrix (its depth row), unit length. */
const depthAxis = (d: MapDraw): Vec3 => {
  const l = Math.hypot(d.m[2]!, d.m[6]!, d.m[10]!) || 1;
  return [d.m[2]! / l, d.m[6]! / l, d.m[10]! / l];
};

/** `lightFadeS`: the blend between the map of the light direction before a step and the new one. */
async function lightFade(): Promise<Result> {
  const problems: string[] = [];
  const told: string[] = [];
  const FRAME_S = 1 / 60;
  const FADE_S = 0.25;
  const FADE_FRAMES = Math.round(FADE_S / FRAME_S);
  const N = 4;
  const full: ShadowOptions = { kind: 'full', firstReachM: 48, reachM: 800 };
  const tailAt = (s: Rec): number => s.block.length - shadowAreaFloats(N, true);
  /** The fade's weight of an area as the programs read it (`u_shadowReach[i].w`). */
  const weightIn = (s: Rec, i: number): number => s.block[tailAt(s) + N * 20 + i * 4 + 3]!;
  const areaMatrix = (s: Rec, i: number): number[] => [...s.block.slice(tailAt(s) + i * 16, tailAt(s) + i * 16 + 16)];
  const beforeMatrix = (s: Rec, i: number): number[] => [...s.block.slice(tailAt(s) + N * 24 + 20 + i * 16, tailAt(s) + N * 24 + 20 + i * 16 + 16)];
  let clock = 0;
  const play = (s: Rec, lightRad?: number): void => {
    if (lightRad !== undefined) s.renderer.lightDirection = light(lightRad);
    s.renderer.fadeTimeS = clock;
    clock += FRAME_S;
    s.frame();
  };

  // The settings: the kinds take the fade by default, a mode alone does not, `'single'` never.
  const read = (o: ShadowOptions): number => scene(o).renderer.shadows.lightFadeS;
  if (read({ kind: 'full' }) !== 0.25 || read({ kind: 'static' }) !== 0.25 || read({ mode: 'cascades' }) !== 0 || read({ mode: 'single', lightFadeS: 0.3 }) !== 0 || read({ mode: 'snapped', lightFadeS: 0.4 }) !== 0.4) problems.push('lightFadeS does not read 0.25 for the kinds full and static, 0 for a mode alone and for single, and what was set');
  let refused = 0;
  for (const bad of [-1, 6, Number.NaN, '0.2' as unknown as number]) {
    try {
      scene({ kind: 'full', lightFadeS: bad });
    } catch (e) {
      if (e instanceof RangeError) refused++;
    }
  }
  let fixed = false;
  try {
    scene({ mode: 'cascades' }).renderer.setShadows({ lightFadeS: 0.3 });
  } catch (e) {
    fixed = e instanceof Error && !(e instanceof RangeError);
  }
  if (refused !== 4 || !fixed) problems.push(`${refused} of 4 bad lengths refused, a fade for a renderer made without one ${fixed ? 'refused' : 'taken'}`);

  // A. One step of every area under moving casters, then the light at rest.
  {
    const s = scene(full, true);
    for (let k = 0; k < 3; k++) play(s, 0);
    const sampled = s.sampled;
    const atRest = [0, 1, 2, 3].map((i) => weightIn(s, i));
    if (atRest.some((w) => w !== 0) || s.renderer.shadowFading || s.rectCopies.length !== 0) problems.push(`at rest the weights are ${atRest.join(', ')} with ${s.rectCopies.length} copies`);
    if (s.held(SHADOW_PREV_UNIT) !== (sampled as { texture: unknown }).texture) problems.push('before the first fade the unit of the map before does not hold the shadow map itself');
    const drawnWith = [0, 1, 2, 3].map((i) => areaMatrix(s, i));
    // The step: 3° at once, more than the step of the coarsest area.
    play(s, 3 * DEG);
    const copies = s.rectCopies;
    const before = s.targets[2];
    const beforeStatic = s.targets[3];
    const kept = s.targets[1];
    if (s.targets.length !== 4) problems.push(`${s.targets.length} depth targets after the first fade, not 4 (sampled, static, before, static before)`);
    // Per area: its part of the sampled map and of the static map into the maps before, then (the casters move) the
    // static map before under the moving casters of this frame.
    const ways: [unknown, unknown][] = [[sampled, before], [kept, beforeStatic], [beforeStatic, before]];
    const whole = (c: Rec['rectCopies'][number]): boolean => c.rect[2] === MAP_PX / 2 && c.rect[3] === MAP_PX / 2;
    if (copies.length !== 12 || ways.some(([from, to]) => [0, 1, 2, 3].some((i) => copies.filter((c) => c.from === from && c.to === to && areaOf(c.rect) === i && whole(c)).length !== 1))) problems.push(`the step copied ${copies.length} rectangles, not each area's part of the sampled and of the static map into the maps before and the static one before under the moving casters`);
    const stepWeights = [0, 1, 2, 3].map((i) => weightIn(s, i));
    if (stepWeights.some((w) => w !== 1)) problems.push(`in the frame of the step the map before weighs ${stepWeights.join(', ')}, not 1`);
    if (s.draws.filter((d) => d.who === 'static').length !== 4) problems.push(`the step drew the static casters ${s.draws.filter((d) => d.who === 'static').length} times, not once per area`);
    if (s.held(SHADOW_PREV_UNIT) !== (before as { texture: unknown }).texture) problems.push('in a fade the unit of the map before does not hold that map');
    // The map before is read with the matrix its content was drawn with.
    let matrixOff = 0;
    for (let i = 0; i < N; i++) beforeMatrix(s, i).forEach((v, k) => (matrixOff = Math.max(matrixOff, Math.abs(v - drawnWith[i]![k]!))));
    if (!(matrixOff < 1e-6)) problems.push(`the map before is read with a matrix ${matrixOff.toExponential(1)} off the one it was drawn with`);
    // The moving casters in both maps, in every frame of the fade; the static ones not again.
    const weights: number[] = [1];
    let worstStep = 0;
    let both = 0;
    let staticAgain = 0;
    let agree = true;
    for (let k = 1; k <= FADE_FRAMES + 3; k++) {
      play(s);
      const w = weightIn(s, 0);
      if ([1, 2, 3].some((i) => Math.abs(weightIn(s, i) - w) > 1e-6) || Math.abs(s.renderer.shadowFade[0]! - w) > 1e-6) agree = false;
      worstStep = Math.max(worstStep, weights[weights.length - 1]! - w);
      if (w > weights[weights.length - 1]!) problems.push(`the weight rose from ${weights[weights.length - 1]} to ${w} in frame ${k}`);
      weights.push(w);
      const dyn = s.draws.filter((d) => d.who === 'dynamic');
      const intoBefore = dyn.filter((d) => d.target === before).length;
      const intoSampled = dyn.filter((d) => d.target === sampled).length;
      if (k < FADE_FRAMES && intoBefore === 4 && intoSampled === 4 && s.rectCopies.length === 4 && s.rectCopies.every((c) => c.from === beforeStatic && c.to === before)) both++;
      if (k >= FADE_FRAMES && (intoBefore !== 0 || s.rectCopies.length !== 0)) problems.push(`after the fade ${intoBefore} draws and ${s.rectCopies.length} copies still went into the map before (frame ${k})`);
      staticAgain += s.draws.filter((d) => d.who === 'static').length;
    }
    if (!agree) problems.push('the areas of one step do not fade together, or Renderer.shadowFade differs from the Frame block');
    if (weights[FADE_FRAMES] !== 0 || weights[FADE_FRAMES - 1]! <= 0) problems.push(`the fade of ${FADE_S} s ended after ${weights.findIndex((w) => w === 0)} frames, not ${FADE_FRAMES}`);
    if (!(worstStep <= 1 / FADE_FRAMES + 1e-6)) problems.push(`the weight fell by ${worstStep.toFixed(3)} in one frame (even steps are ${(1 / FADE_FRAMES).toFixed(3)})`);
    if (both !== FADE_FRAMES - 1) problems.push(`the moving casters went into both maps over a copy of the static map before in ${both} of ${FADE_FRAMES - 1} frames of the fade`);
    if (staticAgain !== 0) problems.push(`the static casters were drawn ${staticAgain} times during and after the fade`);
    if (s.renderer.shadowFading || s.renderer.lastStats.shadowFades !== 0) problems.push('the renderer still reports a fade after its end');
    told.push(`a step of 3°: each area's part of both maps copied, the map before weighs ${weights.slice(0, 4).map((w) => w.toFixed(3)).join(', ')} … 0 after ${FADE_FRAMES} frames, read with the matrix it was drawn with, the moving casters in both maps in ${both} frames`);
  }

  // B. A step that falls due during a fade waits for its end and then takes the light of that frame, once.
  {
    const s = scene(full, true);
    for (let k = 0; k < 3; k++) play(s, 0);
    play(s, 3 * DEG);
    let early = 0;
    let restarted = false;
    let last = 1;
    for (let k = 1; k < FADE_FRAMES; k++) {
      play(s, k === 5 ? 6 * DEG : k === 10 ? 9 * DEG : undefined);
      early += s.draws.filter((d) => d.who === 'static').length;
      if (weightIn(s, 0) >= last) restarted = true;
      last = weightIn(s, 0);
    }
    play(s);
    const statics = s.draws.filter((d) => d.who === 'static');
    const want = light(9 * DEG);
    const axis = statics.length ? depthAxis(statics[0]!) : ([0, 0, 0] as Vec3);
    const off = Math.acos(Math.min(1, Math.abs(axis[0] * want[0] + axis[1] * want[1] + axis[2] * want[2]))) / DEG;
    if (early !== 0 || restarted) problems.push(`a light that moved on during a fade drew ${early} times before its end${restarted ? ' and started the fade anew' : ''}`);
    if (statics.length !== 4 || weightIn(s, 0) !== 1 || !(off < 0.02)) problems.push(`at the end of the fade ${statics.length} static draws, weight ${weightIn(s, 0)}, ${off.toFixed(3)}° off the light of that frame`);
    told.push(`the light moved on twice during a fade: nothing drawn until its end, then one step to the light of that frame (${off.toFixed(4)}° off)`);
  }

  // C. A small move that only the finest area follows: the others neither fade nor draw.
  {
    const s = scene(full, true);
    for (let k = 0; k < 3; k++) play(s, 0);
    play(s, 0.2 * DEG);
    const w = [0, 1, 2, 3].map((i) => weightIn(s, i));
    const drawn = new Set(s.draws.filter((d) => d.who === 'static').map((d) => areaOf(d.vp)));
    if (w.join() !== '1,0,0,0' || drawn.size !== 1 || !drawn.has(0) || s.rectCopies.some((c) => areaOf(c.rect) !== 0) || s.renderer.lastStats.shadowFades !== 1) problems.push(`a move of 0.2° gave the weights ${w.join(', ')} and drew the areas ${[...drawn].join(', ')}`);
    told.push(`a move of 0.2°: the finest area alone fades (weights ${w.join(', ')})`);
  }

  // D. The kind static: one copy per area, no moving caster in any map.
  {
    const s = scene({ kind: 'static', firstReachM: 48, reachM: 400 }, true);
    for (let k = 0; k < 3; k++) play(s, 0);
    play(s, 3 * DEG);
    const copies = s.rectCopies.length;
    let dyn = s.draws.filter((d) => d.who === 'dynamic').length;
    const intoSampled = s.draws.every((d) => d.target === s.sampled);
    for (let k = 1; k < 6; k++) {
      play(s);
      dyn += s.draws.filter((d) => d.who === 'dynamic').length;
    }
    if (copies !== 2 || dyn !== 0 || !intoSampled || s.targets.length !== 2) problems.push(`kind static: ${copies} copies at the step, ${dyn} draws of the moving layer, ${s.targets.length} depth targets`);
    told.push(`kind static: ${copies} part copies at a step, 2 depth targets, the moving layer in none`);
  }

  // E. What ends a fade at once, and a clock that goes back.
  {
    const s = scene(full, true);
    for (let k = 0; k < 3; k++) play(s, 0);
    play(s, 3 * DEG);
    play(s);
    const running = weightIn(s, 0);
    clock -= 1;
    play(s);
    const back = weightIn(s, 0);
    s.renderer.remove(s.dynamic.layer);
    play(s);
    const withoutLayer = weightIn(s, 0);
    play(s, 6 * DEG);
    const again = weightIn(s, 0);
    s.renderer.setShadows({ lightFadeS: 0 });
    play(s);
    const off = weightIn(s, 0);
    play(s, 9 * DEG);
    const offStep = weightIn(s, 0);
    if (!(running > 0 && running < 1) || back !== running || withoutLayer !== 0 || again !== 1 || off !== 0 || offStep !== 0) problems.push(`weights: running ${running}, after the clock went back ${back}, after the moving layer left ${withoutLayer}, at the next step ${again}, with the fade set to 0 ${off} and ${offStep}`);
    told.push('a clock that goes back passes no time; the last moving layer gone and setShadows end a fade at once');
  }

  // F. The planted fault: the fade set to 0. The measure is the largest share of an area's shadows that changes from
  // one frame to the next, under a light that moves all the time: a step without a fade changes all of it at once.
  const worstChange = (shadows: ShadowOptions): { worst: number; steps: number } => {
    const s = scene(shadows, true);
    for (let k = 0; k < 3; k++) play(s, 0);
    let worst = 0;
    let steps = 0;
    const was = [0, 0, 0, 0];
    for (let k = 1; k <= 600; k++) {
      play(s, k * 0.004 * DEG);
      const stepped = new Set(s.draws.filter((d) => d.who === 'static').map((d) => areaOf(d.vp)));
      steps += stepped.size;
      for (let i = 0; i < N; i++) {
        const w = weightIn(s, i);
        // A step shows nothing of the new map in its frame when the map before weighs 1; without a fade all of it.
        const change = stepped.has(i) ? 1 - w + was[i]! : was[i]! - w;
        worst = Math.max(worst, Math.abs(change));
        was[i] = w;
      }
    }
    return { worst, steps };
  };
  const faded = worstChange(full);
  const fault = worstChange({ ...full, lightFadeS: 0 });
  if (!(faded.worst <= 1 / FADE_FRAMES + 1e-6) || faded.steps === 0) problems.push(`under a moving light ${(faded.worst * 100).toFixed(1)} % of an area's shadows changed in one frame (${faded.steps} steps)`);
  if (!(fault.worst >= 0.99)) problems.push(`the planted fault (the fade set to 0) changes only ${(fault.worst * 100).toFixed(1)} % in one frame: the measure is blind`);
  told.push(`a light moving 2.4° in 600 frames: at most ${(faded.worst * 100).toFixed(1)} % of an area's shadows change in a frame over ${faded.steps} steps; the planted fault (lightFadeS 0) changes ${(fault.worst * 100).toFixed(0)} % in one over ${fault.steps} steps; ${refused} bad lengths refused`);

  const detail = told.join('; ');
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** A disc with the ground's normal lies on a slope; without it (the planted fault) it floats and sinks. */
async function discSlope(): Promise<Result> {
  const problems: string[] = [];
  const SLOPE = 30 * DEG;
  // A slope that rises along x, on a sphere's top (the local up is +y there).
  const normal: Vec3 = [-Math.sin(SLOPE), Math.cos(SLOPE), 0];
  const up: Vec3 = [0, 1, 0];
  const place: Vec3 = [12, R + 40, -7];
  const RADIUS = 0.6;
  /** How far the corners of a disc lie from the slope's plane: the least and the most, metres. */
  const offPlane = (blob: BlobShadow): [number, number] => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const c of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const q = blobShadowCorner(blob, up, c);
      const d = (q[0] - place[0]) * normal[0] + (q[1] - place[1]) * normal[1] + (q[2] - place[2]) * normal[2];
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    return [lo, hi];
  };
  const TOLERANCE_M = 1e-6;
  const lies = (r: [number, number]): boolean => Math.abs(r[0] - BLOB_SHADOW_LIFT_M) < TOLERANCE_M && Math.abs(r[1] - BLOB_SHADOW_LIFT_M) < TOLERANCE_M;
  const on = offPlane({ position: place, radiusM: RADIUS, normal: [normal[0] * 3, normal[1] * 3, normal[2] * 3] });
  if (!lies(on)) problems.push(`with the normal the corners lie ${on[0].toFixed(4)} to ${on[1].toFixed(4)} m over the slope`);
  // The planted fault: the same disc without its normal, across the local up.
  const flat = offPlane({ position: place, radiusM: RADIUS });
  // Across the local up the corners spread by 2 r sin(slope) (0.6 m here): half of that is the bound.
  if (lies(flat) || !(flat[1] - flat[0] > RADIUS * Math.sin(SLOPE))) problems.push(`the planted fault (no normal) was not seen: ${flat[0].toFixed(3)} to ${flat[1].toFixed(3)} m`);
  // A caster over the ground: the disc widens with its height, still on the slope.
  const high = { position: place, radiusM: RADIUS, normal, heightM: 1.2 };
  const corner = blobShadowCorner(high, up, [1, 0]);
  const reach = Math.hypot(corner[0] - place[0] - normal[0] * BLOB_SHADOW_LIFT_M, corner[1] - place[1] - normal[1] * BLOB_SHADOW_LIFT_M, corner[2] - place[2] - normal[2] * BLOB_SHADOW_LIFT_M);
  if (Math.abs(reach - RADIUS * 1.5) > 1e-6 || !lies(offPlane(high))) problems.push(`a caster 1.2 m up: the disc reaches ${reach.toFixed(3)} m (expected ${(RADIUS * 1.5).toFixed(3)})`);
  // On level ground the normal changes nothing.
  const level = blobShadowCorner({ position: place, radiusM: RADIUS, normal: up }, up, [1, 1]);
  const plain = blobShadowCorner({ position: place, radiusM: RADIUS }, up, [1, 1]);
  if (level.some((v, k) => Math.abs(v - plain[k]!) > 1e-9)) problems.push('a normal along the local up moves the disc');
  // The packed record carries the normal where the shader reads it, and the shader's lines are the twin's.
  const out = new Float32Array(BLOB_SHADOW_FLOATS);
  packBlobShadows([{ position: place, radiusM: RADIUS, normal }], out);
  if (Math.abs(out[8]! - normal[0]) > 1e-6 || Math.abs(out[9]! - normal[1]) > 1e-6 || out[10] !== 0) problems.push(`the record's normal is ${[out[8], out[9], out[10]].join(', ')}`);
  const colorPass = BLOB_SHADOW_MATERIAL.passes.color;
  const vs = colorPass && typeof colorPass === 'object' ? colorPass.vs : '';
  const lines = ['vec3 up = dot(i_normal.xyz, i_normal.xyz) > 1e-12 ? normalize(i_normal.xyz) : localUp(i_place.xyz);', 'vec3 ref = abs(up.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);', 'vec3 side = normalize(cross(up, ref));', 'vec3 fore = cross(side, up);', `vec3 p = i_place.xyz + (side * a_corner.x + fore * a_corner.y) * r + up * ${BLOB_SHADOW_LIFT_M};`];
  const missing = lines.filter((l) => !vs.includes(l));
  if (missing.length) problems.push(`the vertex shader no longer has the twin's line "${missing[0]}"`);
  if (BLOB_SHADOW_MATERIAL.attribs.i_normal !== 3) problems.push('i_normal has no attribute location');
  const detail = `a disc of ${RADIUS} m on a slope of 30°: with the ground's normal every corner lies ${(on[0] * 100).toFixed(1)} cm over the slope (the lift); without it (planted fault) from ${(flat[0] * 100).toFixed(0)} to ${(flat[1] * 100).toFixed(0)} cm; the record and the shader's ${lines.length} lines agree with the twin`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** An instance set layer of static casters in the kind `'static'`: in the map, quiet on an upload. */
async function staticSets(): Promise<Result> {
  installPageStandIns();
  const problems: string[] = [];
  const told: string[] = [];
  const LAYOUT = { stride: 24, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }, { name: 'a_normal', size: 3, type: 'f32', offset: 12 }] } as const;
  const TRIANGLE = { layout: LAYOUT, vertices: new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), count: 3 };
  /** One engine of the kind `'static'` with one instance set layer; how often the shadow pass drew the layer per frame. */
  const run = (casters: 'static' | 'dynamic'): { first: number; afterUpload: number; afterAdd: number; afterRemove: number; dirty: boolean } => {
    const state: FakeGlState = { width: 64, height: 48, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float']) };
    const view = new PerspectiveOrbitRig({ fovYDeg: 50, minDistanceM: 1, maxDistanceM: 100 }, { state: { yawDeg: 0, pitchDeg: 20, distance: 10 } });
    const engine = createEngine({ canvas: fakeCanvas([], state), view, palette: definePalette({ a: '#808080' }), background: [0.1, 0.1, 0.1], renderer: { shadows: { kind: 'static', mapSizePx: 512, reachM: 120, firstReachM: 30 } }, environment: { mode: 'fixed' } });
    try {
      const { renderer } = engine;
      renderer.bounds = { min: [-20, -1, -20], max: [20, 5, 20] };
      const material = renderer.material(litMaterial({ name: `sets ${casters}`, layout: LAYOUT, instanced: true, albedo: [0.5, 0.5, 0.5] }));
      const layer = new InstanceSetLayer(renderer, { material, shadowCasters: casters });
      const set = instanceSet(TRIANGLE, 4, { castShadow: true });
      set.data.set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0]);
      set.count = 1;
      layer.add(set);
      engine.add(layer);
      let shadowDraws = 0;
      const draw = layer.draw.bind(layer);
      layer.draw = (ctx) => {
        if (ctx.pass === 'shadow') shadowDraws++;
        draw(ctx);
      };
      const frame = (): number => {
        shadowDraws = 0;
        engine.renderNow();
        return shadowDraws;
      };
      const first = frame();
      frame();
      // A moved render origin: every record is written again, nothing moved.
      set.data[9] = 0.25;
      set.dirty = true;
      const dirty = (layer.upload(), layer.shadowDirty());
      const afterUpload = frame();
      const other = instanceSet(TRIANGLE, 1, { castShadow: true });
      other.data.set([1, 0, 0, 0, 1, 0, 0, 0, 1, 3, 0, 0, 1, 1, 1, 0]);
      other.count = 1;
      layer.add(other);
      const afterAdd = frame();
      frame();
      layer.remove(other);
      const afterRemove = frame();
      return { first, afterUpload, afterAdd, afterRemove, dirty };
    } finally {
      engine.dispose();
    }
  };
  const st = run('static');
  if (!(st.first > 0)) problems.push(`the static sets were drawn ${st.first} times into the first map`);
  if (st.afterUpload !== 0 || st.dirty) problems.push(`an upload of the static sets drew ${st.afterUpload} times into the map (dirty ${st.dirty})`);
  if (!(st.afterAdd > 0) || !(st.afterRemove > 0)) problems.push(`a casting set that came drew ${st.afterAdd} times, one that went ${st.afterRemove} times`);
  told.push(`shadowCasters 'static' in the kind static: ${st.first} draws into the first map, 0 after an upload, ${st.afterAdd} when a casting set came, ${st.afterRemove} when it went`);
  // The planted fault: the same layer left dynamic is never drawn into the map of the kind `'static'`.
  const dyn = run('dynamic');
  if (dyn.first !== 0 || dyn.afterAdd !== 0) problems.push(`the planted fault (a dynamic layer) was not seen: ${dyn.first} and ${dyn.afterAdd} draws`);
  told.push(`left dynamic (planted fault): ${dyn.first} draws, its casters have no shadow in this kind`);
  const detail = told.join('; ');
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** `setShadows` with new reaches in the mode `'cascades'`. */
async function cascadeReach(): Promise<Result> {
  const problems: string[] = [];
  const N = 2;
  const s = scene({ kind: 'static', firstReachM: 40, reachM: 250 });
  const tailAt = (): number => s.block.length - shadowAreaFloats(N, true);
  /** The reach of an area as the programs read it (`u_shadowReach[i].x`). */
  const reachIn = (i: number): number => s.block[tailAt() + N * 20 + i * 4]!;
  s.frame();
  s.frame();
  const before = [reachIn(0), reachIn(1)];
  const still = s.draws.length;
  s.renderer.setShadows({ reachM: 1000, firstReachM: 160 });
  s.frame();
  const drawn = new Set(s.draws.map((d) => areaOf(d.vp))).size;
  const after = [reachIn(0), reachIn(1)];
  s.frame();
  const stillAfter = s.draws.length;
  const read = s.renderer.shadows;
  if (still !== 0 || stillAfter !== 0) problems.push(`a still view drew ${still} times before and ${stillAfter} after the change`);
  if (drawn !== N) problems.push(`${drawn} of ${N} areas drawn at the change`);
  if (!(Math.abs(after[0]! / before[0]! - 4) < 0.01 && Math.abs(after[1]! / before[1]! - 4) < 0.01)) problems.push(`reaches ${before.map((v) => v.toFixed(1)).join(', ')} became ${after.map((v) => v.toFixed(1)).join(', ')}`);
  if (read.reachM !== 1000 || read.firstReachM !== 160) problems.push(`the settings read ${read.firstReachM} to ${read.reachM} m`);
  // The planted fault: the call without new reaches leaves them.
  s.renderer.setShadows({ softnessM: 0.9 });
  s.frame();
  const kept = [reachIn(0), reachIn(1)];
  if (kept[0] !== after[0] || kept[1] !== after[1]) problems.push('a call without reaches changed them');
  // The other modes and the fixed settings refuse.
  let refused = 0;
  const single = scene({ distanceM: 600 });
  for (const tryIt of [() => single.renderer.setShadows({ reachM: 500 }), () => scene({ mode: 'snapped', reachM: 600 }).renderer.setShadows({ reachM: 500 }), () => s.renderer.setShadows({ cascades: 3 } as unknown as ShadowOptions), () => s.renderer.setShadows({ reachM: -5 })]) {
    try {
      tryIt();
    } catch {
      refused++;
    }
  }
  if (refused !== 4) problems.push(`${refused} of 4 bad changes refused`);
  const detail = `cascades of 40 to 250 m set to 160 to 1000 m: the programs' reaches ${before.map((v) => v.toFixed(0)).join(', ')} m became ${after.map((v) => v.toFixed(0)).join(', ')} m, ${drawn} of ${N} areas drawn once, a still view draws nothing before and after; without new reaches (planted fault) they stay; the modes single and snapped, a new count and a negative reach are refused`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

export const SHADOW_STEADY_CASES: [string, () => Promise<Result>][] = [
  ['shadow-steady-light-turn', lightTurn],
  ['shadow-steady-light-step', lightStep],
  ['shadow-steady-area-keys', areaKeys],
  ['shadow-steady-turning-view', turningView],
  ['shadow-steady-moving-casters', movingCasters],
  ['shadow-steady-area-steps', areaSteps],
  ['shadow-steady-kinds', kinds],
  ['shadow-steady-light-fade', lightFade],
  ['shadow-steady-disc-slope', discSlope],
  ['shadow-steady-static-sets', staticSets],
  ['shadow-steady-cascade-reach', cascadeReach],
];
