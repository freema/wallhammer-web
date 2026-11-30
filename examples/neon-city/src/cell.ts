// The neon city's cell generator: a pure function of the world seed and a quadtree cell of the planet. A cell of level
// L on a face holds 256 / 2^L × 256 / 2^L blocks (layout.ts) and writes what its level shows of them, in block metres
// first, then laid on the sphere vertex by vertex (`placeOnSphere`):
//
//   level 7 (≈ 307 m, 2 × 2 blocks)     the near city: every part, all signs, lamps, flying cars
//   level 6 (≈ 614 m, 4 × 4)            crowns and neon bands, the larger signs, lamps, cars
//   level 5 (≈ 1.2 km, 8 × 8)           the massing (tiers only) with neon bands on taller buildings, screens, cars
//   level 4 (≈ 2.5 km, 16 × 16)         buildings with roofs of 60 m and more as tiers; the rest of a block one box
//   level 3 (≈ 4.9 km, 32 × 32)         buildings of 200 m and more; the rest of a block one box of its mean height
//   level 2 (≈ 9.8 km, 64 × 64)         towers of 500 m and more as their main tiers
//   levels 1, 0 (19.6 km, a face)       no buildings
//
// Every level has the ground: a patch of the sphere (`spherePatchMesh`, with skirts and the shape of its parent for
// the blend between levels) whose vertex colour is the light map of the city around the vertex, made of the same
// block functions as the buildings (`blockSummary`); the ground shader shows it on the levels without buildings, so
// the lights seen from orbit stand where the towers stand on arrival. Streets, windows, neon and the wet ground are
// drawn by the shaders from plane metres (layout.ts).

import type { InstanceData, VertexLayout } from 'wallhammer-web/base';
import { cubeFaceOf, hashInts, shapeHash, spherePatchMesh, unit } from 'wallhammer-web/gen-core';
import type { CellContent, CellId, CellInstances, CellMesh } from 'wallhammer-web/gen-core';
import { BLOCK_M, KIND, MAT, blockSummary, isOpenKind, planBlock } from './blocks.ts';
import type { BlockPlan, Building, Detail, Sign } from './blocks.ts';
import { crowdOf } from './crowds.ts';
import { lampThresholdByte } from './sun.ts';
import { BEAM_TILT, CAR_BLOB_M, CITY_LAYOUT, DRONE_LIGHT_M, GLOW_GROW_M, GLOW_KIND, GLOW_LAYOUT, MeshWriter, SIGN_LAYOUT, writeBox, writeCylinder, writeGlow, writeSignQuad } from './geometry.ts';
import type { PartLook } from './geometry.ts';
import { BLOCKS_PER_FACE, MEAN_BLOCK_M, RADIUS_M, SHAPE, blockDirection, blockFrame, planeToWorld } from './layout.ts';

export { SHAPE } from './layout.ts';
/** Raise when the output of the generator changes on purpose (it is written into every cell). */
export const DOMAIN_VERSION = 6;
export const ROOT_LEVEL = 0;
export const LEAF_LEVEL = 7;

/** Blocks along the edge of a cell of a level. */
export const blocksPerCell = (level: number): number => BLOCKS_PER_FACE >> level;
/**
 * Quads along the edge of the ground patch: the same on every level. A child morphs into the surface made of every
 * second of its vertices, which is its parent's only when the parent has as many quads over twice the length.
 */
export const GROUND_QUADS = 32;
export const groundQuads = (_level: number): number => GROUND_QUADS;

/**
 * How many blocks the light map averages at a point of the ground: the span of one quad of the coarsest level whose
 * grid has a vertex there. A pure function of the point, so every cell that has a vertex at it gives it the same
 * light, and a child fully morphed into its parent shows exactly the parent's light (the patch thins the child's
 * colours to the parent's vertices). Points off every grid (none of the patch's) take the leaf span.
 */
export function lightSpanAt(s: number, t: number): number {
  const n = (1 << LEAF_LEVEL) * GROUND_QUADS;
  const u = ((s + 1) / 2) * n;
  const v = ((t + 1) / 2) * n;
  const iu = Math.round(u);
  const iv = Math.round(v);
  let level = LEAF_LEVEL;
  if (Math.abs(u - iu) < 1e-3 && Math.abs(v - iv) < 1e-3) {
    let k = iu | iv;
    level = k === 0 ? ROOT_LEVEL : LEAF_LEVEL;
    while (k !== 0 && (k & 1) === 0 && level > ROOT_LEVEL) {
      k >>= 1;
      level--;
    }
  }
  return blocksPerCell(level) / GROUND_QUADS;
}

/**
 * One flying car slot: start (cell metres, where its car starts the slot) and the speed's whole number of slots per
 * period (`CarSlot.rate`) | the world vector of one block metre along the slot and the slot's length in block metres |
 * phase (block metres), the slot's index round its lane's loop, the sense along the loop (±1) and the lane's 16-bit
 * hash | the slots round the loop and the gate (`CarSlot.gate`).
 */
export const CAR_LAYOUT: VertexLayout = {
  stride: 64,
  attribs: [
    { name: 'i_slot', size: 4, type: 'f32', offset: 0 },
    { name: 'i_axis', size: 4, type: 'f32', offset: 16 },
    { name: 'i_lane', size: 4, type: 'f32', offset: 32 },
    { name: 'i_ring', size: 4, type: 'f32', offset: 48 },
  ],
};
/** Floats per car slot instance. */
export const CAR_FLOATS = 16;
/**
 * Instance layout of the people (archetype `walker`, crowds.ts): the stretch's start (cell metres) and length | the
 * world vector of one metre along it (standing: the way the figure faces) and its round trips per WALK_PERIOD_S |
 * the phase, the figure's look and two unused.
 */
export const WALKER_LAYOUT: VertexLayout = {
  stride: 48,
  attribs: [
    { name: 'i_walk0', size: 4, type: 'f32', offset: 0 },
    { name: 'i_walk1', size: 4, type: 'f32', offset: 16 },
    { name: 'i_walk2', size: 4, type: 'f32', offset: 32 },
  ],
};
/** Floats per walker instance. */
export const WALKER_FLOATS = 12;

/** What a level shows. */
interface LevelRule {
  /** Finest part detail drawn for buildings with roofs at or above `bandRoofM` (others get `detail` − 1, at least 0). */
  detail: Detail;
  bandRoofM: number;
  /** Buildings with lower roofs are left to the block's far box (0: every building is drawn). */
  minRoofM: number;
  skyline: boolean;
  /** Lowest mean height of a block mass (lower ones are left to the light map of the ground). */
  massMinM: number;
  signDetail: Detail | -1;
  /** Street lamps: 0 none, 1 avenues only (every second), 2 all. Shop lights only on levels with all signs. */
  lamps: 0 | 1 | 2;
  /** Size of a lamp's glow point, metres. */
  lampGlowM: number;
  cars: boolean;
  /** Whether the level plans its blocks at all (levels 0–2 only look at the tower blocks). */
  blocks: 'all' | 'towers' | 'none';
}

const LEVELS: Record<number, LevelRule> = {
  7: { detail: 2, bandRoofM: 0, minRoofM: 0, skyline: false, massMinM: 0, signDetail: 2, lamps: 2, lampGlowM: 0.45, cars: true, blocks: 'all' },
  6: { detail: 1, bandRoofM: 0, minRoofM: 0, skyline: false, massMinM: 0, signDetail: 1, lamps: 2, lampGlowM: 0.7, cars: true, blocks: 'all' },
  5: { detail: 1, bandRoofM: 30, minRoofM: 0, skyline: false, massMinM: 0, signDetail: 0, lamps: 2, lampGlowM: 1.2, cars: true, blocks: 'all' },
  4: { detail: 1, bandRoofM: 200, minRoofM: 60, skyline: true, massMinM: 0, signDetail: 0, lamps: 1, lampGlowM: 2.5, cars: false, blocks: 'all' },
  3: { detail: 0, bandRoofM: 1e9, minRoofM: 200, skyline: true, massMinM: 24, signDetail: -1, lamps: 0, lampGlowM: 4, cars: false, blocks: 'all' },
  2: { detail: 0, bandRoofM: 1e9, minRoofM: 500, skyline: false, massMinM: 0, signDetail: -1, lamps: 0, lampGlowM: 0, cars: false, blocks: 'towers' },
  1: { detail: 0, bandRoofM: 1e9, minRoofM: 1e9, skyline: false, massMinM: 0, signDetail: -1, lamps: 0, lampGlowM: 0, cars: false, blocks: 'none' },
  0: { detail: 0, bandRoofM: 1e9, minRoofM: 1e9, skyline: false, massMinM: 0, signDetail: -1, lamps: 0, lampGlowM: 0, cars: false, blocks: 'none' },
};

/** The rule of a level (levels outside 0–7 take the nearest). */
export function levelRule(level: number): LevelRule {
  return LEVELS[Math.max(ROOT_LEVEL, Math.min(LEAF_LEVEL, level))]!;
}
/** Finest level without buildings: its ground shows the light map. */
export const LIGHT_MAP_LEVEL = 2;
/** Smallest tower drawn on the far level 2. */
const FAR_TOWER_M = 500;

/** First block of a cell: bi along the face's v (the cell's y index), bj along u (its x index). */
export function cellFirstBlock(cell: CellId): { bi0: number; bj0: number; n: number } {
  const n = blocksPerCell(cell.level);
  return { bi0: cell.y * n, bj0: cell.x * n, n };
}

/** Blocks of a cell: their plans with the block's offset in the cell (block metres). */
export function cellBlocks(seed: number, cell: CellId): { plan: BlockPlan; ox: number; oz: number }[] {
  const { bi0, bj0, n } = cellFirstBlock(cell);
  const rule = levelRule(cell.level);
  const out: { plan: BlockPlan; ox: number; oz: number }[] = [];
  if (rule.blocks === 'none') return out;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      // The far level asks only the blocks whose summary has a tower tall enough to show.
      if (rule.blocks === 'towers' && blockSummary(seed, cell.face, bi0 + i, bj0 + j).towerM < FAR_TOWER_M) continue;
      out.push({ plan: planBlock(seed, cell.face, bi0 + i, bj0 + j), ox: i * BLOCK_M, oz: j * BLOCK_M });
    }
  }
  return out;
}

/** The look byte of a building (see `PartLook.look`). */
export const lookByte = (b: Building): number => (b.grid & 3) | ((b.tint & 3) << 2) | (b.crown ? 16 : 0) | (b.atrium ? 32 : 0);
const look = (b: Building, mat: number, flag = 0): PartLook => ({ mat, lit: b.lit, warm: b.warm, hue: b.hue, seed: b.seed, flag, look: lookByte(b), mech: b.mech });
/** Length of a searchlight beam, metres (it reaches the cloud deck). */
export const BEAM_M = 1300;
/**
 * How far a beam leans out at most (share of its length): its two tilts (`BEAM_TILT` each, on the frame's two
 * horizontal axes) can peak together, √2 · tilt over a length of √(1 + 2 · tilt²). The cell's bounds grow by this.
 */
export const BEAM_LEAN = (Math.SQRT2 * BEAM_TILT) / Math.sqrt(1 + 2 * BEAM_TILT * BEAM_TILT) + 0.005;

function writeBuilding(w: MeshWriter, b: Building, ox: number, oz: number, detail: Detail): void {
  for (const p of b.boxes) if (p.detail <= detail) writeBox(w, ox, oz, p.x0, p.y0, p.z0, p.x1, p.y1, p.z1, look(b, p.mat));
  for (const c of b.cyls) if (c.detail <= detail) writeCylinder(w, ox, oz, c.x, c.z, c.r, c.y0, c.y1, c.sides, look(b, c.mat));
}

/** Right and normal of a facing (0 +x, 1 −x, 2 +z, 3 −z): the text runs along "right" seen from the front. */
const FACING: readonly { r: readonly [number, number]; n: readonly [number, number] }[] = [
  { r: [0, -1], n: [1, 0] },
  { r: [0, 1], n: [-1, 0] },
  { r: [1, 0], n: [0, 1] },
  { r: [-1, 0], n: [0, -1] },
];

/** A sign: a dark panel and one quad per glyph in front of it (or one animated quad for a screen). */
function writeSign(w: MeshWriter, s: Sign, ox: number, oz: number, twoSided: boolean): void {
  const sides = twoSided ? [s.facing, (s.facing ^ 1) as 0 | 1 | 2 | 3] : [s.facing];
  for (const f of sides) {
    const { r, n } = FACING[f]!;
    const cx = ox + s.x + n[0] * (f === s.facing ? 0 : -0.06);
    const cz = oz + s.z + n[1] * (f === s.facing ? 0 : -0.06);
    const at = (u: number, v: number, lift: number): [number, number, number] => [cx + r[0] * u + n[0] * lift, s.y + v, cz + r[1] * u + n[1] * lift];
    const hw = s.w / 2;
    const hh = s.h / 2;
    if (s.style === 'screen') {
      writeSignQuad(w, [at(-hw, -hh, 0), at(hw, -hh, 0), at(hw, hh, 0), at(-hw, hh, 0)], 0, s.w / s.h, 0, 1, s.glyphs[0] ?? 0, s.hue, 1, s.anim);
      continue;
    }
    writeSignQuad(w, [at(-hw, -hh, 0), at(hw, -hh, 0), at(hw, hh, 0), at(-hw, hh, 0)], 0, s.w / s.h, 0, 1, 0, s.hue, 2, s.anim);
    const count = s.glyphs.length;
    const margin = Math.min(s.w, s.h) * 0.12;
    if (s.vertical) {
      const gh = (s.h - 2 * margin) / count;
      const gw = Math.min(s.w - 2 * margin, gh * 0.95);
      for (let k = 0; k < count; k++) {
        const top = hh - margin - k * gh;
        writeSignQuad(w, [at(-gw / 2, top - gh * 0.95, 0.03), at(gw / 2, top - gh * 0.95, 0.03), at(gw / 2, top, 0.03), at(-gw / 2, top, 0.03)], 0, 1, 0, 1, s.glyphs[k]!, s.hue, 0, s.anim);
      }
    } else {
      const gw = Math.min((s.w - 2 * margin) / count, (s.h - 2 * margin) * 0.9);
      const gh = Math.min(s.h - 2 * margin, gw * 1.15);
      const left = -(gw * count) / 2;
      for (let k = 0; k < count; k++) {
        const u0 = left + k * gw;
        writeSignQuad(w, [at(u0 + gw * 0.05, -gh / 2, 0.03), at(u0 + gw * 0.95, -gh / 2, 0.03), at(u0 + gw * 0.95, gh / 2, 0.03), at(u0 + gw * 0.05, gh / 2, 0.03)], 0, 1, 0, 1, s.glyphs[k]!, s.hue, 0, s.anim);
      }
    }
  }
}

/**
 * The far massing of a block (levels 3 and 4): what the level leaves out of a block becomes one box over the lot at the
 * mean roof height of those buildings (weighted by their footprints), with the mean look of them. A block of low
 * houses is one lit box from afar; its towers are drawn on their own.
 */
function writeBlockMass(w: MeshWriter, p: BlockPlan, ox: number, oz: number, below: number, minMeanM: number): void {
  let area = 0;
  let h = 0;
  let lit = 0;
  let warm = 0;
  let first: Building | null = null;
  for (const b of p.buildings) {
    if (b.roof >= below || b.roof <= 0) continue;
    const a = (b.x1 - b.x0) * (b.z1 - b.z0);
    area += a;
    h += b.roof * a;
    lit += b.lit * a;
    warm += b.warm * a;
    first ??= b;
  }
  if (!first || area <= 0 || h / area < minMeanM) return;
  const [x0, z0, x1, z1] = p.lot;
  const lotArea = (x1 - x0) * (z1 - z0);
  // The box covers the lot inside the sidewalk, scaled down to the built share so open yards stay open.
  const share = Math.min(1, area / Math.max(1, lotArea));
  const inset = 4 + (1 - share) * 0.25 * Math.min(x1 - x0, z1 - z0);
  const mat = p.kind === KIND.industry ? MAT.metal : MAT.home;
  writeBox(w, ox, oz, x0 + inset, 0, z0 + inset, x1 - inset, h / area, z1 - inset, { mat, lit: lit / area, warm: warm / area, hue: first.hue, seed: first.seed, flag: 0, look: lookByte(first), mech: 0 });
}

// --- On the sphere -----------------------------------------------------------------------------------------------------

type V3 = [number, number, number];
const clampBlock = (b: number): number => Math.max(0, Math.min(BLOCKS_PER_FACE - 1, b));

/**
 * Lays the vertices a writer holds in block metres of the cell (x from the cell's first block along bi, z along bj,
 * y up) on the sphere, relative to the cell's origin. With `normals` the vertices are city vertices: the block normal
 * at bytes 12–14 is turned into the world by the frame of the vertex's block and written there, the block normal
 * itself goes to bytes 24–26 and the face to byte 27.
 */
function placeOnSphere(w: MeshWriter, face: number, bi0: number, bj0: number, origin: readonly number[], normals: boolean): void {
  const frames = new Map<number, ReturnType<typeof blockFrame>>();
  const p: V3 = [0, 0, 0];
  w.mapVertices((_i, x, y, z, view, o) => {
    planeToWorld(face, bi0 * BLOCK_M + x, y, bj0 * BLOCK_M + z, p);
    if (normals) {
      const bi = clampBlock(bi0 + Math.floor(x / BLOCK_M));
      const bj = clampBlock(bj0 + Math.floor(z / BLOCK_M));
      const key = bi * BLOCKS_PER_FACE + bj;
      let f = frames.get(key);
      if (!f) frames.set(key, (f = blockFrame(face, bi, bj)));
      const nx = view.getInt8(o + 12);
      const ny = view.getInt8(o + 13);
      const nz = view.getInt8(o + 14);
      view.setInt8(o + 24, nx);
      view.setInt8(o + 25, ny);
      view.setInt8(o + 26, nz);
      view.setInt8(o + 27, face);
      const wx = nx * f.x[0] + ny * f.up[0] + nz * f.z[0];
      const wy = nx * f.x[1] + ny * f.up[1] + nz * f.z[1];
      const wz = nx * f.x[2] + ny * f.up[2] + nz * f.z[2];
      const l = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
      view.setInt8(o + 12, Math.round((wx / l) * 127));
      view.setInt8(o + 13, Math.round((wy / l) * 127));
      view.setInt8(o + 14, Math.round((wz / l) * 127));
    }
    return [p[0] - origin[0]!, p[1] - origin[1]!, p[2] - origin[2]!];
  });
}

// --- The light map ------------------------------------------------------------------------------------------------------

/**
 * Linear emissive light of a block seen from far above (rgb), and how much of it is city (0 open ground, 1 built; the
 * ground shader dims the street lines by it). Dark ground with sharp bright structure: the tower blocks of the centres
 * carry most of the light (cool white, the tallest brightest), the low districts round them are a dim warm, the works
 * are dark with the specks of their burning stacks, open ground is black.
 */
export function blockLight(seed: number, face: number, bi: number, bj: number): [number, number, number, number] {
  const s = blockSummary(seed, face, bi, bj);
  const core = Math.max(0, Math.min(1, (s.core - 0.45) / 0.4));
  switch (s.kind) {
    case KIND.tower: {
      // Windows: brighter the taller and the more lit, and much brighter in the strongest centres.
      // Both towers of a block count (their lit share times their height).
      const k = (0.06 * s.towerLit + 1.9 * (s.towerLight / 1000)) * (0.6 + 1.8 * core * core);
      // Warm gold at the edges of a centre, cool white in its heart (so a centre never reads as cloud).
      const c2 = core * core;
      return [k * (1.0 - 0.2 * c2), k * (0.74 + 0.14 * c2), k * (0.48 + 0.55 * c2), 1];
    }
    case KIND.terrace:
      return [0.2 * (0.5 + core), 0.13 * (0.5 + core), 0.075 * (0.5 + core), 0.9];
    case KIND.low:
      return [0.085 * (0.45 + 1.3 * core), 0.055 * (0.45 + 1.3 * core), 0.032 * (0.45 + 1.3 * core), 0.8];
    case KIND.industry:
      // Dark works; a stack burning is a hot speck from orbit.
      return [0.01 + 0.05 * s.flames, 0.006 + 0.015 * s.flames, 0.005 + 0.003 * s.flames, 0.6];
    case KIND.water:
      return [0.002, 0.003, 0.006, 0];
    case KIND.park:
      return [0.004, 0.007, 0.004, 0];
    case KIND.field:
      return [0.012, 0.02, 0.045, 0];
    default:
      // A plaza at a corner of the cube's face: lit white.
      return [0.6, 0.6, 0.65, 0.5];
  }
}

/**
 * Light map bytes of a point of the planet, averaged over the blocks within `spanBlocks` of it. `memo` keeps the light
 * of the blocks a patch has asked already (a vertex's neighbours share most of their blocks).
 */
function lightMapAt(seed: number, dir: readonly [number, number, number], spanBlocks: number, memo: Map<number, [number, number, number, number]>): [number, number, number, number] {
  const { face, s, t } = cubeFaceOf(dir);
  spanBlocks = spanBlocks > 0 ? spanBlocks : lightSpanAt(s, t);
  const bu = ((s + 1) / 2) * BLOCKS_PER_FACE;
  const bv = ((t + 1) / 2) * BLOCKS_PER_FACE;
  const half = Math.max(0.5, spanBlocks / 2);
  const i0 = clampBlock(Math.floor(bv - half + 0.5));
  const i1 = clampBlock(Math.ceil(bv + half - 0.5) - 1);
  const j0 = clampBlock(Math.floor(bu - half + 0.5));
  const j1 = clampBlock(Math.ceil(bu + half - 0.5) - 1);
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  let n = 0;
  for (let i = i0; i <= Math.max(i0, i1); i++) {
    for (let j = j0; j <= Math.max(j0, j1); j++) {
      const key = (face * BLOCKS_PER_FACE + i) * BLOCKS_PER_FACE + j;
      let l = memo.get(key);
      if (!l) memo.set(key, (l = blockLight(seed, face, i, j)));
      r += l[0];
      g += l[1];
      b += l[2];
      a += l[3];
      n++;
    }
  }
  // Bytes: the square root of the light over its range (0–4), so the dim districts keep their steps.
  const enc = (v: number): number => Math.max(0, Math.min(255, Math.round(Math.sqrt(v / n / 4) * 255)));
  return [enc(r), enc(g), enc(b), Math.round((a / n) * 255)];
}

/** Decodes a light map byte back to linear light (the ground shader does the same). */
export const decodeLight = (byte: number): number => 4 * (byte / 255) * (byte / 255);

// --- The cell -----------------------------------------------------------------------------------------------------------

/**
 * How far the ground's skirts hang under its edges: half again the sag of the parent's triangles, which is the most a
 * coarser neighbour's edge can lie under this cell's edge (scripts/verify.ts, check 6), and at least 2 m.
 */
export function skirtDepth(level: number): number {
  return Math.max(2, 1.5 * SHAPE.facetDropM(Math.max(0, level - 1), groundQuads(Math.max(0, level - 1))));
}

/**
 * The ground of a cell: a patch of the sphere at height 0 with skirts, its colour the light map. Every level carries
 * it: the far levels show it, the near ones take from it how bright the district round a street is.
 */
export function groundPatch(seed: number, cell: CellId): ReturnType<typeof spherePatchMesh> {
  const quads = groundQuads(cell.level);
  const memo = new Map<number, [number, number, number, number]>();
  const inv = 1 / RADIUS_M;
  return spherePatchMesh({
    radiusM: RADIUS_M,
    face: cell.face,
    level: cell.level,
    x: cell.x,
    y: cell.y,
    quads,
    heightAt: () => 0,
    colorAt: (x, y, z) => lightMapAt(seed, [x * inv, y * inv, z * inv], 0, memo),
    skirtDepth: skirtDepth(cell.level),
    declareGridTopology: true,
  });
}

/** Padding of a walker's stretch ends in the bounds: the far quad's greatest height (3 m) and a little. */
export const WALKER_PAD_M = 3.5;
/** A gate at the end of a seam lane: lights on a ring of this radius round the lane, metres. */
export const GATE_RING_M = 5;
const GATE_LIGHTS = 12;
const DRONE_TAG = 0xd70e;
const DRONE_COLOURS: readonly (readonly [number, number, number])[] = [
  [1, 0.2, 0.15],
  [0.9, 0.95, 1],
  [0.2, 1, 0.5],
  [0.2, 0.8, 1],
];

/** Generates one cell. Pure: (seed, cell) → content. */
export function generateCell(seed: number, cell: CellId): CellContent {
  const rule = levelRule(cell.level);
  const { bi0, bj0 } = cellFirstBlock(cell);
  const blocks = cellBlocks(seed, cell);
  const origin = SHAPE.origin(cell);
  const city = new MeshWriter(CITY_LAYOUT, 4096);
  const signs = new MeshWriter(SIGN_LAYOUT, 1024);
  const glow = new MeshWriter(GLOW_LAYOUT, 1024);
  const cars: number[] = [];
  const carIds: number[] = [];
  const walkers: number[] = [];
  const walkerIds: number[] = [];
  const beamFeet: [number, number, number][] = [];
  let glowMax = 0;
  let droneReach = 0;
  for (const { plan, ox, oz } of blocks) {
    const open = isOpenKind(plan.kind);
    for (const b of plan.buildings) {
      // Open ground is one flat surface over the block: drawn on every level that draws blocks.
      if (open) {
        writeBuilding(city, b, ox, oz, 0);
        continue;
      }
      if (b.roof < rule.minRoofM) continue;
      const d = (b.roof >= rule.bandRoofM ? rule.detail : Math.max(0, rule.detail - 1)) as Detail;
      writeBuilding(city, b, ox, oz, d);
      // Warning lights only where they can resolve: all of them on the near levels, the highest one of a building on
      // level 5, none further out (a point of a metre seen from kilometres would be drawn far larger than it is).
      if (cell.level >= 6) for (const [x, y, z] of b.warn) writeGlow(glow, ox + x, y, oz + z, 1, 0.1, 0.05, 0.6, GLOW_KIND.blink);
      else if (cell.level === 5 && b.warn.length > 0) {
        const top = b.warn.reduce((a, c) => (c[1] > a[1] ? c : a));
        writeGlow(glow, ox + top[0], top[1], oz + top[2], 1, 0.1, 0.05, 1.2, GLOW_KIND.blink);
      }
      for (const [x, y, z, r] of b.flames) {
        writeBox(city, ox, oz, x - r, y, z - r, x + r, y + r * 1.6, z + r, look(b, MAT.flame));
        writeGlow(glow, ox + x, y + r * 1.2, oz + z, 1, 0.55, 0.2, r * 2.2, GLOW_KIND.flame);
        glowMax = Math.max(glowMax, r * 2.2);
        // Tongues of fire and smoke rising from the stack: puffs on a loop, each at its own place in the rise.
        if (rule.detail >= 1) for (let k = 0; k < 8; k++) writeGlow(glow, ox + x + r * 0.07 * (k - 3.5), y + r * 0.8, oz + z + r * 0.05 * ((k * 3) % 8 - 3.5), 1, 0.5, 0.15, r * 1.1, GLOW_KIND.tongue, k / 8);
      }
      // Searchlights: drawn wherever the building is.
      for (const [x, y, z] of b.beams) {
        const c = b.hue % 3 === 0 ? [0.75, 0.85, 1] : b.hue % 3 === 1 ? [1, 0.9, 0.75] : [0.7, 1, 0.95];
        writeGlow(glow, ox + x, y, oz + z, c[0]!, c[1]!, c[2]!, BEAM_M, GLOW_KIND.beam, ((b.id >>> 12) % 128) / 127);
        beamFeet.push([ox + x, y, oz + z]);
      }
    }
    // Coarse levels: what they leave out of the block is one box of its mean height.
    if (rule.skyline && !open) writeBlockMass(city, plan, ox, oz, rule.minRoofM, rule.massMinM);
    if (rule.signDetail >= 0) for (const s of plan.signs) if (s.detail <= rule.signDetail) writeSign(signs, s, ox, oz, s.vertical && s.w < 2.5);
    if (rule.lamps > 0) {
      let k = 0;
      const bi = bi0 + Math.round(ox / BLOCK_M);
      const bj = bj0 + Math.round(oz / BLOCK_M);
      plan.lamps.forEach((l, index) => {
        if (l.kind === 1) {
          if (rule.signDetail >= 2) writeGlow(glow, ox + l.x, l.y, oz + l.z, l.r, l.g, l.b, 0.35, 0);
          return;
        }
        if (rule.lamps === 1 && (l.radius < 20 || k++ % 2 === 1)) return;
        // A street lamp carries in its phase byte the sun's height under which it burns (sun.ts, the same threshold
        // its point light takes in main.ts).
        writeGlow(glow, ox + l.x, l.y, oz + l.z, l.r, l.g, l.b, rule.lampGlowM, 0, lampThresholdByte(seed, cell.face, bi, bj, index) / 127);
        glowMax = Math.max(glowMax, rule.lampGlowM);
      });
    }
    // Drones over the near blocks: lights flying rounds of 12–40 m between 30 m and the lower roofs, strobing.
    if (rule.signDetail >= 1) {
      const n = plan.kind === KIND.tower ? 3 : plan.kind === KIND.industry ? 1 : 2;
      for (let k = 0; k < n; k++) {
        const h = hashInts(seed, DRONE_TAG, cell.face, plan.bi, plan.bj, k);
        const r = (m: number): number => unit(hashInts(h, m));
        const radius = 12 + 28 * r(1);
        const y = 30 + 150 * r(2) * r(2);
        const c = DRONE_COLOURS[Math.floor(r(3) * DRONE_COLOURS.length) % DRONE_COLOURS.length]!;
        writeGlow(glow, ox + 30 + 68 * r(4), y, oz + 30 + 68 * r(5), c[0], c[1], c[2], radius, GLOW_KIND.drone, r(6));
        droneReach = Math.max(droneReach, radius + 4 + 3 * DRONE_LIGHT_M);
      }
    }
    // Steam from the vents of the street, near levels only.
    if (rule.signDetail >= 1) for (const [x, z] of plan.vents) for (let k = 0; k < 6; k++) writeGlow(glow, ox + x + 0.15 * (k - 2.5), 0.2, oz + z + 0.1 * ((k * 5) % 6 - 2.5), 1, 0.8, 0.7, 1.6, GLOW_KIND.steam, k / 6);
    if (rule.cars) {
      for (const c of plan.cars) {
        // The slot in block metres of the cell, from where its car starts to where it leaves.
        const sx = ox + c.x;
        const sz = oz + c.z;
        const ax = c.dir === 0 ? 1 : c.dir === 1 ? -1 : 0;
        const az = c.dir === 2 ? 1 : c.dir === 3 ? -1 : 0;
        const x0 = ax < 0 ? sx + c.length : sx;
        const z0 = az < 0 ? sz + c.length : sz;
        const a = planeToWorld(cell.face, bi0 * BLOCK_M + x0, c.y, bj0 * BLOCK_M + z0);
        const e = planeToWorld(cell.face, bi0 * BLOCK_M + x0 + ax * c.length, c.y, bj0 * BLOCK_M + z0 + az * c.length);
        const k = 1 / c.length;
        cars.push(
          a[0] - origin[0], a[1] - origin[1], a[2] - origin[2], c.rate,
          (e[0] - a[0]) * k, (e[1] - a[1]) * k, (e[2] - a[2]) * k, c.length,
          c.phase, c.index, c.sense, c.lane,
          c.ring, c.gate, 0, 0,
        );
        // A gate where a seam lane ends at a corner plaza: a ring of lights round the lane at its end.
        if (c.gate !== 0) {
          const atEnd = c.gate === 1;
          const gx = (atEnd ? x0 + ax * c.length : x0) - ox;
          const gz = (atEnd ? z0 + az * c.length : z0) - oz;
          for (let g = 0; g < GATE_LIGHTS; g++) {
            const t = (g / GATE_LIGHTS) * 2 * Math.PI;
            const r = GATE_RING_M;
            // The ring stands square to the lane: across it and up.
            writeGlow(glow, ox + gx + (ax === 0 ? Math.cos(t) * r : 0), c.y + Math.sin(t) * r, oz + gz + (az === 0 ? Math.cos(t) * r : 0), 0.35, 0.95, 1, 0.55, GLOW_KIND.lamp);
          }
          glowMax = Math.max(glowMax, 0.55);
        }
        // Logical id: the lane slot (block, place, direction), the same at every level that shows it.
        carIds.push(plan.bi * 4096 + Math.floor(c.x * 8) + c.dir, plan.bj * 4096 + Math.floor(c.z * 8) + Math.floor(c.y));
      }
    }
    // People on the pavements, on the leaf level only (they are drawn to WALKER_FAR_M from the eye).
    if (rule.signDetail >= 2) {
      const crowd = crowdOf(seed, plan);
      for (let k = 0; k < crowd.length; k++) {
        const w = crowd[k]!;
        const xs = bi0 * BLOCK_M + ox + w.x;
        const zs = bj0 * BLOCK_M + oz + w.z;
        // 2 cm over the ground (a height of exactly 0 is sunk with the buildings' feet).
        const a = planeToWorld(cell.face, xs, 0.02, zs);
        const dl = Math.max(w.length, 1);
        const e = planeToWorld(cell.face, xs + w.dx * dl, 0.02, zs + w.dz * dl);
        walkers.push(
          a[0] - origin[0], a[1] - origin[1], a[2] - origin[2], w.length,
          (e[0] - a[0]) / dl, (e[1] - a[1]) / dl, (e[2] - a[2]) / dl, w.rate,
          w.phase, w.look, 0, 0,
        );
        walkerIds.push((0x80000000 | (plan.bi << 8) | plan.bj) >>> 0, k);
      }
    }
  }
  const patch = groundPatch(seed, cell);
  const meshes: CellMesh[] = [{ material: 'ground', mesh: patch.mesh, ...(patch.gridTopology ? { gridTopology: patch.gridTopology } : {}) }];
  // The patch's origin is the cell's origin (both the middle of the cell on the sphere); its bounds start the cell's.
  const min: V3 = [patch.bounds.min[0], patch.bounds.min[1], patch.bounds.min[2]];
  const max: V3 = [patch.bounds.max[0], patch.bounds.max[1], patch.bounds.max[2]];
  const grow = (p: readonly number[], pad: number): void => {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[k]! - pad);
      max[k] = Math.max(max[k]!, p[k]! + pad);
    }
  };
  if (!city.empty) {
    placeOnSphere(city, cell.face, bi0, bj0, origin, true);
    meshes.push({ material: 'city', mesh: city.mesh() });
    // Signs and neon stand off the walls by a metre at most.
    grow(city.min, 1);
    grow(city.max, 1);
  }
  if (!signs.empty) {
    placeOnSphere(signs, cell.face, bi0, bj0, origin, false);
    meshes.push({ material: 'sign', mesh: signs.mesh() });
    grow(signs.min, 1);
    grow(signs.max, 1);
  }
  if (!glow.empty) {
    placeOnSphere(glow, cell.face, bi0, bj0, origin, false);
    meshes.push({ material: 'glow', mesh: glow.mesh() });
    // A glow quad spreads three times its drawn size round its centre, and the shader draws a point at most 1.6 times
    // its size plus GLOW_GROW_M (a steam puff grows to 2.1 sizes); a puff rises up to six sizes (steam 7 m) and drifts
    // half as far sideways. A drone flies its round about its point, bobbing 4 m (`droneReach`), drawn at most
    // GLOW_GROW_M over its size.
    const g = Math.max(glowMax, 1.6);
    const pad = Math.max(3 * (2.1 * 1.6 * g + GLOW_GROW_M) + 1.3 * Math.max(6 * g, 7) + 1, droneReach + 3 * GLOW_GROW_M + 1);
    grow(glow.min, pad);
    grow(glow.max, pad);
    // Searchlights: up the local up from their foot to the cloud deck, leaning out by a share of their length.
    for (const [x, y, z] of beamFeet) {
      const top = planeToWorld(cell.face, bi0 * BLOCK_M + x, y + BEAM_M, bj0 * BLOCK_M + z);
      grow([top[0] - origin[0], top[1] - origin[1], top[2] - origin[2]], BEAM_M * BEAM_LEAN + 25);
    }
  }
  const instances: CellInstances[] = [];
  if (walkers.length > 0) {
    instances.push({ archetype: 'walker', data: { layout: WALKER_LAYOUT, data: Float32Array.from(walkers) }, ids: Uint32Array.from(walkerIds) });
    // Both ends of every stretch, with the figure's height and the umbrella's reach (and the far quad's height).
    for (let i = 0; i < walkers.length; i += WALKER_FLOATS) {
      const len = walkers[i + 3]!;
      grow([walkers[i]!, walkers[i + 1]!, walkers[i + 2]!], WALKER_PAD_M);
      grow([walkers[i]! + walkers[i + 4]! * len, walkers[i + 1]! + walkers[i + 5]! * len, walkers[i + 2]! + walkers[i + 6]! * len], WALKER_PAD_M);
    }
  }
  if (cars.length > 0) {
    const data: InstanceData = { layout: CAR_LAYOUT, data: Float32Array.from(cars) };
    instances.push({ archetype: 'car', data, ids: Uint32Array.from(carIds.map((v) => v >>> 0)) });
    // Both ends of every slot, with the body (4 m), the bob (0.6 m) and the blob round it (three times CAR_BLOB_M).
    for (let i = 0; i < cars.length; i += CAR_FLOATS) {
      const len = cars[i + 7]!;
      grow([cars[i]!, cars[i + 1]!, cars[i + 2]!], 5 + 3 * CAR_BLOB_M);
      grow([cars[i]! + cars[i + 4]! * len, cars[i + 1]! + cars[i + 5]! * len, cars[i + 2]! + cars[i + 6]! * len], 5 + 3 * CAR_BLOB_M);
    }
  }
  const f = (v: number, up: boolean): number => {
    const r = Math.fround(v);
    return up ? (r < v ? Math.fround(v + Math.abs(v) * 1e-7 + 1e-3) : r) : r > v ? Math.fround(v - Math.abs(v) * 1e-7 - 1e-3) : r;
  };
  const bounds: CellContent['bounds'] = { min: [f(min[0], false), f(min[1], false), f(min[2], false)], max: [f(max[0], true), f(max[1], true), f(max[2], true)] };
  // The coarse levels with buildings (3 and 4) state a smaller error than the default share of their edge: what they
  // leave out is low (masses stand for it) and lit by the ground, so they split later and the descent between 20 and
  // 10 km draws far fewer cells. The dither fade hides the change.
  const coarse = cell.level === 3 || cell.level === 4;
  const error = coarse ? ((blocksPerCell(cell.level) * MEAN_BLOCK_M) / 192) * 0.55 : undefined;
  return { cell, domainVersion: DOMAIN_VERSION, bounds, meshes, instances, shapeHash: shapeHash(SHAPE), ...(error === undefined ? {} : { error }) };
}

/** Where a point of the planet lies in the block grid: its face and block units (v along bi, u along bj). */
export function blockAt(dir: readonly [number, number, number]): { face: number; bv: number; bu: number } {
  const { face, s, t } = cubeFaceOf(dir);
  return { face, bv: ((t + 1) / 2) * BLOCKS_PER_FACE, bu: ((s + 1) / 2) * BLOCKS_PER_FACE };
}

export { blockDirection };
