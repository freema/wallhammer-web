// Banks, water, what stands and the hull: plain meshes with a normal per face, all from the course and a seed. The
// colours are display values near those of the palette (main.ts), as the materials write them without a display curve.

import type { MeshData, RGB, Vec3, VertexLayout } from 'wallhammer-web/base';
import { rand } from 'wallhammer-web/gen-core';
import { hexColor } from 'wallhammer-web/core';
import { HALF_WIDTH_M, LOOP_M, middleX } from './course.ts';

export const LAYOUT: VertexLayout = {
  stride: 36,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 3, type: 'f32', offset: 12 },
    { name: 'a_color', size: 3, type: 'f32', offset: 24 },
  ],
};

/** The water: a place, metres along the river and the share of the way from the middle to the edge (−1 to 1). */
export const WATER_LAYOUT: VertexLayout = {
  stride: 20,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_flow', size: 2, type: 'f32', offset: 12 },
  ],
};

const STEP_M = 8;
const PIECE_M = 64;
/** The scene reaches this far past both ends of the loop, so the view never sees an end. */
const PAST_M = 192;

class Faces {
  private readonly v: number[] = [];

  tri(a: Vec3, b: Vec3, c: Vec3, color: RGB): void {
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n) || 1;
    for (const p of [a, b, c]) this.v.push(...p, n[0] / l, n[1] / l, n[2] / l, ...color);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: RGB): void {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  /** A ring of `sides` between two heights, wider toward the top or the bottom; radius 0 closes it to a point. */
  ring(sides: number, y0: number, r0: number, y1: number, r1: number, color: RGB): void {
    const at = (i: number, r: number, y: number): Vec3 => [Math.cos((i / sides) * 2 * Math.PI) * r, y, Math.sin((i / sides) * 2 * Math.PI) * r];
    for (let i = 0; i < sides; i++) {
      if (r0 > 0) this.tri(at(i, r0, y0), at(i, r1, y1), at(i + 1, r0, y0), color);
      if (r1 > 0) this.tri(at(i + 1, r0, y0), at(i, r1, y1), at(i + 1, r1, y1), color);
    }
  }

  mesh(): MeshData {
    const vertices = new Float32Array(this.v);
    const count = vertices.length / 9;
    return { layout: LAYOUT, vertices, indices: Uint32Array.from({ length: count }, (_, i) => i), count };
  }
}

export interface Piece {
  data: MeshData;
  min: Vec3;
  max: Vec3;
}

/** The place in the loop: what has a seed of its own looks the same one loop further on. */
const around = (s: number): number => ((s % LOOP_M) + LOOP_M) % LOOP_M;

/** Metres from the river's middle at the columns of the banks, and the height there before the bumps. */
const COLUMNS: readonly (readonly [number, number])[] = [
  [HALF_WIDTH_M - 1.5, -0.7],
  [HALF_WIDTH_M + 1.4, 0.5],
  [HALF_WIDTH_M + 5, 1.1],
  [HALF_WIDTH_M + 11, 2.6],
  [HALF_WIDTH_M + 20, 4.2],
  [HALF_WIDTH_M + 34, 7],
  [HALF_WIDTH_M + 54, 11],
];

function bankPoint(seed: number, s: number, side: number, col: number): Vec3 {
  const [out, y] = COLUMNS[col]!;
  const k = Math.round(around(s));
  const bump = col < 2 ? 0 : (rand(seed, k, side + 1, col, 1) - 0.4) * (0.5 + col * 0.45);
  const sway = col < 2 ? 0 : (rand(seed, k, side + 1, col, 2) - 0.5) * 3;
  return [middleX(s) + side * (out + sway), y + bump, -s];
}

/** The height of a bank at `out` metres from the river's middle (between two rows of the mesh, near enough to stand on). */
function bankHeight(seed: number, s: number, side: number, out: number): number {
  const row = Math.round(s / STEP_M) * STEP_M;
  for (let c = 1; c < COLUMNS.length; c++) {
    if (out > COLUMNS[c]![0]) continue;
    const a = bankPoint(seed, row, side, c - 1);
    const b = bankPoint(seed, row, side, c);
    const k = (out - COLUMNS[c - 1]![0]) / (COLUMNS[c]![0] - COLUMNS[c - 1]![0]);
    return a[1] + (b[1] - a[1]) * k;
  }
  return COLUMNS[COLUMNS.length - 1]![1];
}

const SAND = hexColor('#e0c07c');
const GRASS = [hexColor('#7fa83c'), hexColor('#6c9a38'), hexColor('#5c8a34')] as const;

export function bankPieces(seed: number): Piece[] {
  const out: Piece[] = [];
  for (let from = -PAST_M; from < LOOP_M + PAST_M; from += PIECE_M) {
    for (const side of [-1, 1]) {
      const f = new Faces();
      const min: Vec3 = [Infinity, -1, -(from + PIECE_M)];
      const max: Vec3 = [-Infinity, 16, -from];
      for (let s = from; s < from + PIECE_M; s += STEP_M) {
        for (let c = 0; c + 1 < COLUMNS.length; c++) {
          const a = bankPoint(seed, s, side, c);
          const b = bankPoint(seed, s, side, c + 1);
          const d = bankPoint(seed, s + STEP_M, side, c);
          const e = bankPoint(seed, s + STEP_M, side, c + 1);
          const color = (i: number): RGB => (c === 0 ? SAND : GRASS[Math.floor(rand(seed, around(s), side + 1, c, i + 5) * 3)]!);
          if (side > 0) {
            f.tri(a, b, d, color(0));
            f.tri(b, e, d, color(1));
          } else {
            f.tri(a, d, b, color(0));
            f.tri(b, d, e, color(1));
          }
          for (const p of [a, b, d, e]) {
            min[0] = Math.min(min[0], p[0]);
            max[0] = Math.max(max[0], p[0]);
          }
        }
      }
      out.push({ data: f.mesh(), min, max });
    }
  }
  return out;
}

export function waterPieces(): Piece[] {
  const out: Piece[] = [];
  const across = [-1.15, -0.5, 0, 0.5, 1.15];
  for (let from = -PAST_M; from < LOOP_M + PAST_M; from += PIECE_M) {
    const v: number[] = [];
    const idx: number[] = [];
    let lo = Infinity;
    let hi = -Infinity;
    for (let s = from; s <= from + PIECE_M; s += STEP_M) {
      const x = middleX(s);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
      for (const a of across) v.push(x + a * HALF_WIDTH_M, 0, -s, s, a);
    }
    const n = across.length;
    for (let r = 0; r < PIECE_M / STEP_M; r++) {
      for (let i = 0; i + 1 < n; i++) {
        const p = r * n + i;
        idx.push(p, p + 1, p + n, p + 1, p + n + 1, p + n);
      }
    }
    const reach = 1.15 * HALF_WIDTH_M;
    out.push({ data: { layout: WATER_LAYOUT, vertices: new Float32Array(v), indices: new Uint32Array(idx), count: idx.length }, min: [lo - reach, -0.1, -(from + PIECE_M)], max: [hi + reach, 0.1, -from] });
  }
  return out;
}

/** What stands on the banks: a fir, a round tree, a stone. White takes the record's tint. */
export function standingMeshes(): { fir: MeshData; round: MeshData; stone: MeshData } {
  const bark = hexColor('#6b4a2f');
  const white: RGB = [1, 1, 1];
  const fir = new Faces();
  fir.ring(4, -0.6, 0.45, 1.4, 0.4, bark);
  fir.ring(6, 1.1, 2.3, 4.4, 0.8, white);
  fir.ring(6, 3.6, 1.7, 7.4, 0, white);
  const round = new Faces();
  round.ring(4, -0.6, 0.45, 2, 0.4, bark);
  round.ring(6, 1.7, 1.3, 3.1, 2.4, white);
  round.ring(6, 3.1, 2.4, 4.9, 1.5, white);
  round.ring(6, 4.9, 1.5, 5.6, 0, white);
  const stone = new Faces();
  stone.ring(5, -0.7, 1.4, 0.8, 1.05, white);
  stone.ring(5, 0.8, 1.05, 1.3, 0, white);
  return { fir: fir.mesh(), round: round.mesh(), stone: stone.mesh() };
}

export interface Stand {
  kind: 'fir' | 'round' | 'stone';
  at: Vec3;
  scale: number;
  turn: number;
  shade: number;
}

/** The standing copies: trees in loose groups on both banks, stones at the water's edge. */
export function standing(seed: number): Stand[] {
  const out: Stand[] = [];
  for (let i = -Math.round(PAST_M / 4); i < (LOOP_M + PAST_M) / 4; i++) {
    const s = i * 4;
    const k = around(s);
    for (const side of [-1, 1]) {
      const r = (n: number): number => rand(seed, k, side + 1, n, 77);
      const edge = r(0) < 0.09;
      if (!edge && r(1) > 0.5 + 0.35 * Math.sin((2 * Math.PI * 7 * k) / LOOP_M + side)) continue;
      const off = edge ? HALF_WIDTH_M - 0.6 + r(2) * 1.6 : HALF_WIDTH_M + 5 + r(2) * r(3) * 42;
      out.push({
        kind: edge ? 'stone' : r(4) < 0.45 ? 'fir' : 'round',
        at: [middleX(s) + side * off, edge ? 0 : bankHeight(seed, s, side, off) - 0.2, -s],
        scale: 0.75 + r(5) * 0.6,
        turn: r(6) * 2 * Math.PI,
        shade: r(7),
      });
    }
  }
  return out;
}

/** The hull, bow toward −z: a pointed deck over a narrower keel, a stripe, a seat and an engine block. */
export function hullMesh(): MeshData {
  const f = new Faces();
  const red = hexColor('#d8432f');
  const cream = hexColor('#f3ead0');
  const dark = hexColor('#33291f');
  // Half the outline from bow to stern: z, half width at the deck, half width at the water.
  const rib: readonly (readonly [number, number, number])[] = [
    [-3.6, 0.05, 0.02],
    [-2.2, 0.8, 0.45],
    [-0.4, 1.25, 0.85],
    [2.4, 1.2, 0.9],
  ];
  const deckY = 0.95;
  for (let i = 0; i + 1 < rib.length; i++) {
    const [z0, d0, w0] = rib[i]!;
    const [z1, d1, w1] = rib[i + 1]!;
    f.quad([d0, deckY, z0], [d1, deckY, z1], [w1, -0.2, z1], [w0, -0.2, z0], red);
    f.quad([-d0, deckY, z0], [-w0, -0.2, z0], [-w1, -0.2, z1], [-d1, deckY, z1], red);
    f.quad([-d0, deckY, z0], [-d1, deckY, z1], [d1, deckY, z1], [d0, deckY, z0], cream);
  }
  f.quad([-1.2, deckY, 2.4], [-0.9, -0.2, 2.4], [0.9, -0.2, 2.4], [1.2, deckY, 2.4], red);
  // A stripe along the deck, a dark cockpit, the engine.
  f.quad([-0.22, deckY + 0.03, -3], [-0.22, deckY + 0.03, -0.7], [0.22, deckY + 0.03, -0.7], [0.22, deckY + 0.03, -3], red);
  f.quad([-0.7, deckY + 0.03, -0.6], [-0.7, deckY + 0.03, 1], [0.7, deckY + 0.03, 1], [0.7, deckY + 0.03, -0.6], dark);
  const box = (x: number, y0: number, y1: number, z0: number, z1: number, c: RGB): void => {
    f.quad([-x, y1, z0], [-x, y1, z1], [x, y1, z1], [x, y1, z0], c);
    f.quad([-x, y0, z1], [x, y0, z1], [x, y1, z1], [-x, y1, z1], c);
    f.quad([x, y0, z0], [-x, y0, z0], [-x, y1, z0], [x, y1, z0], c);
    f.quad([x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1], c);
    f.quad([-x, y0, z0], [-x, y0, z1], [-x, y1, z1], [-x, y1, z0], c);
  };
  box(0.5, deckY, 1.6, 1.3, 2.5, hexColor('#4d5a66'));
  box(0.32, deckY, 1.75, 0.25, 0.75, hexColor('#f0b838'));
  return f.mesh();
}
