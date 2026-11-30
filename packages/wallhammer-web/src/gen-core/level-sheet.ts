// A level sheet of standing water in a hollow of the ground of a sphere: neither the sea below a level nor flowing
// water, a still surface at one height above the base sphere (a piece of the sphere of radius R + level), fitted to the
// hollow it fills.
//
// A square grid of (quads + 1)² points is laid round the home direction (`extentM` along each of its two horizon
// axes, the places of `sphereGroundPlace`) and the ground is read at every point. The water is the part of the grid
// that a flood from the home reaches through points whose ground lies below the level: hollows of the square that the
// flood does not reach stay dry, however low they are. The sheet is every quad with a corner in the flood; a quad's
// dry corners lie at the level, which is at or under the ground there, so the edge of the sheet runs under the ground
// and the ground hides it. When the flood reaches the border of the square the hollow would spill over its rim within
// the square (`spills`): pick a lower level, or a larger square. `levelSheetSpillM` gives the highest level that stays
// inside: the lowest rim on the way out of the hollow (the least, over the ways from the home to the border, of the
// highest ground on the way).
//
// The mesh has its positions relative to `origin` (the home at the level), the up of each point as its normal and the
// depth of the water over the ground there (0 on dry corners) as a third attribute (`LEVEL_SHEET_LAYOUT`). Its
// triangles face up. Pure: the callback, arithmetic and Math.sqrt / sin / cos.

import type { MeshData, VertexLayout } from '../base/data.ts';
import type { Vec3 } from '../base/math.ts';
import { directionTangents } from './cube-sphere.ts';
import { newSphereGroundPlace, sphereGroundPlace } from './sphere-ground-place.ts';

type V3 = readonly [number, number, number];

/** Vertex of a level sheet: position (relative to the sheet's origin), up, depth of the water over the ground (m). */
export const LEVEL_SHEET_LAYOUT: VertexLayout = {
  stride: 28,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 3, type: 'f32', offset: 12 },
    { name: 'a_depth', size: 1, type: 'f32', offset: 24 },
  ],
};
/** Attribute locations of `LEVEL_SHEET_LAYOUT` for a material. */
export const LEVEL_SHEET_ATTRIBS = { a_pos: 0, a_normal: 1, a_depth: 2 } as const;

/** The square of ground a sheet is fitted in. */
export interface LevelSheetGround {
  /** Unit direction of a point inside the hollow (its lowest point is a good choice). */
  home: V3;
  /** Radius of the base sphere, m. */
  radiusM: number;
  /** Half the side of the square, m along each axis. */
  extentM: number;
  /** Quads along a side of the grid: an even number of at least 2 (the middle point is the home). */
  quads: number;
  /** Height of the ground above the base sphere at a point of it (metres from the centre). */
  heightAt(x: number, y: number, z: number): number;
  /** The horizon axes of the square. Default `directionTangents(home)`. */
  axes?: { a: V3; b: V3 };
}

export interface LevelSheetOptions extends LevelSheetGround {
  /** Height of the water above the base sphere, m. */
  levelM: number;
}

export interface LevelSheet {
  mesh: MeshData;
  /** The home at the level, from the sphere's centre, m: the positions are relative to it. */
  origin: Vec3;
  /** Bounds of the positions (relative to `origin`). */
  bounds: { min: Vec3; max: Vec3 };
  /** Points of the grid under water, and quads of the sheet. */
  wetPoints: number;
  quads: number;
  /** Deepest water over a point of the grid, m. */
  maxDepthM: number;
  /** The flood reached the border of the square: the level spills over the hollow's rim within it. */
  spills: boolean;
}

/** The grid of a square: directions and ground heights of its points, and the index of the point at the home. */
interface Sampled {
  n: number;
  dirs: Float64Array;
  ground: Float64Array;
  home: number;
  flip: boolean;
}

function sample(o: LevelSheetGround): Sampled {
  const q = o.quads;
  // Even: the middle point of the grid is the home, where the flood starts.
  if (!(Number.isInteger(q) && q >= 2 && q % 2 === 0)) throw new Error(`level sheet: quads must be an even integer ≥ 2 (got ${q})`);
  if (!(o.extentM > 0)) throw new Error(`level sheet: extentM must be above 0 (got ${o.extentM})`);
  const n = q + 1;
  const axes = o.axes ?? (() => {
    const t = directionTangents(o.home);
    return { a: t.t1, b: t.t2 };
  })();
  const dirs = new Float64Array(n * n * 3);
  const ground = new Float64Array(n * n);
  const at = newSphereGroundPlace();
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      sphereGroundPlace({ home: o.home, alongAM: -o.extentM + (2 * o.extentM * i) / q, alongBM: -o.extentM + (2 * o.extentM * j) / q, facing: 0, radiusM: o.radiusM, heightAt: o.heightAt, axes }, at);
      dirs[k * 3] = at.up[0];
      dirs[k * 3 + 1] = at.up[1];
      dirs[k * 3 + 2] = at.up[2];
      ground[k] = at.groundM;
    }
  }
  const c = q / 2;
  // Triangles (i, j), (i + 1, j), (i, j + 1) face along a × b: turned when that points into the sphere.
  const { a, b } = axes;
  const h = o.home;
  const up = (a[1] * b[2] - a[2] * b[1]) * h[0] + (a[2] * b[0] - a[0] * b[2]) * h[1] + (a[0] * b[1] - a[1] * b[0]) * h[2];
  return { n, dirs, ground, home: c * n + c, flip: up < 0 };
}

const onBorder = (k: number, n: number): boolean => {
  const i = k % n;
  const j = (k - i) / n;
  return i === 0 || j === 0 || i === n - 1 || j === n - 1;
};

/**
 * The highest level a sheet from the home can have without spilling out of the square: the lowest rim on the way
 * out (see the head of the file). A sheet at a level at or below it does not reach the border.
 */
export function levelSheetSpillM(o: LevelSheetGround): number {
  const { n, ground, home } = sample(o);
  // Least, over ways from the home, of the highest ground on the way: a search by that height.
  const best = new Float64Array(n * n).fill(Infinity);
  const heap: number[] = [];
  const push = (k: number): void => {
    heap.push(k);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (best[heap[p]!]! <= best[heap[c]!]!) break;
      [heap[p], heap[c]] = [heap[c]!, heap[p]!];
      c = p;
    }
  };
  const pop = (): number => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let c = 0;
      for (;;) {
        const l = 2 * c + 1;
        const r = l + 1;
        let m = c;
        if (l < heap.length && best[heap[l]!]! < best[heap[m]!]!) m = l;
        if (r < heap.length && best[heap[r]!]! < best[heap[m]!]!) m = r;
        if (m === c) break;
        [heap[m], heap[c]] = [heap[c]!, heap[m]!];
        c = m;
      }
    }
    return top;
  };
  const done = new Uint8Array(n * n);
  best[home] = ground[home]!;
  push(home);
  while (heap.length > 0) {
    const k = pop();
    if (done[k]) continue;
    done[k] = 1;
    if (onBorder(k, n)) return best[k]!;
    const i = k % n;
    for (const m of [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, k - n, k + n]) {
      if (m < 0 || m >= n * n || done[m]) continue;
      const v = Math.max(best[k]!, ground[m]!);
      if (v < best[m]!) {
        best[m] = v;
        push(m);
      }
    }
  }
  return Infinity;
}

/** The sheet at `levelM` in the hollow round the home, or null when the ground at the home is not below the level. */
export function levelSheet(o: LevelSheetOptions): LevelSheet | null {
  const { n, dirs, ground, home, flip } = sample(o);
  const level = o.levelM;
  if (!(ground[home]! < level)) return null;
  // The flood from the home through points under the level.
  const wet = new Uint8Array(n * n);
  const todo = [home];
  wet[home] = 1;
  let wetPoints = 0;
  let spills = false;
  let maxDepth = 0;
  while (todo.length > 0) {
    const k = todo.pop()!;
    wetPoints++;
    maxDepth = Math.max(maxDepth, level - ground[k]!);
    if (onBorder(k, n)) spills = true;
    const i = k % n;
    for (const m of [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, k - n, k + n]) {
      if (m < 0 || m >= n * n || wet[m] || !(ground[m]! < level)) continue;
      wet[m] = 1;
      todo.push(m);
    }
  }
  // Every quad with a corner under water; the points they use, renumbered.
  const q = n - 1;
  const R = o.radiusM + level;
  const origin: Vec3 = [o.home[0] * R, o.home[1] * R, o.home[2] * R];
  const index = new Int32Array(n * n).fill(-1);
  const order: number[] = [];
  const tris: number[] = [];
  const use = (k: number): number => {
    if (index[k]! < 0) {
      index[k] = order.length;
      order.push(k);
    }
    return index[k]!;
  };
  let quads = 0;
  for (let j = 0; j < q; j++) {
    for (let i = 0; i < q; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      if (!(wet[a] || wet[b] || wet[c] || wet[d])) continue;
      quads++;
      const A = use(a);
      const B = use(b);
      const C = use(c);
      const D = use(d);
      if (flip) tris.push(A, C, B, B, C, D);
      else tris.push(A, B, C, B, D, C);
    }
  }
  const verts = new Float32Array(order.length * 7);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  order.forEach((k, v) => {
    const dx = dirs[k * 3]!;
    const dy = dirs[k * 3 + 1]!;
    const dz = dirs[k * 3 + 2]!;
    const p = [dx * R - origin[0], dy * R - origin[1], dz * R - origin[2]];
    for (let c = 0; c < 3; c++) {
      verts[v * 7 + c] = p[c]!;
      const f = verts[v * 7 + c]!;
      if (f < min[c]!) min[c] = f;
      if (f > max[c]!) max[c] = f;
    }
    verts[v * 7 + 3] = dx;
    verts[v * 7 + 4] = dy;
    verts[v * 7 + 5] = dz;
    verts[v * 7 + 6] = Math.max(0, level - ground[k]!);
  });
  const indices = order.length > 65535 ? Uint32Array.from(tris) : Uint16Array.from(tris);
  return {
    mesh: { layout: LEVEL_SHEET_LAYOUT, vertices: verts, indices, count: tris.length },
    origin,
    bounds: { min, max },
    wetPoints,
    quads,
    maxDepthM: maxDepth,
    spills,
  };
}
