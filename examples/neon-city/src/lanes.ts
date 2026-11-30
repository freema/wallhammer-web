// Which road a block line of a face belongs to on the whole planet, so traffic runs on across the seams of the cube.
//
// A block line of a face is a line of constant v (axis 0: the blocks' x lines, running along u) or constant u (axis 1,
// running along v). On the cube every such line is part of a LOOP: the section of the cube by a plane "world axis A =
// const", which runs round the four faces whose normals are square to A. The loop is named by A and its line number L
// (0 … 256 across the cube from −1 to +1 along A); the faces' grid axes all point along +x, +y or +z (gen-core
// CUBE_FACE_AXES), so a face's line i is the loop's line i. Along a loop the position is the angle round A: each face
// covers a quarter of it, and the equal-angle grid makes plane metres along the line exactly proportional to that
// angle on every face. So a loop has one coordinate, `along`, of 4 × 32,768 plane metres round the planet, the same
// from every face that sees it; at a seam the two faces' coordinates meet without a step and at the same scale.
//
// Lines 0 and 256 are the cube's edges, which lie on two loops (the edge between faces F and G is a line of F's grid
// and of G's). The canonical one is the loop round the world axis with the smaller index; the face for which the edge
// is a line of that loop (its normal is square to the loop's axis) OWNS the edge: only it emits the flying lanes over
// it. The other face still draws its half of the seam avenue's ground, under the same canonical key.
//
// Pure integer arithmetic on the face table; no trigonometry.

import { CUBE_FACE_AXES } from 'wallhammer-web/gen-core';
import { BLOCKS_PER_FACE, PLANE_FACE_M } from './layout.ts';

/** Plane metres round a whole loop (four faces). */
export const LOOP_M = 4 * PLANE_FACE_M;
/** Blocks round a whole loop. */
export const LOOP_BLOCKS = 4 * BLOCKS_PER_FACE;

/** The two axes a loop round world axis A runs through, in the order of its angle (W1 → W2 turns about +A). */
const LOOP_W: readonly (readonly [number, number])[] = [
  [1, 2],
  [2, 0],
  [0, 1],
];

/** Index of the one non-zero component of a unit axis, and its sign. */
function axisOf(v: readonly number[]): { i: number; s: number } {
  for (let i = 0; i < 3; i++) if (v[i] !== 0) return { i, s: v[i]! > 0 ? 1 : -1 };
  throw new Error('lanes: not an axis');
}
/** +1 when (a, b, c) is an even permutation of (0, 1, 2), −1 when odd. */
const cyclic = (a: number, b: number): number => ((b - a + 3) % 3 === 1 ? 1 : -1);

/** The canonical road of a face's block line. */
export interface LineKey {
  /** World axis (0 x, 1 y, 2 z) the loop runs round. */
  loopAxis: number;
  /** Line number on the loop, 0 … 256. */
  line: number;
  /** Quarter of the loop the face's stretch lies in (0 … 3). */
  quarter: number;
  /** Whether the loop's `along` runs against the face's own coordinate along the line. */
  flip: boolean;
  /** Whether this face emits the flying lanes of the line (false only for an edge seen from its other face). */
  owner: boolean;
  /** Whether the line is an edge of the cube. */
  edge: boolean;
}

/**
 * The loop of the line `i` (0 … 256) of a face along local `axis` (0: constant v, running along u = the blocks' z;
 * 1: constant u, running along v = the blocks' x).
 */
export function lineKey(face: number, axis: 0 | 1, i: number): LineKey {
  const a = CUBE_FACE_AXES[face]!;
  const n = axisOf(a.n);
  const constant = axisOf(axis === 0 ? a.v : a.u).i;
  const run = axisOf(axis === 0 ? a.u : a.v).i;
  const edge = i === 0 || i === BLOCKS_PER_FACE;
  // The loop round `constant` through this face (its normal is square to it), or for an edge whose other face has
  // the smaller axis, the loop round this face's own normal axis through the other face.
  const own = !edge || constant < n.i;
  const loopAxis = own ? constant : n.i;
  const line = own ? i : n.s > 0 ? BLOCKS_PER_FACE : 0;
  // The face of the loop's quarter (its axis and sign), and the turning direction of the loop there.
  const q = own ? n : { i: constant, s: i === 0 ? -1 : 1 };
  const [w1] = LOOP_W[loopAxis]!;
  const quarter = q.i === w1 ? (q.s > 0 ? 0 : 2) : q.s > 0 ? 1 : 3;
  // The tangent of the turn about +loopAxis at the quarter's face is ê_loop × q = q.s · cyclic(loop, q) · ê_run.
  const flip = q.s * cyclic(loopAxis, q.i) < 0;
  void run;
  return { loopAxis, line, quarter, flip, owner: own, edge };
}

/** The loop coordinate (0 … LOOP_M) of a point at plane metres `local` along the line (0 … PLANE_FACE_M on its face). */
export function loopAlong(k: LineKey, local: number): number {
  const a = k.quarter * PLANE_FACE_M - PLANE_FACE_M / 2 + (k.flip ? PLANE_FACE_M - local : local);
  return ((a % LOOP_M) + LOOP_M) % LOOP_M;
}

/**
 * The table the shaders use (`laneKeyOf` in the ground shader): per face and axis the loop axis, the quarter, the
 * flip and, for an edge seen from its other face, the loop axis and line. Packed as GLSL constants.
 */
export function lineKeyGlsl(): string {
  const rows: string[] = [];
  for (let f = 0; f < 6; f++) {
    for (const axis of [0, 1] as const) {
      const r = lineKey(f, axis, 128);
      const e0 = lineKey(f, axis, 0);
      const e1 = lineKey(f, axis, BLOCKS_PER_FACE);
      // x: loop axis, y: quarter, z: flip, w: unused; the edges as a second and third row.
      rows.push(`ivec4(${r.loopAxis}, ${r.quarter}, ${r.flip ? 1 : 0}, 1)`);
      rows.push(`ivec4(${e0.loopAxis}, ${e0.quarter}, ${e0.flip ? 1 : 0}, ${e0.line})`);
      rows.push(`ivec4(${e1.loopAxis}, ${e1.quarter}, ${e1.flip ? 1 : 0}, ${e1.line})`);
    }
  }
  return `// The canonical road of a block line (lanes.ts): per face and axis three rows, the inner lines and the two edges:
// loop axis, quarter of the loop, flip, line on the loop (edges only).
const ivec4 LANE_KEYS[36] = ivec4[36](${rows.join(', ')});
// The key of line i (0 … 256) along local axis (0: constant v, 1: constant u) of a face: loop axis, line, quarter, flip.
ivec4 laneKeyOf(int face, int axis, int i) {
  int base = (face * 2 + axis) * 3;
  if (i <= 0) return ivec4(LANE_KEYS[base + 1].x, LANE_KEYS[base + 1].w, LANE_KEYS[base + 1].yz);
  if (i >= ${BLOCKS_PER_FACE}) return ivec4(LANE_KEYS[base + 2].x, LANE_KEYS[base + 2].w, LANE_KEYS[base + 2].yz);
  return ivec4(LANE_KEYS[base].x, i, LANE_KEYS[base].yz);
}
// The loop coordinate of a point \`local\` plane metres along the line on its face.
float laneAlong(ivec4 key, float local) {
  float a = float(key.z) * ${PLANE_FACE_M.toFixed(1)} - ${(PLANE_FACE_M / 2).toFixed(1)} + (key.w == 1 ? ${PLANE_FACE_M.toFixed(1)} - local : local);
  return mod(a, ${LOOP_M.toFixed(1)});
}
`;
}
