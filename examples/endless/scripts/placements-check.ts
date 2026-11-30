// The check of affine=1 (src/placements.ts), run by verify.ts before the baked files: on the CPU, without a GPU.
//   - the row layout is the render module's instance-set record, and the colour and shadow pass place a vertex by
//     the same function;
//   - every placement's vertices, read from its row as the shader reads them, equal `mat34Point` of the engine's
//     `Mat34` (normals: `mat34Normal`, the sign of mirrored rows kept); no singular transform; nonuniform scale,
//     turns and mirrored rows all occur;
//   - the cell's bounds hold every transformed vertex;
//   - one mesh in two levels and many cells: the 16 cells of level 7 in a 4 × 4 block each hold one placement, their
//     4 parents of level 6 hold the same 16 ids with the same transforms in world space;
//   - the cells are pure and survive the cell format; a cell without placements is exactly `generateCell`'s;
//   - the accounting of the spec's fixture: placements, base uploads, instance GPU bytes and stable-ID bytes.

import { mat34Determinant, mat34Normal, mat34Point } from 'wallhammer-web/base';
import { cellId, cellKey } from 'wallhammer-web/gen-core';
import type { CellContent, CellId, CellInstances } from 'wallhammer-web/gen-core';
import { INSTANCE_SET_LAYOUT } from 'wallhammer-web/render';
import { decodeCell, encodeCell } from 'wallhammer-web/world';
import { PLACEMENT_ARCHETYPE, PLACEMENT_FLOATS, PLACEMENT_LAYOUT, PLACEMENT_MIN_LEVEL, generatePlacementCell, placementMesh } from '../src/placements.ts';
import { PLACEMENT_MATERIAL, PLACEMENT_TRANSFORM } from '../src/shaders.ts';
import { SHAPE, generateCell } from '../src/terrain.ts';

/** Runs the check; returns the number of failures (each printed). */
export function checkPlacements(seed: number): number {
  let bad = 0;
  const fail = (m: string): void => {
    bad++;
    console.log(`FAIL placements: ${m}`);
  };
  const layoutKey = (l: typeof PLACEMENT_LAYOUT): string => JSON.stringify([l.stride, l.attribs.map((a) => [a.name, a.size, a.type, a.offset, !!a.normalized])]);
  if (layoutKey(PLACEMENT_LAYOUT) !== layoutKey(INSTANCE_SET_LAYOUT)) fail('the row layout is not the instance-set record');
  const color = PLACEMENT_MATERIAL.passes.color;
  const shadow = PLACEMENT_MATERIAL.passes.shadow;
  if (typeof color !== 'object' || typeof shadow !== 'object' || !color.vs.includes(PLACEMENT_TRANSFORM) || !shadow.vs.includes(PLACEMENT_TRANSFORM) || !/placementWorld\(\)/.test(shadow.vs)) fail('the colour and the shadow pass do not place a vertex by the same function');
  if (PLACEMENT_MATERIAL.state?.color?.cull !== 'none' || PLACEMENT_MATERIAL.state?.shadow?.cull !== 'none') fail('mirrored rows need both faces in both passes');

  const mesh = placementMesh();
  const baseBytes = mesh.vertices.byteLength + (mesh.indices?.byteLength ?? 0);
  const verts = mesh.vertices as Float32Array;
  const vertexCount = verts.length / 6;
  // The fixture: a 4 × 4 block of level 7 (one anchor per cell) and its four parents of level 6.
  const fine: CellId[] = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) fine.push(cellId(0, 7, 20 + x, 36 + y));
  const coarse = [...new Map(fine.map((c) => [cellKey(cellId(0, 6, c.x >> 1, c.y >> 1)), cellId(0, 6, c.x >> 1, c.y >> 1)])).values()];
  const batchOf = (c: CellContent): CellInstances | undefined => c.instances.find((b) => b.archetype === PLACEMENT_ARCHETYPE);
  /** World-space placements by id: the transform with the cell origin added to the translation. */
  const world = (cells: CellId[]): Map<string, number[]> => {
    const out = new Map<string, number[]>();
    for (const cell of cells) {
      const b = batchOf(generatePlacementCell(seed, cell));
      const o = SHAPE.origin(cell);
      const rows = b ? b.data.data.length / PLACEMENT_FLOATS : 0;
      for (let k = 0; k < rows; k++) {
        const m = Array.from(b!.data.data.subarray(k * PLACEMENT_FLOATS, k * PLACEMENT_FLOATS + 12));
        out.set(`${b!.ids[2 * k]}:${b!.ids[2 * k + 1]}`, [...m.slice(0, 9), m[9]! + o[0], m[10]! + o[1], m[11]! + o[2]]);
      }
    }
    return out;
  };
  let placements = 0;
  let rowBytes = 0;
  let idBytes = 0;
  let worstPoint = 0;
  let worstNormal = 0;
  let mirrored = 0;
  let nonuniform = 0;
  let minAbsDet = Infinity;
  let outside = 0;
  const archetypes = new Set<string>();
  for (const cell of [...fine, ...coarse]) {
    const c = generatePlacementCell(seed, cell);
    const again = generatePlacementCell(seed, cell);
    const bytes = encodeCell(c);
    if (!eqBytes(bytes, encodeCell(again))) fail(`${cellKey(cell)}: two runs differ`);
    if (!eqBytes(encodeCell(decodeCell(bytes)), bytes)) fail(`${cellKey(cell)}: does not survive the cell format`);
    const plain = generateCell(seed, cell);
    if (!eqBytes(encodeCell({ ...c, bounds: plain.bounds, instances: c.instances.filter((b) => b.archetype !== PLACEMENT_ARCHETYPE) }), encodeCell(plain))) fail(`${cellKey(cell)}: the rest of the cell differs from generateCell`);
    const b = batchOf(c);
    if (!b) {
      fail(`${cellKey(cell)}: no placements`);
      continue;
    }
    archetypes.add(b.archetype);
    const rows = b.data.data.length / PLACEMENT_FLOATS;
    if (cell.level === 7) {
      placements += rows;
      rowBytes += b.data.data.byteLength;
      idBytes += b.ids.byteLength;
      if (rows !== 1) fail(`${cellKey(cell)}: ${rows} placements, the fixture needs one`);
    }
    for (let k = 0; k < rows; k++) {
      const r = b.data.data.subarray(k * PLACEMENT_FLOATS, (k + 1) * PLACEMENT_FLOATS);
      const m = Array.from(r.subarray(0, 12));
      const det = mat34Determinant(m);
      minAbsDet = Math.min(minAbsDet, Math.abs(det));
      if (det < 0) mirrored++;
      const len = (a: number): number => Math.hypot(m[a]!, m[a + 1]!, m[a + 2]!);
      if (Math.abs(len(0) - len(3)) > 1e-3 && Math.abs(len(3) - len(6)) > 1e-3) nonuniform++;
      for (let v = 0; v < vertexCount; v++) {
        const px = verts[v * 6]!;
        const py = verts[v * 6 + 1]!;
        const pz = verts[v * 6 + 2]!;
        // As INSTANCE_SET_GLSL reads the row: mat3(i_m0.xyz, vec3(i_m0.w, i_m1.xy), vec3(i_m1.zw, i_m2.x)) · p + i_m2.yzw.
        const g = [0, 1, 2].map((a) => r[a]! * px + r[3 + a]! * py + r[6 + a]! * pz + r[9 + a]!);
        const e = mat34Point(m, px, py, pz);
        worstPoint = Math.max(worstPoint, ...g.map((x, a) => Math.abs(x - e[a]!)));
        if (g.some((x, a) => x < c.bounds.min[a]! || x > c.bounds.max[a]!)) outside++;
        // The normal as `instanceNormal`: cofactor · n, normalised, times the sign of the determinant.
        const nx = verts[v * 6 + 3]!;
        const ny = verts[v * 6 + 4]!;
        const nz = verts[v * 6 + 5]!;
        const c0 = cross(m.slice(3, 6), m.slice(6, 9));
        const c1 = cross(m.slice(6, 9), m.slice(0, 3));
        const c2 = cross(m.slice(0, 3), m.slice(3, 6));
        const gn = [0, 1, 2].map((a) => c0[a]! * nx + c1[a]! * ny + c2[a]! * nz);
        const gl = Math.hypot(gn[0]!, gn[1]!, gn[2]!) * Math.sign(det);
        const en = mat34Normal(m, nx, ny, nz);
        const el = Math.hypot(en[0]!, en[1]!, en[2]!);
        worstNormal = Math.max(worstNormal, ...gn.map((x, a) => Math.abs(x / gl - en[a]! / el)));
      }
    }
  }
  if (worstPoint > 1e-3) fail(`a vertex read from its row differs from mat34Point by ${worstPoint} m`);
  if (worstNormal > 1e-5) fail(`a normal differs from mat34Normal by ${worstNormal}`);
  if (outside > 0) fail(`${outside} transformed vertices lie outside their cell's bounds`);
  if (minAbsDet < 1) fail(`a transform is close to singular (|det| ${minAbsDet})`);
  if (mirrored === 0 || nonuniform === 0) fail(`the fixture needs mirrored rows (${mirrored}) and nonuniform scale (${nonuniform})`);
  // Two levels hold the same placements: ids and world-space transforms.
  const a = world(fine);
  const b = world(coarse);
  let same = 0;
  // The linear part within 1e-5, the translation (the last three numbers) within 1 mm in world metres.
  for (const [id, m] of a) if (b.has(id) && b.get(id)!.every((x, k) => Math.abs(x - m[k]!) <= (k >= 9 ? 1e-3 : 1e-5))) same++;
  if (a.size !== 16 || b.size !== 16 || same !== 16) fail(`levels 7 and ${PLACEMENT_MIN_LEVEL}: ${a.size} and ${b.size} placements, ${same} the same`);
  // A cell coarser than the placements' levels is exactly generateCell's.
  const root = cellId(0, PLACEMENT_MIN_LEVEL - 1, 5, 9);
  if (!eqBytes(encodeCell(generatePlacementCell(seed, root)), encodeCell(generateCell(seed, root)))) fail(`${cellKey(root)}: a cell above the placements' levels is not generateCell's`);
  const baseMeshes = archetypes.size;
  console.log(`placements: ${vertexCount} vertices in the registered mesh (${baseBytes} B); ${mirrored} mirrored and ${nonuniform} nonuniform rows of ${placements + b.size}; worst vertex ${worstPoint.toExponential(1)} m and normal ${worstNormal.toExponential(1)} from Mat34; all inside the bounds; levels 7 and 6 hold the same ${same} ids`);
  console.log(`${placements} placements; ${baseMeshes} distinct base mesh(es) named by the rows (not a count of uploads); ${rowBytes} instance GPU bytes; ${idBytes} stable-ID bytes`);
  console.log(`  inline copies ${placements * baseBytes} B; placement payload ${rowBytes + idBytes} B plus batch headers; base and instance GPU buffers ${baseBytes + rowBytes} B`);
  return bad;
}

function cross(a: number[], b: number[]): number[] {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}

function eqBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}
