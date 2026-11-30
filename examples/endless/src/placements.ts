// Affine placements of one registered mesh (affine=1 in the hash, off by default): the cells of `generateCell` plus,
// on a fixed 512 m world grid, a placement of one faceted marker, each with its own 3 × 4 affine transform (a turn
// about up, a small lean, a scale that differs along each axis, every fourth one mirrored). The mesh is registered
// once as the archetype `PLACEMENT_ARCHETYPE`; a cell carries only one instance row per placement in its batch
// (`PLACEMENT_LAYOUT`, the 16 floats of the render module's instance-set record: the matrix column by column, then a
// tint and a variant) and a stable 64-bit id per placement. Pure and free of DOM and WebGL, so the cell workers run it.
//
// The rules of the placements:
//   - the anchor is a grid point; the placement belongs to the cell that contains it, its id is a hash of (seed,
//     anchor), so every level that shows it (levels 6 to 9) holds the same id and the same transform in world space;
//   - the translation is relative to the owning cell's origin (`u_cellOffset` adds the rest on the GPU);
//   - the cell's bounds hold all eight transformed corners of the mesh's box;
//   - a mirrored placement (negative determinant) reverses the winding of its triangles: the material draws both faces
//     (`cull: 'none'`, colour and shadow pass) and `instanceNormal` keeps the normal pointing out; a transform with a
//     determinant near zero is never made;
//   - only `Math.sqrt`, `Math.floor` and arithmetic enter the output, as in terrain.ts.
//
// A changed mesh is a new archetype name (the `-v1` suffix): the cells name what they draw, the registry holds it.

import type { MeshData, VertexLayout } from 'wallhammer-web/base';
import { hashInts, unit } from 'wallhammer-web/gen-core';
import type { CellContent, CellId, CellInstances } from 'wallhammer-web/gen-core';
import { SHAPE_LAYOUT } from './shapes.ts';
import { SHAPE, generateCell, groundHeight } from './terrain.ts';

/** The registered mesh's name in the cells. A new mesh gets a new name. */
export const PLACEMENT_ARCHETYPE = 'marker-v1';
/** The world grid of the anchors, in metres: one anchor per cell of level 7. */
export const PLACEMENT_GRID_M = 512;
/** Coarsest level that holds placements (a cell of level 6 holds four). */
export const PLACEMENT_MIN_LEVEL = 6;
/** Distance up to which the mesh is drawn. */
export const PLACEMENT_MAX_DISTANCE_M = 6000;
/** Rule id in the hashes of the placements. */
const RULE = 0x51;

/**
 * One placement row: the 3 × 4 matrix as three vec4 (linear part column by column, then the translation), then the
 * tint (rgb) and the variant. The same record as the render module's `INSTANCE_SET_LAYOUT` (the example's verify
 * script checks that), declared here so the generator needs no renderer.
 */
export const PLACEMENT_LAYOUT: VertexLayout = {
  stride: 64,
  attribs: [
    { name: 'i_m0', size: 4, type: 'f32', offset: 0 },
    { name: 'i_m1', size: 4, type: 'f32', offset: 16 },
    { name: 'i_m2', size: 4, type: 'f32', offset: 32 },
    { name: 'i_extra', size: 4, type: 'f32', offset: 48 },
  ],
};
/** Floats of one placement row. */
export const PLACEMENT_FLOATS = PLACEMENT_LAYOUT.stride / 4;

type P = [number, number, number];

/** The box of the marker mesh in its own coordinates (base at y = 0, top at y = 1). */
export const PLACEMENT_MESH_BOX: { min: P; max: P } = { min: [-1, 0, -1], max: [1, 1, 1] };

/**
 * The marker: a faceted spire of seven sides, wide at the foot, turned half a side at its waist, a point on top and a
 * floor below; flat-shaded triangles, counter-clockwise seen from outside, closed. `SHAPE_LAYOUT` (position, normal).
 */
export function placementMesh(): MeshData {
  const n = 7;
  const ring = (r: number, y: number, half: number): P[] =>
    Array.from({ length: n }, (_, k) => {
      // Corners of a regular heptagon from the rotation by one side, with square roots only (no cos or sin).
      return heptagon(k, half).map((v, i) => (i === 1 ? y : v * r)) as P;
    });
  const foot = ring(1, 0, 0);
  const waist = ring(0.72, 0.55, 0.5);
  const top: P = [0, 1, 0];
  const v: number[] = [];
  // Each triangle is turned to face away from a point on the axis inside the spire.
  const inside: P = [0, 0.4, 0];
  const tri = (a: P, b0: P, c0: P): void => {
    let b = b0;
    let c = c0;
    const normal = (): P => {
      const e1: P = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2: P = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      return [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    };
    let nv = normal();
    const m: P = [(a[0] + b[0] + c[0]) / 3 - inside[0], (a[1] + b[1] + c[1]) / 3 - inside[1], (a[2] + b[2] + c[2]) / 3 - inside[2]];
    if (m[0] * nv[0] + m[1] * nv[1] + m[2] * nv[2] < 0) {
      [b, c] = [c, b];
      nv = normal();
    }
    const l = Math.sqrt(nv[0] * nv[0] + nv[1] * nv[1] + nv[2] * nv[2]) || 1;
    for (const p of [a, b, c]) v.push(p[0], p[1], p[2], nv[0] / l, nv[1] / l, nv[2] / l);
  };
  for (let k = 0; k < n; k++) {
    const k1 = (k + 1) % n;
    // Foot to waist: the waist is turned half a side, so each side is three triangles.
    tri(foot[k]!, waist[k]!, foot[k1]!);
    tri(foot[k1]!, waist[k]!, waist[k1]!);
    tri(waist[k]!, top, waist[k1]!);
    tri(foot[k]!, foot[k1]!, [0, 0, 0]);
  }
  const vertices = Float32Array.from(v);
  return { layout: SHAPE_LAYOUT, vertices, indices: null, count: vertices.length / 6 };
}

/** Corner `k` (turned on by half a side when `half` > 0) of a regular heptagon of radius 1 in the x–z plane. */
function heptagon(k: number, half: number): P {
  // Repeated turns by a fourteenth of a circle; its cosine and sine are written out, so no cos or sin is called.
  const c = 0.9009688679024191; // cos(2π / 14)
  const s = 0.4338837391175581; // sin(2π / 14)
  let x = 1;
  let z = 0;
  for (let i = 0; i < 2 * k + (half > 0 ? 1 : 0); i++) {
    const nx = x * c + z * s;
    z = -x * s + z * c;
    x = nx;
  }
  return [x, 0, z];
}

/** One placement as the generator makes it: its id, the matrix (12 numbers, cell-local translation), tint and variant. */
export interface Placement {
  ids: [number, number];
  matrix: number[];
  extra: [number, number, number, number];
}

/** The placements whose anchor lies in `cell`, in a fixed order. Empty below `PLACEMENT_MIN_LEVEL`. */
export function cellPlacements(seed: number, cell: CellId): Placement[] {
  if (cell.level < PLACEMENT_MIN_LEVEL) return [];
  const size = SHAPE.edgeM(cell.level);
  const o = SHAPE.origin(cell);
  const g = PLACEMENT_GRID_M;
  const out: Placement[] = [];
  for (let j = Math.ceil(o[2] / g); j * g < o[2] + size; j++) {
    for (let i = Math.ceil(o[0] / g); i * g < o[0] + size; i++) {
      const r = (k: number): number => unit(hashInts(seed, RULE, i, j, k));
      const x = (i + 0.2 + 0.6 * r(1)) * g;
      const z = (j + 0.2 + 0.6 * r(2)) * g;
      // A turn about up from a direction in the plane (normalised with a square root), a lean about x of up to 4°.
      const dx = r(3) - 0.5;
      const dz = r(4) - 0.5;
      const dl = Math.sqrt(dx * dx + dz * dz) || 1;
      const cy = dx / dl;
      const sy = dz / dl;
      const sl = 0.14 * (r(5) - 0.5);
      const cl = Math.sqrt(1 - sl * sl);
      // Scale: width, height, depth all different; every fourth placement is mirrored along its width.
      const mirror = (hashInts(seed, RULE, i, j, 6) & 3) === 0 ? -1 : 1;
      const sx = (5 + 6 * r(7)) * mirror;
      const sh = 18 + 40 * r(8);
      const sz = 4 + 4 * r(9);
      // M = Turn(y) · Lean(x) · Scale; columns of the linear part.
      // Lean(x): [1,0,0], [0,cl,sl], [0,-sl,cl]. Turn(y): x → (cy,0,-sy), y → y, z → (sy,0,cy).
      const turn = (v: P): P => [cy * v[0] + sy * v[2], v[1], -sy * v[0] + cy * v[2]];
      const c0 = turn([sx, 0, 0]);
      const c1 = turn([0, cl * sh, sl * sh]);
      const c2 = turn([0, -sl * sz, cl * sz]);
      const ground = Math.max(0, groundHeight(seed, x, z));
      // Sunk by a sixth of its width, so a coarse level's surface does not leave it floating.
      const y = ground - Math.abs(sx) / 6;
      const matrix = [...c0, ...c1, ...c2, x - o[0], y, z - o[2]].map(Math.fround);
      const tone = 0.55 + 0.3 * r(10);
      out.push({ ids: [hashInts(seed, 0x1d, RULE, i, j), hashInts(seed, 0x2d, RULE, i, j)], matrix, extra: [Math.fround(tone * 0.92), Math.fround(tone * 0.86), Math.fround(tone * 0.8), mirror < 0 ? 1 : 0] });
    }
  }
  return out;
}

/** The eight corners of `box` through the affine `m` (12 numbers), as the box that holds them. */
export function affineBox(m: ArrayLike<number>, box: { min: P; max: P }): { min: P; max: P } {
  const min: P = [Infinity, Infinity, Infinity];
  const max: P = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 8; k++) {
    const p: P = [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]];
    for (let a = 0; a < 3; a++) {
      const w = m[a]! * p[0] + m[3 + a]! * p[1] + m[6 + a]! * p[2] + m[9 + a]!;
      min[a] = Math.min(min[a]!, w);
      max[a] = Math.max(max[a]!, w);
    }
  }
  return { min, max };
}

/** Grows a float box outward by a hair after rounding to f32, so rounding never cuts a corner off. */
const down = (v: number): number => Math.fround(v - Math.abs(v) * 1e-6 - 1e-4);
const up = (v: number): number => Math.fround(v + Math.abs(v) * 1e-6 + 1e-4);

/**
 * The cells of affine=1: `generateCell` and the placements of the cell as one batch of `PLACEMENT_ARCHETYPE`, the
 * bounds grown by their transformed boxes. Without placements in the cell, exactly `generateCell`'s content.
 */
export function generatePlacementCell(seed: number, cell: CellId): CellContent {
  const base = generateCell(seed, cell);
  const placed = cellPlacements(seed, cell);
  if (placed.length === 0) return base;
  const data = new Float32Array(placed.length * PLACEMENT_FLOATS);
  const ids = new Uint32Array(placed.length * 2);
  const min: P = [...base.bounds.min];
  const max: P = [...base.bounds.max];
  placed.forEach((p, k) => {
    data.set(p.matrix, k * PLACEMENT_FLOATS);
    data.set(p.extra, k * PLACEMENT_FLOATS + 12);
    ids[2 * k] = p.ids[0];
    ids[2 * k + 1] = p.ids[1];
    const b = affineBox(p.matrix, PLACEMENT_MESH_BOX);
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, down(b.min[a]!));
      max[a] = Math.max(max[a]!, up(b.max[a]!));
    }
  });
  const batch: CellInstances = { archetype: PLACEMENT_ARCHETYPE, data: { layout: PLACEMENT_LAYOUT, data }, ids };
  return { ...base, bounds: { min, max }, instances: [...base.instances, batch] };
}
