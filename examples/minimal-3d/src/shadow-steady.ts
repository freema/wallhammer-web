// A small scene for shadows that must hold still: boxes, tree-like casters and thin posts on a flat ground whose world
// origin is 100 km away, under a sun that moves, seen by a camera that stands, turns in place or walks. One box moves
// (a layer of dynamic casters). The page plays by itself; `window.__steady.frame(phase, i)` draws frame `i` of a phase
// for tools/shot/shadow-flicker.mjs, which measures the flicker in the picture.
//
// Address: shadow-steady.html?kind=full&sun=0.125&far=1&phase=still
//   kind     the kind of shadows (`ShadowOptions.kind`): full (default), static, blob or off. Key K goes to the next.
//   texels   `ShadowOptions.lightStepTexels` of the kinds full and static (default: the engine's, 0.35)
//   fade     `ShadowOptions.lightFadeS`, seconds: the blend between the maps of two light directions. Default: the
//            engine's (0.25 for the kinds full and static, none for a mode); 0: off, every step of an area shows at
//            once. Key F switches between the two.
//   shadows  instead of a kind, a shadow mode as before the kinds: cascades, single or snapped, with
//   step     `ShadowOptions.lightStepDeg`, degrees (default 0.1; 0: the map follows the light in every frame)
//   sun      the sun's speed, degrees a second (default 0.125, a day in 48 minutes; 0.5 is four times that)
//   px       the shadow map's size, pixels (default 1024)
//   far      1 (default): the world origin is 100 km from the scene; 0: at the scene
//   phase    what the page plays: still (default), turn, walk, floor, turnfloor, walkfloor (the same three with the
//            sun at rest: what the camera's own motion changes) or fault
//
// The flicker of a phase: the share of the picture's pixels whose brightness moved by more than 8 of 255 from one
// frame to the next and back in the one after (A → B → A). A shadow that moves with its sun, a camera that turns and
// a box that drives move a pixel one way; a shadow edge that is drawn on another texel grid in every frame moves it
// there and back. The phase `fault` is the planted fault: the light turned by ±0.15° in alternate frames, which
// the measurement must see.
import { PerspectiveOrbitRig, definePalette } from 'wallhammer-web';
import { newCornerRays } from 'wallhammer-web/base';
import type { MeshData, Vec3 } from 'wallhammer-web/base';
import { BlobShadowLayer, MeshLayer } from 'wallhammer-web/render';
import type { BlobShadow, ShadowKind, ShadowMode, ShadowOptions } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';
import { glowSlot } from './glow.ts';
import { SOLID_LAYOUT } from './scene.ts';
import { SOLID_MATERIAL } from './shaders.ts';

const DEG = Math.PI / 180;
const params = new URLSearchParams(location.search);
const MODES: readonly ShadowMode[] = ['cascades', 'single', 'snapped'];
const KINDS: readonly ShadowKind[] = ['full', 'static', 'blob', 'off'];
const legacy = MODES.find((m) => m === params.get('shadows')) ?? null;
const kind: ShadowKind | null = legacy ? null : (KINDS.find((k) => k === params.get('kind')) ?? 'full');
const mode: ShadowMode = legacy ?? (kind === 'full' || kind === 'static' ? 'cascades' : 'single');
const num = (name: string, fallback: number): number => {
  const v = Number(params.get(name) ?? NaN);
  return Number.isFinite(v) ? v : fallback;
};
const stepDeg = Math.min(10, Math.max(0, num('step', 0.1)));
const sunDegPerS = num('sun', 0.125);
const stepTexels = params.has('texels') ? Math.min(8, Math.max(0, num('texels', 0.35))) : undefined;
const fadeS = params.has('fade') ? Math.min(5, Math.max(0, num('fade', 0.25))) : undefined;
const far = params.get('far') !== '0';
const mapSizePx = Math.max(256, Math.round(num('px', 1024)));
const PHASES = ['still', 'turn', 'walk', 'floor', 'turnfloor', 'walkfloor', 'fault'] as const;
type Phase = (typeof PHASES)[number];
const shown: Phase = PHASES.find((p) => p === params.get('phase')) ?? 'still';

/** The renderer's shadow options for the address. */
function shadowOptions(): ShadowOptions {
  const step = { ...(stepTexels === undefined ? {} : { lightStepTexels: stepTexels }), ...(fadeS === undefined ? {} : { lightFadeS: fadeS }) };
  // The kinds: areas round the eye from 30 m to 300 m (full), two areas to 150 m with the static casters alone
  // (static), or no map at all (blob, off).
  if (kind === 'full') return { kind, softnessM: 0.3, cascades: 4, firstReachM: 30, reachM: 300, mapSizePx, ...step };
  if (kind === 'static') return { kind, softnessM: 0.3, cascades: 2, firstReachM: 40, reachM: 150, mapSizePx, ...step };
  if (kind) return { kind };
  // Before the kinds. One fitted map over 600 m has texels of about 0.6 m, wider than a post.
  if (mode === 'single') return { mode, softnessM: 0.3, distanceM: 600, mapSizePx, lightStepDeg: stepDeg };
  return { mode, softnessM: 0.3, cascades: 4, firstReachM: 30, reachM: mode === 'cascades' ? 300 : 120, mapSizePx, lightStepDeg: stepDeg, ...(fadeS === undefined ? {} : { lightFadeS: fadeS }) };
}

const canvas = document.querySelector('canvas')!;
const output = document.querySelector('output')!;
const GROUND_M = 400;
const rig = new PerspectiveOrbitRig({ fovYDeg: 55, minDistanceM: 0.5, maxDistanceM: 100 }, { state: { target: [0, 1.6, 0], distance: 6, yawDeg: 20, pitchDeg: 22 } });
const engine = createEngine({
  canvas, background: [0.61, 0.73, 0.83], slots: [glowSlot()], palette: definePalette({ sky: '#9bbbd4' }),
  bounds: { min: [-GROUND_M, -1, -GROUND_M], max: [GROUND_M, 14, GROUND_M] },
  view: rig,
  maxPixelRatio: 1,
  renderer: { shadows: shadowOptions() },
  environment: { mode: 'fixed' },
});
const { renderer } = engine;
// The world's origin is far from everything on the screen, as on a planet whose centre it is.
if (far) renderer.worldOrigin = [40_000, 100_000, -30_000];

/** A stream of numbers in 0..1 from a seed (no time, no `Math.random`). */
function stream(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

/** Flat-shaded solids collected into one mesh. */
class Solids {
  private readonly v: number[] = [];
  private readonly idx: number[] = [];

  tri(a: Vec3, b: Vec3, c: Vec3): void {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    const base = this.v.length / 6;
    for (const p of [a, b, c]) this.v.push(p[0], p[1], p[2], n[0]! / l, n[1]! / l, n[2]! / l);
    this.idx.push(base, base + 1, base + 2);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** A box on the ground at (x, z), turned by `yaw`, from height `y0` to `y1`. */
  box(x: number, z: number, w: number, d: number, y0: number, y1: number, yaw = 0): void {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const at = (px: number, y: number, pz: number): Vec3 => [x + px * c - pz * s, y, z + px * s + pz * c];
    const lo = [at(-w / 2, y0, -d / 2), at(w / 2, y0, -d / 2), at(w / 2, y0, d / 2), at(-w / 2, y0, d / 2)];
    const hi = [at(-w / 2, y1, -d / 2), at(w / 2, y1, -d / 2), at(w / 2, y1, d / 2), at(-w / 2, y1, d / 2)];
    for (let k = 0; k < 4; k++) this.quad(lo[k]!, hi[k]!, hi[(k + 1) % 4]!, lo[(k + 1) % 4]!);
    this.quad(hi[0]!, hi[3]!, hi[2]!, hi[1]!);
    this.quad(lo[0]!, lo[1]!, lo[2]!, lo[3]!);
  }

  /** A crown: two pyramids on a ring of `sides` corners (a faceted spindle). */
  crown(x: number, z: number, y0: number, y1: number, radius: number, sides: number, turn: number): void {
    const mid = y0 + (y1 - y0) * 0.4;
    const ring = Array.from({ length: sides }, (_, k): Vec3 => [x + Math.cos(turn + (k / sides) * 2 * Math.PI) * radius, mid, z + Math.sin(turn + (k / sides) * 2 * Math.PI) * radius]);
    for (let k = 0; k < sides; k++) {
      this.tri(ring[k]!, [x, y1, z], ring[(k + 1) % sides]!);
      this.tri(ring[(k + 1) % sides]!, [x, y0, z], ring[k]!);
    }
  }

  data(): MeshData {
    return { layout: SOLID_LAYOUT, vertices: new Float32Array(this.v), indices: new Uint32Array(this.idx), count: this.idx.length };
  }
}

const material = renderer.material(SOLID_MATERIAL);
const layer = (solids: Solids, albedo: Vec3): MeshLayer => new MeshLayer({ material, mesh: renderer.createMesh(solids.data(), material), uniforms: { u_albedo: { vec3: albedo } } });

const ground = new Solids();
ground.quad([-GROUND_M, 0, -GROUND_M], [-GROUND_M, 0, GROUND_M], [GROUND_M, 0, GROUND_M], [GROUND_M, 0, -GROUND_M]);
const groundLayer = layer(ground, [0.62, 0.68, 0.5]);
// The ground receives shadows and casts none.
groundLayer.passes.delete('shadow');
engine.add(groundLayer);

const rnd = stream(20261220);
/** The discs of the casters that stand (`BlobShadowLayer`): what the kind `blob` shows for them. */
const standing: BlobShadow[] = [];
const boxes = new Solids();
const trunks = new Solids();
const crowns = new Solids();
// Boxes from a crate to a house, round the camera.
for (let k = 0; k < 40; k++) {
  const r = 8 + rnd() * 130;
  const a = rnd() * 2 * Math.PI;
  const big = rnd() < 0.3;
  const w = big ? 4 + rnd() * 5 : 0.6 + rnd() * 1.2;
  const d = big ? 4 + rnd() * 4 : 0.6 + rnd() * 1.2;
  boxes.box(Math.cos(a) * r, Math.sin(a) * r, w, d, 0, big ? 3 + rnd() * 4 : 0.5 + rnd() * 1.2, rnd() * Math.PI);
  standing.push({ position: [Math.cos(a) * r, 0, Math.sin(a) * r], radiusM: Math.hypot(w, d) * 0.62, strength: 0.5 });
}
// A row of thin posts with a rail: casters narrower than a texel of a coarse map.
for (let k = 0; k < 24; k++) boxes.box(-12 + k * 1.5, 9, 0.1, 0.1, 0, 1.3);
boxes.box(5.25, 9, 36, 0.06, 1.1, 1.16);
// Trees: a thin trunk and a faceted crown.
for (let k = 0; k < 260; k++) {
  const r = 5 + Math.sqrt(rnd()) * 150;
  const a = rnd() * 2 * Math.PI;
  const x = Math.cos(a) * r;
  const z = Math.sin(a) * r;
  const h = 4 + rnd() * 6;
  const crown = 1.2 + rnd() * 1.6;
  trunks.box(x, z, 0.3, 0.3, 0, h * 0.45, rnd());
  crowns.crown(x, z, h * 0.35, h, crown, 6, rnd() * 6);
  standing.push({ position: [x, 0, z], radiusM: crown * 1.15, strength: 0.42 });
}
engine.add(layer(boxes, [0.74, 0.72, 0.68]));
engine.add(layer(trunks, [0.42, 0.33, 0.25]));
engine.add(layer(crowns, [0.3, 0.52, 0.28]));

/**
 * The casters that move, one layer of dynamic casters drawn over the kept map of the others: a box that drives in a
 * circle, a figure that walks to and fro, and a bed of thin reeds that sway in the wind (thin things are what drops
 * out between the texels of a coarse map).
 */
class Movers extends MeshLayer {
  readonly shadowCasters = 'dynamic' as const;
  moved = true;

  shadowDirty(): boolean {
    return this.moved;
  }
}
const mover = new Movers({ material, uniforms: { u_albedo: { vec3: [0.85, 0.29, 0.11] } } });
engine.add(mover);
const blobs = new BlobShadowLayer(renderer, { capacity: 512 });
engine.add(blobs);

/** Everything repeats after this many frames, so each frame's mesh is made once and kept. */
const MOVER_FRAMES = 1080;
/** Reeds on a patch 6.6 m wide: along the patch, across it, height, phase of the sway. */
const REEDS: readonly [along: number, across: number, h: number, phase: number][] = Array.from({ length: 36 }, (_, k) => [-3.3 + (k % 12) * 0.55 + rnd() * 0.2, Math.floor(k / 12) * 0.6 + rnd() * 0.2, 1.1 + rnd() * 0.9, rnd() * 6]);
/** Where the standing camera looks, on the ground: the movers are laid out along `AHEAD` and across it (`ASIDE`). */
const EYE: Vec3 = [-4, 2.2, -5];
const AHEAD: [number, number] = [0, 1];
const ASIDE: [number, number] = [1, 0];
const ahead = (along: number, across: number): [number, number] => [EYE[0] + AHEAD[0] * along + ASIDE[0] * across, EYE[2] + AHEAD[1] * along + ASIDE[1] * across];
const moverMeshes = new Map<number, { mesh: ReturnType<typeof renderer.createMesh>; discs: BlobShadow[] }>();
function placeMover(frameNo: number): void {
  const k = ((frameNo % MOVER_FRAMES) + MOVER_FRAMES) % MOVER_FRAMES;
  let m = moverMeshes.get(k);
  if (!m) {
    const turn = (k / MOVER_FRAMES) * 2 * Math.PI;
    const s = new Solids();
    const discs: BlobShadow[] = [];
    // The box on its circle.
    s.box(Math.cos(turn) * 11, Math.sin(turn) * 11, 1.4, 2.4, 0.2, 1.8, turn);
    discs.push({ position: [Math.cos(turn) * 11, 0, Math.sin(turn) * 11], radiusM: 1.7, strength: 0.5, moving: true });
    // The figure: legs, body and head, 1.8 m, walking 12 m to and fro, its legs swinging.
    const [fx, fz] = ahead(12, 2 + 4 * Math.sin(turn * 3));
    const stride = Math.sin(turn * 36) * 0.22;
    s.box(fx + stride, fz - 0.1, 0.16, 0.16, 0, 0.85);
    s.box(fx - stride, fz + 0.1, 0.16, 0.16, 0, 0.85);
    s.box(fx, fz, 0.3, 0.45, 0.85, 1.5);
    s.box(fx, fz, 0.22, 0.22, 1.55, 1.8);
    discs.push({ position: [fx, 0, fz], radiusM: 0.55, strength: 0.5, moving: true });
    // The reeds: thin leaning blades whose tops sway.
    for (const [along, across, h, phase] of REEDS) {
      const [x, z] = ahead(9 + across, along - 6);
      const sway = Math.sin(turn * 9 + phase) * 0.07 * h;
      const a: Vec3 = [x - 0.03, 0, z];
      const b: Vec3 = [x + 0.03, 0, z];
      const c: Vec3 = [x + 0.03 + sway, h, z + sway * 0.4];
      const d: Vec3 = [x - 0.03 + sway, h, z + sway * 0.4];
      s.quad(a, b, c, d);
      s.quad(b, a, d, c);
    }
    const [rx, rz] = ahead(9.6, -6);
    discs.push({ position: [rx, 0, rz], radiusM: 3.6, strength: 0.25, moving: true });
    m = { mesh: renderer.createMesh(s.data(), material), discs };
    moverMeshes.set(k, m);
  }
  mover.mesh = m.mesh;
  mover.moved = true;
  blobs.set([...m.discs, ...standing]);
}

/** Toward the sun after `timeS` seconds: a slanted arc from 16° over the horizon, as a morning sun climbs. */
function toSun(timeS: number): Vec3 {
  const moved = timeS * sunDegPerS * DEG;
  const height = 16 * DEG + moved * 0.6;
  const bearing = 250 * DEG + (moved * 0.8) / Math.cos(height);
  return [Math.cos(height) * Math.cos(bearing), Math.sin(height), Math.cos(height) * Math.sin(bearing)];
}

const rays = newCornerRays();
const eyeOf = (): Vec3 => {
  const o = rig.cornerRays(rays)[0]!.origin;
  return [o[0], o[1], o[2]];
};
/** Moves the orbit's target so that the eye is at `eye`. */
function putEye(eye: Vec3): void {
  const e = eyeOf();
  rig.target = [rig.target[0] + eye[0] - e[0], rig.target[1] + eye[1] - e[1], rig.target[2] + eye[2] - e[2]];
}

const FRAME_S = 1 / 60;
{
  // The direction the camera looks in when it stands, flat on the ground.
  const e = eyeOf();
  const l = Math.hypot(rig.target[0] - e[0], rig.target[2] - e[2]) || 1;
  AHEAD[0] = (rig.target[0] - e[0]) / l;
  AHEAD[1] = (rig.target[2] - e[2]) / l;
  ASIDE[0] = -AHEAD[1];
  ASIDE[1] = AHEAD[0];
}
const YAW0 = 20 * DEG;

/** Frames drawn so far: the clock of the light fade, a sixtieth of a second each, whatever frame of a phase is drawn. */
let drawn = 0;

/** Sets the scene for frame `i` of a phase and draws it. */
function frame(phase: Phase, i: number): void {
  const t = i * FRAME_S;
  renderer.fadeTimeS = drawn++ * FRAME_S;
  let sun = toSun(phase === 'still' || phase === 'turn' || phase === 'walk' ? t : 0);
  if (phase === 'fault') {
    // The planted fault: the light swings by ±0.15° in alternate frames.
    const swing = (i % 2 === 0 ? 0.15 : -0.15) * DEG;
    sun = [sun[0] * Math.cos(swing) - sun[2] * Math.sin(swing), sun[1], sun[0] * Math.sin(swing) + sun[2] * Math.cos(swing)];
  }
  engine.env.setFixedLight(sun);
  rig.yawRad = YAW0 + (phase === 'turn' || phase === 'turnfloor' ? i * 0.4 * DEG : 0);
  // A walk of 5 m/s along a line past the posts.
  putEye(phase === 'walk' || phase === 'walkfloor' ? [EYE[0] + t * 4, EYE[1], EYE[2] + t * 3] : EYE);
  placeMover(i);
  engine.renderNow();
}

/** True while a tool plays frames itself (`__steady.frame`): the page's own play rests. */
let busy = false;

declare global {
  interface Window {
    __steady?: { ready: boolean; phases: readonly Phase[]; hold(on: boolean): void; frame: typeof frame; stats(): typeof renderer.lastStats; settings: { kind: ShadowKind | null; mode: ShadowMode; stepDeg: number; sunDegPerS: number; far: boolean; fadeS: number } };
  }
}
window.__steady = { ready: true, phases: PHASES, hold: (on) => void (busy = on), frame, stats: () => renderer.lastStats, settings: { kind, mode, stepDeg, sunDegPerS, far, fadeS: renderer.shadows.lightFadeS } };

// Links to the other settings, and the page playing its phase.
const links = document.querySelector('#links')!;
const link = (label: string, change: Record<string, string>): string => {
  const p = new URLSearchParams(params);
  for (const k in change) p.set(k, change[k]!);
  return `<a href="?${p.toString()}">${label}</a>`;
};
const fadeNow = renderer.shadows.lightFadeS;
const fadeText = mode === 'single' || kind === 'blob' || kind === 'off' ? '' : fadeNow > 0 ? `, light fade ${fadeNow} s` : ', no light fade';
const what = (kind ? `kind ${kind} (light step ${renderer.shadows.lightStepTexels} texels)` : `mode ${mode}, light step ${stepDeg}°`) + fadeText;
links.innerHTML = `${what}, sun ${sunDegPerS}°/s, origin ${far ? '100 km away' : 'at the scene'}, playing "${shown}" · ` +
  [
    ...KINDS.map((k) => link(`kind ${k}`, { kind: k, shadows: '' })),
    ...MODES.map((m) => link(`mode ${m}`, { shadows: m })),
    link('step 0', { step: '0' }),
    link('step 0.1', { step: '0.1' }),
    link('fade on', { fade: '0.25' }),
    link('fade off', { fade: '0' }),
    link('sun 0.125', { sun: '0.125' }),
    link('sun 0.5', { sun: '0.5' }),
    ...PHASES.map((p) => link(p, { phase: p })),
  ].join(' · ');
// K: the next kind. F: the light fade on or off.
addEventListener('keydown', (e) => {
  if (e.key === 'f' || e.key === 'F') {
    const p = new URLSearchParams(params);
    p.set('fade', fadeNow > 0 ? '0' : '0.25');
    location.search = p.toString();
    return;
  }
  if (e.key !== 'k' && e.key !== 'K') return;
  const p = new URLSearchParams(params);
  p.delete('shadows');
  p.set('kind', KINDS[(KINDS.indexOf(kind ?? 'off') + 1) % KINDS.length]!);
  location.search = p.toString();
});
let played = 0;
function play(): void {
  if (!busy) {
    frame(shown, played++);
    const s = renderer.lastStats;
    if (played % 30 === 0) output.value = `frame ${played} · shadow triangles ${s.shadowTriangles} (dynamic ${s.dynamicShadowTriangles}) · map ${s.shadowMapPx} px · areas in a light fade ${s.shadowFades} · discs ${blobs.shown}`;
  }
  requestAnimationFrame(play);
}
requestAnimationFrame(play);
