// Plans per region (URL hash plans=shared or plans=own; off by default): a generic example of data that many cells
// need and that is costly to make. A region is a cell of level 3 (8,192 m across). Its plan is a set of points spread
// evenly by many rounds of pushing apart (a pure, deliberately slow function of the seed and the region: about 0.2 s
// of a desktop core), of which a few on land become markers: tall red posts, drawn with the pillar shapes in every
// cell of level 6 and finer that holds one. Every cell of a region needs the same plan.
//
// With plans=shared the page builds each plan once, in a builder worker of its own, and hands it to every cell worker
// before the job that needs it (the engine's `KeyedShare`, `shareCellKeys`). With plans=own every cell worker builds
// the plans it needs for itself. The cells are the same bytes either way: the plan is read with `sharedValue`, which
// builds it on the spot where it was not handed over.

import { sharedValue } from 'wallhammer-web/platform';
import { cellId, hashInts, unit } from 'wallhammer-web/gen-core';
import type { CellContent, CellId, CellInstances } from 'wallhammer-web/gen-core';
import { FACE, PROP_LAYOUT, SHAPE, generateCell, surfaceHeight } from './terrain.ts';

/** Level of a region: cells of this level are the regions. */
export const PLAN_LEVEL = 3;
/** Cells of this level and finer show the markers (and need their region's plan). */
export const PLAN_MIN_LEVEL = 6;
/** Points of a plan and rounds of pushing them apart: the cost of one plan. */
const POINTS = 1600;
const ROUNDS = 120;
/** Share of the points on land that become markers. */
const MARKER_SHARE = 0.06;

/** The key of the plan of the region that holds `cell` (the cell is of level `PLAN_LEVEL` or finer). */
export function planKey(seed: number, cell: CellId): string {
  const shift = cell.level - PLAN_LEVEL;
  return `endless-plan/${seed}/${cell.x >> shift}/${cell.y >> shift}`;
}

/** The plans a cell needs: its region's from `PLAN_MIN_LEVEL` on, none for coarser cells. */
export function planKeys(seed: number, cell: CellId): string[] {
  return cell.level >= PLAN_MIN_LEVEL ? [planKey(seed, cell)] : [];
}

/** The plans of the regions around a world point ((2r+1) × (2r+1), 3 × 3 by default; the viewer's region in the
 * middle), for asking ahead of need and for keeping what is near. */
export function planKeysAround(seed: number, x: number, z: number, r = 1): string[] {
  const c = SHAPE.cellAt([x, 0, z], PLAN_LEVEL);
  const out: string[] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out.push(planKey(seed, cellId(FACE, PLAN_LEVEL, c.x + dx, c.y + dy)));
  return out;
}

/** The plan of a key made by `planKey`: marker positions (x, z) in metres from the region's corner. */
export function buildPlanFromKey(key: string): Float32Array {
  const [, seed, rx, ry] = key.split('/');
  return buildRegionPlan(Number(seed), Number(rx), Number(ry));
}

/** Pure: (seed, region) → marker positions (x, z) from the region's corner. Arithmetic and `Math.sqrt` only. */
export function buildRegionPlan(seed: number, rx: number, ry: number): Float32Array {
  const edge = SHAPE.edgeM(PLAN_LEVEL);
  const o = SHAPE.origin(cellId(FACE, PLAN_LEVEL, rx, ry));
  const px = new Float64Array(POINTS);
  const pz = new Float64Array(POINTS);
  for (let i = 0; i < POINTS; i++) {
    px[i] = unit(hashInts(seed, 0x9a1, rx, ry, i, 1)) * edge;
    pz[i] = unit(hashInts(seed, 0x9a1, rx, ry, i, 2)) * edge;
  }
  // Rounds of pushing every pair closer than the spacing apart, half the overlap each.
  const spacing = (1.1 * edge) / Math.sqrt(POINTS);
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < POINTS; i++) {
      for (let j = i + 1; j < POINTS; j++) {
        const dx = px[j]! - px[i]!;
        const dz = pz[j]! - pz[i]!;
        const d2 = dx * dx + dz * dz;
        if (d2 >= spacing * spacing || d2 === 0) continue;
        const d = Math.sqrt(d2);
        const push = (0.25 * (spacing - d)) / d;
        px[i] = px[i]! - dx * push;
        pz[i] = pz[i]! - dz * push;
        px[j] = px[j]! + dx * push;
        pz[j] = pz[j]! + dz * push;
      }
    }
    for (let i = 0; i < POINTS; i++) {
      px[i] = Math.min(edge - 1, Math.max(1, px[i]!));
      pz[i] = Math.min(edge - 1, Math.max(1, pz[i]!));
    }
  }
  const out: number[] = [];
  for (let i = 0; i < POINTS; i++) {
    if (unit(hashInts(seed, 0x9a2, rx, ry, i)) > MARKER_SHARE) continue;
    if (surfaceHeight(seed, o[0] + px[i]!, o[2] + pz[i]!) < 3) continue;
    out.push(px[i]!, pz[i]!);
  }
  return Float32Array.from(out);
}

/**
 * The cells of `generateCell` with the markers of their region's plan (cells of level `PLAN_MIN_LEVEL` and finer).
 * Pure: (seed, cell) → content; the plan is a pure function of its key.
 */
export function generatePlannedCell(seed: number, cell: CellId): CellContent {
  const base = generateCell(seed, cell);
  if (cell.level < PLAN_MIN_LEVEL) return base;
  const shift = cell.level - PLAN_LEVEL;
  const rx = cell.x >> shift;
  const ry = cell.y >> shift;
  const plan = sharedValue<Float32Array>(planKey(seed, cell));
  const ro = SHAPE.origin(cellId(FACE, PLAN_LEVEL, rx, ry));
  const o = SHAPE.origin(cell);
  const size = SHAPE.edgeM(cell.level);
  const data: number[] = [];
  const ids: number[] = [];
  const b = base.bounds;
  const min = [b.min[0], b.min[1], b.min[2]];
  const max = [b.max[0], b.max[1], b.max[2]];
  for (let i = 0; i < plan.length; i += 2) {
    const x = ro[0] + plan[i]!;
    const z = ro[2] + plan[i + 1]!;
    if (x < o[0] || x >= o[0] + size || z < o[2] || z >= o[2] + size) continue;
    const lx = x - o[0];
    const lz = z - o[2];
    const y = surfaceHeight(seed, x, z) - 3;
    const width = 6;
    const height = 70;
    data.push(lx, y, lz, width * 1.3, height, unit(hashInts(seed, 0x9a3, rx, ry, i)) * 6.2832, width, width, 0.78, 0.26, 0.2, 0);
    ids.push(hashInts(seed, 0x9a4, rx, ry, i), hashInts(seed, 0x9a5, rx, ry, i));
    min[0] = Math.min(min[0]!, lx - width * 1.3);
    max[0] = Math.max(max[0]!, lx + width * 1.3);
    min[2] = Math.min(min[2]!, lz - width * 1.3);
    max[2] = Math.max(max[2]!, lz + width * 1.3);
    min[1] = Math.min(min[1]!, y);
    max[1] = Math.max(max[1]!, y + height);
  }
  if (data.length === 0) return base;
  const markers: CellInstances = { archetype: 'pillar', data: { layout: PROP_LAYOUT, data: Float32Array.from(data) }, ids: Uint32Array.from(ids) };
  return {
    ...base,
    bounds: { min: [Math.fround(min[0]!), Math.fround(min[1]!), Math.fround(min[2]!)], max: [Math.fround(max[0]!), Math.fround(max[1]!), Math.fround(max[2]!)] },
    instances: [...base.instances, markers],
  };
}
