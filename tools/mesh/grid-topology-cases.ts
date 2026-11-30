// Cases of declared grid topology for check:mesh (cases `grid-…`): `GridTopology` of gen-core (grid-topology.ts),
// `declareGridTopology` of the sphere patch, `filterGridQuads`, and format 3 of the cell file (world cell-format.ts):
// both diagonals, skirts on and off, keep masks (full, interior, edge, corner, empty, not a whole number of bytes),
// the 16/32-bit index threshold, stale declarations refused by the writer, cut or malformed input refused by the
// reader before it allocates, unknown flags, a mixed format 3 cell, the canonical byte round trip, input that does not
// start on four bytes, literal format 1 and 2 files pinned apart from the writer, and the footprint of a filtered mesh.
//
// The oracle for the index order is the sphere patch's own index stream (`spherePatchMesh`, which builds its indices
// without grid-topology.ts) and, for filtered grids, that stream with whole six-index groups dropped.

import type { MeshData, VertexLayout } from '../../packages/wallhammer-web/src/base/data.ts';
import { cellContentBytes } from '../../packages/wallhammer-web/src/gen-core/cell.ts';
import type { CellContent, CellMesh } from '../../packages/wallhammer-web/src/gen-core/cell.ts';
import { canonicalGridTopology, filterGridQuads, gridIndexCount, gridIndexWide, gridMaskBytes, gridTopologyIndices, gridTopologyMismatch, gridVertexCount } from '../../packages/wallhammer-web/src/gen-core/grid-topology.ts';
import type { GridTopology } from '../../packages/wallhammer-web/src/gen-core/grid-topology.ts';
import { valueNoise3 } from '../../packages/wallhammer-web/src/gen-core/noise.ts';
import { spherePatchMesh } from '../../packages/wallhammer-web/src/gen-core/sphere-patch.ts';
import type { SpherePatch, SpherePatchOptions } from '../../packages/wallhammer-web/src/gen-core/sphere-patch.ts';
import { CELL_FORMAT_VERSION, CELL_FORMAT_VERSION_GRID, CELL_FORMAT_VERSION_SHAPED, decodeCell, encodeCell } from '../../packages/wallhammer-web/src/world/cell-format.ts';
import { meshPrismFootprint } from '../../packages/wallhammer-web/src/world/mesh-solids.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

const R = 100_000;
/** Rolling ground with 120 m steps, so the 'shorter' split cuts quads both ways. */
const heightAt = (px: number, py: number, pz: number): number => 400 * valueNoise3(px, py, pz, 5000, 7) + (valueNoise3(px, py, pz, 700, 9) > 0.5 ? 120 : 0);
const patchAt = (q: number, more: Partial<SpherePatchOptions> = {}): SpherePatch =>
  spherePatchMesh({ radiusM: R, face: 2, level: 6, x: 13, y: 40, quads: q, heightAt, skirtDepth: 20, declareGridTopology: true, ...more });

const sameArray = (a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean => {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
};
const sameIndices = (a: MeshData['indices'], b: MeshData['indices']): boolean => (a === null || b === null ? a === b : a.constructor === b.constructor && sameArray(a, b));
const bytesOf = (v: ArrayBufferView): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
/** A layout as text with its fields in one order (a decoded layout lists them in the reader's order). */
const layoutKey = (l: VertexLayout): string => JSON.stringify([l.stride, l.attribs.map((a) => [a.name, a.size, a.type, a.offset, !!a.normalized, !!a.integer])]);
const throws = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};
const hexBytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));

/** A shaped cell holding the meshes. */
function cellOf(meshes: CellMesh[], more: Partial<CellContent> = {}): CellContent {
  return { cell: { face: 2, level: 6, x: 13, y: 40 }, domainVersion: 3, bounds: { min: [-1, -2, -3], max: [4, 5, 6] }, meshes, instances: [], shapeHash: 0x5eed, error: 0.5, ...more };
}

/** Every field of two cells equal: vertex bytes, index type and values, counts, layouts, ids, bounds, hash, error. */
function cellsEqual(a: CellContent, b: CellContent): string | null {
  if (a.meshes.length !== b.meshes.length || a.instances.length !== b.instances.length) return 'counts differ';
  if (a.shapeHash !== b.shapeHash || a.error !== b.error || a.domainVersion !== b.domainVersion) return 'header differs';
  if (!sameArray([...a.bounds.min, ...a.bounds.max], [...b.bounds.min, ...b.bounds.max])) return 'bounds differ';
  for (let i = 0; i < a.meshes.length; i++) {
    const x = a.meshes[i]!;
    const y = b.meshes[i]!;
    if (x.material !== y.material) return `mesh ${i} material`;
    if (layoutKey(x.mesh.layout) !== layoutKey(y.mesh.layout)) return `mesh ${i} layout`;
    if ((x.mesh.primitive ?? 'triangles') !== (y.mesh.primitive ?? 'triangles')) return `mesh ${i} primitive`;
    if (x.mesh.count !== y.mesh.count) return `mesh ${i} count ${x.mesh.count} / ${y.mesh.count}`;
    if (!sameArray(bytesOf(x.mesh.vertices), bytesOf(y.mesh.vertices))) return `mesh ${i} vertices`;
    if (!sameIndices(x.mesh.indices, y.mesh.indices)) return `mesh ${i} indices (${x.mesh.indices?.constructor.name} / ${y.mesh.indices?.constructor.name})`;
  }
  for (let i = 0; i < a.instances.length; i++) {
    const x = a.instances[i]!;
    const y = b.instances[i]!;
    if (x.archetype !== y.archetype || !sameArray(x.data.data, y.data.data) || !sameArray(x.ids, y.ids) || layoutKey(x.data.layout) !== layoutKey(y.data.layout)) return `instances ${i}`;
  }
  return null;
}

/** The same cell without any declaration (the explicit form, format 2). */
const explicitOf = (c: CellContent): CellContent => ({ ...c, meshes: c.meshes.map((m) => ({ material: m.material, mesh: m.mesh })) });

/** The oracle: the full patch stream with the six-index groups of dropped quads and skirt segments left out. */
function oracleFilter(full: Uint16Array | Uint32Array, q: number, skirt: boolean, on: (i: number, j: number) => boolean): number[] {
  const out: number[] = [];
  const group = (g: number): void => {
    for (let k = 0; k < 6; k++) out.push(full[g * 6 + k]!);
  };
  for (let j = 0; j < q; j++) for (let i = 0; i < q; i++) if (on(i, j)) group(j * q + i);
  if (skirt) {
    const quadOf = [(k: number) => [k, 0], (k: number) => [k, q - 1], (k: number) => [0, k], (k: number) => [q - 1, k]] as const;
    for (let s = 0; s < 4; s++) for (let k = 0; k < q; k++) if (on(quadOf[s]!(k)[0]!, quadOf[s]!(k)[1]!)) group(q * q + s * q + k);
  }
  return out;
}

const maskOf = (q: number, on: (i: number, j: number) => boolean): Uint8Array => {
  const m = new Uint8Array(gridMaskBytes(q));
  for (let j = 0; j < q; j++) for (let i = 0; i < q; i++) if (on(i, j)) m[(j * q + i) >> 3] = m[(j * q + i) >> 3]! | (1 << ((j * q + i) & 7));
  return m;
};

/** A plain grid mesh of the given topology: zero vertices of 4 bytes, the restored indices. */
function syntheticGrid(t: GridTopology): CellMesh {
  const layout: VertexLayout = { stride: 4, attribs: [{ name: 'a_v', size: 4, type: 'u8', offset: 0 }] };
  const indices = gridTopologyIndices(t);
  return { material: 'grid', mesh: { layout, vertices: new Uint8Array(gridVertexCount(t) * 4), indices, count: indices.length }, gridTopology: t };
}

// Literal cells written by the format 1 and 2 writer of 0.8 (not by this writer): a 16-bit triangle mesh, a line mesh
// without indices and one instance batch; format 2 with a shape hash, an error and 32-bit indices.
const V1_FIXTURE = hexBytes('5748433101000000070000000000804306000058000080bf000000c0000040c00000803f00000040000060400200000001000000010000006d000000100000000200000005000000615f706f73000000030000000000000003000000615f6300040201000c00000000000000030000003000000000254a6f94b9de03284d7297bce1062b50759abfe4092e53789dc2e70c31567ba0c5ea0f34597ea3c8ed12375c81a6cb02000000030000000000010002000000040000006c696e65100000000200000005000000615f706f73000000030000000000000003000000615f6300040201000c00000001000000020000002000000000254a6f94b9de03284d7297bce1062b50759abfe4092e53789dc2e70c31567b000000000000000004000000726f636b100000000100000003000000695f70000400000000000000040000000000803f00000040000040400000003f02000000efbeadde04030201');
const V2_FIXTURE = hexBytes('5748433102000000070000000000804306000058785634120000803e000080bf000000c0000040c00000803f00000040000060400100000001000000010000006d000000100000000200000005000000615f706f73000000030000000000000003000000615f6300040201000c00000000000000030000003000000000254a6f94b9de03284d7297bce1062b50759abfe4092e53789dc2e70c31567ba0c5ea0f34597ea3c8ed12375c81a6cb040000000300000002000000010000000000000004000000726f636b100000000100000003000000695f70000400000000000000040000000000803f00000040000040400000003f02000000efbeadde04030201');
/** The content those fixtures hold, built by hand. */
function fixtureContent(): { v1: CellContent; v2: CellContent } {
  const L: VertexLayout = { stride: 16, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }, { name: 'a_c', size: 4, type: 'u8', normalized: true, offset: 12 }] };
  const IL: VertexLayout = { stride: 16, attribs: [{ name: 'i_p', size: 4, type: 'f32', offset: 0 }] };
  const v = new Uint8Array(48).map((_, i) => (i * 37) & 255);
  const inst = [{ archetype: 'rock', data: { layout: IL, data: Float32Array.of(1, 2, 3, 0.5) }, ids: Uint32Array.of(0xdeadbeef, 0x01020304) }];
  const base = { cell: { face: 2, level: 3, x: 5, y: 6 }, domainVersion: 7, bounds: { min: [-1, -2, -3] as [number, number, number], max: [1, 2, 3.5] as [number, number, number] }, instances: inst };
  return {
    v1: { ...base, meshes: [{ material: 'm', mesh: { layout: L, vertices: v, indices: Uint16Array.of(0, 1, 2), count: 3 } }, { material: 'line', mesh: { layout: L, vertices: v.slice(0, 32), indices: null, count: 2, primitive: 'lines' } }] },
    v2: { ...base, meshes: [{ material: 'm', mesh: { layout: L, vertices: v, indices: Uint32Array.of(2, 1, 0), count: 3 } }], shapeHash: 0x12345678, error: 0.25 },
  };
}

/** Byte offset of the first mesh's flags in a format 3 cell with one mesh (after its vertex bytes). */
function firstMeshFlagsAt(bytes: Uint8Array): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pad = (n: number): number => n + ((4 - (n % 4)) % 4);
  let at = 4 * 7 + 24 + 8; // header of format 3, bounds, counts
  at += 4 + pad(v.getUint32(at, true)); // material
  at += 4; // stride
  const attribs = v.getUint32(at, true);
  at += 4;
  for (let a = 0; a < attribs; a++) at += 4 + pad(v.getUint32(at, true)) + 8;
  at += 8; // primitive, count
  at += 4 + pad(v.getUint32(at, true)); // vertices
  return at;
}

export const GRID_TOPOLOGY_CASES: [string, () => Result][] = [
  ['grid-declare-both-diagonals', () => {
    const out: string[] = [];
    for (const split of ['fixed', 'shorter'] as const) {
      for (const skirtDepth of [20, 0]) {
        const p = patchAt(16, { split, skirtDepth });
        const plain = spherePatchMesh({ radiusM: R, face: 2, level: 6, x: 13, y: 40, quads: 16, heightAt, skirtDepth, split });
        const g = p.gridTopology!;
        let ad = 0;
        for (let k = 0; k < 256; k++) if (g.diagonals && g.diagonals[k >> 3]! & (1 << (k & 7))) ad++;
        const restored = gridTopologyIndices(g);
        const bad = gridTopologyMismatch(p.mesh, g);
        if (bad || !sameIndices(restored, p.mesh.indices)) return fail(`${split} skirt ${skirtDepth}: ${bad ?? 'restored indices differ'}`);
        if ('gridTopology' in plain || !sameArray(bytesOf(plain.mesh.vertices), bytesOf(p.mesh.vertices)) || !sameIndices(plain.mesh.indices, p.mesh.indices)) return fail(`${split}: declaring changed the mesh`);
        if (split === 'fixed' ? g.diagonals !== undefined : !(ad > 0 && ad < 256)) return fail(`${split}: ${ad} quads a–d, mask ${g.diagonals ? 'present' : 'absent'}`);
        if (g.skirt !== skirtDepth > 0) return fail('skirt flag');
        out.push(`${split}/${skirtDepth ? 'skirt' : 'no skirt'} ${restored.length} (${ad} a–d)`);
      }
    }
    return pass(`restored = patch stream: ${out.join(', ')}; the plain patch has no declaration and the same bytes`);
  }],
  ['grid-wire-savings', () => {
    const out: string[] = [];
    for (const split of ['fixed', 'shorter'] as const) {
      const p = patchAt(32, { split });
      const cell = cellOf([{ material: 'ground', mesh: p.mesh, gridTopology: p.gridTopology! }]);
      const v3 = encodeCell(cell);
      const v2 = encodeCell(explicitOf(cell));
      const back = decodeCell(v3);
      const version = new DataView(v3.buffer).getUint32(4, true);
      const bad = cellsEqual(back, cell);
      if (bad || version !== CELL_FORMAT_VERSION_GRID || new DataView(v2.buffer).getUint32(4, true) !== CELL_FORMAT_VERSION_SHAPED) return fail(`${split}: ${bad ?? `versions ${version}`}`);
      if (!sameArray(encodeCell(back), v3)) return fail(`${split}: decoded cell does not encode to the same bytes`);
      const want = split === 'fixed' ? 13_824 : 13_696;
      if (v2.length - v3.length !== want || p.mesh.count !== 6912 || !(p.mesh.indices instanceof Uint16Array)) return fail(`${split}: saved ${v2.length - v3.length}, expected ${want} (${p.mesh.count} indices)`);
      out.push(`${split} ${p.mesh.count} u16 indices, ${v2.length} → ${v3.length} bytes (${v2.length - v3.length} saved)`);
    }
    return pass(`q=32 with skirt: ${out.join('; ')}`);
  }],
  ['grid-masks-filter', () => {
    const out: string[] = [];
    for (const q of [6, 10, 16]) {
      for (const skirtDepth of [20, 0]) {
        const p = patchAt(q, { split: 'shorter', skirtDepth });
        const skirt = skirtDepth > 0;
        const masks: [string, (i: number, j: number) => boolean][] = [
          ['full', () => true],
          ['interior', (i, j) => i > 0 && j > 0 && i < q - 1 && j < q - 1],
          ['edge', (_i, j) => j === 0],
          ['corner', (i, j) => i === 0 && j === 0],
          ['corners', (i, j) => (i === 0 || i === q - 1) && (j === 0 || j === q - 1)],
          ['empty', () => false],
          ['checker', (i, j) => (i + j) % 2 === 0],
        ];
        for (const [name, on] of masks) {
          const f = filterGridQuads(p.mesh, p.gridTopology!, on);
          const oracle = oracleFilter(p.mesh.indices!, q, skirt, on);
          if (!(f.mesh.indices instanceof Uint16Array) || !sameArray(f.mesh.indices, oracle) || f.mesh.count !== oracle.length) return fail(`q ${q} ${name}: filtered ${f.mesh.count}, oracle ${oracle.length}`);
          if (f.mesh.vertices !== p.mesh.vertices) return fail(`q ${q} ${name}: vertices were copied`);
          if (name === 'corner' && f.mesh.count !== 6 * (1 + (skirt ? 2 : 0))) return fail(`corner quad: ${f.mesh.count} indices, expected the quad and its two skirt segments`);
          if (name === 'full' && (f.gridTopology.keep !== undefined || !sameIndices(f.mesh.indices, p.mesh.indices))) return fail('a full mask is not canonical or changes the mesh');
          const cell = cellOf([{ material: 'g', mesh: f.mesh, gridTopology: f.gridTopology }]);
          const bytes = encodeCell(cell);
          const back = decodeCell(bytes);
          const bad = cellsEqual(back, cell);
          if (bad || !sameArray(encodeCell(back), bytes)) return fail(`q ${q} ${name}: ${bad ?? 'round trip bytes differ'}`);
          if (name === 'empty' && (back.meshes[0]!.mesh.indices === null || back.meshes[0]!.mesh.count !== 0)) return fail('an empty keep mask must give an indexed mesh with count 0');
        }
        out.push(`q ${q}${skirt ? ' skirt' : ''}`);
      }
    }
    return pass(`7 masks each (full, interior, edge, corner, corners, empty, checker; q² = 36 and 100 not whole bytes) = oracle stream, round trip: ${out.join(', ')}`);
  }],
  ['grid-interior-8x8-fixture', () => {
    // An interior 8 × 8 block of a 32 × 32 patch cut both ways inside it: K = 64, S = 0.
    const p = patchAt(32, { split: 'shorter' });
    const g = p.gridTopology!;
    let best = -1;
    let bestOff = 0;
    for (let o = 1; o + 8 < 32; o++) {
      let ad = 0;
      for (let j = o; j < o + 8; j++) for (let i = o; i < o + 8; i++) if (g.diagonals![(j * 32 + i) >> 3]! & (1 << ((j * 32 + i) & 7))) ad++;
      if (ad > 0 && ad < 64 && Math.abs(ad - 32) < Math.abs(best - 32)) (best = ad), (bestOff = o);
    }
    if (best < 0) return fail('no interior block with both diagonals');
    const f = filterGridQuads(p.mesh, g, (i, j) => i >= bestOff && j >= bestOff && i < bestOff + 8 && j < bestOff + 8);
    const cell = cellOf([{ material: 'g', mesh: f.mesh, gridTopology: f.gridTopology }]);
    const saved = encodeCell(explicitOf(cell)).length - encodeCell(cell).length;
    return { ok: saved === 512 && f.mesh.count === 384, detail: `block at (${bestOff}, ${bestOff}), ${best} of 64 quads a–d: ${f.mesh.count} u16 indices, ${saved} wire bytes saved (expected 512)` };
  }],
  ['grid-index-width', () => {
    const out: string[] = [];
    for (const [q, skirt, wide] of [[254, false, false], [255, false, true], [250, true, false], [252, true, true]] as const) {
      const t: GridTopology = { quads: q, skirt };
      const m = syntheticGrid(t);
      const isWide = m.mesh.indices instanceof Uint32Array;
      if (gridIndexWide(t) !== wide || isWide !== wide) return fail(`q ${q} skirt ${skirt}: ${gridVertexCount(t)} vertices, wide ${isWide}`);
      const bytes = encodeCell(cellOf([m]));
      const back = decodeCell(bytes);
      if (cellsEqual(back, cellOf([m]))) return fail(`q ${q}: round trip`);
      // A mesh of the other width is refused, even with the same values.
      const other = wide ? Uint16Array.from(m.mesh.indices!, (v) => v & 0xffff) : Uint32Array.from(m.mesh.indices!);
      const why = throws(() => encodeCell(cellOf([{ ...m, mesh: { ...m.mesh, indices: other } }])));
      if (!why) return fail(`q ${q}: an index array of the wrong width was taken`);
      out.push(`q ${q}${skirt ? ' skirt' : ''} ${gridVertexCount(t)} vertices ${wide ? 'u32' : 'u16'}`);
    }
    return pass(`${out.join(', ')}; the other width refused`);
  }],
  ['grid-stale-declarations', () => {
    const p = patchAt(16, { split: 'shorter' });
    const g = p.gridTopology!;
    const good: CellMesh = { material: 'g', mesh: p.mesh, gridTopology: g };
    const explicit: CellMesh = { material: 'x', mesh: p.mesh };
    const changed = (p.mesh.indices as Uint16Array).slice();
    changed[700] = changed[700]! + 1;
    const flipped = g.diagonals!.slice();
    flipped[3] = flipped[3]! ^ 4;
    const tail = new Uint8Array(gridMaskBytes(6)).fill(0xff);
    const stale: [string, CellMesh, RegExp][] = [
      ['one index', { ...good, mesh: { ...p.mesh, indices: changed } }, /mesh 1 \('g'\).*index 700/],
      ['a flipped diagonal', { ...good, gridTopology: { ...g, diagonals: flipped } }, /mesh 1.*index \d+/],
      ['no diagonals declared', { ...good, gridTopology: { quads: 16, skirt: true } }, /mesh 1.*index \d+/],
      ['skirt not declared', { ...good, gridTopology: { ...g, skirt: false } }, /vertex bytes/],
      ['wrong quads', { ...good, gridTopology: { ...g, quads: 14, diagonals: new Uint8Array(gridMaskBytes(14)) } }, /vertex bytes/],
      ['short count', { ...good, mesh: { ...p.mesh, count: p.mesh.count - 3 } }, /count/],
      ['mask length', { ...good, gridTopology: { ...g, diagonals: new Uint8Array(31) } }, /32/],
      ['lines', { ...good, mesh: { ...p.mesh, primitive: 'lines' } }, /triangle/],
      ['no indices', { ...good, mesh: { ...p.mesh, indices: null } }, /no indices/],
      ['quads 0', { ...good, gridTopology: { quads: 0, skirt: true } }, /quads/],
      ['bits past the last quad', syntheticGrid({ quads: 6, skirt: false, keep: tail }), /past the last quad/],
    ];
    for (const [name, m, why] of stale) {
      const msg = throws(() => encodeCell(cellOf([explicit, m])));
      if (!msg || !why.test(msg)) return fail(`${name}: ${msg ?? 'not refused'}`);
    }
    return pass(`${stale.length} stale or malformed declarations refused, naming the mesh and the first difference (e.g. "${throws(() => encodeCell(cellOf([explicit, stale[0]![1]])))}")`);
  }],
  ['grid-malformed-input', () => {
    const p = patchAt(6, { split: 'shorter' });
    const f = filterGridQuads(p.mesh, p.gridTopology!, (i, j) => i + j < 7);
    const cell = cellOf([{ material: 'g', mesh: f.mesh, gridTopology: f.gridTopology }]);
    const good = encodeCell(cell);
    const at = firstMeshFlagsAt(good);
    const dv = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
    const word = dv(good).getUint32(at + 4, true);
    if (dv(good).getUint32(at, true) !== 1 || (word & 0xffff) !== 6 || ((word >>> 16) & 5) !== 5) return fail(`flags ${dv(good).getUint32(at, true)}, grid word 0x${word.toString(16)}`);
    // Every cut of the file is refused with an Error (never a crash or an allocation from a stray count).
    let cuts = 0;
    for (let n = 0; n < good.length; n++) {
      const msg = throws(() => decodeCell(good.slice(0, n)));
      if (msg === null) return fail(`a file cut at ${n} of ${good.length} bytes was read`);
      cuts++;
    }
    const edit = (fn: (v: DataView, b: Uint8Array) => void): Uint8Array => {
      const b = good.slice();
      fn(dv(b), b);
      return b;
    };
    const maskBytes = gridMaskBytes(6); // 5: three bytes of padding
    const bad: [string, Uint8Array, RegExp][] = [
      ['unknown mesh flag', edit((v) => v.setUint32(at, 3, true)), /unknown flags/],
      ['reserved grid bit', edit((v) => v.setUint32(at + 4, word | (1 << 19), true)), /unknown bits/],
      ['quads 0', edit((v) => v.setUint32(at + 4, word & ~0xffff, true)), /no quads/],
      ['quads 65535', edit((v) => v.setUint32(at + 4, (word & ~0xffff) | 0xffff, true)), /vertex bytes/],
      ['skirt bit cleared', edit((v) => v.setUint32(at + 4, word & ~(1 << 16), true)), /vertex bytes/],
      ['mask past the last quad', edit((_v, b) => (b[at + 8 + maskBytes - 1] = b[at + 8 + maskBytes - 1]! | 0x80)), /past the last quad/],
      ['mask padding', edit((_v, b) => (b[at + 8 + maskBytes] = 1)), /padding/],
      ['keep mask missing', edit((v) => v.setUint32(at + 4, word & ~(1 << 18), true)), /draw count|bytes after/],
      ['draw count', edit((v) => v.setUint32(at - 4 - 4 - pad4(f.mesh.vertices.byteLength), f.mesh.count + 6, true)), /draw count/],
      ['primitive 2', edit((v) => v.setUint32(at - 4 - 4 - 4 - pad4(f.mesh.vertices.byteLength), 2, true)), /primitive/],
      ['lines', edit((v) => v.setUint32(at - 4 - 4 - 4 - pad4(f.mesh.vertices.byteLength), 1, true)), /triangle/],
      ['trailing bytes', Uint8Array.from([...good, 0, 0, 0, 0]), /after the last section/],
      ['format 4', edit((v) => v.setUint32(4, 4, true)), /format 4/],
    ];
    for (const [name, b, why] of bad) {
      const msg = throws(() => decodeCell(b));
      if (!msg || !why.test(msg)) return fail(`${name}: ${msg ?? 'read'}`);
    }
    // A tiny file declaring the largest grid is refused before anything the size of that grid is allocated.
    const before = process.memoryUsage().arrayBuffers;
    const tiny = edit((v) => v.setUint32(at + 4, 0xffff | (1 << 16), true));
    const huge = throws(() => decodeCell(tiny));
    const grew = process.memoryUsage().arrayBuffers - before;
    const limit = throws(() => decodeCell(good, { maxGridIndices: f.mesh.count - 1 }));
    const explicitWidth = (() => {
      const mixed = encodeCell(cellOf([{ material: 'x', mesh: { ...f.mesh } }, { material: 'g', mesh: f.mesh, gridTopology: f.gridTopology }]));
      const o = firstMeshFlagsAt(mixed);
      const b = mixed.slice();
      dv(b).setUint32(o + 4, 3, true);
      return throws(() => decodeCell(b));
    })();
    if (!huge || grew > 1 << 20 || !limit || !/maxGridIndices/.test(limit) || !explicitWidth || !/index width 3/.test(explicitWidth)) return fail(`largest grid: ${huge}, ${grew} bytes grown; limit: ${limit}; width 3: ${explicitWidth}`);
    return pass(`${cuts} cuts and ${bad.length} malformed files refused; a ${good.length}-byte file declaring 65535 quads refused (${grew} array bytes grown); maxGridIndices honoured; explicit width 3 refused`);
  }],
  ['grid-mixed-cell', () => {
    const p = patchAt(16, { split: 'shorter' });
    const lineLayout: VertexLayout = { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] };
    const instLayout: VertexLayout = { stride: 16, attribs: [{ name: 'i_p', size: 4, type: 'f32', offset: 0 }] };
    const big: MeshData = { layout: lineLayout, vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: Uint32Array.of(0, 1, 2, 2, 1, 0), count: 6 };
    const loose: MeshData = { layout: lineLayout, vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: null, count: 3 };
    const lines: MeshData = { layout: lineLayout, vertices: new Float32Array([0, 0, 0, 0, 5, 0]), indices: Uint16Array.of(0, 1), count: 2, primitive: 'lines' };
    const cell = cellOf(
      [{ material: 'ground', mesh: p.mesh, gridTopology: p.gridTopology! }, { material: 'indexed', mesh: big }, { material: 'unindexed', mesh: loose }, { material: 'lines', mesh: lines }],
      { instances: [{ archetype: 'stone', data: { layout: instLayout, data: Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8) }, ids: Uint32Array.of(1, 2, 3, 4) }] },
    );
    const v3 = encodeCell(cell);
    const v2 = encodeCell(explicitOf(cell));
    const back = decodeCell(v3);
    const bad = cellsEqual(back, cell);
    if (bad) return fail(bad);
    if (!sameArray(encodeCell(back), v3)) return fail('canonical round trip differs');
    if (back.meshes.slice(1).some((m) => m.gridTopology !== undefined) || !back.meshes[0]!.gridTopology) return fail('declarations on the wrong meshes');
    // Expected size: the grid's index tail (8 + 2 × count) becomes 8 + the diagonal mask; each explicit sibling gains 4.
    const expect = v2.length - (8 + 2 * p.mesh.count) + (8 + gridMaskBytes(16)) + 3 * 4;
    if (v3.length !== expect) return fail(`${v3.length} bytes, expected ${expect}`);
    // Without the shaped header a v1 cell would become v3 with eight more header bytes.
    const plain: CellContent = { cell: cell.cell, domainVersion: cell.domainVersion, bounds: cell.bounds, meshes: cell.meshes, instances: cell.instances };
    const p1 = encodeCell(explicitOf(plain));
    const p3 = encodeCell(plain);
    const pb = decodeCell(p3);
    if (new DataView(p1.buffer).getUint32(4, true) !== CELL_FORMAT_VERSION || p3.length !== expect - (v2.length - p1.length) + 8 || pb.shapeHash !== undefined || pb.error !== undefined) return fail(`unshaped: v1 ${p1.length}, v3 ${p3.length}`);
    return pass(`grid + 32-bit + unindexed + lines + instances: ${v2.length} → ${v3.length} bytes, every field equal, canonical round trip; unshaped v1 ${p1.length} → v3 ${p3.length} (8 header bytes)`);
  }],
  ['grid-canonical-form', () => {
    const p = patchAt(6, { split: 'shorter' });
    const g = p.gridTopology!;
    const allOn = new Uint8Array(gridMaskBytes(6));
    for (let k = 0; k < 36; k++) allOn[k >> 3] = allOn[k >> 3]! | (1 << (k & 7));
    const canon = encodeCell(cellOf([{ material: 'g', mesh: p.mesh, gridTopology: g }]));
    const loose = encodeCell(cellOf([{ material: 'g', mesh: p.mesh, gridTopology: { ...g, keep: allOn } }]));
    // Diagonal bits on dropped quads are cleared; an all-zero diagonal mask is dropped.
    const half = maskOf(6, (i) => i < 3);
    const f = filterGridQuads(p.mesh, g, half);
    const stray = encodeCell(cellOf([{ material: 'g', mesh: f.mesh, gridTopology: { quads: 6, skirt: true, diagonals: g.diagonals!, keep: half } }]));
    const clean = encodeCell(cellOf([{ material: 'g', mesh: f.mesh, gridTopology: f.gridTopology }]));
    const fixed = patchAt(6);
    const zeros = encodeCell(cellOf([{ material: 'g', mesh: fixed.mesh, gridTopology: { quads: 6, skirt: true, diagonals: new Uint8Array(5) } }]));
    const none = encodeCell(cellOf([{ material: 'g', mesh: fixed.mesh, gridTopology: fixed.gridTopology! }]));
    const c = canonicalGridTopology(g);
    const ok = sameArray(canon, loose) && sameArray(stray, clean) && sameArray(zeros, none) && c === g && fixed.gridTopology!.diagonals === undefined;
    return { ok, detail: `all-drawn keep mask ${sameArray(canon, loose) ? 'dropped' : 'kept'}; stray diagonal bits ${sameArray(stray, clean) ? 'cleared' : 'kept'}; all-b–c mask ${sameArray(zeros, none) ? 'dropped' : 'kept'}` };
  }],
  ['grid-legacy-fixtures', () => {
    const want = fixtureContent();
    const out: string[] = [];
    for (const [name, bytes, content, version] of [['v1', V1_FIXTURE, want.v1, 1], ['v2', V2_FIXTURE, want.v2, 2]] as const) {
      const back = decodeCell(bytes);
      const bad = cellsEqual(back, content);
      if (bad || new DataView(bytes.buffer).getUint32(4, true) !== version) return fail(`${name}: ${bad}`);
      if (!sameArray(encodeCell(content), bytes)) return fail(`${name}: the writer no longer writes the literal bytes`);
      // Not aligned to four: read through a copy.
      const shifted = new Uint8Array(bytes.length + 1);
      shifted.set(bytes, 1);
      if (cellsEqual(decodeCell(shifted.subarray(1)), content)) return fail(`${name}: unaligned input`);
      out.push(`${name} ${bytes.length} bytes`);
    }
    return pass(`literal ${out.join(' and ')} read to the hand-built content and written byte for byte; unaligned input read`);
  }],
  ['grid-unaligned-and-bytes', () => {
    const p = patchAt(16, { split: 'shorter' });
    const f = filterGridQuads(p.mesh, p.gridTopology!, (i, j) => i < 12 || j < 4);
    const cell = cellOf([{ material: 'g', mesh: f.mesh, gridTopology: f.gridTopology }]);
    const bytes = encodeCell(cell);
    const shifted = new Uint8Array(bytes.length + 3);
    shifted.set(bytes, 3);
    const back = decodeCell(shifted.subarray(3));
    const bad = cellsEqual(back, cell);
    // Typed-array bytes: vertices + restored indices + both masks.
    const counted = cellContentBytes(back);
    const expect = p.mesh.vertices.byteLength + f.mesh.indices!.byteLength + 2 * gridMaskBytes(16);
    // Two decodes never share an index array.
    const again = decodeCell(bytes);
    const shared = again.meshes[0]!.mesh.indices!.buffer === decodeCell(bytes).meshes[0]!.mesh.indices!.buffer;
    return { ok: !bad && counted === expect && !shared, detail: `unaligned read ${bad ?? 'equal'}; cellContentBytes ${counted} (expected ${expect}, masks included); decoded index arrays ${shared ? 'shared' : 'owned per decode'}` };
  }],
  ['grid-v3-explicit-checked', () => {
    // A format 3 cell holding a declared grid beside an explicit mesh: the explicit mesh's draw count, its layout and
    // the instance layout are checked as the grid is. Each broken file must be refused; the valid one, also from a
    // Node Buffer that starts one byte into its storage, decodes.
    const p = patchAt(4);
    const V: VertexLayout = { stride: 16, attribs: [{ name: 'zq_attr', size: 3, type: 'f32', offset: 0 }] };
    const vtx = new Uint8Array(48);
    const IL: VertexLayout = { stride: 16, attribs: [{ name: 'zi_attr', size: 4, type: 'f32', offset: 0 }] };
    const make = (mesh: MeshData): Uint8Array =>
      encodeCell(cellOf([{ material: 'g', mesh: p.mesh, gridTopology: p.gridTopology! }, { material: 'x', mesh }], { instances: [{ archetype: 'rock', data: { layout: IL, data: Float32Array.of(1, 2, 3, 4) }, ids: Uint32Array.of(7) }] }));
    const good = make({ layout: V, vertices: vtx, indices: Uint16Array.of(0, 1, 2), count: 3 });
    /** The 4 bytes (size, type, flags, reserved) after an attribute's name. */
    const attribAt = (b: Uint8Array, name: string): number => {
      const n = new TextEncoder().encode(name);
      for (let k = 0; k + n.length <= b.length; k++) if (n.every((v, j) => b[k + j] === v)) return k + pad4(n.length);
      throw new Error(`no ${name}`);
    };
    const patched = (at: (b: Uint8Array) => number, v: number): Uint8Array => {
      const b = good.slice();
      b[at(b)] = v;
      return b;
    };
    const broken: [string, Uint8Array][] = [
      ['draw count 6 over 3 indices', make({ layout: V, vertices: vtx, indices: Uint16Array.of(0, 1, 2), count: 6 })],
      ['draw count 6 over 3 vertices, no indices', make({ layout: V, vertices: vtx, indices: null, count: 6 })],
      ['attribute type byte 9', patched((b) => attribAt(b, 'zq_attr') + 1, 9)],
      ['attribute size 0', patched((b) => attribAt(b, 'zq_attr'), 0)],
      ['attribute size 5', patched((b) => attribAt(b, 'zq_attr'), 5)],
      ['attribute flag bit 2', patched((b) => attribAt(b, 'zq_attr') + 2, 4)],
      ['attribute reserved byte 1', patched((b) => attribAt(b, 'zq_attr') + 3, 1)],
      ['instance attribute type byte 200', patched((b) => attribAt(b, 'zi_attr') + 1, 200)],
      ['instance attribute reserved byte 1', patched((b) => attribAt(b, 'zi_attr') + 3, 1)],
    ];
    const accepted = broken.filter(([, b]) => throws(() => decodeCell(b)) === null).map(([n]) => n);
    // A Node Buffer one byte into its storage (`Buffer.slice` shares the storage, so it is no copy).
    const store = Buffer.alloc(good.length + 1);
    store.set(good, 1);
    const sliced = store.subarray(1);
    const err = throws(() => decodeCell(sliced));
    const back = err === null ? decodeCell(sliced) : null;
    const same = back !== null && back.meshes.length === 2 && back.meshes[1]!.mesh.count === 3 && back.instances[0]!.ids[0] === 7;
    const ok = accepted.length === 0 && err === null && same;
    return { ok, detail: `${broken.length - accepted.length} of ${broken.length} broken files refused${accepted.length ? ` (accepted: ${accepted.join('; ')})` : ''}; the valid file from a Buffer at byte offset 1 ${err === null ? (same ? 'decodes' : 'decodes wrongly') : `throws: ${err}`}` };
  }],
  ['grid-filter-footprint', () => {
    // A filtered mesh keeps every vertex, but only the kept quads' vertices are named by its indices: the footprint
    // from the indices is the footprint of those vertices alone.
    const p = patchAt(16, { skirtDepth: 0 });
    const stride = p.mesh.layout.stride / 4;
    const floats = new Float32Array((p.mesh.vertices as Uint8Array).buffer.slice(0));
    const on = (i: number, j: number): boolean => i < 4 && j < 4;
    const f = filterGridQuads(p.mesh, p.gridTopology!, on);
    const named = new Set(f.mesh.indices!);
    const expected = new Set<number>();
    for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) expected.add(j * 17 + i);
    const sameSet = named.size === expected.size && [...named].every((v) => expected.has(v));
    const a = meshPrismFootprint(floats, { stride, indices: f.mesh.indices, snap: 0 });
    const b = meshPrismFootprint(floats, { stride, indices: [...expected], snap: 0 });
    const all = meshPrismFootprint(floats, { stride, snap: 0 });
    const ok = sameSet && !!a && !!b && !!all && sameArray(a.outline, b.outline) && a.minY === b.minY && a.maxY === b.maxY && !sameArray(a.outline, all.outline);
    return { ok, detail: `${named.size} vertices named (expected ${expected.size}); footprint from the filtered indices ${a && b && sameArray(a.outline, b.outline) ? 'equals' : 'differs from'} that of the kept quads' vertices, ${a?.outline.length ?? 0} outline numbers against ${all?.outline.length ?? 0} for the whole patch` };
  }],
  ['grid-index-count', () => {
    // Count arithmetic on a declaration: K + S for each side's segments.
    const q = 7;
    const t: GridTopology = { quads: q, skirt: true, keep: maskOf(q, (i, j) => i === q - 1 || j === q - 1) };
    const n = gridIndexCount(t);
    // Kept quads: the last column and the last row, 13; segments: side 1 (row q − 1) 7, side 3 (column q − 1) 7,
    // side 0 one (quad (q − 1, 0)), side 2 one (quad (0, q − 1)).
    const want = 6 * (13 + 7 + 7 + 1 + 1);
    const m = syntheticGrid(t);
    const back = decodeCell(encodeCell(cellOf([m])));
    return { ok: n === want && back.meshes[0]!.mesh.count === want && !gridTopologyMismatch(back.meshes[0]!.mesh, back.meshes[0]!.gridTopology!), detail: `q 7 last row and column with skirt: ${n} indices (expected ${want}), restored and matching` };
  }],
];

const pad4 = (n: number): number => n + ((4 - (n % 4)) % 4);
