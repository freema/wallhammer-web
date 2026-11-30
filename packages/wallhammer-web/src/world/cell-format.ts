// Binary format of one MESHED cell. A generator running in a worker and a pre-baked file served over HTTP hand over
// exactly these bytes, so "from a generator" and "from a file" cannot drift apart. Decoding makes no copies: the
// typed arrays of the result are views into the one buffer, which a worker can transfer instead of copying.
//
// Layout (little endian, every section starts on a 4-byte boundary). The numbers of the header and of the layouts are
// written little endian explicitly; the payloads (vertex bytes, indices, instance floats and ids) are copied as they
// lie in memory, so they are little endian on a little-endian host only. The format requires one: a big-endian host
// would write and read them in its own order.
//   u32 magic 'WHC1'   u32 format version   u32 domain version   u32 cell id high   u32 cell id low
//   f32 × 6 bounds (min xyz, max xyz, cell-local)   u32 mesh count   u32 instance batch count
//   mesh:      str material, layout, u32 primitive (0 triangles, 1 lines), u32 count,
//              u32 vertex bytes + bytes, u32 index width (0 none, 2, 4) + u32 index count + indices
//   instances: str archetype, layout, u32 float count + f32 data, u32 id words + u32 ids ([high, low] per instance)
//   layout:    u32 stride, u32 attribute count, per attribute: str name, u8 size, u8 type, u8 flags, u8 0, u32 offset
//   str:       u32 byte length + UTF-8 bytes
//
// Format 2 (shaped cells) adds two fields after the cell id: `u32 shape hash` (0 = not stated) and `f32 error` in
// metres (negative = not measured). A cell is written in format 2 only when it states `shapeHash` or `error`; every
// other cell keeps format 1 and its bytes. The reader takes both.
//
// Format 3 (declared grids) is written only when a mesh carries a `gridTopology`. It has the header of format 2 (with
// 0 and −1 where the cell states no shape hash or error) and one more field per mesh, right after its vertex bytes:
//   u32 mesh flags (bit 0: declared grid; every other bit 0)
//   explicit (bit 0 clear): the tail of format 2, u32 index width + u32 index count + indices
//   grid (bit 0 set): u32 grid word (bits 0–15 quads ≥ 1, bit 16 skirt, bit 17 diagonal mask follows, bit 18 keep
//     mask follows, bits 19–31 zero), then the masks in that order, each ceil(quads² / 8) bytes padded to four with
//     zeros, bits past the last quad zero. Triangles only. The indices are restored by the rule of `GridTopology`
//     (gen-core grid-topology.ts) as a new Uint16Array or Uint32Array, by the grid's vertex count.
// The writer writes the canonical declaration (`canonicalGridTopology`): no all-b–c diagonal mask, no all-drawn keep
// mask, no diagonal bits on dropped quads. The reader of format 3 checks every length and count against the bytes it
// has before it allocates (an explicit mesh's draw count within its indices, or without them within its vertices),
// every attribute of a layout (size 1 to 4, a known type, only the flags 1 and 2, a zero reserved byte), refuses
// unknown flags and bytes after the last section, and restores at most `maxGridIndices` indices per mesh. It does not
// check the values of explicit indices against the vertex count. A reader of format 1 and 2 only refuses a format 3
// file.

import type { MeshData, ScalarType, VertexLayout } from '../base/data.ts';
import type { CellContent, CellInstances, CellMesh } from '../gen-core/cell.ts';
import { cellBits, cellFromBits } from '../gen-core/cell.ts';
import type { GridTopology } from '../gen-core/grid-topology.ts';
import { canonicalGridTopology, gridIndexCount, gridMaskBytes, gridTopologyIndices, gridTopologyMismatch, gridTopologyProblem, gridVertexCount } from '../gen-core/grid-topology.ts';

export const CELL_MAGIC = 0x31434857; // 'WHC1'
export const CELL_FORMAT_VERSION = 1;
/** Format version of a cell that states the hash of its world shape or its error. */
export const CELL_FORMAT_VERSION_SHAPED = 2;
/** Format version of a cell with at least one mesh whose indices are declared as a grid (`CellMesh.gridTopology`). */
export const CELL_FORMAT_VERSION_GRID = 3;
/**
 * Default most indices `decodeCell` restores for one declared grid (16 Mi, 64 MiB as 32-bit indices): a small file
 * cannot make the reader allocate more. A larger legitimate grid passes `maxGridIndices`.
 */
export const CELL_GRID_MAX_INDICES = 1 << 24;
/** File extension of a baked cell. */
export const CELL_FILE_EXT = '.whc';

const TYPES: readonly ScalarType[] = ['f32', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32'];
const pad4 = (n: number): number => (n + 3) & ~3;

class Writer {
  private buf = new ArrayBuffer(1 << 16);
  private view = new DataView(this.buf);
  private bytes = new Uint8Array(this.buf);
  at = 0;

  private room(n: number): void {
    if (this.at + n <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2;
    while (size < this.at + n) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint8Array(next).set(this.bytes.subarray(0, this.at));
    this.buf = next;
    this.view = new DataView(next);
    this.bytes = new Uint8Array(next);
  }

  u32(v: number): void {
    this.room(4);
    this.view.setUint32(this.at, v >>> 0, true);
    this.at += 4;
  }

  f32(v: number): void {
    this.room(4);
    this.view.setFloat32(this.at, v, true);
    this.at += 4;
  }

  u8x4(a: number, b: number, c: number, d: number): void {
    this.room(4);
    this.bytes[this.at] = a;
    this.bytes[this.at + 1] = b;
    this.bytes[this.at + 2] = c;
    this.bytes[this.at + 3] = d;
    this.at += 4;
  }

  /** Raw bytes, zero-padded to four. */
  raw(src: ArrayBufferView): void {
    const n = src.byteLength;
    const p = pad4(n);
    this.room(p);
    this.bytes.set(new Uint8Array(src.buffer, src.byteOffset, n), this.at);
    this.bytes.fill(0, this.at + n, this.at + p);
    this.at += p;
  }

  str(s: string): void {
    const b = new TextEncoder().encode(s);
    this.u32(b.byteLength);
    this.raw(b);
  }

  layout(l: VertexLayout): void {
    this.u32(l.stride);
    this.u32(l.attribs.length);
    for (const a of l.attribs) {
      this.str(a.name);
      this.u8x4(a.size, TYPES.indexOf(a.type), (a.normalized ? 1 : 0) | (a.integer ? 2 : 0), 0);
      this.u32(a.offset);
    }
  }

  result(): Uint8Array {
    return this.bytes.slice(0, this.at);
  }
}

/**
 * Encodes a cell. The same content always gives the same bytes. Format 1, or 2 with `shapeHash` or `error`, or 3 when
 * a mesh declares its indices as a grid (`CellMesh.gridTopology`); throws when a declaration does not match its
 * mesh's indices exactly, naming the mesh and the first difference.
 */
export function encodeCell(c: CellContent): Uint8Array {
  const w = new Writer();
  const [hi, lo] = cellBits(c.cell);
  const grids = gridsOf(c.meshes);
  const shaped = c.shapeHash !== undefined || c.error !== undefined;
  w.u32(CELL_MAGIC);
  w.u32(grids ? CELL_FORMAT_VERSION_GRID : shaped ? CELL_FORMAT_VERSION_SHAPED : CELL_FORMAT_VERSION);
  w.u32(c.domainVersion);
  w.u32(hi);
  w.u32(lo);
  if (shaped || grids) {
    w.u32(c.shapeHash ?? 0);
    w.f32(c.error !== undefined && c.error >= 0 ? c.error : -1);
  }
  for (const v of [...c.bounds.min, ...c.bounds.max]) w.f32(v);
  w.u32(c.meshes.length);
  w.u32(c.instances.length);
  for (let i = 0; i < c.meshes.length; i++) {
    const m = c.meshes[i]!;
    w.str(m.material);
    w.layout(m.mesh.layout);
    w.u32(m.mesh.primitive === 'lines' ? 1 : 0);
    w.u32(m.mesh.count);
    w.u32(m.mesh.vertices.byteLength);
    w.raw(m.mesh.vertices);
    const g = grids?.[i];
    if (grids) w.u32(g ? MESH_GRID : 0);
    if (g) {
      w.u32(g.quads | (g.skirt ? 1 << 16 : 0) | (g.diagonals ? 1 << 17 : 0) | (g.keep ? 1 << 18 : 0));
      if (g.diagonals) w.raw(g.diagonals);
      if (g.keep) w.raw(g.keep);
      continue;
    }
    const ix = m.mesh.indices;
    w.u32(ix ? ix.BYTES_PER_ELEMENT : 0);
    w.u32(ix ? ix.length : 0);
    if (ix) w.raw(ix);
  }
  for (const b of c.instances) {
    w.str(b.archetype);
    w.layout(b.data.layout);
    w.u32(b.data.data.length);
    w.raw(b.data.data);
    w.u32(b.ids.length);
    w.raw(b.ids);
  }
  return w.result();
}

/** Bit 0 of a format 3 mesh's flags: the indices are a declared grid. */
const MESH_GRID = 1;

/** The canonical declaration of every mesh (undefined where none), checked against its mesh; null when no mesh declares one. */
function gridsOf(meshes: readonly CellMesh[]): (GridTopology | undefined)[] | null {
  if (!meshes.some((m) => m.gridTopology !== undefined)) return null;
  return meshes.map((m, i) => {
    if (!m.gridTopology) return undefined;
    const bad = gridTopologyMismatch(m.mesh, m.gridTopology);
    if (bad) throw new Error(`encodeCell: mesh ${i} ('${m.material}') declares a grid its indices do not have: ${bad}`);
    return canonicalGridTopology(m.gridTopology);
  });
}

export interface DecodeCellOptions {
  /** Most indices restored for one declared grid (format 3). Default `CELL_GRID_MAX_INDICES`. */
  maxGridIndices?: number;
}

/**
 * Decodes a cell of format 1, 2 or 3. The typed arrays of the result are views into `bytes` (which must start on a
 * 4-byte boundary, else they are copied first), except the indices of a declared grid, which are restored into a new
 * array of their own per mesh. A format 2 or 3 cell comes back with `shapeHash` and `error` where the file states
 * them, a declared grid's mesh with its canonical `gridTopology`. Throws on a file that is not a cell, is cut short,
 * or (format 3) states counts its bytes cannot hold, unknown flags, or bytes after its last section.
 */
export function decodeCell(bytes: Uint8Array, options: DecodeCellOptions = {}): CellContent {
  // A copy into storage of its own (`slice` of a Node Buffer would be another view of the same storage).
  if (bytes.byteOffset % 4 !== 0) bytes = new Uint8Array(bytes);
  const buf = bytes.buffer;
  const base = bytes.byteOffset;
  const view = new DataView(buf, base, bytes.byteLength);
  const maxGridIndices = options.maxGridIndices ?? CELL_GRID_MAX_INDICES;
  let at = 0;
  const u32 = (): number => {
    if (at + 4 > bytes.byteLength) throw new Error('cell file is truncated');
    const v = view.getUint32(at, true);
    at += 4;
    return v;
  };
  const f32 = (): number => {
    if (at + 4 > bytes.byteLength) throw new Error('cell file is truncated');
    const v = view.getFloat32(at, true);
    at += 4;
    return v;
  };
  // Plain arithmetic, not 32-bit: a length read from the file may be anything up to 2³² − 1 (times 4).
  const take = (n: number): number => {
    const start = at;
    const end = start + n + ((4 - (n % 4)) % 4);
    if (end > bytes.byteLength) throw new Error('cell file is truncated');
    at = end;
    return base + start;
  };
  const str = (): string => {
    const n = u32();
    return new TextDecoder().decode(new Uint8Array(buf, take(n), n));
  };
  const layout = (): VertexLayout => {
    const stride = u32();
    const count = u32();
    const attribs = [];
    for (let i = 0; i < count; i++) {
      const name = str();
      if (at + 4 > bytes.byteLength) throw new Error('cell file is truncated');
      const size = view.getUint8(at) as 1 | 2 | 3 | 4;
      const type = TYPES[view.getUint8(at + 1)]!;
      const flags = view.getUint8(at + 2);
      // Format 3: a size of 1 to 4, a known type, only the two flags, a zero reserved byte.
      if (v3 && (size < 1 || size > 4 || type === undefined || flags & ~3 || view.getUint8(at + 3) !== 0)) {
        throw new Error(`cell file: attribute '${name}' has size ${size}, type byte ${view.getUint8(at + 1)}, flags 0x${flags.toString(16)}, reserved byte ${view.getUint8(at + 3)}`);
      }
      at += 4;
      const offset = u32();
      attribs.push({ name, size, type, offset, ...(flags & 1 ? { normalized: true } : {}), ...(flags & 2 ? { integer: true } : {}) });
    }
    return { stride, attribs };
  };
  /** A mask of `n` bytes (format 3) with zero padding: a view into the file. */
  const mask = (n: number, what: string): Uint8Array => {
    const from = take(n);
    for (let k = n; k < at - (from - base); k++) if (view.getUint8(from - base + k) !== 0) throw new Error(`cell file: padding after the ${what} mask is not zero`);
    return new Uint8Array(buf, from, n);
  };

  if (u32() !== CELL_MAGIC) throw new Error('not a cell file (bad magic)');
  const version = u32();
  if (version !== CELL_FORMAT_VERSION && version !== CELL_FORMAT_VERSION_SHAPED && version !== CELL_FORMAT_VERSION_GRID) throw new Error(`cell file format ${version}, expected ${CELL_FORMAT_VERSION}, ${CELL_FORMAT_VERSION_SHAPED} or ${CELL_FORMAT_VERSION_GRID}`);
  const v3 = version === CELL_FORMAT_VERSION_GRID;
  const domainVersion = u32();
  const hi = u32();
  const lo = u32();
  const shaped = version !== CELL_FORMAT_VERSION;
  const shape = shaped ? u32() : 0;
  const error = shaped ? f32() : -1;
  const b = [f32(), f32(), f32(), f32(), f32(), f32()];
  const meshCount = u32();
  const instCount = u32();
  const meshes: CellMesh[] = [];
  for (let i = 0; i < meshCount; i++) {
    const material = str();
    const l = layout();
    const prim = u32();
    if (v3 && prim > 1) throw new Error(`cell file: mesh ${i} has primitive ${prim}`);
    const primitive = prim === 1 ? 'lines' : 'triangles';
    const count = u32();
    const vb = u32();
    const vertices = new Uint8Array(buf, take(vb), vb);
    const flags = v3 ? u32() : 0;
    if (flags & ~MESH_GRID) throw new Error(`cell file: mesh ${i} has unknown flags 0x${(flags >>> 0).toString(16)}`);
    if (flags & MESH_GRID) {
      const g = readGrid(i, u32(), primitive, l.stride, vb, count, maxGridIndices, mask);
      const indices = gridTopologyIndices(g);
      meshes.push({ material, mesh: { layout: l, vertices, indices, count }, gridTopology: g });
      continue;
    }
    const width = u32();
    const n = u32();
    if (v3 && (width === 0 ? n !== 0 : width !== 2 && width !== 4)) throw new Error(`cell file: mesh ${i} has index width ${width} with ${n} indices`);
    const indices = width === 0 ? null : width === 2 ? new Uint16Array(buf, take(n * 2), n) : new Uint32Array(buf, take(n * 4), n);
    // Format 3: the draw count within the indices, or without them within the vertices.
    if (v3 && (indices ? count > n : !(l.stride > 0) || count > Math.floor(vb / l.stride))) {
      throw new Error(`cell file: mesh ${i} draws ${count} elements of ${indices ? `${n} indices` : `${l.stride > 0 ? Math.floor(vb / l.stride) : 0} vertices`}`);
    }
    const mesh: MeshData = { layout: l, vertices, indices, count, ...(primitive === 'lines' ? { primitive } : {}) };
    meshes.push({ material, mesh });
  }
  const instances: CellInstances[] = [];
  for (let i = 0; i < instCount; i++) {
    const archetype = str();
    const l = layout();
    const nf = u32();
    const data = new Float32Array(buf, take(nf * 4), nf);
    const ni = u32();
    const ids = new Uint32Array(buf, take(ni * 4), ni);
    instances.push({ archetype, data: { layout: l, data }, ids });
  }
  if (v3 && at !== bytes.byteLength) throw new Error(`cell file: ${bytes.byteLength - at} bytes after the last section`);
  return {
    cell: cellFromBits(hi, lo),
    domainVersion,
    bounds: { min: [b[0]!, b[1]!, b[2]!], max: [b[3]!, b[4]!, b[5]!] },
    meshes,
    instances,
    ...(shape !== 0 ? { shapeHash: shape } : {}),
    ...(error >= 0 ? { error } : {}),
  };
}

/**
 * The declaration of grid mesh `i` from its grid word, checked against what the file says of the mesh before anything
 * is allocated: a triangle mesh, a positive stride, the vertex bytes of the grid's vertex count, masks of the right
 * length without stray bits, the draw count of the indices it gives, and at most `max` of them. Canonical.
 */
function readGrid(i: number, word: number, primitive: string, stride: number, vertexBytes: number, count: number, max: number, mask: (n: number, what: string) => Uint8Array): GridTopology {
  const fail = (why: string): never => {
    throw new Error(`cell file: grid mesh ${i}: ${why}`);
  };
  if (word >>> 19 !== 0) fail(`unknown bits in the grid word 0x${(word >>> 0).toString(16)}`);
  if (primitive !== 'triangles') fail('a grid is a triangle mesh');
  const quads = word & 0xffff;
  const skirt = (word & (1 << 16)) !== 0;
  if (quads < 1) fail('no quads');
  if (stride < 1) fail('vertex stride 0');
  const verts = gridVertexCount({ quads, skirt });
  const need = verts * stride;
  if (!Number.isSafeInteger(need) || need !== vertexBytes) fail(`${vertexBytes} vertex bytes, ${verts} vertices of ${stride} bytes need ${need}`);
  const bytes = gridMaskBytes(quads);
  const diagonals = word & (1 << 17) ? mask(bytes, 'diagonal') : undefined;
  const keep = word & (1 << 18) ? mask(bytes, 'keep') : undefined;
  const t: GridTopology = { quads, skirt, ...(diagonals ? { diagonals } : {}), ...(keep ? { keep } : {}) };
  const bad = gridTopologyProblem(t);
  if (bad) fail(bad);
  const n = gridIndexCount(t);
  if (n > max) fail(`${n} indices, more than the ${max} a grid may restore (maxGridIndices)`);
  if (n !== count) fail(`draw count ${count}, the grid gives ${n} indices`);
  return canonicalGridTopology(t);
}

/**
 * Relative path of a baked cell: `<face>/<level>/<x>/<y>.whc` (coordinates without the offset). With the hash of a
 * world shape (`shapeHash` of gen-core) the path starts with it, as `s<8 hex digits>/`, so cells baked for different
 * shapes never share a file.
 */
export function cellFilePath(c: { face: number; level: number; x: number; y: number }, shape?: number): string {
  const dir = shape === undefined ? '' : `s${(shape >>> 0).toString(16).padStart(8, '0')}/`;
  return `${dir}${c.face}/${c.level}/${c.x}/${c.y}${CELL_FILE_EXT}`;
}
