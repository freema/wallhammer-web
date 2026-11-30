// The player's flying car: its faceted mesh (a few variants chosen by hash), and its flight, a fixed-step controller
// on the sphere that holds its height near the local up, turns in the local horizon and is pushed out of the ground and
// out of the solid parts of the buildings (solids.ts). The controller is a pure function of its state, the input and
// the time step; frames of any length are cut into steps of 1/120 s and further where the craft is fast, so it never
// moves more than 2 m in one step and cannot pass through a wall.

import type { MeshData } from 'wallhammer-web/base';
import { hashInts, unit } from 'wallhammer-web/gen-core';
import { BLOCK_M } from './blocks.ts';
import type { BlockPlan } from './blocks.ts';
import { blockAt } from './cell.ts';
import { RADIUS_M, blockFrame, planeToWorld } from './layout.ts';
import { pushOut, solidsNear } from './solids.ts';
import type { SolidBox } from './solids.ts';

type V3 = [number, number, number];

// --- Mesh ------------------------------------------------------------------------------------------------------------

/** a_pos (craft metres: x across (the left side once placed, craftMeshBasis), y up, z forward), a_normal (×127), a_color (rgb, a: share of light it gives). */
export const CRAFT_LAYOUT = {
  stride: 20,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 4, type: 'i8', normalized: true, offset: 12 },
    { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
  ],
} as const;
export const CRAFT_ATTRIBS = { a_pos: 0, a_normal: 1, a_color: 2 } as const;
/** How many variants the craft has. */
export const CRAFT_VARIANTS = 4;

type Rgba = [number, number, number, number];

class TriWriter {
  readonly data: number[] = [];
  count = 0;
  /** A convex part's triangle, turned to face away from the part's centre `c`. */
  tri(a: V3, b: V3, d: V3, col: Rgba, c: V3): void {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let n: V3 = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const l = Math.hypot(...n);
    if (l < 1e-9) return;
    n = [n[0] / l, n[1] / l, n[2] / l];
    const m = [(a[0] + b[0] + d[0]) / 3 - c[0], (a[1] + b[1] + d[1]) / 3 - c[1], (a[2] + b[2] + d[2]) / 3 - c[2]];
    const flip = n[0] * m[0]! + n[1] * m[1]! + n[2] * m[2]! < 0;
    const order = flip ? [a, d, b] : [a, b, d];
    if (flip) n = [-n[0], -n[1], -n[2]];
    for (const p of order) this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], ...col);
    this.count += 3;
  }
  quad(a: V3, b: V3, d: V3, e: V3, col: Rgba, c: V3): void {
    this.tri(a, b, d, col, c);
    this.tri(a, d, e, col, c);
  }
  /** A box from its two corners (light-giving faces: `glow` per face index −x, +x, −y, +y, −z, +z). */
  box(lo: V3, hi: V3, col: Rgba, glow: (Rgba | null)[] = []): void {
    const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const P = (x: number, y: number, z: number): V3 => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
    const faces: [V3, V3, V3, V3][] = [
      [P(0, 0, 0), P(0, 1, 0), P(0, 1, 1), P(0, 0, 1)],
      [P(1, 0, 0), P(1, 0, 1), P(1, 1, 1), P(1, 1, 0)],
      [P(0, 0, 0), P(0, 0, 1), P(1, 0, 1), P(1, 0, 0)],
      [P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1)],
      [P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0)],
      [P(0, 0, 1), P(0, 1, 1), P(1, 1, 1), P(1, 0, 1)],
    ];
    faces.forEach((f, i) => this.quad(f[0], f[1], f[2], f[3], glow[i] ?? col, c));
  }
  /** A loft through sections (each a closed ring at a z), with both ends closed. */
  loft(rings: V3[][], col: Rgba, endCols: [Rgba | null, Rgba | null] = [null, null]): void {
    const all = rings.flat();
    const c: V3 = [0, 0, 0];
    for (const p of all) for (let k = 0; k < 3; k++) c[k] = c[k]! + p[k]! / all.length;
    for (let s = 0; s + 1 < rings.length; s++) {
      const a = rings[s]!;
      const b = rings[s + 1]!;
      for (let i = 0; i < a.length; i++) {
        const j = (i + 1) % a.length;
        this.quad(a[i]!, a[j]!, b[j]!, b[i]!, col, c);
      }
    }
    for (const [ring, ec] of [[rings[0]!, endCols[0]], [rings[rings.length - 1]!, endCols[1]]] as const) {
      for (let i = 1; i + 1 < ring.length; i++) this.tri(ring[0]!, ring[i]!, ring[i + 1]!, ec ?? col, c);
    }
  }
  mesh(): MeshData {
    const n = this.count;
    const buf = new ArrayBuffer(n * 20);
    const f = new Float32Array(buf);
    const i8 = new Int8Array(buf);
    const u8 = new Uint8Array(buf);
    for (let v = 0; v < n; v++) {
      const d = this.data.slice(v * 10, v * 10 + 10);
      f[v * 5] = d[0]!;
      f[v * 5 + 1] = d[1]!;
      f[v * 5 + 2] = d[2]!;
      i8[v * 20 + 12] = Math.round(d[3]! * 127);
      i8[v * 20 + 13] = Math.round(d[4]! * 127);
      i8[v * 20 + 14] = Math.round(d[5]! * 127);
      for (let k = 0; k < 4; k++) u8[v * 20 + 16 + k] = Math.round(Math.max(0, Math.min(1, d[6 + k]!)) * 255);
    }
    const indices = new Uint16Array(n);
    for (let i = 0; i < n; i++) indices[i] = i;
    return { layout: CRAFT_LAYOUT as unknown as MeshData['layout'], vertices: u8, indices, count: n };
  }
}

const NEON: Rgba[] = [
  [1, 0.15, 0.6, 1],
  [0.1, 0.85, 1, 1],
  [1, 0.55, 0.1, 1],
  [0.6, 0.3, 1, 1],
];

/** A ring of six corners across the body at z: width w, height h, raised by y. */
function ring(z: number, w: number, h: number, y: number): V3[] {
  return [
    [-w / 2, y, z],
    [-w * 0.36, y - h * 0.4, z],
    [w * 0.36, y - h * 0.4, z],
    [w / 2, y, z],
    [w * 0.32, y + h * 0.6, z],
    [-w * 0.32, y + h * 0.6, z],
  ];
}

/**
 * Emission byte that marks a thruster's mouth: the shader scales its light with the thrust (`u_craftThrust`). Any
 * other alpha is the share of light a face gives.
 */
export const THRUSTER_ALPHA = 254 / 255;

/** The layout of the craft's parts: what the mesh and the thruster plumes share. */
function craftShape(seed: number, k: number): { r: (n: number) => number; len: number; wid: number; four: boolean; pods: { x: number; pw: number }[] } {
  const r = (n: number): number => unit(hashInts(seed, 0x0c4a, k, n));
  const len = 4.8 + 1.4 * r(1);
  const wid = 1.8 + 0.5 * r(2);
  const four = r(6) < 0.35;
  const pods = (four ? [-1, -0.45, 0.45, 1] : [-1, 1]).map((s) => ({ x: s * (wid / 2 + (four ? 0.2 : 0.35)), pw: four ? 0.22 : 0.32 }));
  return { r, len, wid, four, pods };
}

/**
 * The craft's mesh: variant `k` of the seed (0 ≤ k < CRAFT_VARIANTS), about 5.5 m long. A light two-tone hull (so the
 * faceted silhouette reads against the dark street), a lit canopy, head and tail lights, thruster mouths, landing
 * lights under the nose and the tail, the neon strips.
 */
export function craftMesh(seed: number, k: number): MeshData {
  const { r, len, wid, four, pods } = craftShape(seed, k);
  const shade = 0.3 + 0.18 * r(3);
  const tint = r(4);
  const body: Rgba = [shade * (1 + 0.25 * tint), shade, shade * (1.12 - 0.2 * tint), 0];
  const trim: Rgba = [body[0] * 0.45, body[1] * 0.45, body[2] * 0.5, 0];
  const neon = NEON[Math.floor(r(5) * NEON.length) % NEON.length]!;
  // The canopy: dark glass with the cabin's own light behind it.
  const glass: Rgba = [0.18, 0.32, 0.42, 0.35];
  const head: Rgba = [1, 0.95, 0.85, 1];
  const tail: Rgba = [1, 0.08, 0.05, 1];
  const engine: Rgba = [neon[0] * 0.5 + 0.45, neon[1] * 0.5 + 0.45, neon[2] * 0.5 + 0.5, THRUSTER_ALPHA];
  const landing: Rgba = [1, 0.97, 0.9, 1];
  const w = new TriWriter();
  const z0 = -len / 2;
  const z1 = len / 2;
  // The body, tapering to the nose; its rear end gives the tail light, its nose the head light.
  w.loft([ring(z0, wid * 0.85, 0.7, 0.55), ring(z0 + len * 0.3, wid, 0.9, 0.6), ring(z0 + len * 0.7, wid * 0.95, 0.75, 0.58), ring(z1, wid * 0.45, 0.35, 0.5)], body, [tail, head]);
  // A darker keel under the body, so the hull reads in two tones.
  w.loft([ring(z0 + len * 0.08, wid * 0.7, 0.3, 0.3), ring(z0 + len * 0.5, wid * 0.8, 0.32, 0.32), ring(z1 - len * 0.12, wid * 0.45, 0.22, 0.34)], trim);
  // The cabin.
  w.loft([ring(z0 + len * 0.25, wid * 0.7, 0.55, 1.05), ring(z0 + len * 0.5, wid * 0.72, 0.6, 1.1), ring(z0 + len * 0.68, wid * 0.5, 0.3, 1.0)], glass);
  // Thrusters: two pods (or four small ones), their mouths glowing with the thrust.
  for (const { x, pw } of pods) w.box([x - pw, 0.3, z0 - 0.1], [x + pw, 0.75, z0 + len * (four ? 0.35 : 0.45)], trim, [null, null, null, null, engine, null]);
  // Landing lights under the nose and the tail.
  for (const z of [z1 - len * 0.2, z0 + len * 0.15]) w.box([-0.25, 0.08, z - 0.15], [0.25, 0.14, z + 0.15], landing);
  // The neon under the body, and a strip along each side.
  w.box([-wid * 0.3, 0.12, z0 + len * 0.15], [wid * 0.3, 0.2, z1 - len * 0.2], neon);
  for (const s of [-1, 1]) w.box([s * wid * 0.5 - 0.03, 0.6, z0 + len * 0.1], [s * wid * 0.5 + 0.03, 0.66, z1 - len * 0.25], neon);
  return w.mesh();
}

/** Plume layout: a_pos (craft metres at the mouth), a_plume (x across −1…1, y along 0…1 from the mouth), a_color. */
export const PLUME_LAYOUT = {
  stride: 24,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_plume', size: 2, type: 'f32', offset: 12 },
    { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 20 },
  ],
} as const;
export const PLUME_ATTRIBS = { a_pos: 0, a_plume: 1, a_color: 2 } as const;

/**
 * The thruster plumes of variant `k`: per pod two crossed quads behind its mouth, one flat and one upright. The
 * shader stretches them backward with the thrust and fades them along and across.
 */
export function craftPlumeMesh(seed: number, k: number): MeshData {
  const { len, pods } = craftShape(seed, k);
  const neon = NEON[Math.floor(unit(hashInts(seed, 0x0c4a, k, 5)) * NEON.length) % NEON.length]!;
  const z = -len / 2 - 0.1;
  const verts: number[] = [];
  const idx: number[] = [];
  let n = 0;
  for (const { x, pw } of pods) {
    for (const flat of [true, false]) {
      for (const [a, b] of [[-1, 0], [1, 0], [1, 1], [-1, 1]] as const) {
        verts.push(flat ? x + a * pw * 1.2 : x, flat ? 0.52 : 0.52 + a * pw * 1.2, z, a, b);
      }
      idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
      n += 4;
    }
  }
  const buf = new ArrayBuffer(n * 24);
  const f = new Float32Array(buf);
  const u8 = new Uint8Array(buf);
  for (let v = 0; v < n; v++) {
    for (let c = 0; c < 5; c++) f[v * 6 + c] = verts[v * 5 + c]!;
    u8[v * 24 + 20] = Math.round((neon[0] * 0.5 + 0.5) * 255);
    u8[v * 24 + 21] = Math.round((neon[1] * 0.5 + 0.5) * 255);
    u8[v * 24 + 22] = Math.round((neon[2] * 0.5 + 0.5) * 255);
    u8[v * 24 + 23] = 255;
  }
  return { layout: PLUME_LAYOUT as unknown as MeshData['layout'], vertices: u8, indices: Uint16Array.from(idx), count: idx.length };
}

// --- Flight ------------------------------------------------------------------------------------------------------------

export interface CraftInput {
  /** −1 brake and back, 0 coast, 1 full thrust. */
  thrust: number;
  /** −1 left, 1 right. */
  turn: number;
  /** −1 down, 1 up; 0 holds the height. */
  climb: number;
  boost: boolean;
}

export interface CraftState {
  /** World position, metres from the planet's centre. */
  pos: V3;
  /** Unit heading in the local horizon. */
  fwd: V3;
  /** Speed along the heading and up, m/s. */
  speed: number;
  vUp: number;
  /** Bank (radians, positive to the right) and nose pitch (radians, positive up), for the look. */
  bank: number;
  pitch: number;
  /** Time left over from the last fixed step, seconds. */
  carry: number;
}

/** Radius of the ball the craft collides as, metres. */
export const CRAFT_RADIUS_M = 2.6;
const STEP_S = 1 / 120;
const MIN_HEIGHT_M = 1.5;

const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Top speed at a height: 70 m/s between the towers, 260 m/s above the roofs; the boost more than doubles it. */
export function craftTopSpeed(heightM: number, boost: boolean): number {
  return (70 + 190 * smooth(120, 500, heightM)) * (boost ? 2.2 : 1);
}

/** Where the craft is in the block grid: face, plane metres (x along v, z along u) and the height. */
export function craftPlane(pos: V3): { face: number; X: number; y: number; Z: number } {
  const d = norm(pos);
  const { face, bv, bu } = blockAt(d);
  return { face, X: bv * BLOCK_M, y: Math.hypot(pos[0], pos[1], pos[2]) - RADIUS_M, Z: bu * BLOCK_M };
}

/** The solids round the craft, kept while it stays within 32 m of where they were gathered. */
export class SolidCache {
  private key = '';
  boxes: SolidBox[] = [];
  private readonly seed: number;
  private readonly plan: (face: number, bi: number, bj: number) => BlockPlan;
  constructor(seed: number, plan: (face: number, bi: number, bj: number) => BlockPlan) {
    this.seed = seed;
    this.plan = plan;
  }
  at(face: number, X: number, Z: number): SolidBox[] {
    const k = `${face},${Math.floor(X / 32)},${Math.floor(Z / 32)}`;
    if (k !== this.key) {
      this.key = k;
      this.boxes = solidsNear(this.seed, face, X, Z, 72, this.plan);
    }
    return this.boxes;
  }
}

/** One fixed step of `h` seconds. */
function step(s: CraftState, input: CraftInput, h: number, solids: SolidCache): { hit: boolean } {
  let up = norm(s.pos);
  const height = Math.hypot(...s.pos) - RADIUS_M;
  const top = craftTopSpeed(height, input.boost);
  // Turn in the local horizon.
  const right = norm(cross(s.fwd, up));
  const a = input.turn * 1.5 * h;
  s.fwd = norm([s.fwd[0] * Math.cos(a) + right[0] * Math.sin(a), s.fwd[1] * Math.cos(a) + right[1] * Math.sin(a), s.fwd[2] * Math.cos(a) + right[2] * Math.sin(a)]);
  // Speed toward what the thrust asks, slower to coast down; height held unless climbing.
  const want = input.thrust > 0 ? input.thrust * top : input.thrust < 0 ? -0.25 * top * -input.thrust : s.speed * 0.6;
  s.speed += (want - s.speed) * (1 - Math.exp(-h * (input.thrust !== 0 ? 0.9 : 0.25)));
  const vWant = input.climb * (12 + 0.35 * top);
  s.vUp += (vWant - s.vUp) * (1 - Math.exp(-h * 2.5));
  // Move in pieces of at most 2 m: a wall is thicker than that. Each piece moves along the horizon at the craft's
  // speed and sets the radius from the climb alone (a straight tangent step would raise the craft: level flight
  // keeps its height), then takes the heading into the horizon of the new place. After a contact the velocity of the
  // following pieces is the slid one; a place the push-out cannot clear (wedged between two boxes) falls back to the
  // last clear place.
  const speed0 = Math.hypot(s.speed, s.vUp);
  const pieces = Math.max(1, Math.min(64, Math.ceil((speed0 * h) / 2)));
  const dh = h / pieces;
  let hit = false;
  let clear: V3 = [...s.pos];
  for (let k = 0; k < pieces; k++) {
    const r1 = Math.hypot(...s.pos) + s.vUp * dh;
    const moved: V3 = [s.pos[0] + s.fwd[0] * s.speed * dh, s.pos[1] + s.fwd[1] * s.speed * dh, s.pos[2] + s.fwd[2] * s.speed * dh];
    const ml = Math.hypot(...moved);
    s.pos = [(moved[0] / ml) * r1, (moved[1] / ml) * r1, (moved[2] / ml) * r1];
    up = norm(s.pos);
    const d0 = dot(s.fwd, up);
    s.fwd = norm([s.fwd[0] - up[0] * d0, s.fwd[1] - up[1] * d0, s.fwd[2] - up[2] * d0]);
    const pl = craftPlane(s.pos);
    const p: V3 = [pl.X, Math.max(pl.y, MIN_HEIGHT_M), pl.Z];
    const groundHit = pl.y < MIN_HEIGHT_M;
    const boxes = solids.at(pl.face, pl.X, pl.Z);
    const res = pushOut(boxes, p, CRAFT_RADIUS_M);
    if (groundHit || res.moved) {
      if (res.moved && pushOut(boxes, [p[0], p[1], p[2]], CRAFT_RADIUS_M * 0.98).moved) {
        // Still inside something after the push-out: back to the last clear place, most of the speed gone.
        s.pos = clear;
        s.speed *= 0.3;
        s.vUp = 0;
        hit = true;
        continue;
      }
      s.pos = planeToWorld(pl.face, p[0], p[1], p[2]);
      up = norm(s.pos);
      if (groundHit) s.vUp = Math.max(0, s.vUp);
      if (res.moved) {
        // The contact's normal in the world, by the frame of the block it is in; the velocity into it goes.
        const f = blockFrame(pl.face, Math.max(0, Math.min(255, Math.floor(p[0] / BLOCK_M))), Math.max(0, Math.min(255, Math.floor(p[2] / BLOCK_M))));
        const n = norm([res.normal[0] * f.x[0] + res.normal[1] * f.up[0] + res.normal[2] * f.z[0], res.normal[0] * f.x[1] + res.normal[1] * f.up[1] + res.normal[2] * f.z[1], res.normal[0] * f.x[2] + res.normal[1] * f.up[2] + res.normal[2] * f.z[2]]);
        const vv: V3 = [s.fwd[0] * s.speed + up[0] * s.vUp, s.fwd[1] * s.speed + up[1] * s.vUp, s.fwd[2] * s.speed + up[2] * s.vUp];
        const into = dot(vv, n);
        if (into < 0) {
          const slid: V3 = [vv[0] - n[0] * into, vv[1] - n[1] * into, vv[2] - n[2] * into];
          s.vUp = dot(slid, up);
          s.speed = dot(slid, s.fwd) * 0.7;
        }
        hit = true;
      }
      const d1 = dot(s.fwd, up);
      s.fwd = norm([s.fwd[0] - up[0] * d1, s.fwd[1] - up[1] * d1, s.fwd[2] - up[2] * d1]);
    }
    clear = [...s.pos];
  }
  // The look: bank into the turn, nose with the climb.
  s.bank += (input.turn * (0.25 + 0.35 * Math.min(1, Math.abs(s.speed) / 80)) - s.bank) * (1 - Math.exp(-h * 4));
  // The nose dips a little under thrust (more with the boost) and lifts when braking.
  const lean = -0.07 * input.thrust * (input.boost ? 1.6 : 1);
  s.pitch += (Math.atan2(s.vUp, Math.max(15, Math.abs(s.speed))) * 0.8 + lean - s.pitch) * (1 - Math.exp(-h * 4));
  return { hit };
}

/** Advances the craft by `dt` seconds of real time (cut into fixed steps; at most 0.1 s per call). */
export function advanceCraft(s: CraftState, input: CraftInput, dt: number, solids: SolidCache): { hit: boolean } {
  s.carry += Math.min(0.1, Math.max(0, dt));
  let hit = false;
  while (s.carry >= STEP_S) {
    s.carry -= STEP_S;
    if (step(s, input, STEP_S, solids).hit) hit = true;
  }
  return { hit };
}

/** The craft's axes for drawing: right, up and forward with its bank and pitch. */
export function craftAxes(s: CraftState): { right: V3; up: V3; fwd: V3 } {
  const u0 = norm(s.pos);
  const r0 = norm(cross(s.fwd, u0));
  const cp = Math.cos(s.pitch);
  const sp = Math.sin(s.pitch);
  const fwd: V3 = [s.fwd[0] * cp + u0[0] * sp, s.fwd[1] * cp + u0[1] * sp, s.fwd[2] * cp + u0[2] * sp];
  const up1 = norm(cross(r0, fwd));
  const cb = Math.cos(s.bank);
  const sb = Math.sin(s.bank);
  return {
    right: [r0[0] * cb - up1[0] * sb, r0[1] * cb - up1[1] * sb, r0[2] * cb - up1[2] * sb],
    up: [up1[0] * cb + r0[0] * sb, up1[1] * cb + r0[1] * sb, up1[2] * cb + r0[2] * sb],
    fwd,
  };
}

/**
 * The columns that place the craft's mesh in the world: mesh x, y, z (z the nose). The world is right-handed, so
 * right × up points backward; the mesh's x therefore goes to the craft's left, which keeps the determinant +1 and the
 * triangles' winding (and with it back-face culling) as written. The mesh is symmetric across x.
 */
export function craftMeshBasis(s: CraftState): { x: V3; y: V3; z: V3 } {
  const a = craftAxes(s);
  return { x: [-a.right[0], -a.right[1], -a.right[2]], y: a.up, z: a.fwd };
}

/** Heading in degrees from the planet's north (the +y pole), clockwise. */
export function craftHeadingDeg(s: CraftState): number {
  const up = norm(s.pos);
  const east = norm(cross([0, 1, 0], up));
  const north = cross(up, east);
  const h = (Math.atan2(dot(s.fwd, east), dot(s.fwd, north)) * 180) / Math.PI;
  return (h + 360) % 360;
}
