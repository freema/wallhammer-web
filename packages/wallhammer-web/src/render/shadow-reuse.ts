// Kept shadow maps (`ShadowOptions.reuse`): pure arithmetic, no GPU. A kept map is drawn again only where something
// changed: the owner names the changed places as boxes (`Renderer.invalidateShadowsIn`), each box is laid onto the
// light's plane and marks the cells of a coarse grid over the map, and the marked cells are drawn as few rectangles.
//
// - Mode `'single'`: the map is a square of the light's plane fixed to the world (its centre on the world's texel grid,
//   its edge on a ladder of sizes), kept while the view's footprint stays inside it and the square is not much larger
//   than the footprint needs. Its grid has `KEPT_TILES` × `KEPT_TILES` cells of whole texels.
// - Modes with areas: the grid is the areas' own block grid (`AREA_BLOCKS` × `AREA_BLOCKS` per area).

import type { OrthoFrame } from '../base/math.ts';

/** Cells along an edge of the grid of a kept single map. */
export const KEPT_TILES = 32;
/** A kept single map is drawn whole when more than this share of its cells changed (fewer, larger draws). */
export const KEPT_WHOLE_SHARE = 0.6;
/** The edge of a kept single map: the smallest size of the ladder 16 m × 2^(k/4) that covers the footprint with this margin. */
export const KEPT_MARGIN = 1.2;
/** A kept single map is fitted anew when it is more than this many steps of its ladder larger than the footprint needs. */
export const KEPT_COARSER_STEPS = 1;
/** Steps of the depth range of a kept single map, metres; the range is widened by one step on each side. */
export const KEPT_DEPTH_STEP_M = 64;

/** The size of the ladder 16 m × 2^(k/4) for `step` k. */
export function keptSize(step: number): number {
  return 16 * 2 ** (step / 4);
}

/** The smallest step of the ladder whose size covers `span` metres with the margin. */
export function keptStep(span: number): number {
  return Math.max(0, Math.ceil(4 * Math.log2(Math.max(16, span * KEPT_MARGIN) / 16) - 1e-9));
}

/** A rectangle of a grid: cells [x0, x1) × [y0, y1). */
export interface GridRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Marks the cells of an `n` × `n` grid that a box covers, laid onto the light's plane. The grid's cell (0, 0) starts
 * at (`gx`, `gy`) of the plane (metres, the same origin as the box), each cell `cellM` wide. The box is given by its
 * corners (`min`, `max`, world metres). Cells are widened by `padM` on every side. Returns how many cells it marked
 * anew.
 */
export function markBox(mask: Uint8Array, n: number, frame: OrthoFrame, gx: number, gy: number, cellM: number, min: readonly number[], max: readonly number[], padM = 0): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const { right, up } = frame;
  for (let k = 0; k < 8; k++) {
    const x = k & 1 ? max[0]! : min[0]!;
    const y = k & 2 ? max[1]! : min[1]!;
    const z = k & 4 ? max[2]! : min[2]!;
    const lx = right[0] * x + right[1] * y + right[2] * z;
    const ly = up[0] * x + up[1] * y + up[2] * z;
    if (lx < minX) minX = lx;
    if (lx > maxX) maxX = lx;
    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
  }
  const x0 = Math.max(0, Math.floor((minX - padM - gx) / cellM));
  const x1 = Math.min(n, Math.ceil((maxX + padM - gx) / cellM));
  const y0 = Math.max(0, Math.floor((minY - padM - gy) / cellM));
  const y1 = Math.min(n, Math.ceil((maxY + padM - gy) / cellM));
  let fresh = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * n + x;
      if (mask[i]) continue;
      mask[i] = 1;
      fresh++;
    }
  }
  return fresh;
}

/** Marks the cells of a rectangle. */
export function markRect(mask: Uint8Array, n: number, r: GridRect): void {
  for (let y = Math.max(0, r.y0); y < Math.min(n, r.y1); y++) for (let x = Math.max(0, r.x0); x < Math.min(n, r.x1); x++) mask[y * n + x] = 1;
}

/**
 * The marked cells of an `n` × `n` grid as rectangles that do not overlap: the runs of every row, and a run that
 * continues the same run of the row below it grows that rectangle instead. Clears the mask.
 */
export function maskRects(mask: Uint8Array, n: number): GridRect[] {
  const out: GridRect[] = [];
  // Rectangles still open at the row below, by their run.
  let open: GridRect[] = [];
  for (let y = 0; y < n; y++) {
    const next: GridRect[] = [];
    let x = 0;
    while (x < n) {
      if (!mask[y * n + x]) {
        x++;
        continue;
      }
      const x0 = x;
      while (x < n && mask[y * n + x]) mask[y * n + x++] = 0;
      const i = open.findIndex((r) => r.x0 === x0 && r.x1 === x);
      if (i >= 0) {
        const r = open[i]!;
        open.splice(i, 1);
        r.y1 = y + 1;
        next.push(r);
      } else {
        const r = { x0, x1: x, y0: y, y1: y + 1 };
        out.push(r);
        next.push(r);
      }
    }
    open = next;
  }
  return out;
}

/** Marked cells of a mask. */
export function marked(mask: Uint8Array): number {
  let k = 0;
  for (let i = 0; i < mask.length; i++) k += mask[i]!;
  return k;
}
