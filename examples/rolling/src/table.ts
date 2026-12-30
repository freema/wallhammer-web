// The table: its surface as a height function, what stands on it, and the meshes of both. What a step of the sphere
// reads (`heightAt`, `baseTagAt`, `resistanceAt`, `slideAt`) computes with + − × ÷ and comparisons only, so a run gives
// the same bits everywhere. Colours are display colours (`toonMaterial` works in them).

import type { MeshData, RGB, Vec3, VertexLayout } from 'wallhammer-web/base';
import { MeshBuilder, box, cylinder, revolve } from 'wallhammer-web/gen-mesh';
import type { VertexFormat } from 'wallhammer-web/gen-mesh';
import type { BoxShape } from 'wallhammer-web/world';

export const HALF_X = 6;
export const HALF_Z = 10;
export const RADIUS_M = 0.2;
export const START = { x: 0, z: 8 };
const RAIL_Y = 0.4;
const BOTTOM_Y = -0.6;

// --- Surface -----------------------------------------------------------------------------------------------------------
export const FELT = 0;
export const SLOW = 1;
export const TAG_NAMES: Readonly<Record<number, string>> = { [-1]: 'air', [FELT]: 'felt', [SLOW]: 'slow patch', 2: 'solid' };
const PATCH = { x0: 1.5, x1: 4.5, z0: -8.5, z1: -6 };
const SINK_M = 0.07;
/** The sphere goes down into the patch over this width; the picture shows an upright edge there. */
const SINK_RIM_M = 0.25;

/** 1 at 0, 0 from ±1 on, smooth; `t2` is the square of the distance. */
const bump = (t2: number): number => (t2 < 1 ? (1 - t2) * (1 - t2) : 0);

/** The surface without the patch: a ridge across the table and a bowl. */
function feltAt(x: number, z: number): number {
  const a = (z - 4) / 1.7;
  const b = x / 5.9;
  const c = (x + 2.7) / 2.2;
  const d = (z + 0.4) / 2.2;
  return 0.36 * bump(a * a) * bump(b * b) - 0.36 * bump(c * c + d * d);
}

export const baseTagAt = (x: number, z: number): number => (x > PATCH.x0 && x < PATCH.x1 && z > PATCH.z0 && z < PATCH.z1 ? SLOW : FELT);
export const resistanceAt = (tag: number): number => (tag === SLOW ? 4 : 0.9);

export function heightAt(x: number, z: number): number {
  if (baseTagAt(x, z) !== SLOW) return feltAt(x, z);
  const t = Math.min(1, Math.min(x - PATCH.x0, PATCH.x1 - x, z - PATCH.z0, PATCH.z1 - z) / SINK_RIM_M);
  return -SINK_M * t * t * (3 - 2 * t);
}

// --- Solids ------------------------------------------------------------------------------------------------------------
const rail = (x: number, z: number, halfX: number, halfZ: number, yawRad = 0): BoxShape => ({ x, z, halfX, halfZ, yawRad, minY: BOTTOM_Y, maxY: RAIL_Y });

/** Four rails round the table, one turned across a corner, and a wall with a gap. */
export const RAILS: readonly BoxShape[] = [
  rail(0, -HALF_Z - 0.15, HALF_X + 0.3, 0.15),
  rail(0, HALF_Z + 0.15, HALF_X + 0.3, 0.15),
  rail(-HALF_X - 0.15, 0, 0.15, HALF_Z),
  rail(HALF_X + 0.15, 0, 0.15, HALF_Z),
  rail(-4.6, -8.6, 2.1, 0.15, Math.PI / 4),
  rail(-3.9, -4, 2.1, 0.12),
  rail(3.9, -4, 2.1, 0.12),
];
export const POSTS: readonly { x: number; z: number; radius: number }[] = [{ x: 2.6, z: 0.2, radius: 0.35 }, { x: -0.6, z: -7, radius: 0.35 }];
export const POST_Y = 0.75;

/** The box that slides to and fro in front of the gap. */
export const SLIDER: BoxShape = { x: 0, z: -3.6, halfX: 0.7, halfZ: 0.2, minY: BOTTOM_Y, maxY: 0.5 };
const SLIDE_M = 1.5;
const SLIDE_STEPS = 300;
/** Where the box is `steps` fixed steps after the start (a fraction of a step for drawing). */
export function slideAt(steps: number): number {
  const k = steps - SLIDE_STEPS * Math.floor(steps / SLIDE_STEPS);
  const half = SLIDE_STEPS / 2;
  return SLIDE_M * (k < half ? (2 * k) / half - 1 : 3 - (2 * k) / half);
}

// --- Meshes ------------------------------------------------------------------------------------------------------------
export const LAYOUT: VertexLayout = {
  stride: 36,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 3, type: 'f32', offset: 12 },
    { name: 'a_color', size: 3, type: 'f32', offset: 24 },
  ],
};
const FORMAT: VertexFormat<RGB> = {
  layout: LAYOUT,
  stride: LAYOUT.stride,
  write(view, offset, p, n, color) {
    for (let k = 0; k < 3; k++) {
      view.setFloat32(offset + k * 4, p[k]!, true);
      view.setFloat32(offset + 12 + k * 4, n[k]!, true);
      view.setFloat32(offset + 24 + k * 4, color[k]!, true);
    }
  },
};
const paint = (hex: string): RGB => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const COLORS = { felt: paint('#6fae5c'), slow: paint('#dcb566'), wood: paint('#b0713f'), post: paint('#e8dcc0'), slider: paint('#4f86c0'), one: paint('#e8453c'), two: paint('#fff6e4') };
const plain = (color: RGB) => (): RGB => color;

/** Everything that stands still, in one mesh. */
export function tableMesh(): MeshData {
  const b = new MeshBuilder<RGB>(FORMAT);
  const step = 0.125;
  const normal = (x: number, z: number): Vec3 => {
    const e = 0.01;
    const n: Vec3 = [feltAt(x - e, z) - feltAt(x + e, z), 2 * e, feltAt(x, z - e) - feltAt(x, z + e)];
    const l = Math.hypot(...n);
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  for (let z = -HALF_Z; z < HALF_Z; z += step) {
    for (let x = -HALF_X; x < HALF_X; x += step) {
      const slow = baseTagAt(x + step / 2, z + step / 2) === SLOW;
      const first = b.vertexCount;
      for (const [u, v] of [[x, z], [x, z + step], [x + step, z + step], [x + step, z]] as const) b.vertex([u, slow ? -SINK_M : feltAt(u, v), v], normal(u, v), slow ? COLORS.slow : COLORS.felt);
      b.quad(first, first + 1, first + 2, first + 3);
    }
  }
  // The upright edges of the sunk patch, facing inwards.
  const { x0, x1, z0, z1 } = PATCH;
  const ring = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const;
  ring.forEach(([ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % 4]!;
    const l = Math.hypot(bx - ax, bz - az);
    const n: Vec3 = [-(bz - az) / l, 0, (bx - ax) / l];
    const first = b.vertexCount;
    for (const p of [[ax, -SINK_M, az], [bx, -SINK_M, bz], [bx, 0, bz], [ax, 0, az]] as Vec3[]) b.vertex(p, n, COLORS.felt);
    b.quad(first, first + 1, first + 2, first + 3);
  });
  for (const r of RAILS) {
    const c = Math.cos(r.yawRad ?? 0);
    const s = Math.sin(r.yawRad ?? 0);
    b.with([c, 0, -s, 0, 1, 0, s, 0, c, r.x, 0, r.z], () => box(b, [-r.halfX, r.minY, -r.halfZ], [r.halfX, r.maxY, r.halfZ], plain(COLORS.wood)));
  }
  for (const p of POSTS) b.with([1, 0, 0, 0, 1, 0, 0, 0, 1, p.x, 0, p.z], () => cylinder(b, p.radius, BOTTOM_Y, POST_Y, plain(COLORS.post), { segments: 32 }));
  return b.build();
}

export function sliderMesh(): MeshData {
  const b = new MeshBuilder<RGB>(FORMAT);
  box(b, [-SLIDER.halfX, SLIDER.minY, -SLIDER.halfZ], [SLIDER.halfX, SLIDER.maxY, SLIDER.halfZ], plain(COLORS.slider));
  return b.build();
}

const SIN_60 = Math.sqrt(0.75);
/** A sphere in two halves of a colour each, so its turning shows. */
export function sphereMesh(radius: number, one: RGB = COLORS.one, two: RGB = COLORS.two): MeshData {
  const b = new MeshBuilder<RGB>(FORMAT);
  // Tilted, so both colours are seen from above before the first launch too.
  b.push([0.5, SIN_60, 0, -SIN_60, 0.5, 0, 0, 0, 1, 0, 0, 0]);
  const n = 10;
  for (const [from, color] of [[-Math.PI / 2, one], [0, two]] as const) {
    const arc = Array.from({ length: n + 1 }, (_, i): [number, number] => {
      const a = from + (i / n) * (Math.PI / 2);
      return [Math.max(0, radius * Math.cos(a)), radius * Math.sin(a)];
    });
    if (from < 0) arc[0]![0] = 0;
    else arc[n]![0] = 0;
    revolve(b, arc, plain(color), { segments: 32, capStart: false, capEnd: false });
  }
  return b.build();
}

/** A dot of the aiming line. */
export const dotMesh = (): MeshData => sphereMesh(0.11, COLORS.two, COLORS.two);
