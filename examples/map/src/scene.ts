// The island, what stands on it and the boat: plain meshes with a normal per face, all from the seed.

import type { MeshData, RGB, Vec3, VertexLayout } from 'wallhammer-web/base';
import { rand } from 'wallhammer-web/gen-core';

export const SIZE_M = 640;
export const SEA_Y = 0;
const STEP_M = 8;
const CHUNK_M = 80;

export const LAYOUT: VertexLayout = {
  stride: 36,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 3, type: 'f32', offset: 12 },
    { name: 'a_color', size: 3, type: 'f32', offset: 24 },
  ],
};

/** Triangles with a colour each; the normal is the face's. */
class Faces {
  private readonly v: number[] = [];

  tri(a: Vec3, b: Vec3, c: Vec3, color: RGB): void {
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n) || 1;
    for (const p of [a, b, c]) this.v.push(...p, n[0] / l, n[1] / l, n[2] / l, ...color);
  }

  /** A ring of `sides` between two heights; radius 0 closes it to a point. */
  ring(sides: number, y0: number, r0: number, y1: number, r1: number, color: RGB): void {
    const at = (i: number, r: number, y: number): Vec3 => [Math.cos((i / sides) * 2 * Math.PI) * r, y, Math.sin((i / sides) * 2 * Math.PI) * r];
    for (let i = 0; i < sides; i++) {
      if (r0 > 0) this.tri(at(i, r0, y0), at(i, r1, y1), at(i + 1, r0, y0), color);
      if (r1 > 0) this.tri(at(i + 1, r0, y0), at(i, r1, y1), at(i + 1, r1, y1), color);
    }
  }

  mesh(): MeshData {
    const vertices = new Float32Array(this.v);
    const count = vertices.length / 9;
    return { layout: LAYOUT, vertices, indices: Uint32Array.from({ length: count }, (_, i) => i), count };
  }
}

export interface Land {
  heightAt(x: number, z: number): number;
  maxY: number;
}

export function land(seed: number): Land {
  const wave = Array.from({ length: 6 }, (_, i) => ({ x: (rand(seed, i, 1) - 0.5) * 0.045, z: (rand(seed, i, 2) - 0.5) * 0.045, p: rand(seed, i, 3) * 7 }));
  const c = SIZE_M / 2;
  return {
    maxY: 40,
    heightAt(x, z) {
      let h = 0;
      for (const w of wave) h += Math.sin(x * w.x + z * w.z + w.p);
      const rim = Math.hypot(x - c, z - c) / c;
      return Math.max(-8, Math.min(40, 12 + h * 5 - 34 * rim * rim * rim));
    },
  };
}

export function groundPieces(seed: number, l: Land): { data: MeshData; min: Vec3; max: Vec3 }[] {
  const out: { data: MeshData; min: Vec3; max: Vec3 }[] = [];
  const at = (x: number, z: number): Vec3 => [x, l.heightAt(x, z), z];
  const color = (y: number, x: number, z: number): RGB => {
    const k = 0.92 + rand(seed, x, z) * 0.16;
    const base: RGB = y < 1.6 ? [0.7, 0.62, 0.42] : y > 24 ? [0.42, 0.4, 0.37] : [0.27, 0.42, 0.16];
    return [base[0] * k, base[1] * k, base[2] * k];
  };
  for (let cz = 0; cz < SIZE_M; cz += CHUNK_M) {
    for (let cx = 0; cx < SIZE_M; cx += CHUNK_M) {
      const f = new Faces();
      let low = Infinity;
      let high = -Infinity;
      for (let z = cz; z < cz + CHUNK_M; z += STEP_M) {
        for (let x = cx; x < cx + CHUNK_M; x += STEP_M) {
          const a = at(x, z);
          const b = at(x + STEP_M, z);
          const c = at(x, z + STEP_M);
          const d = at(x + STEP_M, z + STEP_M);
          f.tri(a, c, b, color((a[1] + b[1] + c[1]) / 3, x, z));
          f.tri(b, c, d, color((b[1] + c[1] + d[1]) / 3, x + 1, z));
          low = Math.min(low, a[1], b[1], c[1], d[1]);
          high = Math.max(high, a[1], b[1], c[1], d[1]);
        }
      }
      out.push({ data: f.mesh(), min: [cx, low, cz], max: [cx + CHUNK_M, high, cz + CHUNK_M] });
    }
  }
  return out;
}

export function seaMesh(): MeshData {
  const f = new Faces();
  const e = 900;
  const n = 12;
  const s = (SIZE_M + 2 * e) / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = -e + i * s;
      const z = -e + j * s;
      f.tri([x, SEA_Y, z], [x, SEA_Y, z + s], [x + s, SEA_Y, z], [0.1, 0.27, 0.36]);
      f.tri([x + s, SEA_Y, z], [x, SEA_Y, z + s], [x + s, SEA_Y, z + s], [0.1, 0.27, 0.36]);
    }
  }
  return f.mesh();
}

/** What stands in numbers: a fir, a round tree, a stone. White is tinted by the record. */
export function standingMeshes(): { fir: MeshData; round: MeshData; stone: MeshData } {
  const bark: RGB = [0.25, 0.16, 0.1];
  const fir = new Faces();
  fir.ring(5, -0.6, 0.35, 1.2, 0.3, bark);
  fir.ring(6, 1, 2, 4, 0.7, [1, 1, 1]);
  fir.ring(6, 3.2, 1.5, 6.6, 0, [1, 1, 1]);
  const round = new Faces();
  round.ring(5, -0.6, 0.35, 1.8, 0.3, bark);
  round.ring(6, 1.6, 1.1, 2.9, 2, [1, 1, 1]);
  round.ring(6, 2.9, 2, 4.4, 1.3, [1, 1, 1]);
  round.ring(6, 4.4, 1.3, 5, 0, [1, 1, 1]);
  const stone = new Faces();
  stone.ring(5, -0.5, 1.3, 0.7, 1, [1, 1, 1]);
  stone.ring(5, 0.7, 1, 1.2, 0, [1, 1, 1]);
  return { fir: fir.mesh(), round: round.mesh(), stone: stone.mesh() };
}

export function boatMesh(): MeshData {
  const f = new Faces();
  f.ring(6, -0.4, 2.6, 1.6, 3.4, [0.5, 0.16, 0.1]);
  f.ring(6, 1.6, 3.4, 1.7, 0, [0.6, 0.48, 0.32]);
  f.ring(4, 1.6, 0.18, 9, 0.12, [0.3, 0.2, 0.12]);
  f.tri([0.2, 2.6, 0], [0.2, 8.6, 0], [3.6, 2.8, 0], [0.9, 0.87, 0.78]);
  f.tri([0.2, 2.6, 0], [3.6, 2.8, 0], [0.2, 8.6, 0], [0.9, 0.87, 0.78]);
  return f.mesh();
}
