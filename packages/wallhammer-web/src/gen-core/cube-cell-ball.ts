// A ball that holds one cell of the cube-sphere grid: the middle of the cell on a sphere and a radius in metres within
// which every point of the cell on that sphere lies. A generator asks a per-cell question with it (a patch mask's
// bound, a rule's gate) before it visits the cell's anchors.
//
// The edges of a cell are lines of one face coordinate, which the cube's warp maps onto great circles: a cell is a
// quadrilateral of great-circle arcs, less than a quarter turn across, and the point of it farthest from its middle is
// one of its corners. The radius is the largest chord to a corner, grown by a little for the rounding. Pure.

import type { Vec3 } from '../base/math.ts';
import { cubeDirection, cubeGrid } from './cube-sphere.ts';

/** A ball round a cell: `centre` the cell's middle on the sphere (from the sphere's centre, m), `radiusM` its reach. */
export interface CubeCellBall {
  centre: Vec3;
  radiusM: number;
}

/**
 * The ball that holds cell (x, y) of `level` on `face` on a sphere of `radiusM`: every point of the cell on that
 * sphere lies within `radiusM` (of the result) of `centre`. Points above or below the sphere (heights) are not
 * included; add the height span to the radius if the question is about them.
 */
export function cubeCellBall(face: number, level: number, x: number, y: number, radiusM: number): CubeCellBall {
  const n = 2 ** level;
  const m = cubeDirection(face, cubeGrid(2 * x + 1, 2 * n), cubeGrid(2 * y + 1, 2 * n));
  let far = 0;
  for (let c = 0; c < 4; c++) {
    const q = cubeDirection(face, cubeGrid(x + (c & 1), n), cubeGrid(y + (c >> 1), n));
    far = Math.max(far, Math.hypot(q[0] - m[0], q[1] - m[1], q[2] - m[2]));
  }
  return { centre: [m[0] * radiusM, m[1] * radiusM, m[2] * radiusM], radiusM: far * radiusM * (1 + 1e-9) + 1e-9 * radiusM };
}
