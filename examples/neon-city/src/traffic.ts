// The meshes of the flying cars (archetype `car`): a near form, a faceted body with its lights, and a far form, one
// quad that the vertex shader turns into a light blob of a few pixels. Positions are along the car: x forward, y up,
// z to the side; the material turns them into the lane's direction (shaders.ts, CAR_TRANSFORM). Plain data.

import type { MeshData, VertexLayout } from 'wallhammer-web/base';
import { hashInts, unit } from 'wallhammer-web/gen-core';

/** Position and normal; the normal's w byte holds the part (0 body, 1 head light, 2 tail light, 3 far blob, 4 strip). */
export const CAR_MESH_LAYOUT: VertexLayout = {
  stride: 16,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 4, type: 'i8', normalized: true, offset: 12 },
  ],
};

class Builder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly idx: number[] = [];

  quad(p: readonly (readonly [number, number, number])[], n: readonly [number, number, number], part: number): void {
    const b = this.pos.length / 3;
    for (const v of p) {
      this.pos.push(v[0], v[1], v[2]);
      this.nrm.push(n[0] * 127, n[1] * 127, n[2] * 127, part);
    }
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }

  /** A box from (x0, y0, z0) to (x1, y1, z1), all six faces. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, part: number): void {
    this.quad([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0], part);
    this.quad([[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]], [-1, 0, 0], part);
    this.quad([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0], part);
    this.quad([[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]], [0, -1, 0], part);
    this.quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], part);
    this.quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], part);
  }

  mesh(): MeshData {
    const n = this.pos.length / 3;
    const bytes = new Uint8Array(n * CAR_MESH_LAYOUT.stride);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < n; i++) {
      const o = i * CAR_MESH_LAYOUT.stride;
      for (let k = 0; k < 3; k++) view.setFloat32(o + k * 4, this.pos[i * 3 + k]!, true);
      for (let k = 0; k < 4; k++) view.setInt8(o + 12 + k, Math.round(this.nrm[i * 4 + k]!));
    }
    const indices = Uint16Array.from(this.idx);
    return { layout: CAR_MESH_LAYOUT, vertices: bytes, indices, count: indices.length };
  }
}

/** The near car: a wedge-ish body of three boxes, two head lights, a tail light bar and a neon strip under it. */
export function carMeshNear(): MeshData {
  const b = new Builder();
  b.box(-2.4, -0.45, -1.0, 2.2, 0.35, 1.0, 0); // hull
  b.box(-1.5, 0.35, -0.85, 1.0, 0.95, 0.85, 0); // cabin
  b.box(2.2, -0.3, -0.9, 2.55, 0.15, 0.9, 0); // nose
  b.box(2.55, -0.15, -0.8, 2.6, 0.1, -0.35, 1); // head lights
  b.box(2.55, -0.15, 0.35, 2.6, 0.1, 0.8, 1);
  b.box(-2.45, -0.1, -0.95, -2.4, 0.2, 0.95, 2); // tail bar
  b.box(-2.0, -0.55, -0.6, 1.8, -0.45, 0.6, 4); // under glow strip
  return b.mesh();
}

/** The far car: one quad the shader spreads across the view (part 3). */
export function carMeshFar(): MeshData {
  const b = new Builder();
  b.quad([[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], [0, 0, 1], 3);
  return b.mesh();
}

/** The sky box: a unit cube round the eye (only positions). */
export function skyBoxMesh(): MeshData {
  const p: number[] = [];
  const idx: number[] = [];
  const faces: [number, number, number][][] = [
    [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]],
    [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]],
    [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]],
    [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]],
    [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
    [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
  ];
  for (const f of faces) {
    const b = p.length / 3;
    for (const v of f) p.push(...v);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const vertices = new Uint8Array(new Float32Array(p).buffer);
  const indices = Uint16Array.from(idx);
  return { layout: { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] }, vertices, indices, count: indices.length };
}

/** A unit cube sphere: `segments` × `segments` quads on every face, equal angles along the edges (the cloud deck). */
export function shellMesh(segments: number): MeshData {
  const axes: [[number, number, number], [number, number, number], [number, number, number]][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  const n = segments;
  const side = n + 1;
  const p = new Float32Array(6 * side * side * 3);
  const idx = new Uint32Array(6 * n * n * 6);
  let v = 0;
  let k = 0;
  axes.forEach(([nrm, u, w], f) => {
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const a = Math.tan(((i / n) * 2 - 1) * (Math.PI / 4));
        const b = Math.tan(((j / n) * 2 - 1) * (Math.PI / 4));
        const x = nrm[0] + u[0] * a + w[0] * b;
        const y = nrm[1] + u[1] * a + w[1] * b;
        const z = nrm[2] + u[2] * a + w[2] * b;
        const l = Math.hypot(x, y, z);
        p[v++] = x / l;
        p[v++] = y / l;
        p[v++] = z / l;
      }
    }
    const base = f * side * side;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const q = base + j * side + i;
        idx.set([q, q + 1, q + side + 1, q, q + side + 1, q + side], k);
        k += 6;
      }
    }
  });
  return { layout: { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] }, vertices: new Uint8Array(p.buffer), indices: idx, count: idx.length };
}

/**
 * Ships of light circling the planet: `count` quads, each on a great circle of its own (from the seed), 2.5–7 km over
 * the sphere, one turn in 8 to 30 minutes.
 */
export function shipsMesh(seed: number, count: number): MeshData {
  const stride = 48;
  const buf = new ArrayBuffer(count * 4 * stride);
  const f = new Float32Array(buf);
  const idx = new Uint32Array(count * 6);
  for (let s = 0; s < count; s++) {
    const r = (m: number): number => unit(hashInts(seed, 0x5419, s, m));
    // A random plane: its normal from two uniform numbers, then two axes in it.
    const z = 2 * r(1) - 1;
    const t = 2 * Math.PI * r(2);
    const n = [Math.sqrt(1 - z * z) * Math.cos(t), Math.sqrt(1 - z * z) * Math.sin(t), z];
    const a = Math.abs(n[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let e1 = [n[1]! * a[2]! - n[2]! * a[1]!, n[2]! * a[0]! - n[0]! * a[2]!, n[0]! * a[1]! - n[1]! * a[0]!];
    const l = Math.hypot(e1[0]!, e1[1]!, e1[2]!);
    e1 = e1.map((v) => v / l);
    const e2 = [n[1]! * e1[2]! - n[2]! * e1[1]!, n[2]! * e1[0]! - n[0]! * e1[2]!, n[0]! * e1[1]! - n[1]! * e1[0]!];
    const height = 2500 + 4500 * r(3);
    const speed = ((2 * Math.PI) / (480 + 1320 * r(4))) * (r(5) < 0.5 ? 1 : -1);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
    corners.forEach(([cx, cy], k) => {
      const o = ((s * 4 + k) * stride) / 4;
      f.set([...e1, ...e2, height, speed, 2 * Math.PI * r(6), r(7), cx, cy], o);
    });
    idx.set([s * 4, s * 4 + 1, s * 4 + 2, s * 4, s * 4 + 2, s * 4 + 3], s * 6);
  }
  return {
    layout: {
      stride,
      attribs: [
        { name: 'a_e1', size: 3, type: 'f32', offset: 0 },
        { name: 'a_e2', size: 3, type: 'f32', offset: 12 },
        { name: 'a_orbit', size: 4, type: 'f32', offset: 24 },
        { name: 'a_corner', size: 2, type: 'f32', offset: 40 },
      ],
    },
    vertices: new Uint8Array(buf),
    indices: idx,
    count: idx.length,
  };
}

/**
 * Lightning in the deck at clock time `t` (seconds): in each 5 s window a strike comes with the chance `chance` at a
 * hashed moment and flickers two or three times within 0.4 s. Returns its brightness (0–1), the window's number and
 * where it strikes: metres along two horizontal axes from the point under the eye (within 9 km). Pure: the same clock
 * gives the same storm.
 */
export function lightningAt(seed: number, t: number, chance: number): { flash: number; window: number; offset?: [number, number] } {
  const w = Math.floor(t / 5);
  const r = (m: number): number => unit(hashInts(seed, 0x1197, w, m));
  if (chance <= 0 || r(1) >= chance) return { flash: 0, window: w };
  const s = t - w * 5 - 0.5 - 3.5 * r(2);
  if (s < 0 || s > 0.4) return { flash: 0, window: w };
  const pulses = r(3) < 0.5 ? 2 : 3;
  const k = Math.floor((s / 0.4) * pulses * 2);
  const flash = k % 2 === 0 ? 1 - s / 0.5 : 0.08;
  return { flash: Math.max(0, flash), window: w, offset: [(2 * r(4) - 1) * 9000, (2 * r(5) - 1) * 9000] };
}

// --- People on the pavements (archetype `walker`) ----------------------------------------------------------------------
// The same vertex layout as the cars: x forward, y up, z to the side; the normal's w byte holds the part, which the
// walker material moves (legs and arms swing about the hip and the shoulder, the umbrella shows only in rain):
// 0 coat, 1 left leg, 2 right leg, 3 face, 4 umbrella, 5 the umbrella's lit rim, 6 far figure, 7 lit accent,
// 8 left arm, 9 right arm, 10 hair.

/** A faceted ring band: `sides` quads from radius r0 at y0 to r1 at y1 (scaled by sx forward, sz sideways). */
function band(b: Builder, sides: number, y0: number, r0: number, y1: number, r1: number, sx: number, sz: number, part: number, phase = 0): void {
  for (let k = 0; k < sides; k++) {
    const a0 = ((k + phase) / sides) * 2 * Math.PI;
    const a1 = ((k + 1 + phase) / sides) * 2 * Math.PI;
    const p = (a: number, y: number, r: number): [number, number, number] => [Math.cos(a) * r * sx, y, Math.sin(a) * r * sz];
    const am = (a0 + a1) / 2;
    // The facet's normal: outward, tilted by the taper.
    const slope = (r0 - r1) / Math.max(1e-6, y1 - y0);
    const l = Math.hypot(1, slope);
    const n: [number, number, number] = [Math.cos(am) / l, slope / l, Math.sin(am) / l];
    b.quad([p(a0, y0, r0), p(a0, y1, r1), p(a1, y1, r1), p(a1, y0, r0)], n, part);
  }
}

/** The near figure: about 1.75 m, a tapered coat, legs, arms, a faceted head, a folded umbrella over it. */
export function walkerMeshNear(): MeshData {
  const b = new Builder();
  b.box(-0.08, 0, 0.03, 0.08, 0.86, 0.17, 1); // left leg
  b.box(-0.08, 0, -0.17, 0.08, 0.86, -0.03, 2); // right leg
  band(b, 6, 0.8, 0.22, 1.46, 0.25, 0.62, 1, 0, 0.5); // coat, flat front to back
  band(b, 6, 1.46, 0.25, 1.5, 0.08, 0.62, 1, 0, 0.5); // shoulders
  b.box(-0.06, 0.82, 0.24, 0.06, 1.44, 0.33, 8); // left arm
  b.box(-0.06, 0.82, -0.33, 0.06, 1.44, -0.24, 9); // right arm
  band(b, 5, 1.5, 0.07, 1.6, 0.115, 1, 1, 3); // neck and jaw
  band(b, 5, 1.6, 0.115, 1.69, 0.105, 1, 1, 3); // face
  band(b, 5, 1.69, 0.12, 1.75, 0.095, 1, 1, 10); // hair or a cap
  band(b, 5, 1.75, 0.095, 1.78, 0.0, 1, 1, 10);
  b.box(0.13, 1.1, -0.09, 0.15, 1.3, 0.09, 7); // a lit accent on the chest (a strip, a screen in the hand)
  // The umbrella: a shallow eight-sided canopy with its rim, and the stick.
  band(b, 8, 1.92, 0.58, 2.13, 0.0, 1, 1, 4);
  band(b, 8, 1.92, 0.58, 2.13, 0.0, -1, 1, 4); // the underside (the same facets seen from below)
  band(b, 8, 1.89, 0.585, 1.93, 0.585, 1, 1, 5);
  b.box(-0.012, 1.3, 0.2, 0.012, 2.12, 0.224, 4);
  return b.mesh();
}

/** The far figure: one quad the shader stands up toward the eye (part 6). */
export function walkerMeshFar(): MeshData {
  const b = new Builder();
  b.quad([[-1, 0, 0], [1, 0, 0], [1, 1, 0], [-1, 1, 0]], [0, 0, 1], 6);
  return b.mesh();
}
