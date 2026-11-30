// Headless checks of the neon city's generator on its planet, on the CPU:
//
//   node scripts/verify.ts [--seed 7]
//
//   1. determinism: the same seed and cell give the same bytes twice; another seed gives other bytes;
//   2. a cell made alone equals the same cell made among its neighbours (made first, then the cell again);
//   3. the encoded cell decodes and re-encodes to the same bytes;
//   4. a block's plan does not depend on the cell or level that asks for it;
//   5. cube-face seams: every point of a face's edge projected onto each other face it lies on is a block corner there
//      (all 12 edges and 8 corners met), the streets on both sides of each edge are equally wide, and the ground of
//      two cells across a seam shares its edge;
//   6. no ground gap between levels: where a cell meets a coarser neighbour, the coarse edge sags less under the fine
//      edge than the fine cell's skirt reaches, for every fine edge vertex;
//   7. buildings stand on the ground: their lowest vertices lie SINK_M under the sphere, deeper than the ground's
//      triangles sag at any level that draws buildings, and never deeper;
//   8. every level has what it should: the ground everywhere, the city where it draws buildings, signs, glow and cars
//      on the near levels (a cell with a mesh missing fails);
//   9. the bounds of a cell hold everything its shaders draw from it: vertices, every glow kind's farthest reach by the
//      shader's formulas (with its pixel-size cap), the beams' lean and the car slots with their largest blob;
//  10. flying lanes continue along both axes: neighbouring slots of a lane agree, every slot has its successor, and the
//      car leaving one slot is the car entering the next (the same identity and look), also after long run times;
//  11. the craft's collision query agrees with the generated buildings: every vertex of a near cell's buildings lies on
//      or in one of the query's boxes; a craft flown at full boost at the tallest tower touches it first and keeps
//      its radius from every box after every step; a narrow gap and an inside corner neither trap nor take it in;
//  12. sizes, times and the mix of block kinds, printed for the report;
//  13. no displayed sign string (after its cut) is on the deny list of brands and titles;
//  14. the craft's placed mesh keeps its winding (basis determinant +1);
//  15. a fully morphed child ground lands on its parent's triangles and shows the parent's light at its vertices;
//  16. traffic across the seams: on all 12 edges, from both faces, every crossing avenue is one road (flying lanes and
//      street cars agree in count, height, phase and sense, the car handed over is the same car), the lanes over an
//      edge have one owner and end at gates at the 8 corners; the craft flies a lane across a seam;
//  17. the people keep to the pavements, plazas and park paths (never a roadway or a building), walk at a person's
//      pace, are denser in bright districts, and the cells' bounds hold them.
//  18. the sun's angle is a pure, periodic function of the clock; its default is the release's night exactly; the
//      street lamps' and windows' thresholds are deterministic and cover the dusk band

import { CUBE_FACE_AXES, cellId, cubeFaceCoords, cubeFaceOf, cubeWarp } from 'wallhammer-web/gen-core';
import { LOOP_M, lineKey, loopAlong } from '../src/lanes.ts';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { decodeCell, encodeCell } from 'wallhammer-web/world';
import { CAR_PERIOD_S, KIND, blockTop, carIdentity, carLook, planBlock, signString, signText, strongestCentre } from '../src/blocks.ts';
import { DENIED_NAMES } from '../src/deny.ts';
import { BEAM_LEAN, CAR_FLOATS, GROUND_QUADS, WALKER_FLOATS, LEAF_LEVEL, ROOT_LEVEL, cellBlocks, generateCell, groundPatch, groundQuads, levelRule, skirtDepth } from '../src/cell.ts';
import { glyphWords } from '../src/glyphs.ts';
import { WALK_PERIOD_S, WALKER_REACH_M, crowdOf, onPavement } from '../src/crowds.ts';
import { CRAFT_RADIUS_M, CRAFT_VARIANTS, SolidCache, advanceCraft, craftMesh, craftMeshBasis, craftPlane } from '../src/craft.ts';
import type { CraftState } from '../src/craft.ts';
import { blockSolids, insideAny, solidsNear } from '../src/solids.ts';
import { BEAM_TILT, CAR_BLOB_M, DRONE_LIGHT_M, GLOW_GROW_M, GLOW_KIND } from '../src/geometry.ts';
import { BLOCKS_PER_FACE, RADIUS_M, SHAPE, SINK_M, blockDirection, planeToWorld } from '../src/layout.ts';
import { DAY_MINUTES, LAMP_ON_DEG, SUN_NIGHT_DEG, WINDOW_KEEP_SHARE, WINDOW_OFF_DEG, dayShare, duskShare, lampOn, lampThresholdByte, lampThresholdDeg, sunDegAt, sunDirection, sunElevationDeg, windowDay, windowDayMean } from '../src/sun.ts';

const si = process.argv.indexOf('--seed');
const seed = si >= 0 ? Number(process.argv[si + 1]) : 7;
let failures = 0;
const fail = (msg: string): void => {
  failures++;
  console.log(`FAIL: ${msg}`);
};
type V3 = [number, number, number];
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const bytesOf = (c: CellId): Uint8Array => encodeCell(generateCell(seed, c));
const key = (c: CellId): string => `${c.face}/${c.level}/${c.x}/${c.y}`;

/** World positions (metres from the planet's centre) of a mesh of a cell. */
function worldVertices(content: CellContent, material: string): V3[] {
  const m = content.meshes.find((x) => x.material === material);
  if (!m) return [];
  const o = SHAPE.origin(content.cell);
  const view = new DataView(m.mesh.vertices.buffer, m.mesh.vertices.byteOffset, m.mesh.vertices.byteLength);
  const stride = m.mesh.layout.stride;
  const out: V3[] = [];
  for (let i = 0; i + stride <= m.mesh.vertices.byteLength; i += stride) out.push([view.getFloat32(i, true) + o[0], view.getFloat32(i + 4, true) + o[1], view.getFloat32(i + 8, true) + o[2]]);
  return out;
}
const len = (v: readonly number[]): number => Math.hypot(v[0]!, v[1]!, v[2]!);
const dot3 = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross3 = (a: readonly number[], b: readonly number[]): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const sub3 = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const norm3 = (v: readonly number[]): V3 => {
  const l = len(v) || 1;
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};

// Cells at every level: in the middle of face 4 (the start), on a seam (face 4 and its neighbours), at a corner.
const sample: CellId[] = [];
for (let level = ROOT_LEVEL; level <= LEAF_LEVEL; level++) {
  const n = 2 ** level;
  const mid = n >> 1;
  for (const [x, y] of [[mid, mid], [mid - 1, mid], [n - 1, mid], [0, 0], [n - 1, n - 1]] as const) if (x >= 0 && y >= 0 && x < n && y < n) sample.push(cellId(4, level, x, y));
  sample.push(cellId(1, level, 0, mid >> 1), cellId(2, level, n - 1, 0));
}
for (const c of sample) if (c.x < 0 || c.y < 0 || c.x >= 2 ** c.level || c.y >= 2 ** c.level) fail(`sample cell ${key(c)} lies outside its face`);
const sampleKeys = [...new Set(sample.map(key))];
const cells = sampleKeys.map((k) => sample.find((c) => key(c) === k)!);

// 1, 2.
const t0 = performance.now();
const alone = new Map<string, Uint8Array>();
for (const c of cells) alone.set(key(c), bytesOf(c));
const tAlone = performance.now() - t0;
for (const c of cells) {
  const k = key(c);
  if (!same(alone.get(k)!, bytesOf(c))) fail(`cell ${k} differs between two runs`);
  const n = 2 ** c.level;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && c.x + dx >= 0 && c.y + dy >= 0 && c.x + dx < n && c.y + dy < n) generateCell(seed, cellId(c.face, c.level, c.x + dx, c.y + dy));
  if (!same(alone.get(k)!, bytesOf(c))) fail(`cell ${k} made among its neighbours differs from the cell made alone`);
}
{
  const leaf = cellId(4, LEAF_LEVEL, 64, 64);
  if (same(encodeCell(generateCell(seed, leaf)), encodeCell(generateCell(seed + 1, leaf)))) fail('seed + 1 gives the same bytes');
}

// 3.
for (const c of cells) if (!same(alone.get(key(c))!, encodeCell(decodeCell(alone.get(key(c))!)))) fail(`cell ${key(c)} does not round-trip through decode`);

// 4: the blocks of a leaf cell, asked for by its parent and grandparent.
{
  const leaf = cellId(4, LEAF_LEVEL, 64, 64);
  for (const up of [1, 2]) {
    const parent = cellId(4, leaf.level - up, leaf.x >> up, leaf.y >> up);
    const fromParent = new Map(cellBlocks(seed, parent).map((b) => [`${b.plan.bi},${b.plan.bj}`, JSON.stringify(b.plan)]));
    const own = cellBlocks(seed, leaf);
    // A leaf holds 2 × 2 distinct blocks, and the parent holds every one of them.
    if (new Set(own.map((b) => `${b.plan.bi},${b.plan.bj}`)).size !== 4) fail(`the leaf ${key(leaf)} holds ${own.length} blocks, 4 distinct expected`);
    if (fromParent.size !== 4 ** (up + 1)) fail(`the cell ${key(parent)} holds ${fromParent.size} blocks, ${4 ** (up + 1)} expected`);
    for (const b of own) if (fromParent.get(`${b.plan.bi},${b.plan.bj}`) !== JSON.stringify(b.plan)) fail(`block ${b.plan.bi},${b.plan.bj} differs by the cell that asks`);
  }
}

// 5: seams.
{
  // Every point of a face's edge projected explicitly onto each other face it lies on: there it must be a corner of
  // that face's block grid (whole coordinates) and map back to the same point. The pairs of faces met this way are
  // the cube's 12 edges, and the points on three faces its 8 corners.
  let corners = 0;
  let worst = 0;
  const edges = new Set<string>();
  const cubeCorners = new Set<string>();
  const onFace = (face: number, d: V3): [number, number] | null => {
    const [s0, t0] = cubeFaceCoords(face, d);
    return Number.isFinite(s0) && Math.abs(s0) <= 1 + 1e-9 && Math.abs(t0) <= 1 + 1e-9 ? [s0, t0] : null;
  };
  for (let face = 0; face < 6; face++) {
    for (let k = 0; k <= BLOCKS_PER_FACE; k += 8) {
      for (const [bv, bu] of [[0, k], [BLOCKS_PER_FACE, k], [k, 0], [k, BLOCKS_PER_FACE]] as const) {
        const d = blockDirection(face, bv, bu);
        const on: number[] = [];
        for (let other = 0; other < 6; other++) {
          if (other === face) continue;
          const st = onFace(other, d);
          if (!st) continue;
          on.push(other);
          const gu = ((st[0] + 1) / 2) * BLOCKS_PER_FACE;
          const gv = ((st[1] + 1) / 2) * BLOCKS_PER_FACE;
          const back = blockDirection(other, gv, gu);
          const e = len([back[0] - d[0], back[1] - d[1], back[2] - d[2]]) * RADIUS_M;
          // Whole block coordinates on the other face, one of them on its edge.
          const edgeOff = Math.min(Math.abs(gu), Math.abs(gu - BLOCKS_PER_FACE), Math.abs(gv), Math.abs(gv - BLOCKS_PER_FACE));
          worst = Math.max(worst, e, Math.abs(gu - Math.round(gu)) * 150, Math.abs(gv - Math.round(gv)) * 150, edgeOff * 150);
          edges.add([face, other].sort().join('-'));
          corners++;
        }
        if (on.length === 0) fail(`a point of the edge of face ${face} lies on no other face`);
        if (on.length === 2) cubeCorners.add([face, ...on].sort().join('-'));
      }
    }
  }
  if (edges.size !== 12) fail(`the seams met ${edges.size} of the cube's 12 edges`);
  if (cubeCorners.size !== 8) fail(`the seams met ${cubeCorners.size} of the cube's 8 corners`);
  if (worst > 0.01) fail(`block corners on the seams disagree between faces by ${worst.toFixed(4)} m`);
  // The streets on the seams: on every edge, the block on each side has the same street half width on the shared line
  // (the neighbour block found by projecting a point just across the edge onto the other face).
  let streets = 0;
  for (let face = 0; face < 6; face++) {
    for (const [bv, bu, side] of [[0.5, 100.5, 0], [BLOCKS_PER_FACE - 0.5, 100.5, 1], [100.5, 0.5, 2], [100.5, BLOCKS_PER_FACE - 0.5, 3]] as const) {
      const bi = Math.floor(bv);
      const bj = Math.floor(bu);
      const out = side === 0 ? [-0.5, bu] : side === 1 ? [BLOCKS_PER_FACE + 0.5, bu] : side === 2 ? [bv, -0.5] : [bv, BLOCKS_PER_FACE + 0.5];
      // Just across: the direction half a block past the edge on the face's own (unclamped) chart.
      const sU = (out[1]! / BLOCKS_PER_FACE) * 2 - 1;
      const sV = (out[0]! / BLOCKS_PER_FACE) * 2 - 1;
      const a = CUBE_FACE_AXES[face]!;
      const dAcross = norm3([0, 1, 2].map((c) => a.n[c]! + a.u[c]! * cubeWarp(sU) + a.v[c]! * cubeWarp(sV)));
      const g = cubeFaceOf(dAcross);
      if (g.face === face) {
        fail(`the point across edge ${side} of face ${face} is still on it`);
        continue;
      }
      const gi = Math.min(BLOCKS_PER_FACE - 1, Math.floor(((g.t + 1) / 2) * BLOCKS_PER_FACE));
      const gj = Math.min(BLOCKS_PER_FACE - 1, Math.floor(((g.s + 1) / 2) * BLOCKS_PER_FACE));
      const pa = planBlock(seed, face, bi, bj);
      const pb = planBlock(seed, g.face, gi, gj);
      const sideB = gi === 0 ? 0 : gi === BLOCKS_PER_FACE - 1 ? 1 : gj === 0 ? 2 : 3;
      if (pa.street[side] !== pb.street[sideB]) fail(`the street on the edge of faces ${face} and ${g.face} is ${pa.street[side]} m wide on one side and ${pb.street[sideB]} m on the other`);
      streets++;
    }
  }
  if (streets !== 24) fail(`${streets} of 24 seam streets compared`);
  // The ground of the two leaf cells across the seam between face 4 (x = 0 edge) and its neighbour shares its edge.
  for (const level of [3, 5, LEAF_LEVEL]) {
    const n = 2 ** level;
    const a = cellId(4, level, 0, n >> 1);
    // The neighbour cell holds the point just across the seam.
    const across = blockDirection(4, (BLOCKS_PER_FACE >> 1) + 0.5, -0.01);
    const f2 = cubeFaceOf(across);
    if (f2.face === 4) {
      fail('the point across the seam is still on face 4');
      continue;
    }
    const b = cellId(f2.face, level, Math.min(n - 1, Math.floor(((f2.s + 1) / 2) * n)), Math.min(n - 1, Math.floor(((f2.t + 1) / 2) * n)));
    const va = worldVertices(generateCell(seed, a), 'ground').filter((p) => len(p) > RADIUS_M - 0.01);
    const vb = worldVertices(generateCell(seed, b), 'ground').filter((p) => len(p) > RADIUS_M - 0.01);
    // On the seam: the two largest components of the direction are equal.
    const onSeam = (p: V3): boolean => {
      const a = p.map(Math.abs).sort((x, y) => y - x);
      return (a[0]! - a[1]!) / a[0]! < 1e-6;
    };
    const ea = va.filter(onSeam);
    const eb = vb.filter(onSeam);
    let unmatched = 0;
    for (const p of ea) if (!eb.some((q) => len([p[0] - q[0], p[1] - q[1], p[2] - q[2]]) < 0.01)) unmatched++;
    if (ea.length === 0) fail(`no ground vertices on the seam of cell ${key(a)}`);
    else if (unmatched > 0) fail(`level ${level}: ${unmatched} of ${ea.length} seam vertices of ${key(a)} have no partner in ${key(b)}`);
  }
  console.log(`seams: ${corners} projections of edge points onto the other face agree within ${(worst * 1000).toFixed(2)} mm (all 12 edges, 8 corners); 24 seam streets as wide on both sides`);
}

// 6: ground gaps between levels.
{
  let worstShare = 0;
  for (let level = 1; level < LEAF_LEVEL; level++) {
    const n = 2 ** level;
    // A cell left of the middle of the face: its right edge is inside the face.
    const coarse = cellId(4, level, (n >> 1) - 1, n >> 1);
    const fine = cellId(4, level + 1, 2 * (coarse.x + 1), 2 * coarse.y);
    const onEdge = (p: V3, lv: number, at: number): boolean => {
      const f = cubeFaceOf(p);
      return f.face === 4 && Math.abs(((f.s + 1) / 2) * 2 ** lv - at) < 1e-5;
    };
    // The skirt's top repeats the edge's vertices: each place once.
    const distinct = (ps: V3[]): V3[] => [...new Map(ps.map((p) => [p.map((x) => Math.round(x * 1000)).join(','), p] as const)).values()];
    const ce = distinct(worldVertices({ ...generateCell(seed, coarse), meshes: [{ material: 'ground', mesh: groundPatch(seed, coarse).mesh }] } as CellContent, 'ground').filter((p) => len(p) > RADIUS_M - 0.01 && onEdge(p, level, coarse.x + 1)));
    const fe = distinct(worldVertices({ ...generateCell(seed, fine), meshes: [{ material: 'ground', mesh: groundPatch(seed, fine).mesh }] } as CellContent, 'ground').filter((p) => len(p) > RADIUS_M - 0.01 && onEdge(p, level + 1, fine.x)));
    const tOf = (p: V3): number => cubeFaceOf(p).t;
    ce.sort((a, b) => tOf(a) - tOf(b));
    const skirt = skirtDepth(level + 1);
    let worst = 0;
    let missed = 0;
    for (const d of fe) {
      const t = tOf(d);
      const i = ce.findIndex((c, k) => k + 1 < ce.length && tOf(c) <= t + 1e-7 && tOf(ce[k + 1]!) >= t - 1e-7);
      if (i < 0) {
        missed++;
        continue;
      }
      const A = ce[i]!;
      const B = ce[i + 1]!;
      const u: V3 = [d[0] / len(d), d[1] / len(d), d[2] / len(d)];
      const axb = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
      const ba = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
      const uxba = [u[1] * ba[2]! - u[2] * ba[1]!, u[2] * ba[0]! - u[0] * ba[2]!, u[0] * ba[1]! - u[1] * ba[0]!];
      const r = len(axb) / len(uxba);
      if (!Number.isFinite(r)) fail(`level ${level}: the coarse edge under a fine vertex has no finite radius`);
      worst = Math.max(worst, len(d) - r);
    }
    // Every fine edge vertex, the two ends included, has a coarse segment over it.
    if (fe.length !== groundQuads(level + 1) + 1) fail(`level ${level + 1}: ${fe.length} vertices on the fine edge, ${groundQuads(level + 1) + 1} expected`);
    if (missed > 0) fail(`level ${level} → ${level + 1}: ${missed} of ${fe.length} fine edge vertices have no coarse segment over them`);
    if (fe.length === 0 || ce.length < 2) fail(`level ${level}: no edge vertices to compare`);
    if (worst > skirt) fail(`level ${level} → ${level + 1}: the coarse edge sags ${worst.toFixed(3)} m under the fine edge, the skirt reaches ${skirt.toFixed(3)} m`);
    worstShare = Math.max(worstShare, worst / skirt);
  }
  console.log(`ground between levels: the worst sag is ${(worstShare * 100).toFixed(1)} % of the skirt (levels 1–7)`);
}

// 7, 8, 9.
const centre = strongestCentre(seed, 4);
{
  const want: Record<number, string[]> = { 0: ['ground'], 1: ['ground'], 2: ['ground', 'city'], 3: ['ground', 'city', 'glow'], 4: ['ground', 'city', 'glow'], 5: ['ground', 'city', 'sign', 'glow'], 6: ['ground', 'city', 'sign', 'glow'], 7: ['ground', 'city', 'sign', 'glow'] };
  let checkedBounds = 0;
  let glowChecked = 0;
  for (let level = ROOT_LEVEL; level <= LEAF_LEVEL; level++) {
    const n = 2 ** level;
    // A cell of the dense centre round the start (face 4, its strongest centre near the middle).
    const per = BLOCKS_PER_FACE / n;
    const c = cellId(4, level, Math.floor(centre.bj / per), Math.floor(centre.bi / per));
    const content = generateCell(seed, c);
    const has = new Set(content.meshes.filter((m) => m.mesh.count > 0).map((m) => m.material));
    for (const m of want[level]!) if (!has.has(m)) fail(`cell ${key(c)} has no ${m} mesh`);
    if (levelRule(level).cars && !content.instances.some((i) => i.archetype === 'car' && i.data.data.length > 0)) fail(`cell ${key(c)} has no cars`);
    // 7.
    if (has.has('city')) {
      const v = worldVertices(content, 'city');
      const lowest = v.reduce((m, p) => Math.min(m, len(p)), Infinity);
      const drop = SHAPE.facetDropM(level, groundQuads(level));
      if (lowest < RADIUS_M - SINK_M - 0.01) fail(`cell ${key(c)}: a building reaches ${(RADIUS_M - lowest).toFixed(2)} m under the sphere`);
      if (RADIUS_M - SINK_M > RADIUS_M - drop - 0.25) fail(`cell ${key(c)}: the ground sags ${drop.toFixed(2)} m, too near the buildings' foot at ${SINK_M} m`);
      const feet = v.filter((p) => Math.abs(len(p) - (RADIUS_M - SINK_M)) < 0.01).length;
      if (feet === 0) fail(`cell ${key(c)}: no building stands on the ground`);
    }
    // 9: every vertex, every glow's reach and every car slot within the bounds.
    const b = content.bounds;
    const o = SHAPE.origin(c);
    const inside = (p: readonly number[], pad = 0): boolean => [0, 1, 2].every((k) => p[k]! - o[k]! - pad >= b.min[k]! - 1e-3 && p[k]! - o[k]! + pad <= b.max[k]! + 1e-3);
    for (const m of content.meshes) {
      if (m.material === 'glow') continue;
      for (const p of worldVertices(content, m.material)) if (!inside(p)) {
        fail(`cell ${key(c)}: a ${m.material} vertex lies outside the bounds`);
        break;
      }
    }
    // Glow: the farthest each kind reaches by the shader's formulas (the drawn size capped at 1.6 sizes + GLOW_GROW_M,
    // the quad three drawn sizes round its centre, puffs risen and drifted, beams leaning, drones on their round).
    const gm = content.meshes.find((m) => m.material === 'glow');
    if (gm) {
      const view = new DataView(gm.mesh.vertices.buffer, gm.mesh.vertices.byteOffset, gm.mesh.vertices.byteLength);
      for (let i = 0; i + 24 <= gm.mesh.vertices.byteLength; i += 24) {
        const p: V3 = [view.getFloat32(i, true) + o[0], view.getFloat32(i + 4, true) + o[1], view.getFloat32(i + 8, true) + o[2]];
        const kind = view.getUint8(i + 19);
        const size = view.getFloat32(i + 20, true);
        const quad = (base: number): number => 3 * (1.6 * base + GLOW_GROW_M);
        let ok: boolean;
        if (kind === GLOW_KIND.beam) {
          const u = norm3(p);
          ok = inside(p, 22) && inside([p[0] + u[0] * size, p[1] + u[1] * size, p[2] + u[2] * size], size * BEAM_LEAN + 22);
        } else if (kind === GLOW_KIND.drone) ok = inside(p, size + 4 + 3 * (DRONE_LIGHT_M + GLOW_GROW_M));
        else if (kind === GLOW_KIND.tongue) ok = inside(p, quad(size) + 1.3 * 6 * size);
        else if (kind === GLOW_KIND.steam) ok = inside(p, quad(2.1 * size) + 1.3 * 7);
        else ok = inside(p, quad(size));
        if (!ok) {
          fail(`cell ${key(c)}: a glow of kind ${kind} (size ${size.toFixed(2)} m) reaches out of the bounds`);
          break;
        }
        glowChecked++;
      }
    }
    for (const inst of content.instances) {
      // The people are checked by case 17.
      if (inst.archetype !== 'car') continue;
      const d = inst.data.data;
      for (let i = 0; i < d.length; i += CAR_FLOATS) {
        const s = [d[i]! + o[0], d[i + 1]! + o[1], d[i + 2]! + o[2]];
        const e = [s[0]! + d[i + 4]! * d[i + 7]!, s[1]! + d[i + 5]! * d[i + 7]!, s[2]! + d[i + 6]! * d[i + 7]!];
        if (!inside(s, 4.6 + 3 * CAR_BLOB_M) || !inside(e, 4.6 + 3 * CAR_BLOB_M)) {
          fail(`cell ${key(c)}: a car slot leaves the bounds`);
          break;
        }
        checkedBounds++;
      }
    }
  }
  if (checkedBounds === 0) fail('no car slots were checked against the bounds');
  if (glowChecked === 0) fail('no glow was checked against the bounds');
  // The beam's lean as the shader makes it (two tilts of BEAM_TILT on the frame's horizontal axes), sampled densely.
  let lean = 0;
  for (let k = 0; k < 20000; k++) {
    const sw = k * 0.0123;
    const hx = BEAM_TILT * Math.sin(sw);
    const hz = BEAM_TILT * Math.sin(sw * 1.37 + 1.3);
    lean = Math.max(lean, Math.hypot(hx, hz) / Math.hypot(hx, 1, hz));
  }
  if (lean > BEAM_LEAN) fail(`a searchlight leans ${lean.toFixed(3)} of its length out, the bounds allow ${BEAM_LEAN.toFixed(3)}`);
}

// 10: lanes, along both axes of the face: neighbouring slots agree, and every slot has the successor its lane expects,
// whose car is the car that left it.
{
  let handed = 0;
  let checked = 0;
  for (const axis of ['z', 'x'] as const) {
    for (const row of [64, 128, 200]) {
      // Along z the lane runs over blocks (row, j); along x over blocks (j, row).
      const at = (j: number): ReturnType<typeof planBlock>['cars'] => (axis === 'z' ? planBlock(seed, 4, row, j) : planBlock(seed, 4, j, row)).cars.filter((c) => (axis === 'z' ? c.dir >= 2 : c.dir < 2));
      for (let j = 100; j < 120; j++) {
        const a = at(j);
        const b = at(j + 1);
        if (a.length !== b.length) fail(`${axis} lane slots of blocks ${j} and ${j + 1} of row ${row} differ in count`);
        for (let k = 0; k < Math.min(a.length, b.length); k++) {
          const p = a[k]!;
          const q = b[k]!;
          const across = axis === 'z' ? p.x !== q.x : p.z !== q.z;
          if (p.length !== q.length || p.speed !== q.speed || p.phase !== q.phase || p.y !== q.y || across || p.dir !== q.dir || p.lane !== q.lane) fail(`${axis} lane slot ${k} breaks between blocks ${j} and ${j + 1} of row ${row}`);
          checked++;
        }
        const around = [...a, ...b, ...at(j - 1)];
        for (const p of a) {
          const nextIndex = (p.index + p.sense + p.ring) % p.ring;
          const next = around.find((q) => q.lane === p.lane && q.dir === p.dir && q.index === nextIndex);
          if (!next) {
            fail(`${axis} lane ${p.lane}: slot ${p.index} in block ${j} of row ${row} has no successor`);
            continue;
          }
          // Times of the wraps of this lane: the slot's car reaches its end when phase + t · speed hits a multiple of length.
          for (const epoch of [0, 1, 37, 100_000]) {
            for (let w = 1; w <= 3; w++) {
              const tIn = ((w * p.length - p.phase) / p.speed) % CAR_PERIOD_S;
              if (tIn <= 0.01 || tIn >= CAR_PERIOD_S - 0.01) continue;
              const before = carIdentity(p, epoch, tIn - 0.001);
              const after = carIdentity(next, epoch, tIn + 0.001);
              if (before !== after || carLook(p.lane, before) !== carLook(next.lane, after)) fail(`lane ${p.lane}: the car leaving slot ${p.index} (${before}) is not the car entering slot ${nextIndex} (${after}) at epoch ${epoch}`);
              handed++;
            }
          }
        }
      }
    }
  }
  if (checked === 0 || handed === 0) fail(`lanes: ${checked} slots and ${handed} hand-overs checked`);
  console.log(`lanes: ${checked} neighbouring slots agree on both axes, every slot has its successor, ${handed} hand-overs keep the car`);
}

// 11: the craft's solids.
{
  const leaf = cellId(4, LEAF_LEVEL, 64, 64);
  const content = generateCell(seed, leaf);
  const boxes = cellBlocks(seed, leaf).flatMap((b) => blockSolids(b.plan));
  let outside = 0;
  const v = worldVertices(content, 'city');
  for (const p of v) {
    const pl = craftPlane(p);
    if (!insideAny(boxes, pl.X, Math.max(0, pl.y), pl.Z, 0.05)) outside++;
  }
  if (v.length === 0) fail('no building vertices to compare with the solids');
  else if (outside > 0) fail(`${outside} of ${v.length} building vertices lie outside the craft's solids`);
  // Flown into the tallest tower of the blocks round the start, at full boost, for 6 s of single steps: after every
  // step the ball keeps its radius from every box (to 10 %), and its first contact is with the tower aimed at.
  let best = { x: 0, z: 0, top: 0, box: [0, 0, 0, 0, 0, 0] as number[] };
  for (let bj = 120; bj < 136; bj++) for (let bi = 120; bi < 136; bi++) for (const b of planBlock(seed, 4, bi, bj).buildings) if (b.top > best.top) best = { x: bi * 128 + (b.x0 + b.x1) / 2, z: bj * 128 + (b.z0 + b.z1) / 2, top: b.top, box: [bi * 128 + b.x0, 0, bj * 128 + b.z0, bi * 128 + b.x1, b.top, bj * 128 + b.z1] };
  const clearance = (boxes: readonly (readonly number[])[], x: number, y: number, z: number): number => {
    let d = Infinity;
    for (const b of boxes) {
      const dx = Math.max(b[0]! - x, 0, x - b[3]!);
      const dy = Math.max(b[1]! - y, 0, y - b[4]!);
      const dz = Math.max(b[2]! - z, 0, z - b[5]!);
      d = Math.min(d, Math.hypot(dx, dy, dz));
    }
    return d;
  };
  const cache = new SolidCache(seed, (f, i, j) => planBlock(seed, f, i, j));
  const y = Math.min(150, best.top / 2);
  // (y is the height of every approach)
  // Three approaches from 300 m out whose straight way to the tower passes no other building.
  const approaches: [number, number][] = [];
  for (let k = 0; k < 32 && approaches.length < 3; k++) {
    const a = (k * 2 * Math.PI) / 32;
    const [dx, dz] = [300 * Math.cos(a), 300 * Math.sin(a)];
    let clear = true;
    for (let u = 1; u >= 0 && clear; u -= 1 / 150) {
      const X = best.x + dx * u;
      const Z = best.z + dz * u;
      if (clearance([best.box], X, y, Z) < 1) break;
      const others = solidsNear(seed, 4, X, Z, 20).filter((b) => b.some((v, i) => v !== best.box[i]) && !(b[0] >= best.box[0]! - 0.01 && b[3] <= best.box[3]! + 0.01 && b[2] >= best.box[2]! - 0.01 && b[5] <= best.box[5]! + 0.01));
      if (clearance(others, X, y, Z) < CRAFT_RADIUS_M + 2) clear = false;
    }
    if (clear) approaches.push([dx, dz]);
  }
  if (approaches.length < 3) fail(`only ${approaches.length} clear approaches to the tallest tower`);
  for (const [dx, dz] of approaches) {
    const pos = planeToWorld(4, best.x + dx, y, best.z + dz);
    const aim = planeToWorld(4, best.x, y, best.z);
    const up = pos.map((c) => c / len(pos)) as V3;
    const d: V3 = [aim[0] - pos[0], aim[1] - pos[1], aim[2] - pos[2]];
    const k = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
    const h: V3 = [d[0] - up[0] * k, d[1] - up[1] * k, d[2] - up[2] * k];
    const craft: CraftState = { pos, fwd: h.map((c) => c / len(h)) as V3, speed: 500, vUp: 0, bank: 0, pitch: 0, carry: 0 };
    let hit = false;
    let inside = 0;
    for (let t = 0; t < 6; t += 1 / 120) {
      const contact = advanceCraft(craft, { thrust: 1, turn: 0, climb: 0, boost: true }, 1 / 120, cache).hit;
      const pl = craftPlane(craft.pos);
      if (contact && !hit) {
        hit = true;
        if (clearance([best.box], pl.X, pl.y, pl.Z) > CRAFT_RADIUS_M + 0.5) fail(`the craft flown at the tower from ${dx.toFixed(0)}, ${dz.toFixed(0)} first touched something else`);
      }
      if (insideAny(solidsNear(seed, pl.face, pl.X, pl.Z, 40), pl.X, pl.y, pl.Z) || clearance(solidsNear(seed, pl.face, pl.X, pl.Z, 40), pl.X, pl.y, pl.Z) < 0.9 * CRAFT_RADIUS_M) inside++;
    }
    if (!hit) fail(`the craft flown at the tower from ${dx.toFixed(0)}, ${dz.toFixed(0)} never touched it`);
    if (inside > 0) fail(`the craft flown at the tower from ${dx.toFixed(0)}, ${dz.toFixed(0)} came closer than its radius to a building in ${inside} steps`);
  }
  // Two boxes: a gap narrower than the craft and an inside corner, flown into at full boost. The craft never ends a
  // step inside either box or nearer than its radius, and does not stick (it still moves when steered out).
  {
    const B = 100;
    const fake = (boxes: [number, number, number, number, number, number][]) => (f: number, i: number, j: number) => {
      const plan = planBlock(seed, f, i, j);
      const own = f === 4 && i === B && j === B;
      return { ...plan, buildings: own ? [{ ...plan.buildings[0]!, boxes: boxes.map(([x0, y0, z0, x1, y1, z1]) => ({ ...plan.buildings[0]!.boxes[0]!, x0, y0, z0, x1, y1, z1 })), cyls: [], flames: [] }] : [] };
    };
    const fixtures: [string, [number, number, number, number, number, number][], V3, V3][] = [
      ['a gap of 4 m', [[20, 0, 10, 40, 80, 120], [44, 0, 10, 64, 80, 120]], [42, 30, -60], [42, 30, 60]],
      ['an inside corner', [[20, 0, 60, 100, 80, 80], [80, 0, 10, 100, 80, 80]], [30, 30, 10], [90, 30, 70]],
    ];
    for (const [name, boxes, from, to] of fixtures) {
      const plans = fake(boxes);
      const world = boxes.map(([x0, y0, z0, x1, y1, z1]) => [B * 128 + x0, y0, B * 128 + z0, B * 128 + x1, y1, B * 128 + z1]);
      const cache2 = new SolidCache(seed, plans as never);
      const pos = planeToWorld(4, B * 128 + from[0], from[1], B * 128 + from[2]);
      const aim = planeToWorld(4, B * 128 + to[0], to[1], B * 128 + to[2]);
      const up = norm3(pos);
      const d = sub3(aim, pos);
      const k = dot3(d, up);
      const craft: CraftState = { pos, fwd: norm3([d[0] - up[0] * k, d[1] - up[1] * k, d[2] - up[2] * k]), speed: 200, vUp: 0, bank: 0, pitch: 0, carry: 0 };
      let bad = 0;
      for (let t = 0; t < 4; t += 1 / 120) {
        advanceCraft(craft, { thrust: 1, turn: 0, climb: 0, boost: true }, 1 / 120, cache2);
        const pl = craftPlane(craft.pos);
        if (!craft.pos.every(Number.isFinite) || clearance(world, pl.X, pl.y, pl.Z) < 0.9 * CRAFT_RADIUS_M) bad++;
      }
      const stuck = craftPlane(craft.pos);
      for (let t = 0; t < 3; t += 1 / 120) advanceCraft(craft, { thrust: 1, turn: 0, climb: 1, boost: false }, 1 / 120, cache2);
      const freed = craftPlane(craft.pos);
      if (bad > 0) fail(`craft into ${name}: nearer than its radius to a box in ${bad} steps`);
      if (freed.y - stuck.y < 20) fail(`craft into ${name}: stuck (climbed ${(freed.y - stuck.y).toFixed(1)} m in 3 s)`);
    }
  }
  console.log(`craft: ${v.length} building vertices within the solids; three runs into a ${best.top.toFixed(0)} m tower touch it first and keep the craft's radius at every step; a 4 m gap and an inside corner neither trap nor take it in`);
}

// Glyphs: every Latin capital and digit has pixels, and the 128 pseudo-CJK glyphs are not all alike.
{
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
    const [lo, hi] = glyphWords(ch.charCodeAt(0));
    if (lo === 0 && hi === 0) fail(`glyph ${ch} is blank`);
  }
  const cjk = new Set<string>();
  for (let k = 128; k < 256; k++) cjk.add(glyphWords(k).join(','));
  if (cjk.size < 96) fail(`only ${cjk.size} distinct pseudo-CJK glyphs of 128`);
}

// 12: the city in numbers.
{
  const counts = [0, 0, 0, 0, 0, 0, 0, 0];
  let tallest = 0;
  let over300 = 0;
  const n = 64;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = planBlock(seed, 4, 96 + i, 96 + j);
      counts[p.kind]!++;
      const t = blockTop(p);
      if (t > 300) over300++;
      tallest = Math.max(tallest, t);
    }
  }
  const names = Object.keys(KIND);
  const mid = planeToWorld(4, 128 * 128, 1, 128 * 128);
  console.log(`planet radius ${RADIUS_M / 1000} km, ${BLOCKS_PER_FACE}² blocks a face; middle of face 4 at ${mid.map((v) => v.toFixed(0)).join(', ')}`);
  console.log(`blocks ${n}×${n} round the start: ${names.map((k, i) => `${k} ${counts[i]}`).join(', ')}; over 300 m ${over300}; tallest ${tallest.toFixed(0)} m`);
  for (let level = ROOT_LEVEL; level <= LEAF_LEVEL; level++) {
    const cs = cells.filter((c) => c.level === level);
    const sizes = cs.map((c) => alone.get(key(c))!.byteLength);
    const t1 = performance.now();
    for (const c of cs) generateCell(seed, c);
    const ms = (performance.now() - t1) / cs.length;
    console.log(`level ${level}: ${Math.round(Math.max(...sizes) / 1024)} KiB at most, ${ms.toFixed(1)} ms per cell`);
  }
  console.log(`first pass over ${cells.length} cells: ${tAlone.toFixed(0)} ms`);
}

// 14: the craft's placed triangles keep their winding: each face's cross product agrees with its normal, both carried
// by the mesh basis (determinant +1), for every variant and a banked, pitched state.
{
  let tris = 0;
  for (let k = 0; k < CRAFT_VARIANTS; k++) {
    const m = craftMesh(seed, k);
    const dv = new DataView(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength);
    const st = { pos: [3000, 24000, 7000] as V3, fwd: [1, 0, 0] as V3, speed: 0, vUp: 0, bank: 0.4, pitch: -0.2, carry: 0 };
    const up0 = norm3(st.pos);
    const f0 = st.fwd.map((v, i) => v - dot3(st.fwd, up0) * up0[i]!) as V3;
    st.fwd = norm3(f0);
    const b = craftMeshBasis(st as CraftState);
    const det = dot3(b.x, cross3(b.y, b.z));
    if (!(det > 0.99 && det < 1.01)) fail(`craft basis determinant ${det}`);
    const place = (v: V3): V3 => [0, 1, 2].map((i) => b.x[i]! * v[0] + b.y[i]! * v[1] + b.z[i]! * v[2]) as V3;
    const pos = (i: number): V3 => [dv.getFloat32(i * 20, true), dv.getFloat32(i * 20 + 4, true), dv.getFloat32(i * 20 + 8, true)];
    const nrm = (i: number): V3 => [dv.getInt8(i * 20 + 12), dv.getInt8(i * 20 + 13), dv.getInt8(i * 20 + 14)];
    let bad = 0;
    const idx = m.indices ?? new Uint16Array(0);
    for (let t = 0; t < idx.length; t += 3) {
      const [i0, i1, i2] = [idx[t]!, idx[t + 1]!, idx[t + 2]!];
      const p0 = place(pos(i0));
      const c = cross3(sub3(place(pos(i1)), p0), sub3(place(pos(i2)), p0));
      if (len(c) < 1e-9) continue;
      tris++;
      if (dot3(c, place(nrm(i0))) <= 0) bad++;
    }
    if (bad > 0) fail(`craft variant ${k}: ${bad} triangles wound against their normal once placed`);
  }
  console.log(`craft: ${tris} placed triangles wound with their normals (basis determinant +1)`);
}

// 13: no sign shows a real name. Every string a sign can show (each hash of a large sample, cut to every length the
// signs use) is checked against the deny list, word by word and as a whole; the two names a review found come out
// of the old generator must not come out again.
{
  let shown = 0;
  let hits = 0;
  const words = new Set<string>();
  for (let h = 0; h < 120_000; h++) {
    for (const max of [2, 3, 4, 5, 6, 7, 8, 10]) {
      const text = signString(signText(h, max));
      shown++;
      for (const w of [text.replace(/ /g, ''), ...text.split(' ')]) {
        if (w.length === 0) continue;
        words.add(w);
        if (DENIED_NAMES.has(w) && hits++ < 5) fail(`sign text of hash ${h} cut to ${max} shows ${w}`);
      }
    }
  }
  for (const [h, bad] of [[3794, 'LEGO'], [3780, 'PUMA']] as const) if (signString(signText(h, 8)).includes(bad)) fail(`signText(${h}, 8) still shows ${bad}`);
  console.log(`signs: ${shown} displayed strings (${words.size} distinct words), none on the deny list of ${DENIED_NAMES.size} names`);
}

// 15: a child fully morphed lies on its parent: every child vertex of the surface moved by its whole coarse shift lies
// in the plane of the parent's triangle over it, and at the parent's vertices it shows the parent's own light bytes.
{
  let checked = 0;
  let worstM = 0;
  const c0 = strongestCentre(seed, 4);
  for (let level = 1; level <= LEAF_LEVEL; level++) {
    const per = BLOCKS_PER_FACE >> level;
    const child = cellId(4, level, Math.floor(c0.bj / per), Math.floor(c0.bi / per));
    const parent = cellId(4, level - 1, child.x >> 1, child.y >> 1);
    const read = (c: CellId): { p: V3[]; top: boolean[]; color: number[][]; shift: number[]; coarse: number[][]; tris: number[] } => {
      const g = groundPatch(seed, c);
      const view = new DataView(g.mesh.vertices.buffer, g.mesh.vertices.byteOffset, g.mesh.vertices.byteLength);
      const out = { p: [] as V3[], top: [] as boolean[], color: [] as number[][], shift: [] as number[], coarse: [] as number[][], tris: [...(g.mesh.indices ?? [])] };
      for (let i = 0; i + 40 <= g.mesh.vertices.byteLength; i += 40) {
        out.p.push([view.getFloat32(i, true) + g.origin[0], view.getFloat32(i + 4, true) + g.origin[1], view.getFloat32(i + 8, true) + g.origin[2]]);
        out.top.push(view.getInt16(i + 18, true) === 0);
        out.color.push([0, 1, 2, 3].map((k) => view.getUint8(i + 20 + k)));
        out.shift.push(view.getFloat32(i + 24, true));
        out.coarse.push([0, 1, 2, 3].map((k) => view.getUint8(i + 36 + k)));
      }
      return out;
    };
    const P = read(parent);
    const C = read(child);
    // The parent's vertices by position (to 1 cm).
    const at = new Map<string, number>();
    const cm = (v: V3): string => v.map((x) => Math.round(x * 100)).join(',');
    P.p.forEach((v, i) => P.top[i] && at.set(cm(v), i));
    let onVertex = 0;
    let badLight = 0;
    for (let i = 0; i < C.p.length; i++) {
      if (!C.top[i]) continue;
      const v = C.p[i]!;
      const l = len(v);
      const m: V3 = [v[0] + (v[0] / l) * C.shift[i]!, v[1] + (v[1] / l) * C.shift[i]!, v[2] + (v[2] / l) * C.shift[i]!];
      let near = -1;
      for (let k = 0; k < P.p.length && near < 0; k++) if (P.top[k] && len(sub3(P.p[k]!, m)) < 0.01) near = k;
      if (near >= 0) {
        onVertex++;
        const pc = P.color[near]!;
        if (C.coarse[i]!.some((x, k) => x !== pc[k])) badLight++;
        continue;
      }
      // Between the parent's vertices: the parent's triangle the ray from the centre through the point crosses, and
      // how far along that ray the point lies from it.
      const u = norm3(m);
      let found = false;
      for (let t = 0; t + 2 < P.tris.length && !found; t += 3) {
        const [ia, ib, ic] = [P.tris[t]!, P.tris[t + 1]!, P.tris[t + 2]!];
        if (!P.top[ia] || !P.top[ib] || !P.top[ic]) continue;
        const [a, b, c] = [P.p[ia]!, P.p[ib]!, P.p[ic]!];
        const n = cross3(sub3(b, a), sub3(c, a));
        const dn = dot3(u, n);
        if (Math.abs(dn) < 1e-9) continue;
        const r = dot3(a, n) / dn;
        const x: V3 = [u[0] * r, u[1] * r, u[2] * r];
        const nn = dot3(n, n);
        if (![cross3(sub3(b, a), sub3(x, a)), cross3(sub3(c, b), sub3(x, b)), cross3(sub3(a, c), sub3(x, c))].every((e) => dot3(e, n) >= -1e-6 * nn)) continue;
        found = true;
        worstM = Math.max(worstM, Math.abs(len(m) - r));
      }
      if (!found) fail(`level ${level}: a morphed child vertex has no parent triangle over it`);
      checked++;
    }
    const want = (GROUND_QUADS / 2 + 1) ** 2;
    if (onVertex !== want) fail(`level ${level}: ${onVertex} morphed child vertices land on parent vertices, ${want} expected`);
    if (badLight > 0) fail(`level ${level}: ${badLight} morphed child vertices show other light than the parent's vertex there`);
  }
  if (worstM > 0.05) fail(`a morphed child lies up to ${worstM.toFixed(3)} m off its parent's surface`);
  console.log(`morph: on levels 1–${LEAF_LEVEL} a fully morphed child lands on its parent (${checked} points between its vertices within ${(worstM * 1000).toFixed(1)} mm, the light at its vertices the parent's)`);
}

// 16: traffic across the seams of the cube. For each of the 12 edges, from both of its faces: every avenue that
// crosses the edge is the same road on both sides (lanes.ts: loop, line, a continuous loop coordinate, the same sense
// on the same physical side), its flying lanes agree in count, height, speed, phase and sense, the slot leaving one
// face ends where the slot entering the other begins, and the car handed over is the same car; the lanes over the edge
// itself are emitted by exactly one face, run on slot to slot and end at a gate at both corners; all 8 corners have
// gates. Then the craft is flown along a lane across a seam.
{
  type Slot = ReturnType<typeof planBlock>['cars'][number];
  const last = BLOCKS_PER_FACE - 1;
  const slotEnds = (face: number, bi: number, bj: number, c: Slot): { entry: V3; exit: V3 } => {
    const ax = c.dir === 0 ? 1 : c.dir === 1 ? -1 : 0;
    const az = c.dir === 2 ? 1 : c.dir === 3 ? -1 : 0;
    const x0 = bi * 128 + (ax < 0 ? c.x + c.length : c.x);
    const z0 = bj * 128 + (az < 0 ? c.z + c.length : c.z);
    return { entry: planeToWorld(face, x0, c.y, z0), exit: planeToWorld(face, x0 + ax * c.length, c.y, z0 + az * c.length) };
  };
  // Local axis of a slot's line: 0 the lines of constant x (cars along z), 1 constant z.
  const slotAxis = (c: Slot): 0 | 1 => (c.dir >= 2 ? 0 : 1);
  const onLine = (c: Slot, axis: 0 | 1, at: number): boolean => slotAxis(c) === axis && Math.abs((axis === 0 ? c.x : c.z) - at) < 17;
  // The face coordinates of a direction on a given face, in block units (v along bi, u along bj).
  const blockUnits = (face: number, d: V3): { bv: number; bu: number } => {
    const [su, sv] = cubeFaceCoords(face, d);
    return { bv: ((sv + 1) / 2) * BLOCKS_PER_FACE, bu: ((su + 1) / 2) * BLOCKS_PER_FACE };
  };
  const edgesSeen = new Set<string>();
  const cornersWithGate = new Set<string>();
  let roads = 0;
  let laneMatches = 0;
  let handed = 0;
  let edgeSlots = 0;
  let worstGap = 0;
  for (let A = 0; A < 6; A++) {
    for (const e of [0, 1] as const) {
      for (const ie of [0, BLOCKS_PER_FACE]) {
        // The neighbour: the face of a point just past the middle of the edge.
        const past = blockDirection(A, e === 0 ? ie + (ie === 0 ? -0.5 : 0.5) : 128, e === 1 ? ie + (ie === 0 ? -0.5 : 0.5) : 128);
        const B = cubeFaceOf(past).face;
        const edgeName = [A, B].sort().join('-');
        edgesSeen.add(edgeName);
        // The edge's own key from both sides, and which side emits its lanes.
        const mid = blockDirection(A, e === 0 ? ie : 128, e === 1 ? ie : 128);
        const mb = blockUnits(B, mid);
        const eB: 0 | 1 = Math.abs(mb.bv - Math.round(mb.bv)) < 1e-6 && (Math.round(mb.bv) === 0 || Math.round(mb.bv) === BLOCKS_PER_FACE) ? 0 : 1;
        const ieB = Math.round(eB === 0 ? mb.bv : mb.bu);
        const kA = lineKey(A, e, ie);
        const kB = lineKey(B, eB, ieB);
        if (kA.loopAxis !== kB.loopAxis || kA.line !== kB.line) fail(`edge ${edgeName}: the seam avenue is road ${kA.loopAxis}/${kA.line} from face ${A} and ${kB.loopAxis}/${kB.line} from face ${B}`);
        if (kA.owner === kB.owner) fail(`edge ${edgeName}: ${kA.owner ? 'both faces' : 'neither face'} own the seam lanes`);
        for (const t of [0.1, 0.5, 0.9]) {
          const p = blockDirection(A, e === 0 ? ie : t * BLOCKS_PER_FACE, e === 1 ? ie : t * BLOCKS_PER_FACE);
          const q = blockUnits(B, p);
          const aA = loopAlong(kA, (e === 0 ? t * BLOCKS_PER_FACE : t * BLOCKS_PER_FACE) * 128);
          const aB = loopAlong(kB, (eB === 0 ? q.bu : q.bv) * 128);
          if (Math.abs(aA - aB) > 1e-3) fail(`edge ${edgeName}: the seam avenue's loop coordinate is ${aA.toFixed(3)} from face ${A}, ${aB.toFixed(3)} from face ${B}`);
        }
        // The lanes over the edge: the owner's, slot to slot along the whole edge, gates at the two corners.
        if (kA.owner) {
          const at = ie === 0 ? 0 : 128;
          const blockOf = (k: number): [number, number] => (e === 0 ? [ie === 0 ? 0 : last, k] : [k, ie === 0 ? 0 : last]);
          const lanes = new Map<string, { slots: { c: Slot; b: [number, number] }[] }>();
          for (let k = 0; k <= last; k++) {
            const [bi, bj] = blockOf(k);
            for (const c of planBlock(seed, A, bi, bj).cars) {
              if (!onLine(c, e, at)) continue;
              const id = `${c.lane}/${c.sense}`;
              if (!lanes.has(id)) lanes.set(id, { slots: [] });
              lanes.get(id)!.slots.push({ c, b: [bi, bj] });
            }
          }
          // The other face emits nothing over the edge.
          const atB = ieB === 0 ? 0 : 128;
          for (let k = 0; k <= last; k += 5) {
            const [bi, bj] = eB === 0 ? [ieB === 0 ? 0 : last, k] : [k, ieB === 0 ? 0 : last];
            if (planBlock(seed, B, bi, bj).cars.some((c) => onLine(c, eB, atB))) fail(`edge ${edgeName}: face ${B} emits lanes over the edge it does not own`);
          }
          if (lanes.size === 0) fail(`edge ${edgeName}: no lane over the edge`);
          for (const [id, { slots }] of lanes) {
            const byIndex = new Map(slots.map((x) => [x.c.index, x]));
            let gates = 0;
            for (const { c, b } of slots) {
              edgeSlots++;
              if (c.gate !== 0) {
                gates++;
                const g = slotEnds(A, b[0], b[1], c)[c.gate === 1 ? 'exit' : 'entry'];
                // The corner: the face's corner nearest the gate.
                const cx = e === 0 ? ie : b[0] === 0 ? 0 : BLOCKS_PER_FACE;
                const cz = e === 1 ? ie : b[1] === 0 ? 0 : BLOCKS_PER_FACE;
                const corner = planeToWorld(A, cx * 128, c.y, cz * 128);
                if (len(sub3(g, corner)) > 20) fail(`edge ${edgeName}: lane ${id} has a gate ${len(sub3(g, corner)).toFixed(1)} m from the corner`);
                cornersWithGate.add(norm3(corner).map((v) => Math.sign(Math.round(v * 1e6))).join(','));
                continue;
              }
              const next = byIndex.get((c.index + c.sense + c.ring) % c.ring);
              if (!next) {
                fail(`edge ${edgeName}: lane ${id} slot ${c.index} has no successor`);
                continue;
              }
              const gap = len(sub3(slotEnds(A, b[0], b[1], c).exit, slotEnds(A, next.b[0], next.b[1], next.c).entry));
              worstGap = Math.max(worstGap, gap);
            }
            if (gates !== 2) fail(`edge ${edgeName}: lane ${id} has ${gates} gates, 2 expected (one at each corner)`);
          }
        }
        // Every avenue crossing the edge.
        const cross = (1 - e) as 0 | 1;
        for (let j = 4; j < BLOCKS_PER_FACE; j += 4) {
          // On A: the block at the edge whose line j crosses it, and the point where the line meets the edge.
          const biA = e === 0 ? (ie === 0 ? 0 : last) : j;
          const bjA = e === 0 ? j : ie === 0 ? 0 : last;
          const p = blockDirection(A, e === 0 ? ie : j, e === 0 ? j : ie);
          const q = blockUnits(B, p);
          // On B: the same point lies on B's edge (constant bv or bu) and on one of its lines.
          const onV = Math.abs(q.bv - Math.round(q.bv)) < 1e-6 && (Math.round(q.bv) === 0 || Math.round(q.bv) === BLOCKS_PER_FACE);
          const ieB2 = Math.round(onV ? q.bv : q.bu);
          const jB = Math.round(onV ? q.bu : q.bv);
          const crossB = (onV ? 1 : 0) as 0 | 1;
          const biB = crossB === 1 ? (ieB2 === 0 ? 0 : last) : jB;
          const bjB = crossB === 1 ? jB : ieB2 === 0 ? 0 : last;
          const ka = lineKey(A, cross, j);
          const kb = lineKey(B, crossB, jB);
          roads++;
          if (ka.loopAxis !== kb.loopAxis || ka.line !== kb.line) {
            fail(`edge ${edgeName}: avenue ${j} of face ${A} is road ${ka.loopAxis}/${ka.line}, its continuation ${jB} on face ${B} is ${kb.loopAxis}/${kb.line}`);
            continue;
          }
          const aA = loopAlong(ka, ie * 128);
          const aB = loopAlong(kb, ieB2 * 128);
          const da = Math.min(Math.abs(aA - aB), LOOP_M - Math.abs(aA - aB));
          if (da > 1e-3) fail(`edge ${edgeName}: avenue ${j}: the loop coordinate jumps ${da.toFixed(3)} m at the seam`);
          // The street cars' sense on the same physical side: a point 5 m off the line, as each face measures it.
          const offDir = (face: number, axis: 0 | 1, line: number, d: V3): number => {
            const u = blockUnits(face, d);
            return axis === 0 ? u.bv * 128 - line * 128 : -(u.bu * 128 - line * 128);
          };
          const side = planeToWorld(A, cross === 0 ? j * 128 + 5 : ie * 128 + (ie === 0 ? 0.5 : -0.5), 0.01, cross === 0 ? ie * 128 + (ie === 0 ? 0.5 : -0.5) : j * 128 - 5);
          const sideAcross = planeToWorld(A, cross === 0 ? j * 128 + 5 : ie * 128 + (ie === 0 ? -0.5 : 0.5), 0.01, cross === 0 ? ie * 128 + (ie === 0 ? -0.5 : 0.5) : j * 128 - 5);
          const offA = offDir(A, cross, j, norm3(side));
          const offB = offDir(B, crossB, jB, norm3(sideAcross));
          const senseA = (offA > 0 ? 1 : -1) * (ka.flip ? -1 : 1);
          const senseB = (offB > 0 ? 1 : -1) * (kb.flip ? -1 : 1);
          if (senseA !== senseB) fail(`edge ${edgeName}: avenue ${j}: the street cars on one side drive one way on face ${A} and the other on face ${B}`);
          // The flying lanes over it.
          const atEdgeA = ie === 0 ? 0 : 128;
          const atEdgeB = ieB2 === 0 ? 0 : 128;
          const touches = (c: Slot, axis: 0 | 1, at: number): boolean => {
            const lo = axis === 0 ? c.z : c.x;
            return Math.abs(lo - at) < 1e-9 || Math.abs(lo + c.length - at) < 1e-9;
          };
          const sa = planBlock(seed, A, biA, bjA).cars.filter((c) => onLine(c, cross, 0) && touches(c, cross, atEdgeA));
          const sb = planBlock(seed, B, biB, bjB).cars.filter((c) => onLine(c, crossB, 0) && touches(c, crossB, atEdgeB));
          if (sa.length !== sb.length) fail(`edge ${edgeName}: avenue ${j}: ${sa.length} lane slots at the seam on face ${A}, ${sb.length} on face ${B}`);
          for (const a of sa) {
            const b = sb.find((x) => x.lane === a.lane && x.sense === a.sense);
            if (!b) {
              fail(`edge ${edgeName}: avenue ${j}: lane ${a.lane} does not go on onto face ${B}`);
              continue;
            }
            laneMatches++;
            if (a.y !== b.y || a.length !== b.length || a.rate !== b.rate || a.phase !== b.phase || a.speed !== b.speed || a.ring !== b.ring) fail(`edge ${edgeName}: avenue ${j}: lane ${a.lane} differs across the seam`);
            const ea = slotEnds(A, biA, bjA, a);
            const eb = slotEnds(B, biB, bjB, b);
            // Which leaves and which enters: the slot whose exit is at the seam hands its car to the other.
            const aLeaves = len(sub3(ea.exit, eb.entry)) < len(sub3(ea.entry, eb.exit));
            const gap = aLeaves ? len(sub3(ea.exit, eb.entry)) : len(sub3(eb.exit, ea.entry));
            worstGap = Math.max(worstGap, gap);
            if (gap > 0.01) fail(`edge ${edgeName}: avenue ${j}: lane ${a.lane} jumps ${gap.toFixed(3)} m at the seam`);
            const [from, to] = aLeaves ? [a, b] : [b, a];
            if ((from.index + from.sense + from.ring) % from.ring !== to.index) fail(`edge ${edgeName}: avenue ${j}: lane ${a.lane}: slot ${from.index} is followed by ${to.index} across the seam`);
            for (const epoch of [0, 5, 100_000]) {
              for (let w = 1; w <= 2; w++) {
                const tIn = ((w * from.length - from.phase) / from.speed) % CAR_PERIOD_S;
                if (tIn <= 0.01 || tIn >= CAR_PERIOD_S - 0.01) continue;
                const before = carIdentity(from, epoch, tIn - 0.001);
                const after = carIdentity(to, epoch, tIn + 0.001);
                if (before !== after || carLook(from.lane, before) !== carLook(to.lane, after)) fail(`edge ${edgeName}: avenue ${j}: the car leaving face ${aLeaves ? A : B} (${before}) is not the car entering (${after})`);
                handed++;
              }
            }
          }
        }
      }
    }
  }
  if (edgesSeen.size !== 12) fail(`seam traffic: ${edgesSeen.size} edges met, 12 expected`);
  if (cornersWithGate.size !== 8) fail(`seam traffic: gates at ${cornersWithGate.size} corners, 8 expected`);
  if (worstGap > 0.01) fail(`seam traffic: slots of a lane meet within ${worstGap.toFixed(3)} m`);
  if (laneMatches === 0 || handed === 0) fail('seam traffic: no lane was followed across a seam');
  console.log(`seam traffic: ${roads} avenue crossings of the 12 edges (from both faces) are one road each, ${laneMatches} lanes go on across with ${handed} hand-overs keeping the car, slots meet within ${(worstGap * 1000).toFixed(2)} mm; ${edgeSlots} slots over the edges, each edge owned by one face, every lane with a gate at both corners (8 corners)`);

  // The craft flown along a lane across a seam: from 200 m before the edge of face 4 with face 2, at a lane's height
  // and speed, it crosses without a hit, keeps its height and stays near the lane on the other face.
  {
    const A = 4;
    let done = false;
    for (let j = 128; j < 256 && !done; j += 4) {
      const lane = planBlock(seed, A, last, j).cars.find((c) => onLine(c, 1, 0) && c.dir === 0);
      if (!lane) continue;
      done = true;
      const X0 = BLOCKS_PER_FACE * 128 - 200;
      const start = planeToWorld(A, X0, lane.y, j * 128 + lane.z);
      const ahead = planeToWorld(A, X0 + 50, lane.y, j * 128 + lane.z);
      const st: CraftState = { pos: start, fwd: norm3(sub3(ahead, start)), speed: lane.speed, vUp: 0, bank: 0, pitch: 0, carry: 0 };
      const d0 = dot3(st.fwd, norm3(start));
      st.fwd = norm3([st.fwd[0] - norm3(start)[0] * d0, st.fwd[1] - norm3(start)[1] * d0, st.fwd[2] - norm3(start)[2] * d0]);
      const cache = new SolidCache(seed, (f, i, k) => planBlock(seed, f, i, k));
      const input = { thrust: Math.min(1, lane.speed / 70), turn: 0, climb: 0, boost: false };
      let hit = false;
      let crossed = false;
      let worstH = 0;
      let worstLateral = 0;
      for (let k = 0; k < Math.ceil(420 / lane.speed / 0.05); k++) {
        if (advanceCraft(st, input, 0.05, cache).hit) hit = true;
        const pl = craftPlane(st.pos);
        worstH = Math.max(worstH, Math.abs(pl.y - lane.y));
        if (pl.face !== A) {
          crossed = true;
          // On the other face: the lane's line there and the slot's across offset.
          const u = blockUnits(pl.face, norm3(st.pos));
          const p = blockUnits(pl.face, norm3(planeToWorld(A, BLOCKS_PER_FACE * 128, lane.y, j * 128)));
          const onV = Math.abs(p.bv - Math.round(p.bv)) < 1e-6 && (Math.round(p.bv) === 0 || Math.round(p.bv) === BLOCKS_PER_FACE);
          const lineM = (onV ? p.bu : p.bv) * 128;
          const posM = (onV ? u.bu : u.bv) * 128;
          const want = Math.abs(lane.z);
          worstLateral = Math.max(worstLateral, Math.abs(Math.abs(posM - lineM) - want));
        }
      }
      if (!crossed) fail(`craft across a seam: it did not reach the other face`);
      if (hit) fail('craft across a seam: it hit something on the lane');
      if (worstH > 0.5) fail(`craft across a seam: its height wandered ${worstH.toFixed(2)} m`);
      if (worstLateral > 12) fail(`craft across a seam: it strayed ${worstLateral.toFixed(1)} m from the lane on the other face`);
      console.log(`craft across a seam: along lane ${lane.lane} at ${lane.y.toFixed(0)} m from face ${A} to the next face without a hit, height within ${(worstH * 100).toFixed(1)} cm, within ${worstLateral.toFixed(1)} m of the lane over 220 m past the seam`);
    }
    if (!done) fail('craft across a seam: no lane found');
  }
}

// 17: the people. In 40 × 40 blocks round the middle of face 4, the four corner plazas of face 4 and their parks:
// every walker's stretch and every standing figure lies on its block's pavement (the corner plazas: on the lot; the
// parks: on the block), clear of every building box at the street and of the roadway, walks at a person's pace with a
// whole number of round trips per period; in leaf cells round the middle the cell's bounds hold every figure at both
// ends of its stretch with its height and reach; more people where the district is bright.
{
  let people = 0;
  let standing = 0;
  let blocks = 0;
  let worst = '';
  const bright: number[] = [];
  const dim: number[] = [];
  const where: [number, number][] = [];
  for (let bj = 108; bj < 148; bj++) for (let bi = 108; bi < 148; bi++) where.push([bi, bj]);
  for (const [bi, bj] of [[0, 0], [255, 0], [0, 255], [255, 255]] as [number, number][]) where.push([bi, bj]);
  for (const [bi, bj] of where) {
    const p = planBlock(seed, 4, bi, bj);
    const crowd = crowdOf(seed, p);
    blocks++;
    (p.core > 0.6 ? bright : p.core < 0.25 ? dim : []).push(crowd.length);
    const boxes = p.buildings.flatMap((b) => b.boxes).filter((x) => x.y0 < 2 && p.kind !== KIND.water && p.kind !== KIND.park && p.kind !== KIND.field);
    for (const w of crowd) {
      people++;
      if (w.length === 0) standing++;
      else {
        const speed = (2 * w.length * w.rate) / WALK_PERIOD_S;
        if (!Number.isInteger(w.rate) || w.rate < 1 || speed < 0.8 || speed > 2.3) fail(`block ${bi},${bj}: a walker at ${speed.toFixed(2)} m/s (${w.rate} round trips)`);
      }
      for (let d = 0; d <= w.length; d += Math.max(1, w.length / 16)) {
        const x = w.x + w.dx * d;
        const z = w.z + w.dz * d;
        const ok = p.kind === KIND.park ? x > 0.3 && z > 0.3 && x < 127.7 && z < 127.7 : p.kind === KIND.plaza ? x > p.lot[0] && z > p.lot[1] && x < p.lot[2] && z < p.lot[3] : onPavement(p.lot, x, z, 0.29);
        if (!ok) worst = `block ${bi},${bj} (kind ${p.kind}): a figure at ${x.toFixed(1)}, ${z.toFixed(1)} is off the pavement`;
        if (boxes.some((b) => x > b.x0 + 0.05 && x < b.x1 - 0.05 && z > b.z0 + 0.05 && z < b.z1 - 0.05)) worst = `block ${bi},${bj}: a figure at ${x.toFixed(1)}, ${z.toFixed(1)} stands in a building`;
        if (!ok || worst) break;
      }
    }
  }
  if (worst) fail(worst);
  const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  if (bright.length > 0 && dim.length > 0 && mean(bright) <= mean(dim) * 1.5) fail(`people: bright blocks have ${mean(bright).toFixed(1)}, dim ones ${mean(dim).toFixed(1)}`);
  // The bounds of leaf cells round the middle hold every figure.
  let instances = 0;
  let most = 0;
  for (let y = 60; y < 68; y++) {
    for (let x = 60; x < 68; x++) {
      const content = generateCell(seed, cellId(4, LEAF_LEVEL, x, y));
      const batch = content.instances.find((i) => i.archetype === 'walker');
      if (!batch) continue;
      const d = batch.data.data;
      const n = d.length / WALKER_FLOATS;
      instances += n;
      most = Math.max(most, n);
      if (batch.ids.length !== 2 * n) fail(`cell ${x},${y}: ${batch.ids.length / 2} walker ids for ${n} walkers`);
      const { min, max } = content.bounds;
      for (let i = 0; i < d.length; i += WALKER_FLOATS) {
        for (const e of [0, d[i + 3]!]) {
          // The figure reaches at most 3 m up its local up (the far quad's greatest height) and the umbrella's
          // radius sideways: within this distance of its foot in every direction.
          const reach = Math.hypot(3, WALKER_REACH_M) + 0.05;
          for (let k = 0; k < 3; k++) {
            const v = d[i + k]! + d[i + 4 + k]! * e;
            if (v - reach < min[k]! || v + reach > max[k]!) fail(`cell ${x},${y}: a walker reaches outside the cell's bounds`);
          }
        }
      }
    }
  }
  if (people === 0 || instances === 0) fail('people: none');
  console.log(`people: ${people} in ${blocks} blocks (${standing} standing), all on the pavements, the plazas and the park paths, none on a roadway or in a building; ${mean(bright).toFixed(1)} a block in bright districts, ${mean(dim).toFixed(1)} in dim ones; 64 leaf cells round the middle carry ${instances} (at most ${most} a cell), all within their bounds`);
}

// 18: the sun. Its angle is a pure function of the anchor, the clock and the length of a day: the same input gives the
// same angle, one day brings it back, `day=0` holds it, and it wraps into 0–360. Its direction at the default angle is
// the release's fixed sun (the same formula, here for several starts). The street lamps' thresholds are deterministic,
// spread over the whole dusk band (every tenth of it used), none burns in full day and all burn in the night; the
// windows' day factors cover their band, a share stays lit, and their mean is exactly 1 at night. At the default angle
// the start lies 22° under the sun's horizon, where every day term of the materials is exactly zero.
{
  const anchor = { deg: SUN_NIGHT_DEG, clockS: 12 };
  const a1 = sunDegAt(anchor, 345.5, DAY_MINUTES);
  if (a1 !== sunDegAt({ ...anchor }, 345.5, DAY_MINUTES)) fail('sun: the same clock gives another angle');
  if (Math.abs(sunDegAt(anchor, 12 + DAY_MINUTES * 60, DAY_MINUTES) - SUN_NIGHT_DEG) > 1e-9) fail('sun: one day does not bring it back');
  if (sunDegAt(anchor, 12, DAY_MINUTES) !== SUN_NIGHT_DEG) fail('sun: at its anchor it is not where it was put');
  if (sunDegAt(anchor, 9999, 0) !== SUN_NIGHT_DEG) fail('sun: day=0 does not hold it');
  if (Math.abs(sunDegAt(anchor, 12 + (DAY_MINUTES * 60) / 4, DAY_MINUTES) - (SUN_NIGHT_DEG + 90)) > 1e-9) fail('sun: a quarter day is not a quarter turn');
  for (const deg of [-725, -1, 0, 359.9, 360, 1000]) {
    const d = sunDegAt({ deg, clockS: 0 }, 0, DAY_MINUTES);
    if (!(d >= 0 && d < 360)) fail(`sun: ${deg}° wraps to ${d}`);
  }
  let worstDir = 0;
  let worstEl = 0;
  for (const f of [0, 2, 4, 5]) {
    const start = blockDirection(f, BLOCKS_PER_FACE * 0.37, BLOCKS_PER_FACE * 0.61);
    // The release's sun, as main.ts computed it before the sun moved.
    const t = Math.abs(start[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const sv = [start[1] * t[2]! - start[2] * t[1]!, start[2] * t[0]! - start[0] * t[2]!, start[0] * t[1]! - start[1] * t[0]!];
    const l = Math.hypot(...sv);
    const a = (112 * Math.PI) / 180;
    const old = [0, 1, 2].map((k) => start[k]! * Math.cos(a) + (sv[k]! / l) * Math.sin(a));
    const now = sunDirection(start, SUN_NIGHT_DEG);
    worstDir = Math.max(worstDir, ...now.map((v, k) => Math.abs(v - old[k]!)));
    worstEl = Math.max(worstEl, Math.abs(sunElevationDeg(start, now) + 22));
  }
  if (worstDir > 1e-12) fail(`sun: the default differs from the release's sun by ${worstDir}`);
  if (worstEl > 1e-9) fail(`sun: the start is not 22° under the default sun (off by ${worstEl})`);
  // The dusk light of the shaders is duskShare × smoothstep(-9, -2, e): zero under -9°.
  const duskGate = (e: number): number => Math.max(0, Math.min(1, (e + 9) / 7)) ** 2 * (3 - 2 * Math.max(0, Math.min(1, (e + 9) / 7)));
  if (dayShare(-22) !== 0 || duskShare(-22) * duskGate(-22) !== 0 || windowDayMean(-22) !== 1) fail('sun: the night default has a day term');
  // Lamps.
  const buckets = new Array<number>(10).fill(0);
  let lamps = 0;
  let lowest = Infinity;
  let highest = -Infinity;
  for (let f = 0; f < 6; f++) {
    for (let bi = 0; bi < 24; bi++) {
      for (let bj = 0; bj < 24; bj++) {
        for (let index = 0; index < 6; index++) {
          const b = lampThresholdByte(seed, f, bi, bj, index);
          if (b !== lampThresholdByte(seed, f, bi, bj, index)) fail('lamps: a threshold differs between two calls');
          if (!Number.isInteger(b) || b < 0 || b > 127) fail(`lamps: threshold byte ${b}`);
          const t = lampThresholdDeg(b);
          lowest = Math.min(lowest, t);
          highest = Math.max(highest, t);
          buckets[Math.min(9, Math.floor(((t - LAMP_ON_DEG.from) / (LAMP_ON_DEG.to - LAMP_ON_DEG.from)) * 10))]!++;
          if (lampOn(b, LAMP_ON_DEG.to + 1) !== 0) fail(`lamps: threshold ${b} burns by day`);
          if (lampOn(b, LAMP_ON_DEG.from - 1) !== 1) fail(`lamps: threshold ${b} is off at night`);
          lamps++;
        }
      }
    }
  }
  const leastBucket = Math.min(...buckets);
  if (leastBucket < lamps / 20) fail(`lamps: the dusk band is not covered (tenths ${buckets.join(', ')})`);
  if (lowest > LAMP_ON_DEG.from + 0.2 || highest < LAMP_ON_DEG.to - 0.2) fail(`lamps: thresholds span only ${lowest.toFixed(2)}…${highest.toFixed(2)}°`);
  // Windows.
  let zones = 0;
  let kept = 0;
  const offAt: number[] = [];
  for (let z = 0; z < 4000; z++) {
    const h = (z * 0.618034) % 1;
    const keep = ((z * 0.381966 + 0.13) * 7.13) % 1;
    zones++;
    if (windowDay(h, keep, WINDOW_OFF_DEG.from - 1) !== 1) fail('windows: a zone is dark at night');
    if (windowDay(h, keep, WINDOW_OFF_DEG.to + 1) === 1) kept++;
    else if (windowDay(h, keep, WINDOW_OFF_DEG.to + 1) !== 0) fail('windows: a zone is half lit in full day');
    else offAt.push(WINDOW_OFF_DEG.from + (WINDOW_OFF_DEG.to - WINDOW_OFF_DEG.from) * h);
  }
  if (Math.abs(kept / zones - WINDOW_KEEP_SHARE) > 0.03) fail(`windows: ${((kept / zones) * 100).toFixed(1)}% stay lit by day`);
  if (windowDayMean(WINDOW_OFF_DEG.from) !== 1 || Math.abs(windowDayMean(WINDOW_OFF_DEG.to) - WINDOW_KEEP_SHARE) > 1e-12) fail('windows: the mean does not run from 1 to the kept share');
  const offLow = Math.min(...offAt);
  const offHigh = Math.max(...offAt);
  if (offLow > WINDOW_OFF_DEG.from + 0.2 || offHigh < WINDOW_OFF_DEG.to - 0.2) fail(`windows: zones go dark only over ${offLow.toFixed(2)}…${offHigh.toFixed(2)}°`);
  console.log(`sun: pure and periodic (a turn in ${DAY_MINUTES} min, held by day=0), the default is the release's sun (off by ${worstDir.toExponential(1)}), the start 22° under it with no day term; ${lamps} street lamps come on between ${lowest.toFixed(2)}° and ${highest.toFixed(2)}° (each tenth of the band holds ${leastBucket} or more), none by day; ${((kept / zones) * 100).toFixed(1)}% of window zones stay lit by day, the rest go dark between ${offLow.toFixed(2)}° and ${offHigh.toFixed(2)}°`);
}

if (failures > 0) {
  console.log(`neon-city: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('neon-city: all generator checks passed');
