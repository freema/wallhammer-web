// Declared connectivity of a square grid mesh: the index list a grid of q × q quads (with an optional skirt of four
// strips round its border) gives, stated as a few numbers and two bit masks instead of thousands of indices. The
// cell file format (format 3 of world's `encodeCell`) writes such a declaration in place of the indices and restores
// the very same index array when it reads it back.
//
// The grid's vertex numbering is the one `spherePatchMesh` writes: (q + 1)² top vertices row by row (vertex (i, j) is
// j · (q + 1) + i), then, with a skirt, four sides of (q + 1) vertex pairs each (the border vertex and the one below
// it). Side 0 walks (k, 0), side 1 (k, q), side 2 (0, k), side 3 (q, k), each for k = 0 … q.
//
// Index order, the one rule every reader and writer follows:
// - Top quads in increasing j, then increasing i. Quad (i, j) has a = j(q+1) + i, b = a + 1, c = a + q + 1, d = c + 1.
//   Diagonal bit 0 (b–c) emits a, b, c, b, d, c; bit 1 (a–d) emits a, b, d, a, d, c.
// - Then, with a skirt, sides 0 to 3, each segment k = 0 … q − 1 in order. Segment k of side s has
//   t0 = (q+1)² + 2(q+1)s + 2k, b0 = t0 + 1, t1 = t0 + 2, b1 = t0 + 3. Sides 0 and 3 emit t0, b0, t1, t1, b0, b1;
//   sides 1 and 2 emit t0, t1, b0, t1, b1, b0.
// - Keep mask: a quad whose bit is 0 emits nothing, and so does the skirt segment along it (side 0 segment k borders
//   quad (k, 0), side 1 quad (k, q − 1), side 2 quad (0, k), side 3 quad (q − 1, k)). Omitting never renumbers a
//   vertex: the vertices stay, only the indices go.
// - Masks hold one bit per top quad: quad (i, j) is bit k = j·q + i, byte k >>> 3, bit 1 << (k & 7) (unsigned: k
//   passes 2³¹ from 46341 quads on).
// - Index width: 32 bits when the grid has more than 65535 vertices, else 16, as the patch makes them.
//
// Pure functions over plain data; no format bytes here (those are world's).

import type { MeshData } from '../base/data.ts';

/**
 * Connectivity of a grid mesh, declared instead of derived from its indices. Plain data; the cell format writes it in
 * place of the indices (format 3) and restores the indices from it. A mesh's declaration must match its indices
 * exactly (`gridTopologyMismatch`); `encodeCell` refuses one that does not.
 */
export interface GridTopology {
  /** Quads along each edge of the grid, 1 to `GRID_MAX_QUADS`. */
  readonly quads: number;
  /** Whether the vertices and indices include the four skirt strips after the top grid. */
  readonly skirt: boolean;
  /** One bit per top quad, 1 where the quad is cut along a–d (`gridMaskBytes(quads)` bytes). Absent: every quad b–c. */
  readonly diagonals?: Uint8Array;
  /** One bit per top quad, 1 where the quad (and the skirt segment along it) is drawn. Absent: every quad. */
  readonly keep?: Uint8Array;
}

/** Most quads along an edge a declaration may state (16 bits in the file). */
export const GRID_MAX_QUADS = 65535;

/** Bytes of a mask of a grid with `quads` quads along its edge: one bit per top quad. */
export function gridMaskBytes(quads: number): number {
  return Math.ceil((quads * quads) / 8);
}

/** Vertices of the grid: (q + 1)², and 8 (q + 1) more with a skirt. */
export function gridVertexCount(t: Pick<GridTopology, 'quads' | 'skirt'>): number {
  const n = t.quads + 1;
  return n * n + (t.skirt ? 8 * n : 0);
}

/** True when the grid's indices are 32-bit (more than 65535 vertices), the rule of `spherePatchMesh`. */
export function gridIndexWide(t: Pick<GridTopology, 'quads' | 'skirt'>): boolean {
  return gridVertexCount(t) > 65535;
}

const bit = (mask: Uint8Array | undefined, k: number): boolean => (mask ? (mask[k >>> 3]! & (1 << (k & 7))) !== 0 : false);
const kept = (t: GridTopology, k: number): boolean => !t.keep || bit(t.keep, k);

/** Top quads drawn (K). */
export function gridKeptQuads(t: GridTopology): number {
  const all = t.quads * t.quads;
  if (!t.keep) return all;
  let n = 0;
  for (let k = 0; k < all; k++) if (bit(t.keep, k)) n++;
  return n;
}

/** Skirt segments drawn (S), each side counted on its own; 0 without a skirt. */
export function gridKeptSegments(t: GridTopology): number {
  if (!t.skirt) return 0;
  const q = t.quads;
  if (!t.keep) return 4 * q;
  let n = 0;
  for (let s = 0; s < 4; s++) for (let k = 0; k < q; k++) if (kept(t, segmentQuad(q, s, k))) n++;
  return n;
}

/** Indices of the grid: 6 (K + S). */
export function gridIndexCount(t: GridTopology): number {
  return 6 * (gridKeptQuads(t) + gridKeptSegments(t));
}

/** The top quad (its mask bit) that skirt segment k of side s borders. */
function segmentQuad(q: number, s: number, k: number): number {
  return s === 0 ? k : s === 1 ? (q - 1) * q + k : s === 2 ? k * q : k * q + q - 1;
}

/**
 * What is wrong with a declaration on its own (the quads, the mask lengths, bits past the last quad), or null when it
 * is well formed. Says nothing about a mesh; see `gridTopologyMismatch` for that.
 */
export function gridTopologyProblem(t: GridTopology): string | null {
  if (!Number.isInteger(t.quads) || t.quads < 1 || t.quads > GRID_MAX_QUADS) return `quads must be an integer from 1 to ${GRID_MAX_QUADS}, got ${t.quads}`;
  const bytes = gridMaskBytes(t.quads);
  const tail = (t.quads * t.quads) % 8;
  for (const [name, mask] of [['diagonals', t.diagonals], ['keep', t.keep]] as const) {
    if (!mask) continue;
    if (!(mask instanceof Uint8Array)) return `${name} must be a Uint8Array`;
    if (mask.length !== bytes) return `${name} has ${mask.length} bytes, a grid of ${t.quads} quads needs ${bytes}`;
    if (tail !== 0 && (mask[bytes - 1]! >> tail) !== 0) return `${name} has bits set past the last quad`;
  }
  return null;
}

/**
 * Visits the declared index sequence in order: `visit(index, position)`; returning false stops the walk. Assumes a
 * well-formed declaration (`gridTopologyProblem` null).
 */
export function walkGridIndices(t: GridTopology, visit: (index: number, position: number) => boolean | void): void {
  const q = t.quads;
  const n = q + 1;
  let w = 0;
  const emit = (v: number): boolean => visit(v, w++) !== false;
  for (let j = 0; j < q; j++) {
    for (let i = 0; i < q; i++) {
      const k = j * q + i;
      if (!kept(t, k)) continue;
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      if (bit(t.diagonals, k)) {
        if (!(emit(a) && emit(b) && emit(d) && emit(a) && emit(d) && emit(c))) return;
      } else if (!(emit(a) && emit(b) && emit(c) && emit(b) && emit(d) && emit(c))) return;
    }
  }
  if (!t.skirt) return;
  for (let s = 0; s < 4; s++) {
    const flip = s === 0 || s === 3;
    for (let k = 0; k < q; k++) {
      if (!kept(t, segmentQuad(q, s, k))) continue;
      const t0 = n * n + 2 * n * s + 2 * k;
      const b0 = t0 + 1;
      const t1 = t0 + 2;
      const b1 = t0 + 3;
      if (flip) {
        if (!(emit(t0) && emit(b0) && emit(t1) && emit(t1) && emit(b0) && emit(b1))) return;
      } else if (!(emit(t0) && emit(t1) && emit(b0) && emit(t1) && emit(b1) && emit(b0))) return;
    }
  }
}

/** The index array a declaration stands for, in the width the grid's vertex count gives. Well-formed input only. */
export function gridTopologyIndices(t: GridTopology): Uint16Array | Uint32Array {
  const out = gridIndexWide(t) ? new Uint32Array(gridIndexCount(t)) : new Uint16Array(gridIndexCount(t));
  walkGridIndices(t, (v, w) => void (out[w] = v));
  return out;
}

/**
 * Why `mesh` does not have exactly the indices `t` declares (the vertex bytes for the grid's vertex count, a triangle
 * mesh, the index type of the width rule, the count, and every index in order), or null when it does. The message
 * names the first difference.
 */
export function gridTopologyMismatch(mesh: MeshData, t: GridTopology): string | null {
  const bad = gridTopologyProblem(t);
  if (bad) return bad;
  if ((mesh.primitive ?? 'triangles') !== 'triangles') return 'a grid is a triangle mesh';
  const verts = gridVertexCount(t);
  if (mesh.vertices.byteLength !== verts * mesh.layout.stride) return `vertex bytes ${mesh.vertices.byteLength}, the grid has ${verts} vertices of ${mesh.layout.stride} bytes`;
  const ix = mesh.indices;
  if (!ix) return 'the mesh has no indices';
  const wide = gridIndexWide(t);
  if (wide ? !(ix instanceof Uint32Array) : !(ix instanceof Uint16Array)) return `indices are ${ix.constructor.name}, a grid of ${verts} vertices has ${wide ? 'Uint32Array' : 'Uint16Array'}`;
  const count = gridIndexCount(t);
  if (ix.length !== count || mesh.count !== count) return `${ix.length} indices (count ${mesh.count}), the declaration gives ${count}`;
  let at = -1;
  walkGridIndices(t, (v, w) => {
    if (ix[w] === v) return true;
    at = w;
    return false;
  });
  return at < 0 ? null : `index ${at} is ${ix[at]}, the declaration gives another`;
}

/**
 * The canonical form of a well-formed declaration: no diagonal mask when every drawn quad is b–c, no keep mask when
 * every quad is drawn, and no diagonal bits on quads that are not drawn. Returns `t` itself when it is canonical.
 * The cell format writes and reads this form, so a decoded cell encodes to the same bytes.
 */
export function canonicalGridTopology(t: GridTopology): GridTopology {
  const all = t.quads * t.quads;
  let keep = t.keep;
  if (keep) {
    let every = true;
    for (let k = 0; k < all && every; k++) every = bit(keep, k);
    if (every) keep = undefined;
  }
  let diagonals = t.diagonals;
  if (diagonals) {
    let any = false;
    let stray = false;
    for (let k = 0; k < all; k++) {
      if (!bit(diagonals, k)) continue;
      if (keep && !bit(keep, k)) stray = true;
      else any = true;
    }
    if (!any) diagonals = undefined;
    else if (stray && keep) {
      const d = diagonals.slice();
      for (let b = 0; b < d.length; b++) d[b] = d[b]! & keep[b]!;
      diagonals = d;
    }
  }
  if (keep === t.keep && diagonals === t.diagonals) return t;
  return { quads: t.quads, skirt: t.skirt, ...(diagonals ? { diagonals } : {}), ...(keep ? { keep } : {}) };
}

/**
 * Keeps only the whole top quads `keep` names (a mask of the grid's quads, or a test of quad (i, j)), together with
 * the skirt segments along them, of a mesh whose indices match `topology`. Quads the topology already left out stay
 * out. The vertices are shared and keep their numbers; the indices are new. Returns the mesh and its canonical
 * declaration, ready for a `CellMesh`. A filter that drops every quad gives an indexed mesh with no indices (count 0),
 * not an unindexed one.
 */
export function filterGridQuads(mesh: MeshData, topology: GridTopology, keep: Uint8Array | ((i: number, j: number) => boolean)): { mesh: MeshData; gridTopology: GridTopology } {
  const bad = gridTopologyMismatch(mesh, topology);
  if (bad) throw new Error(`filterGridQuads: the mesh does not match its topology: ${bad}`);
  const q = topology.quads;
  const mask = new Uint8Array(gridMaskBytes(q));
  if (keep instanceof Uint8Array) {
    const given = gridTopologyProblem({ quads: q, skirt: topology.skirt, keep });
    if (given) throw new Error(`filterGridQuads: ${given}`);
  }
  for (let j = 0; j < q; j++) {
    for (let i = 0; i < q; i++) {
      const k = j * q + i;
      const on = keep instanceof Uint8Array ? bit(keep, k) : keep(i, j);
      if (on && kept(topology, k)) mask[k >>> 3] = mask[k >>> 3]! | (1 << (k & 7));
    }
  }
  const gridTopology = canonicalGridTopology({ quads: q, skirt: topology.skirt, ...(topology.diagonals ? { diagonals: topology.diagonals } : {}), keep: mask });
  const indices = gridTopologyIndices(gridTopology);
  return { mesh: { layout: mesh.layout, vertices: mesh.vertices, indices, count: indices.length, ...(mesh.primitive ? { primitive: mesh.primitive } : {}) }, gridTopology };
}
