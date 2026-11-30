// Vertex layouts of the neon city and the writers that fill them. Plain data, no GPU: the cell worker imports this.
// Every solid is faceted: one normal per face, so a box is 5 quads (no bottom) and a cylinder a ring of quads with a
// flat cap. Circle tables come from square roots (half-angle formulas), not from sin and cos, so the bytes are the
// same on every JavaScript engine.

import type { MeshData, VertexLayout } from 'wallhammer-web/base';

/**
 * Buildings: position (cell metres), face normal in the world (int8; w every how many floors a mechanical floor comes,
 * 0 none), surface (kind, lit share, warmth, neon hue as bytes), info (window seed, look byte: grid | tint << 2 |
 * crown 16 | atrium 32, the part's top in 4 m steps, 255 on a part that blinks) and the face normal in the block's own
 * axes (int8; w the face of the cube the block lies on), for the facade patterns.
 *
 * The writers below fill the first 24 bytes in block metres with the block's normal; cell.ts then lays the vertices on
 * the sphere (`MeshWriter.mapVertices`) and writes the world normal and the block normal.
 */
/**
 * How far the glow shader may draw a point beyond its own size to keep it at least a couple of pixels (metres), the
 * most a far flying car's blob may measure (metres), and the most a searchlight's direction tilts on each of its two
 * axes (share of its up). The cell's bounds are grown by what these allow, so a point never reaches out of its box.
 */
export const GLOW_GROW_M = 2;
export const CAR_BLOB_M = 7;
export const BEAM_TILT = 0.2;

export const CITY_LAYOUT: VertexLayout = {
  stride: 28,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 4, type: 'i8', normalized: true, offset: 12 },
    { name: 'a_surf', size: 4, type: 'u8', normalized: true, offset: 16 },
    { name: 'a_info', size: 4, type: 'u8', normalized: true, offset: 20 },
    { name: 'a_local', size: 4, type: 'i8', offset: 24 },
  ],
};
export const CITY_ATTRIBS = { a_pos: 0, a_normal: 1, a_surf: 2, a_info: 3, a_local: 4 } as const;

/** Signs: position, glyph (code, hue, style, animation byte) and the place inside the glyph or panel (u, v). */
export const SIGN_LAYOUT: VertexLayout = {
  stride: 24,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_glyph', size: 4, type: 'u8', normalized: true, offset: 12 },
    { name: 'a_uv', size: 2, type: 'f32', offset: 16 },
  ],
};
export const SIGN_ATTRIBS = { a_pos: 0, a_glyph: 1, a_uv: 2 } as const;

/** Glow points: the centre, the corner of its quad (±1), colour with the kind in alpha, the radius in metres. */
export const GLOW_LAYOUT: VertexLayout = {
  stride: 24,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_corner', size: 4, type: 'i8', normalized: true, offset: 12 },
    { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
    { name: 'a_size', size: 1, type: 'f32', offset: 20 },
  ],
};
export const GLOW_ATTRIBS = { a_pos: 0, a_corner: 1, a_color: 2, a_size: 3 } as const;


// --- Circle tables ---------------------------------------------------------------------------------------------------

/** cos and sin of k · 2π / n for n = 4 · 2^m (8, 16) and n = 6, 12, from square roots only. */
function circle(n: 6 | 8 | 12 | 16): [number, number][] {
  const out: [number, number][] = [];
  if (n === 6 || n === 12) {
    const s3 = Math.sqrt(3) / 2;
    const six: [number, number][] = [[1, 0], [0.5, s3], [-0.5, s3], [-1, 0], [-0.5, -s3], [0.5, -s3]];
    if (n === 6) return six;
    // Half angles: (cos θ/2, sin θ/2) = (√((1 + c)/2), √((1 − c)/2)) on the first half turn.
    const c30 = s3;
    const s30 = 0.5;
    for (let k = 0; k < 6; k++) {
      const [c, s] = six[k]!;
      out.push([c, s], [c * c30 - s * s30, s * c30 + c * s30]);
    }
    return out;
  }
  const h = Math.SQRT1_2;
  const eight: [number, number][] = [[1, 0], [h, h], [0, 1], [-h, h], [-1, 0], [-h, -h], [0, -1], [h, -h]];
  if (n === 8) return eight;
  const c = Math.sqrt((1 + h) / 2);
  const s = Math.sqrt((1 - h) / 2);
  for (let k = 0; k < 8; k++) {
    const [a, b] = eight[k]!;
    out.push([a, b], [a * c - b * s, b * c + a * s]);
  }
  return out;
}
const CIRCLES = new Map<number, [number, number][]>([6, 8, 12, 16].map((n) => [n, circle(n as 6 | 8 | 12 | 16)]));

// --- Writer ----------------------------------------------------------------------------------------------------------

/** Growing interleaved vertex and index arrays for one layout whose first attribute is the position (3 × f32). */
export class MeshWriter {
  private bytes: Uint8Array;
  private view: DataView;
  private idx: Uint32Array;
  vertices = 0;
  indices = 0;
  readonly min: [number, number, number] = [Infinity, Infinity, Infinity];
  readonly max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  readonly layout: VertexLayout;

  constructor(layout: VertexLayout, vertexCap = 1024) {
    this.layout = layout;
    this.bytes = new Uint8Array(vertexCap * layout.stride);
    this.view = new DataView(this.bytes.buffer);
    this.idx = new Uint32Array(vertexCap * 2);
  }

  private grow(v: number, i: number): void {
    if ((this.vertices + v) * this.layout.stride > this.bytes.length) {
      const b = new Uint8Array(Math.max(this.bytes.length * 2, (this.vertices + v) * this.layout.stride));
      b.set(this.bytes);
      this.bytes = b;
      this.view = new DataView(b.buffer);
    }
    if (this.indices + i > this.idx.length) {
      const n = new Uint32Array(Math.max(this.idx.length * 2, this.indices + i));
      n.set(this.idx);
      this.idx = n;
    }
  }

  /** Starts a vertex at position (x, y, z); returns its byte offset for the attribute writes after the position. */
  vertex(x: number, y: number, z: number): number {
    this.grow(1, 0);
    const o = this.vertices * this.layout.stride;
    this.view.setFloat32(o, x, true);
    this.view.setFloat32(o + 4, y, true);
    this.view.setFloat32(o + 8, z, true);
    const fx = Math.fround(x);
    const fy = Math.fround(y);
    const fz = Math.fround(z);
    if (fx < this.min[0]) this.min[0] = fx;
    if (fy < this.min[1]) this.min[1] = fy;
    if (fz < this.min[2]) this.min[2] = fz;
    if (fx > this.max[0]) this.max[0] = fx;
    if (fy > this.max[1]) this.max[1] = fy;
    if (fz > this.max[2]) this.max[2] = fz;
    this.vertices++;
    return o;
  }

  i8(o: number, a: number, b: number, c: number, d: number): void {
    this.view.setInt8(o, a);
    this.view.setInt8(o + 1, b);
    this.view.setInt8(o + 2, c);
    this.view.setInt8(o + 3, d);
  }

  u8(o: number, a: number, b: number, c: number, d: number): void {
    this.bytes[o] = a;
    this.bytes[o + 1] = b;
    this.bytes[o + 2] = c;
    this.bytes[o + 3] = d;
  }

  f32(o: number, v: number): void {
    this.view.setFloat32(o, v, true);
  }

  tri(a: number, b: number, c: number): void {
    this.grow(0, 3);
    this.idx[this.indices++] = a;
    this.idx[this.indices++] = b;
    this.idx[this.indices++] = c;
  }

  /** Two triangles over four vertices in counter-clockwise order seen from the front. */
  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /**
   * Moves every vertex: `fn` gets the vertex's index, its position and the writer's data view and returns the new
   * position (it may rewrite the vertex's other bytes through the view). The bounds are measured again.
   */
  mapVertices(fn: (i: number, x: number, y: number, z: number, view: DataView, offset: number) => readonly [number, number, number]): void {
    this.min.fill(Infinity);
    this.max.fill(-Infinity);
    const st = this.layout.stride;
    for (let i = 0; i < this.vertices; i++) {
      const o = i * st;
      const p = fn(i, this.view.getFloat32(o, true), this.view.getFloat32(o + 4, true), this.view.getFloat32(o + 8, true), this.view, o);
      for (let k = 0; k < 3; k++) {
        this.view.setFloat32(o + 4 * k, p[k]!, true);
        const f = Math.fround(p[k]!);
        if (f < this.min[k]!) this.min[k] = f;
        if (f > this.max[k]!) this.max[k] = f;
      }
    }
  }

  get empty(): boolean {
    return this.indices === 0;
  }

  /** The mesh: 16-bit indices up to 65,535 vertices. */
  mesh(): MeshData {
    const vertices = this.bytes.slice(0, this.vertices * this.layout.stride);
    const ix = this.idx.subarray(0, this.indices);
    const indices = this.vertices <= 65535 ? Uint16Array.from(ix) : Uint32Array.from(ix);
    return { layout: this.layout, vertices, indices, count: this.indices };
  }
}

// --- Buildings -------------------------------------------------------------------------------------------------------

/** What every vertex of a building part carries besides its place and normal. */
export interface PartLook {
  mat: number;
  lit: number;
  warm: number;
  hue: number;
  seed: number;
  /** 255 on a part that blinks (warning lights), else 0. */
  flag: number;
  /** Look byte: window grid (bits 0–1), tint (bits 2–3), crown lighting (16), atria (32). */
  look: number;
  /** Every how many floors a dark mechanical floor comes (0 none, at most 127). */
  mech: number;
  /** Top of the part, metres (written in 4 m steps); set by the box and cylinder writers. */
  top?: number;
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));

function cityVertex(w: MeshWriter, x: number, y: number, z: number, nx: number, ny: number, nz: number, l: PartLook): number {
  const o = w.vertex(x, y, z);
  w.i8(o + 12, nx * 127, ny * 127, nz * 127, Math.min(127, l.mech));
  w.u8(o + 16, l.mat, byte(l.lit), byte(l.warm), l.hue);
  w.u8(o + 20, l.seed, l.look, Math.max(0, Math.min(255, Math.round((l.top ?? 0) / 4))), l.flag);
  return w.vertices - 1;
}

/** A face of four corners (counter-clockwise seen from outside) with one normal. */
function face(w: MeshWriter, p: readonly (readonly [number, number, number])[], n: readonly [number, number, number], l: PartLook): void {
  const a = cityVertex(w, p[0]![0], p[0]![1], p[0]![2], n[0], n[1], n[2], l);
  const b = cityVertex(w, p[1]![0], p[1]![1], p[1]![2], n[0], n[1], n[2], l);
  const c = cityVertex(w, p[2]![0], p[2]![1], p[2]![2], n[0], n[1], n[2], l);
  const d = cityVertex(w, p[3]![0], p[3]![1], p[3]![2], n[0], n[1], n[2], l);
  w.quad(a, b, c, d);
}

/** A closed box without its bottom (it stands on something). Offsets (ox, oz) move it into the cell. */
export function writeBox(w: MeshWriter, ox: number, oz: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, look: PartLook): void {
  const l = { ...look, top: y1 };
  const a0 = ox + x0;
  const a1 = ox + x1;
  const c0 = oz + z0;
  const c1 = oz + z1;
  const roof = { ...l, mat: l.mat === 5 || l.mat === 6 || l.mat === 7 ? l.mat : 8 };
  face(w, [[a0, y0, c1], [a1, y0, c1], [a1, y1, c1], [a0, y1, c1]], [0, 0, 1], l);
  face(w, [[a1, y0, c0], [a0, y0, c0], [a0, y1, c0], [a1, y1, c0]], [0, 0, -1], l);
  face(w, [[a1, y0, c1], [a1, y0, c0], [a1, y1, c0], [a1, y1, c1]], [1, 0, 0], l);
  face(w, [[a0, y0, c0], [a0, y0, c1], [a0, y1, c1], [a0, y1, c0]], [-1, 0, 0], l);
  face(w, [[a0, y1, c1], [a1, y1, c1], [a1, y1, c0], [a0, y1, c0]], [0, 1, 0], roof);
}

/** An upright faceted cylinder with a flat cap. */
export function writeCylinder(w: MeshWriter, ox: number, oz: number, x: number, z: number, r: number, y0: number, y1: number, sides: 6 | 8 | 12 | 16, look: PartLook): void {
  const l = { ...look, top: y1 };
  const t = CIRCLES.get(sides)!;
  const cx = ox + x;
  const cz = oz + z;
  for (let k = 0; k < sides; k++) {
    const [c0, s0] = t[k]!;
    const [c1, s1] = t[(k + 1) % sides]!;
    // Face normal: the middle direction, normalised.
    let nx = c0 + c1;
    let nz = s0 + s1;
    const n = Math.sqrt(nx * nx + nz * nz);
    nx /= n;
    nz /= n;
    face(w, [[cx + c1 * r, y0, cz + s1 * r], [cx + c0 * r, y0, cz + s0 * r], [cx + c0 * r, y1, cz + s0 * r], [cx + c1 * r, y1, cz + s1 * r]], [nx, 0, nz], l);
  }
  const roof = { ...l, mat: l.mat === 5 || l.mat === 6 || l.mat === 7 ? l.mat : 8 };
  const centre = cityVertex(w, cx, y1, cz, 0, 1, 0, roof);
  const ring: number[] = [];
  for (let k = 0; k < sides; k++) ring.push(cityVertex(w, cx + t[k]![0] * r, y1, cz + t[k]![1] * r, 0, 1, 0, roof));
  for (let k = 0; k < sides; k++) w.tri(centre, ring[(k + 1) % sides]!, ring[k]!);
}

// --- Glow points -----------------------------------------------------------------------------------------------------

/** Kinds of glow quads (the glow shader's `kind`). */
export const GLOW_KIND = { lamp: 0, blink: 1, flame: 2, tongue: 3, steam: 4, beam: 5, drone: 6 } as const;
/** Size of a drone's light, metres (a drone's `size` is the radius of its round). */
export const DRONE_LIGHT_M = 0.7;

/**
 * A glow point: one quad whose corners the vertex shader spreads across the view (`GLOW_KIND`). For tongues and steam
 * `phase` (0–1) sets where in its rise the puff starts; for a beam `size` is its length and `phase` its sweep phase;
 * for a drone `size` is the radius of the round it flies and `phase` where on it it starts.
 */
export function writeGlow(w: MeshWriter, x: number, y: number, z: number, r: number, g: number, b: number, size: number, kind: number, phase = 0): void {
  const first = w.vertices;
  const ph = Math.max(0, Math.min(127, Math.round(phase * 127)));
  for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const o = w.vertex(x, y, z);
    w.i8(o + 12, cx * 127, cy * 127, ph, 0);
    w.u8(o + 16, byte(r), byte(g), byte(b), kind);
    w.f32(o + 20, size);
  }
  w.quad(first, first + 1, first + 2, first + 3);
}

// --- Signs -----------------------------------------------------------------------------------------------------------

/**
 * One quad of a sign: corners p0 (bottom left), p1 (bottom right), p2 (top right), p3 (top left) seen from the front,
 * u from u0 to u1 and v from 0 to 1, with the glyph bytes.
 */
export function writeSignQuad(w: MeshWriter, p: readonly (readonly [number, number, number])[], u0: number, u1: number, v0: number, v1: number, glyph: number, hue: number, style: number, anim: number): void {
  const first = w.vertices;
  const uv: [number, number][] = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  for (let k = 0; k < 4; k++) {
    const o = w.vertex(p[k]![0], p[k]![1], p[k]![2]);
    w.u8(o + 12, glyph, hue, style, anim);
    w.f32(o + 16, uv[k]![0]);
    w.f32(o + 20, uv[k]![1]);
  }
  w.quad(first, first + 1, first + 2, first + 3);
}
