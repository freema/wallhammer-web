// What a flying craft can hit: the solid parts of the buildings near a point, as boxes in plane metres (x along the
// face's v, y the height above the sphere, z along u; layout.ts), taken from the same block plans the cells draw
// (blocks.ts) at the near level's detail. A cylinder counts as its bounding box. Signs, glow and lanes are not solid.
// Pure: (seed, face, place) → boxes; a cache of plans may be passed in.

import { BLOCK_M, planBlock } from './blocks.ts';
import type { BlockPlan } from './blocks.ts';
import { BLOCKS_PER_FACE } from './layout.ts';

/** A solid box in plane metres: x0, y0, z0, x1, y1, z1. */
export type SolidBox = [number, number, number, number, number, number];

/** The boxes of one block in plane metres. */
export function blockSolids(plan: BlockPlan): SolidBox[] {
  const ox = plan.bi * BLOCK_M;
  const oz = plan.bj * BLOCK_M;
  const out: SolidBox[] = [];
  for (const b of plan.buildings) {
    for (const p of b.boxes) out.push([ox + p.x0, p.y0, oz + p.z0, ox + p.x1, p.y1, oz + p.z1]);
    for (const c of b.cyls) out.push([ox + c.x - c.r, c.y0, oz + c.z - c.r, ox + c.x + c.r, c.y1, oz + c.z + c.r]);
    for (const [x, y, z, r] of b.flames) out.push([ox + x - r, y, oz + z - r, ox + x + r, y + r * 1.6, oz + z + r]);
  }
  return out;
}

/** The boxes of the blocks within `reachM` plane metres of (X, Z) on a face. */
export function solidsNear(seed: number, face: number, X: number, Z: number, reachM: number, plan: (face: number, bi: number, bj: number) => BlockPlan = (f, i, j) => planBlock(seed, f, i, j)): SolidBox[] {
  const out: SolidBox[] = [];
  const i0 = Math.max(0, Math.floor((X - reachM) / BLOCK_M));
  const i1 = Math.min(BLOCKS_PER_FACE - 1, Math.floor((X + reachM) / BLOCK_M));
  const j0 = Math.max(0, Math.floor((Z - reachM) / BLOCK_M));
  const j1 = Math.min(BLOCKS_PER_FACE - 1, Math.floor((Z + reachM) / BLOCK_M));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) for (const b of blockSolids(plan(face, i, j))) out.push(b);
  return out;
}

/**
 * Pushes a ball of radius `r` at (x, y, z) out of the boxes it overlaps. Returns the push (plane metres) and the unit
 * normal of the last contact (zero without one).
 */
export function pushOut(boxes: readonly SolidBox[], p: [number, number, number], r: number): { moved: boolean; normal: [number, number, number] } {
  let moved = false;
  const normal: [number, number, number] = [0, 0, 0];
  for (let pass = 0; pass < 3; pass++) {
    let any = false;
    for (const b of boxes) {
      const cx = Math.max(b[0], Math.min(p[0], b[3]));
      const cy = Math.max(b[1], Math.min(p[1], b[4]));
      const cz = Math.max(b[2], Math.min(p[2], b[5]));
      const dx = p[0] - cx;
      const dy = p[1] - cy;
      const dz = p[2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r) continue;
      let n: [number, number, number];
      let depth: number;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        n = [dx / d, dy / d, dz / d];
        depth = r - d;
      } else {
        // The centre is inside: out through the nearest face.
        const faces: [number, [number, number, number]][] = [
          [p[0] - b[0], [-1, 0, 0]],
          [b[3] - p[0], [1, 0, 0]],
          [p[1] - b[1], [0, -1, 0]],
          [b[4] - p[1], [0, 1, 0]],
          [p[2] - b[2], [0, 0, -1]],
          [b[5] - p[2], [0, 0, 1]],
        ];
        faces.sort((a, c) => a[0] - c[0]);
        n = faces[0]![1];
        depth = faces[0]![0] + r;
      }
      p[0] += n[0] * depth;
      p[1] += n[1] * depth;
      p[2] += n[2] * depth;
      normal[0] = n[0];
      normal[1] = n[1];
      normal[2] = n[2];
      moved = any = true;
    }
    if (!any) break;
  }
  return { moved, normal };
}

/** Whether a point lies inside any box (grown by `pad`). */
export function insideAny(boxes: readonly SolidBox[], x: number, y: number, z: number, pad = 0): boolean {
  for (const b of boxes) if (x > b[0] - pad && x < b[3] + pad && y > b[1] - pad && y < b[4] + pad && z > b[2] - pad && z < b[5] + pad) return true;
  return false;
}
