// Where the blocks of the neon city lie on the planet. The planet is a sphere of the engine's six quadtrees
// (`SphereWorld`); every face of its cube carries a square grid of BLOCKS_PER_FACE × BLOCKS_PER_FACE blocks on the
// engine's equal-angle cube grid (`cubeDirection`, `cubeGrid`). Block (face, bi, bj) covers the face coordinates
// v ∈ [bi, bi + 1] and u ∈ [bj, bj + 1] in block units: the block generator's x (along bi) runs along the face's v
// axis and its z (along bj) along u, which keeps the winding of the flat block (x × z = −up, u × v = out).
//
// The generator works in "block metres" (BLOCK_M = 128 per block). They are mapped linearly onto the block's share of
// the face, so a block is about 153 m wide in the middle of a face and less towards its corners, and a building is
// stretched across by that factor but never in height (y stays metres above the sphere). Plane metres are the block
// metres of the whole face: X = bi · 128 + x, Z = bj · 128 + z (0 … 32,768). The shaders take the same plane metres from
// the direction of a fragment, so window and street patterns lie exactly where the generator put them.
//
// Pure functions of arithmetic, `Math.sqrt` and the reproducible trigonometry of the engine.

import { cubeDirection, cubeGrid } from 'wallhammer-web/gen-core';
import { SphereWorld } from 'wallhammer-web/world';

type V3 = [number, number, number];

/** Radius of the planet in metres. */
export const RADIUS_M = 25_000;
export const SHAPE = new SphereWorld(RADIUS_M);
/** Blocks along the edge of a face of the cube. */
export const BLOCKS_PER_FACE = 256;
/** Edge of a block in block metres (blocks.ts `BLOCK_M`). */
export const PLANE_BLOCK_M = 128;
/** Plane metres across a face. */
export const PLANE_FACE_M = BLOCKS_PER_FACE * PLANE_BLOCK_M;
/** Mean edge of a block on the sphere, metres (a quarter of a great circle over the blocks of a face). */
export const MEAN_BLOCK_M = (Math.PI * RADIUS_M) / 2 / BLOCKS_PER_FACE;
/** Parts that stand on the ground start this far under it: covers the sag of the coarser ground triangles. */
export const SINK_M = 1.5;

/** Unit direction of a point of a face given in block units (v along bi, u along bj; fractions allowed). */
export function blockDirection(face: number, bv: number, bu: number, out: V3 = [0, 0, 0]): V3 {
  return cubeDirection(face, cubeGrid(bu, BLOCKS_PER_FACE), cubeGrid(bv, BLOCKS_PER_FACE), out) as V3;
}

/** Whether a block is one of the four corner blocks of its face (three faces meet there; the block is skewed). */
export function isCornerBlock(bi: number, bj: number): boolean {
  const e = BLOCKS_PER_FACE - 1;
  return (bi === 0 || bi === e) && (bj === 0 || bj === e);
}

/**
 * The frame of a block at its middle: `up` from the centre, `x` along the block's x (the face's v) and `z` along its
 * z (u), both in the local horizon, x × up = z. For normals: a direction (nx, ny, nz) of the block is
 * nx · x + ny · up + nz · z in the world.
 */
export function blockFrame(face: number, bi: number, bj: number): { up: V3; x: V3; z: V3 } {
  const up = blockDirection(face, bi + 0.5, bj + 0.5);
  const a = blockDirection(face, bi + 0.4, bj + 0.5);
  const b = blockDirection(face, bi + 0.6, bj + 0.5);
  let x: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const d = x[0] * up[0] + x[1] * up[1] + x[2] * up[2];
  x = [x[0] - d * up[0], x[1] - d * up[1], x[2] - d * up[2]];
  const l = Math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2]);
  x = [x[0] / l, x[1] / l, x[2] / l];
  const z: V3 = [x[1] * up[2] - x[2] * up[1], x[2] * up[0] - x[0] * up[2], x[0] * up[1] - x[1] * up[0]];
  return { up, x, z };
}

/**
 * World position (metres from the planet's centre) of a point given in plane metres of a face and a height above the
 * sphere. `heightM` exactly 0 is a foot on the ground and goes SINK_M under it.
 */
export function planeToWorld(face: number, X: number, y: number, Z: number, out: V3 = [0, 0, 0]): V3 {
  const d = blockDirection(face, X / PLANE_BLOCK_M, Z / PLANE_BLOCK_M, out);
  const r = RADIUS_M + (y === 0 ? -SINK_M : y);
  d[0] *= r;
  d[1] *= r;
  d[2] *= r;
  return d;
}
