// Cases of `check:streaming` for kept shadow maps (`ShadowOptions.reuse`), run with a renderer over a stand-in device
// that records what a frame does to the shadow map (no GPU):
//   - draws of the shadow pass and texels drawn over scripted runs (a still camera, a moving camera with a moved render
//     origin, cells arriving, a moving light), with `reuse` off and on, in the modes `'single'` and `'snapped'`;
//   - every lookup of a frame lands on the texel and the depth the point was drawn to, however long ago and with
//     whatever render origin (a kept map does not swim);
//   - every place named by `invalidateShadowsIn` is drawn again in the same frame (a kept map does not lag);
//   - with `reuse` off the region call redraws the whole map, as `invalidateShadows` does;
//   - the colour pass never draws an old list of cells: after cells arrive or leave (inside the kept map, outside it
//     beyond the shadows' reach, both in one frame, while the view stands or moves), what the layer was last culled to
//     for the view is the cells present now that the view holds (`shadow-reuse-view-list`).
// Each case states its numbers, so a pass is never empty.

import type { Vec3 } from '../../packages/wallhammer-web/src/base/math.ts';
import { boxInVolume } from '../../packages/wallhammer-web/src/base/view.ts';
import type { CullVolume, View } from '../../packages/wallhammer-web/src/base/view.ts';
import type { Device } from '../../packages/wallhammer-web/src/gpu/index.ts';
import { PerspectiveOrbitRig, SteppedOrthoRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { Renderer } from '../../packages/wallhammer-web/src/render/renderer.ts';
import type { ShadowMode } from '../../packages/wallhammer-web/src/render/renderer.ts';
import { AREA_BLOCKS } from '../../packages/wallhammer-web/src/render/shadow-areas.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

const MAP_PX = 4096;

/** What a frame did to the map, as the stand-in device saw it. */
interface DeviceLog {
  frame: Float32Array;
  viewport: [number, number, number, number];
  target: unknown;
  /** Whole clears of the bound target in this frame. */
  clears: number;
}

/** One draw of the shadow pass: its matrix, its rectangle of the map, the render origin and the frame. */
interface MapDraw {
  m: Float32Array;
  vp: [number, number, number, number];
  origin: Vec3;
  frame: number;
  volume: CullVolume | null;
}

function recordingDevice(log: DeviceLog, models: Map<unknown, MapDraw[]>): Device {
  const known: Record<string, unknown> = {
    lost: false,
    depthMode: 'standard',
    setDepthMode: (m: string) => m,
    uniformBlock: () => ({ update: (f: Float32Array) => void (log.frame = Float32Array.from(f)) }),
    depthTarget: () => ({ texture: {} }),
    pixelTexture: () => ({}),
    target: (t: unknown) => void (log.target = t),
    viewport: (x: number, y: number, w: number, h: number) => void (log.viewport = [x, y, w, h]),
    clear: (color: unknown, depth: boolean) => {
      if (color === null && depth && log.target) {
        models.set(log.target, []);
        log.clears++;
      }
    },
    copyDepth: (from: unknown, to: unknown) => void models.set(to, [...(models.get(from) ?? [])]),
  };
  return new Proxy(known, { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : () => undefined) }) as unknown as Device;
}

const transform = (m: ArrayLike<number>, p: Vec3): Vec3 => [m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!, m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!, m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!];

/** A frame of a script: what changes before it, the view, points to look up and boxes that changed (world metres). */
interface Step {
  view: View;
  points: Vec3[];
  changed: { min: Vec3; max: Vec3 }[];
}

interface RunNumbers {
  /** Per frame: shadow draws and texels drawn. */
  draws: number[];
  texels: number[];
  lookups: number;
  fresh: number;
}

/**
 * Runs a script on a renderer of `mode`, with `reuse` as given, and checks every frame: lookups land where the point
 * was drawn (`'single'` and `'snapped'`), and the boxes that changed are covered by what this frame drew.
 */
function run(mode: ShadowMode, reuse: boolean, frames: ((r: Renderer) => Step)[]): RunNumbers {
  const log: DeviceLog = { frame: new Float32Array(0), viewport: [0, 0, 0, 0], target: null, clears: 0 };
  const models = new Map<unknown, MapDraw[]>();
  const r = new Renderer(recordingDevice(log, models), { palette: new Float32Array(4), shadows: { mapSizePx: MAP_PX, softnessM: 0.9, distanceM: 2500, mode, reuse } });
  let frameNo = 0;
  let lastVolume: CullVolume | null = null;
  let drawsNow: MapDraw[] = [];
  r.add({
    cull(volume, purpose): number {
      if (purpose === 'shadow') lastVolume = volume;
      return 0;
    },
    draw(ctx): void {
      if (ctx.pass !== 'shadow') return;
      const d: MapDraw = { m: Float32Array.from(ctx.lightRender), vp: [...log.viewport], origin: [...r.worldOrigin], frame: frameNo, volume: lastVolume };
      const list = models.get(log.target) ?? [];
      list.push(d);
      models.set(log.target, list);
      drawsNow.push(d);
    },
  });
  r.bounds = { min: [0, 100, 0], max: [12000, 400, 9000] };
  const out: RunNumbers = { draws: [], texels: [], lookups: 0, fresh: 0 };
  const n = 1;
  const T = 52;
  for (const step of frames) {
    frameNo++;
    drawsNow = [];
    const { view, points, changed } = step(r);
    for (const c of changed) r.invalidateShadowsIn(sub(c.min, r.worldOrigin), sub(c.max, r.worldOrigin));
    const stats = r.render(view);
    out.draws.push(drawsNow.length);
    out.texels.push(stats.shadowTexels);
    const map = models.get(sampledTarget(models, log)) ?? [];
    const f = log.frame;
    const wo = r.worldOrigin;
    // Where a point is read in this frame: texel x, y of the map and depth 0…1, or null outside the map.
    const read = (pw: Vec3): [number, number, number] | null => {
      const p = sub(pw, wo);
      if (mode === 'single') {
        const sc = transform(f.subarray(16, 32), p);
        const u = sc[0] * 0.5 + 0.5;
        const v = sc[1] * 0.5 + 0.5;
        const k = stats.shadowMapPx / MAP_PX;
        if (u < 0 || u > k || v < 0 || v > k) return null;
        return [u * MAP_PX, v * MAP_PX, sc[2] * 0.5 + 0.5];
      }
      const sc = transform(f.subarray(T, T + 16), p);
      if (sc[0] < 0 || sc[0] > 1 || sc[1] < 0 || sc[1] > 1) return null;
      const part = f.subarray(T + n * 16, T + n * 16 + 4);
      const wrap = (x: number): number => x - Math.floor(x);
      return [wrap(sc[0] + part[0]!) * MAP_PX, wrap(sc[1] + part[1]!) * MAP_PX, sc[2]];
    };
    // The draw that last covered a texel.
    const lastAt = (tx: number, ty: number): MapDraw | null => {
      for (let i = map.length - 1; i >= 0; i--) {
        const vp = map[i]!.vp;
        if (tx >= vp[0] && tx < vp[0] + vp[2] && ty >= vp[1] && ty < vp[1] + vp[3]) return map[i]!;
      }
      return null;
    };
    for (const pw of points) {
      const at = read(pw);
      if (!at) continue;
      // Points on a texel border may be read from either side; the check needs a texel inside one draw.
      const e = lastAt(at[0], at[1]);
      if (!e) throw new Error(`${mode}: frame ${frameNo} reads a texel that was never drawn`);
      const c = transform(e.m, sub(pw, e.origin));
      const off = Math.max(Math.abs(e.vp[0] + (c[0] * 0.5 + 0.5) * e.vp[2] - at[0]), Math.abs(e.vp[1] + (c[1] * 0.5 + 0.5) * e.vp[3] - at[1]));
      if (!(off < 0.02)) throw new Error(`${mode}: frame ${frameNo} reads a point ${off.toFixed(3)} texels from where it was drawn (drawn in frame ${e.frame})`);
      if (!(Math.abs(c[2] * 0.5 + 0.5 - at[2]) < 1e-4)) throw new Error(`${mode}: frame ${frameNo} reads another depth than was drawn (frame ${e.frame})`);
      out.lookups++;
    }
    // Every point of a changed box that the map holds is read from a draw of this frame.
    for (const c of changed) {
      for (let i = 0; i < 64; i++) {
        const pw: Vec3 = [c.min[0] + ((i % 8) + 0.5) * ((c.max[0] - c.min[0]) / 8), (c.min[1] + c.max[1]) / 2, c.min[2] + (Math.floor(i / 8) + 0.5) * ((c.max[2] - c.min[2]) / 8)];
        const at = read(pw);
        if (!at) continue;
        const e = lastAt(at[0], at[1]);
        if (!e || e.frame !== frameNo) throw new Error(`${mode}: a place that changed in frame ${frameNo} is read from ${e ? `frame ${e.frame}` : 'nothing'}`);
        out.fresh++;
      }
    }
  }
  return out;
}

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];

/** The target the main passes sample: the one made first (the shadow map; a kept static map is made later). */
function sampledTarget(models: Map<unknown, MapDraw[]>, log: DeviceLog): unknown {
  void log;
  return models.keys().next().value;
}

/** A pseudo-random stream for the scripts (no time, no `Math.random`). */
function stream(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

/** The scripts: phases of frames, each with its name, from a view above (ortho) or a flying eye (perspective). */
function scripts(perspective: boolean): { name: string; frames: ((r: Renderer) => Step)[] }[] {
  const rnd = stream(perspective ? 20261129 : 20261128);
  const ortho = new SteppedOrthoRig({ yawDeg: 22.5, pitchDegByZoom: [30, 30, 35, 40, 45], pxPerMeterByZoom: [0.05, 0.19, 0.38, 1.53, 6.98] });
  ortho.width = 1600;
  ortho.height = 900;
  ortho.bounds = { minX: 0, maxX: 12000, minZ: 0, maxZ: 9000 };
  ortho.refHeight = 150;
  ortho.centerX = 4000;
  ortho.centerZ = 3000;
  ortho.zoom = 3;
  const orbit = new PerspectiveOrbitRig({ maxDistanceM: 1e5, fovYDeg: 60 }, { state: { target: [5000, 150, 4000], yawDeg: 30, pitchDeg: 20, distance: 60 } });
  orbit.width = 1600;
  orbit.height = 900;
  let origin: Vec3 = [0, 0, 0];
  const view: View = perspective ? orbit : ortho;
  // Points around the focus (world metres) and boxes of arriving cells within the view.
  const focus = (): Vec3 => (perspective ? [orbit.target[0] + origin[0], 150, orbit.target[2] + origin[2]] : [ortho.centerX + origin[0], 150, ortho.centerZ + origin[2]]);
  const reach = perspective ? 1500 : 500;
  const points = (): Vec3[] => {
    const c = focus();
    return Array.from({ length: 120 }, (): Vec3 => [c[0] + (rnd() * 2 - 1) * reach, 100 + rnd() * 300, c[2] + (rnd() * 2 - 1) * reach]);
  };
  const box = (): { min: Vec3; max: Vec3 } => {
    const c = focus();
    const x = c[0] + (rnd() * 2 - 1) * reach * 0.6;
    const z = c[2] + (rnd() * 2 - 1) * reach * 0.6;
    return { min: [x, 100, z], max: [x + 64, 400, z + 64] };
  };
  const step = (change: (r: Renderer, k: number) => { min: Vec3; max: Vec3 }[] | void, times: number): ((r: Renderer) => Step)[] =>
    Array.from({ length: times }, (_, k) => (r: Renderer): Step => {
      const changed = change(r, k) ?? [];
      return { view, points: points(), changed };
    });
  const move = (dx: number, dz: number) => (): void => {
    if (perspective) orbit.target = [orbit.target[0] + dx, 150, orbit.target[2] + dz];
    else {
      ortho.centerX += dx;
      ortho.centerZ += dz;
    }
  };
  return [
    { name: 'first', frames: step((r) => void (r.lightDirection = [0.5, 0.7, 0.5099]), 1) },
    { name: 'still', frames: step(() => {}, 20) },
    {
      name: 'moving',
      frames: [
        ...step(move(perspective ? 3.1 : 13.7, perspective ? 1.7 : -7.3), 30),
        ...step((r) => {
          // The render origin moves on (the world stays): what is kept must still be read where it was drawn.
          origin = [4096, 0, 4096];
          r.worldOrigin = origin;
          r.bounds = { min: [-4096, 100, -4096], max: [12000 - 4096, 400, 9000 - 4096] };
          if (perspective) orbit.target = [orbit.target[0] - 4096, 150, orbit.target[2] - 4096];
          else {
            ortho.centerX -= 4096;
            ortho.centerZ -= 4096;
            ortho.bounds = { minX: -4096, maxX: 12000 - 4096, minZ: -4096, maxZ: 9000 - 4096 };
          }
        }, 1),
        ...step(move(perspective ? 3.1 : 13.7, perspective ? 1.7 : -7.3), 29),
      ],
    },
    { name: 'cells arriving', frames: step((_, k) => (k % 2 === 0 ? [box(), box()] : []), 20) },
    { name: 'light moving', frames: step((r, k) => void (r.lightDirection = [0.5 + 0.002 * (k + 1), 0.7, 0.5099]), 15) },
  ];
}

interface PhaseNumbers {
  name: string;
  frames: number;
  /** Frames that drew anything, draws and texels (millions) in the phase. */
  drew: number;
  draws: number;
  texels: number;
}

function phases(mode: ShadowMode, reuse: boolean, perspective: boolean): { phases: PhaseNumbers[]; lookups: number; fresh: number } {
  const list = scripts(perspective);
  const nums = run(mode, reuse, list.flatMap((p) => p.frames));
  const out: PhaseNumbers[] = [];
  let i = 0;
  for (const p of list) {
    const d = nums.draws.slice(i, i + p.frames.length);
    const t = nums.texels.slice(i, i + p.frames.length);
    out.push({ name: p.name, frames: p.frames.length, drew: d.filter((x) => x > 0).length, draws: d.reduce((a, b) => a + b, 0), texels: t.reduce((a, b) => a + b, 0) / 1e6 });
    i += p.frames.length;
  }
  return { phases: out, lookups: nums.lookups, fresh: nums.fresh };
}

const show = (p: PhaseNumbers): string => `${p.name} ${p.drew}/${p.frames} frames ${p.draws} draws ${p.texels.toFixed(1)} Mtexels`;

/** Mode `'single'`: counts off and on, lookups and freshness with `reuse`. */
async function singleCounts(perspective: boolean): Promise<Result> {
  const off = phases('single', false, perspective);
  const on = phases('single', true, perspective);
  const by = (r: typeof off, name: string): PhaseNumbers => r.phases.find((p) => p.name === name)!;
  const problems: string[] = [];
  // Without reuse: a still view draws nothing, every other phase draws the whole map in every frame.
  if (by(off, 'still').drew !== 0) problems.push('off: a still view redraws');
  for (const name of ['moving', 'cells arriving', 'light moving']) {
    const p = by(off, name);
    const expected = name === 'cells arriving' ? p.frames / 2 : p.frames;
    if (p.drew !== expected) problems.push(`off: ${name} drew in ${p.drew} of ${p.frames} frames (${expected} expected)`);
  }
  // With reuse: still draws nothing; moving draws in few frames; arriving cells draw parts only; the light every frame.
  if (by(on, 'still').drew !== 0) problems.push('on: a still view redraws');
  const mv = by(on, 'moving');
  if (mv.drew > mv.frames / 4) problems.push(`on: moving drew in ${mv.drew} of ${mv.frames} frames`);
  const ar = by(on, 'cells arriving');
  const arOff = by(off, 'cells arriving');
  if (ar.drew !== ar.frames / 2 || !(ar.texels < arOff.texels / 4)) problems.push(`on: cells arriving drew ${ar.texels.toFixed(1)} Mtexels in ${ar.drew} frames against ${arOff.texels.toFixed(1)} without reuse`);
  if (by(on, 'light moving').drew !== by(on, 'light moving').frames) problems.push('on: a moving light is not redrawn in every frame');
  if (on.lookups < 2000 || on.fresh < 200) problems.push(`on: too few points checked (${on.lookups} lookups, ${on.fresh} of changed places)`);
  const detail = `off: ${off.phases.map(show).join('; ')} | on: ${on.phases.map(show).join('; ')} | ${on.lookups} lookups where drawn, ${on.fresh} points of changed places drawn in their frame`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}

/** Mode `'snapped'`: arriving cells draw their blocks only with `reuse`, the whole area without; lookups hold. */
async function snappedCounts(): Promise<Result> {
  const off = phases('snapped', false, false);
  const on = phases('snapped', true, false);
  const by = (r: typeof off, name: string): PhaseNumbers => r.phases.find((p) => p.name === name)!;
  const area = (MAP_PX / AREA_BLOCKS) ** 2 * AREA_BLOCKS * AREA_BLOCKS;
  const problems: string[] = [];
  const arOff = by(off, 'cells arriving');
  const ar = by(on, 'cells arriving');
  if (Math.abs(arOff.texels * 1e6 - (arOff.frames / 2) * area) > 1) problems.push(`off: arriving cells drew ${arOff.texels.toFixed(1)} Mtexels, not the whole area each time`);
  if (!(ar.texels < arOff.texels / 4) || ar.drew !== ar.frames / 2) problems.push(`on: arriving cells drew ${ar.texels.toFixed(1)} Mtexels in ${ar.drew} frames`);
  if (by(on, 'moving').texels > by(off, 'moving').texels + 1e-9) problems.push('on: moving drew more than without reuse');
  if (by(on, 'still').drew !== 0) problems.push('on: a still view redraws');
  if (on.lookups < 2000 || on.fresh < 200) problems.push(`on: too few points checked (${on.lookups}, ${on.fresh})`);
  const detail = `off: ${off.phases.map(show).join('; ')} | on: ${on.phases.map(show).join('; ')} | ${on.lookups} lookups where drawn, ${on.fresh} points of changed places drawn in their frame`;
  return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
}


/**
 * The view list after cells come and go, in every shadow mode with `reuse` off and on. A layer holds cells (boxes);
 * the owner names each change as `StreamedWorld` does (`invalidateShadowsIn` of the cell's box, which is
 * `invalidateShadows` without reuse). After every frame the layer's last view cull must be exactly the present cells
 * the view holds, and no cell that left may be drawn in the colour pass.
 */
async function viewListHolds(): Promise<Result> {
  const problems: string[] = [];
  const lines: string[] = [];
  for (const mode of ['single', 'snapped', 'cascades'] as ShadowMode[]) {
    for (const reuse of [false, true]) {
      const log: DeviceLog = { frame: new Float32Array(0), viewport: [0, 0, 0, 0], target: null, clears: 0 };
      const r = new Renderer(recordingDevice(log, new Map()), { palette: new Float32Array(4), shadows: { mapSizePx: MAP_PX, softnessM: 0.9, distanceM: 2500, mode, reuse, reachM: 1500 } });
      type Cell = { name: string; min: Vec3; max: Vec3 };
      const present = new Set<Cell>();
      let viewList: Cell[] = [];
      let drawnGone = 0;
      let colourDraws = 0;
      r.add({
        cull(volume, purpose): number {
          if (purpose === 'view') viewList = [...present].filter((c) => boxInVolume(c, volume));
          return 0;
        },
        draw(ctx): void {
          if (ctx.pass !== 'color') return;
          for (const c of viewList) {
            colourDraws++;
            if (!present.has(c)) drawnGone++;
          }
        },
      });
      r.bounds = { min: [0, 100, 0], max: [12000, 400, 9000] };
      r.lightDirection = [0.5, 0.7, 0.5099];
      const eye = new PerspectiveOrbitRig({ maxDistanceM: 1e5, fovYDeg: 60 }, { state: { target: [3000, 150, 2000], yawDeg: 210, pitchDeg: 8, distance: 60 } });
      eye.width = 1600;
      eye.height = 900;
      const cell = (name: string, x: number, z: number): Cell => ({ name, min: [x, 100, z], max: [x + 64, 400, z + 64] });
      // Along the view: cells a few hundred metres past the target lie in the kept map and the first areas, cells some
      // kilometres on lie beyond the shadows' reach but in the image.
      const dir = (() => {
        const f = eye.axes().forward;
        const l = Math.hypot(f[0], f[2]) || 1;
        return [f[0] / l, f[2] / l];
      })();
      const at = (m: number, side = 0): [number, number] => [eye.target[0] + dir[0]! * m - dir[1]! * side, eye.target[2] + dir[1]! * m + dir[0]! * side];
      const near1 = cell('near 1', ...at(200));
      const near2 = cell('near 2', ...at(400, 60));
      const far1 = cell('far 1', ...at(5000));
      const far2 = cell('far 2', ...at(6500, -300));
      const change = (add: Cell[], drop: Cell[]): void => {
        for (const c of drop) {
          present.delete(c);
          r.invalidateShadowsIn(c.min, c.max);
        }
        for (const c of add) {
          present.add(c);
          r.invalidateShadowsIn(c.min, c.max);
        }
      };
      const script: [string, () => void][] = [
        ['first', () => change([near1], [])],
        ['still', () => {}],
        ['near arrives', () => change([near2], [])],
        ['far arrives', () => change([far1], [])],
        ['still', () => {}],
        ['far arrives, near leaves', () => change([far2], [near2])],
        ['far leaves', () => change([], [far1])],
        ['still', () => {}],
        ['far leaves while the view moves', () => {
          change([], [far2]);
          eye.target = [eye.target[0] + 0.5, 150, eye.target[2]];
        }],
        ['far arrives', () => change([far1], [])],
        ['all leave', () => change([], [near1, far1])],
      ];
      let wrong = 0;
      let first = '';
      let held = 0;
      for (const [name, act] of script) {
        act();
        r.render(eye);
        const want = [...present].filter((c) => boxInVolume(c, eye.cullVolume())).map((c) => c.name).sort().join(', ');
        const got = viewList.map((c) => c.name).sort().join(', ');
        held += want === '' ? 0 : want.split(', ').length;
        if (want !== got) {
          wrong++;
          first ||= `after "${name}" the colour pass holds [${got}], the view holds [${want}]`;
        }
      }
      const tag = `${mode} reuse ${reuse ? 'on' : 'off'}`;
      lines.push(`${tag}: ${script.length} frames, ${held} cells in view in sum, ${wrong} with an old list, ${drawnGone} draws of cells that left (of ${colourDraws})`);
      if (held === 0 || colourDraws === 0) problems.push(`${tag}: vacuous (no cell in view)`);
      if (wrong > 0 || drawnGone > 0) problems.push(`${tag}: ${first || `${drawnGone} draws of cells that left`}`);
    }
  }
  return problems.length ? fail(`${problems.join('; ')} | ${lines.join('; ')}`) : pass(lines.join('; '));
}

/** A caster moves in render space, pauses, returns and leaves. Both its old and new footprint must be fresh. */
async function movingCaster(): Promise<Result> {
  const view = new PerspectiveOrbitRig({ maxDistanceM: 1e5, fovYDeg: 60 },
    { state: { target: [5000, 150, 4000], yawDeg: 30, pitchDeg: 20, distance: 600 } });
  view.width = 1600;
  view.height = 900;
  const a = { min: [4800, 150, 3900] as Vec3, max: [4820, 180, 3920] as Vec3 };
  const b = { min: [5180, 150, 4080] as Vec3, max: [5200, 180, 4100] as Vec3 };
  const path = [a, a, b, b, a, a, null, null];
  for (const mode of ['single', 'snapped'] as const) {
    const result = run(mode, true, path.map((current, i) => r => {
      r.lightDirection = [0.5, 0.7, 0.5099];
      const previous = path[i - 1];
      const changed = previous === current ? [] : [...(previous ? [previous] : []), ...(current ? [current] : [])];
      return { view, points: [a.min, b.min], changed };
    }));
    if (result.fresh !== 6 * 64) return fail(mode + ' expected six complete box checks, got ' + result.fresh);
    for (let i = 0; i < path.length; i++) {
      if (i % 2 === 1 && (result.texels[i] || result.draws[i])) return fail(mode + ' redrew at rest');
      if (i > 0 && i % 2 === 0 && !(result.texels[i]! > 0 && result.texels[i]! < result.texels[0]!)) {
        return fail(mode + ' expected a partial update at step ' + i);
      }
    }
  }
  return pass('old and new bounds refreshed on move, return and removal, zero draws at rest in both modes');
}

/**
 * The shadow settings: the part of the map in use never exceeds the map (a `minMapPx` above `mapSizePx`), the
 * constructor refuses what `setShadows` refuses, and a refused `setShadows` changes nothing and asks for no redraw.
 */
async function shadowSettings(): Promise<Result> {
  const problems: string[] = [];
  const make = (shadows: Record<string, unknown>): Renderer => {
    const log: DeviceLog = { frame: new Float32Array(0), viewport: [0, 0, 0, 0], target: null, clears: 0 };
    return new Renderer(recordingDevice(log, new Map()), { palette: new Float32Array(4), shadows: shadows as never });
  };
  const view = new PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 4000 }, { state: { target: [6000, 200, 4500], yawDeg: 30, pitchDeg: -35, distance: 900 } });
  view.width = 1280;
  view.height = 720;
  const used = (r: Renderer): number => {
    r.bounds = { min: [0, 100, 0], max: [12000, 400, 9000] };
    r.lightDirection = [0.5, 0.7, 0.5099];
    r.add({ draw(): void {} });
    return r.render(view).shadowMapPx;
  };
  for (const reuse of [false, true]) {
    // The default floor of 512 on a map of 256, and a floor raised above the map while running.
    const small = make({ mapSizePx: 256, softnessM: 50, distanceM: 2500, reuse });
    const a = used(small);
    if (!(a > 0 && a <= 256)) problems.push(`reuse ${reuse}: a 256 px map with the default minMapPx uses ${a} px`);
    const big = make({ mapSizePx: 1024, softnessM: 50, distanceM: 2500, reuse });
    big.setShadows({ minMapPx: 8192 });
    const b = used(big);
    if (b !== 1024) problems.push(`reuse ${reuse}: minMapPx 8192 on a 1024 px map uses ${b} px, not 1024`);
  }
  // One validator: every bad value is refused by the constructor and by the setter.
  const bad: Record<string, unknown>[] = [{ softnessM: 0 }, { softnessM: NaN }, { softnessM: Infinity }, { distanceM: 0 }, { distanceM: -1 }, { penumbraTexels: -1 }, { minMapPx: NaN }, { minMapPx: 0 }, { minMapPx: 100.5 }, { polygonOffset: [1] }, { polygonOffset: [1, NaN] }, { polygonOffset: 2 },
    // Values of the wrong type, as a settings file read as JSON may hold them: a mode that does not exist, a number or a
    // flag written as a string (a string compares as a number and is truthy), null.
    { mode: 'singel' }, { mode: 1 }, { mode: null }, { distanceM: '100' }, { distanceM: null }, { reuse: 'false' }, { reuse: 0 }, { softnessM: '1' }, { mapSizePx: '256' }, { cascades: '3' }, { polygonOffset: ['1', 2] }];
  const r = make({ softnessM: 0.12, distanceM: 60 });
  for (const o of bad) {
    const text = JSON.stringify(o, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v));
    let made = false;
    try {
      make(o);
      made = true;
    } catch (e) {
      if (!(e instanceof RangeError)) problems.push(`constructor ${text}: threw ${(e as Error).name}, not a RangeError`);
    }
    if (made) problems.push(`the constructor accepts ${text}`);
    let set = false;
    try {
      r.setShadows(o as never);
      set = true;
    } catch (e) {
      if (!(e instanceof RangeError)) problems.push(`setShadows ${text}: threw ${(e as Error).name}, not a RangeError`);
    }
    if (set) problems.push(`setShadows accepts ${text}`);
  }
  for (const o of [{ mapSizePx: 100.5 }, { mapSizePx: 0 }, { reachM: -5 }, { firstReachM: NaN }]) {
    try {
      make(o);
      problems.push(`the constructor accepts ${JSON.stringify(o)}`);
    } catch {
      // Refused, as it should be.
    }
  }
  // Atomic: a good field beside a bad one is not stored, and the map is not asked to be drawn again.
  const before = JSON.stringify(r.shadows);
  used(r);
  let invalidated = 0;
  const invalidate = r.invalidateShadows.bind(r);
  r.invalidateShadows = (): void => {
    invalidated++;
    invalidate();
  };
  let threw = false;
  try {
    r.setShadows({ softnessM: 0.3, distanceM: 0 });
  } catch {
    threw = true;
  }
  if (!threw || JSON.stringify(r.shadows) !== before || invalidated !== 0) problems.push(`setShadows({ softnessM: 0.3, distanceM: 0 }): threw ${threw}, settings ${JSON.stringify(r.shadows)} (before ${before}), ${invalidated} invalidation(s)`);
  // What is accepted: the values the pages use, Infinity for the reach, and the state read back.
  r.setShadows({ softnessM: 0.12, distanceM: Infinity, penumbraTexels: 3, minMapPx: 256, polygonOffset: [1, 2] });
  r.setShadows(r.shadows);
  const now = r.shadows;
  if (now.softnessM !== 0.12 || now.distanceM !== Infinity || now.penumbraTexels !== 3 || now.minMapPx !== 256 || now.polygonOffset[0] !== 1 || invalidated !== 2) problems.push(`accepted settings read back as ${JSON.stringify(now)} after ${invalidated} invalidation(s)`);
  let fixedThrew = false;
  try {
    r.setShadows({ ...r.shadows, mapSizePx: 2048 });
  } catch {
    fixedThrew = true;
  }
  if (!fixedThrew) problems.push('setShadows accepts a new mapSizePx');
  // A value that is not valid is named before the field is found to be fixed: a RangeError, as everywhere.
  for (const o of [{ ...r.shadows, mapSizePx: 0 }, { ...r.shadows, mode: 'singel' }, { ...r.shadows, reuse: 'true' }]) {
    try {
      r.setShadows(o as never);
      problems.push(`setShadows accepts ${JSON.stringify(o)}`);
    } catch (e) {
      if (!(e instanceof RangeError)) problems.push(`setShadows with the state and a bad fixed field (${JSON.stringify(o)}) threw ${(e as Error).name}: ${(e as Error).message}`);
    }
  }
  // Every mode with its state read back, and the constructor with the whole state of another renderer.
  for (const mode of ['single', 'snapped', 'cascades']) {
    const m = make({ mode, reuse: mode !== 'cascades' });
    try {
      m.setShadows(m.shadows);
      make({ ...m.shadows });
    } catch (e) {
      problems.push(`mode ${mode}: its own state is refused: ${(e as Error).message}`);
    }
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`the part in use stays within the map (floor above the map, both with and without reuse); ${bad.length} bad values refused by the constructor and by setShadows; a refused call changes nothing; the state read back is accepted`);
}

export const SHADOW_REUSE_CASES: [string, () => Promise<Result>, number][] = [
  ['shadow-settings', shadowSettings, 20_000],
  ['shadow-reuse-moving-caster', movingCaster, 30_000],
  ['shadow-reuse-single-ortho', () => singleCounts(false), 30_000],
  ['shadow-reuse-single-perspective', () => singleCounts(true), 30_000],
  ['shadow-reuse-snapped', snappedCounts, 30_000],
  ['shadow-reuse-view-list', viewListHolds, 20_000],
];
