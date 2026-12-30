import type { MeshData, Vec3, VertexLayout } from 'wallhammer-web/base';
import { cross, normalize, sub } from 'wallhammer-web/base';
import { rand, streamSeed } from 'wallhammer-web/gen-core';

export const TAU = Math.PI * 2;
export const random = (name: string) => {
  const seed = streamSeed('Bellhaven', name);
  return (...keys: number[]) => rand(seed, ...keys);
};

const layout: VertexLayout = {
  stride: 40,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 3, type: 'f32', offset: 12 },
    { name: 'a_paint', size: 4, type: 'f32', offset: 24 },
  ],
};

// The last channel selects the brush in paint.frag and the matching motion in paint.vert.
export const Brush = { plain: 0, leaves: 1, meadow: 2, tiles: 3, stone: 4, glass: 5, blades: 6, gull: 7, sail: 8, flag: 9, far: 10 } as const;

type Buffer = { vertices: number[]; indices: number[] };

/** A local coordinate frame writing faces into one indexed mesh. Y is up, the front looks along +Z. */
export class Pen {
  private readonly data: Buffer;
  private readonly origin: Vec3;
  private readonly yaw: number;
  private readonly c: number;
  private readonly s: number;

  constructor(data: Buffer = { vertices: [], indices: [] }, origin: Vec3 = [0, 0, 0], yaw = 0) {
    this.data = data;
    this.origin = origin;
    this.yaw = yaw;
    this.c = Math.cos(yaw);
    this.s = Math.sin(yaw);
  }

  at([x, y, z]: Vec3): Vec3 {
    return [this.origin[0] + x * this.c + z * this.s, this.origin[1] + y, this.origin[2] + z * this.c - x * this.s];
  }

  local(x: number, y: number, z: number, yaw = 0): Pen {
    return new Pen(this.data, this.at([x, y, z]), this.yaw + yaw);
  }

  mesh(): MeshData {
    const indices = new Uint32Array(this.data.indices);
    return { layout, vertices: new Float32Array(this.data.vertices), indices, count: indices.length };
  }

  face(col: number, a: Vec3, b: Vec3, c: Vec3, d?: Vec3, brush: number = Brush.plain, smooth?: Vec3[]): void {
    const { indices, vertices } = this.data;
    const i = vertices.length / 10;
    const n = normalize(cross(sub(b, a), sub(c, a)));
    const r = (col >> 16) / 255,
      g = ((col >> 8) & 255) / 255,
      blue = (col & 255) / 255;
    const points = d ? [a, b, c, d] : [a, b, c];
    for (let k = 0; k < points.length; k++) {
      const [x, y, z] = smooth?.[k] ?? n;
      vertices.push(...this.at(points[k]!), x * this.c + z * this.s, y, z * this.c - x * this.s, r, g, blue, brush);
    }
    indices.push(i, i + 1, i + 2);
    if (d) indices.push(i, i + 2, i + 3);
  }

  box(col: number, x: number, y: number, z: number, w: number, h: number, depth: number, brush = 0): void {
    const l = x - w / 2,
      r = l + w,
      b = y - h / 2,
      t = b + h,
      f = z + depth / 2,
      k = f - depth;
    this.face(col, [l, b, f], [r, b, f], [r, t, f], [l, t, f], brush);
    this.face(col, [r, b, k], [l, b, k], [l, t, k], [r, t, k], brush);
    this.face(col, [r, b, f], [r, b, k], [r, t, k], [r, t, f], brush);
    this.face(col, [l, b, k], [l, b, f], [l, t, f], [l, t, k], brush);
    this.face(col, [l, t, f], [r, t, f], [r, t, k], [l, t, k], brush);
    this.face(col, [l, b, k], [r, b, k], [r, b, f], [l, b, f], brush);
  }

  /** A square beam along any axis, including its ends. */
  beam(col: number, a: Vec3, b: Vec3, width: number, brush = 0): void {
    const n = normalize(sub(b, a));
    const u = normalize(cross(n, Math.abs(n[1]) > 0.96 ? [1, 0, 0] : [0, 1, 0]));
    const v = cross(n, u);
    const corner = (p: Vec3, j: number): Vec3 => {
      const s = j === 0 || j === 3 ? -width / 2 : width / 2,
        t = j < 2 ? -width / 2 : width / 2;
      return [p[0] + u[0] * s + v[0] * t, p[1] + u[1] * s + v[1] * t, p[2] + u[2] * s + v[2] * t];
    };
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) % 4;
      this.face(col, corner(a, j), corner(a, k), corner(b, k), corner(b, j), brush);
    }
    this.face(col, corner(b, 0), corner(b, 1), corner(b, 2), corner(b, 3), brush);
    this.face(col, corner(a, 3), corner(a, 2), corner(a, 1), corner(a, 0), brush);
  }

  tower(col: number, bottom: number, top: number, r: number, cap: number, sides = 12, brush = 0): void {
    const p = (i: number, h: number, radius: number): Vec3 => [Math.sin((TAU * i) / sides) * radius, h, Math.cos((TAU * i) / sides) * radius];
    for (let i = 0; i < sides; i++) {
      const c = p(i + 1, top, cap),
        d = p(i, top, cap);
      this.face(col, p(i, bottom, r), p(i + 1, bottom, r), c, cap ? d : undefined, brush);
      if (cap) this.face(col, d, c, [0, top, 0], undefined, brush);
    }
  }

  /** Rounded foliage has smooth normals. Stone uses the same irregular rings with flat normals. */
  tuft(col: number, x: number, y: number, z: number, w: number, h: number, depth: number, brush: number = Brush.leaves, sides = 7): void {
    const rows = sides <= 5 ? 3 : 5;
    const point = (i: number, j: number): Vec3 => {
      const a = (i / sides) * TAU + 0.31 * j,
        b = (j / rows - 0.5) * Math.PI;
      const r = Math.cos(b) * (1 + 0.13 * Math.sin(3 * a + x + 2 * z + j));
      return [Math.sin(a) * r, Math.sin(b), Math.cos(a) * r];
    };
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < sides; i++) {
        const normals = [point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)];
        if (!j) normals.shift();
        if (j === rows - 1) normals.pop();
        const pts = normals.map(([a, b, c]): Vec3 => [x + a * w, y + b * h, z + c * depth]);
        this.face(col, pts[0]!, pts[1]!, pts[2]!, pts[3], brush, brush === Brush.leaves ? normals : undefined);
      }
    }
  }
}
