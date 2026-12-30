import type { MeshData, Vec3 } from 'wallhammer-web/base';
import { clamp, smoothstep } from 'wallhammer-web/base';
import { valueNoise2 } from 'wallhammer-web/gen-core';
import { Brush, Pen, random, TAU } from './mesh.ts';
import { fence } from './market.ts';
import { blades, landmarks, town } from './town.ts';

const r = random('orchard');
const sand = 0xffdd9b;
const rock = [0x9e8a7a, 0xb5a290, 0x927c6a, 0xc0ad8e];
const leaf = [0x89b438, 0x4c9447, 0x97be41, 0x76ad39, 0x427d42, 0x63a14a];

function coast(x: number, z: number): number {
  const edge = (Math.hypot(x / 51, (z + 6) / 34) - 1) * 39 + (valueNoise2(x, z, 9, 97) - 0.5) * 7 + (valueNoise2(x, z, 3, 8) - 0.5) * 1.6;
  // A low inlet along the quay and a spur of land under the beacon.
  const bay = Math.min(z - 20.8, 26 - Math.abs(x));
  return Math.min(Math.max(edge, bay), Math.hypot(x - 35, z - 14) - 9.8);
}

export function ground(x: number, z: number): number {
  const shore = -coast(x, z);
  const inland = 3.8 + 3.8 * valueNoise2(x, z, 13, 57) + 2 * valueNoise2(x, z, 4, 43) + 9 * smoothstep(5, 29, -z);
  let y = Math.min(inland, shore * 0.52 + 4.4 * smoothstep(2.6, 6.1, shore));
  // Flat pads keep the towers grounded. The terraces sit over a lower hill.
  const pad = (d: number, h: number, radius: number) => (y += (h - y) * (1 - smoothstep(radius, radius + 5, d)));
  pad(Math.hypot(x + 34, z + 6.5), 11.7, 4.7);
  pad(Math.hypot(x - 35, z - 14), 5.66, 4);
  const edge = Math.max(Math.abs(x) - 26.4, z - 23.9, -19.2 - z);
  const limit = Math.min(13.45, 1.53 + 4 * clamp(Math.floor((23.93 - z) / 10), 0, 3));
  return y + (Math.min(y, limit) - y) * (1 - smoothstep(0, 4, edge));
}

function tree(p: Pen, size: number, id: number, tall = false): void {
  const tint = leaf[Math.floor(r(id, 62) * leaf.length)]!;
  p.tower(0x714331, -0.72, size * 0.66, size * 0.067, size * 0.028, 6);
  if (tall) {
    p.tuft(0x31794d, 0, size * 0.69, 0, size * 0.15, size * 0.6, size * 0.15);
    p.tuft(0x508d40, 0, size * 0.89, 0, size * 0.125, size * 0.47, size * 0.12);
    return;
  }
  for (let j = 0; j < 5; j++) {
    const a = j * 2.4 + id,
      d = j ? size * 0.215 : 0;
    const x = Math.cos(a) * d,
      z = Math.sin(a) * d;
    const y = size * (j ? 0.54 + 0.19 * r(id, j, 4) : 0.83);
    if (j) p.beam(0x805034, [0, size * 0.28, 0], [x, y, z], size * 0.056);
    p.tuft(tint, x, y, z, size * 0.276, size * 0.263, size * 0.25);
  }
}

function meadow(root: Pen): void {
  const at = (x: number, z: number): Vec3 => [x, ground(x, z), z];
  const step = 1;
  for (let z = -46; z < 32; z += step)
    for (let x = -56; x < 56; x += step) {
      const a = at(x, z + step),
        b = at(x + step, z + step),
        c = at(x + step, z),
        d = at(x, z);
      if (Math.max(a[1], b[1], c[1], d[1]) < -0.5) continue;
      const patch = (p: Vec3, q: Vec3, t: Vec3) => {
        const y = (p[1] + q[1] + t[1]) / 3;
        const cliff = Math.max(p[1], q[1], t[1]) - Math.min(p[1], q[1], t[1]) > 1.32;
        root.face(y < 1.18 ? sand : cliff ? 0xb7a589 : 0x9dc945, p, q, t, undefined, cliff || y < 1.18 ? 0 : Brush.meadow);
      };
      patch(a, b, c);
      patch(c, d, a);
    }
  for (let i = 0; i < 2450; i++) {
    const x = (r(i, 0) - 0.5) * 107,
      z = r(i, 1) * 74 - 44,
      y = ground(x, z);
    if (Math.abs(x) < 27 && z > -20.2 && z < 24.8) continue;
    if (Math.hypot(x + 34, z + 6.5) < 6.8 || Math.hypot(x - 35, z - 14) < 5.2) continue;
    const p = root.local(x, y, z);
    if (y < 3.1) {
      if (y > -1.4 && i % 4 === 0) {
        const s = 0.7 + r(i, 2) * 2.12;
        p.tuft(rock[Math.floor(4 * r(i, 3))]!, 0, -0.36, 0, s, s * 0.79, s * 0.82, 0, 6);
      }
    } else if (i < 520 && y > 5 && (z < 7 || i % 6 === 0) && !(x < -28 && z > -6) && !(x > 31 && z > 6)) {
      tree(p, 3 + r(i, 5) * 5.5, i, i % 5 === 0);
    } else if (i % 3 === 0 && Math.abs(ground(x + 1, z) - y) < 0.7 && Math.abs(ground(x, z + 1) - y) < 0.7) {
      const size = 0.4 + 1.29 * r(i, 7);
      p.tuft(leaf[i % 5]!, 0, 0.07, 0, size, size * 0.83, size, Brush.leaves, 5);
    } else {
      for (let k = 0; k < 6; k++) {
        const u = r(i, k, 1) * 1.8 - 0.9,
          v = r(i, k, 2) * 1.8 - 0.9;
        const h = ground(x + u, z + v);
        root.face(
          k % 2 ? 0xd4e653 : 0x76aa37,
          [x + u - 0.15, h - 0.15, z + v],
          [x + u + 0.16, h - 0.15, z + v],
          [x + u + 0.19, h + 0.48, z + v + 0.09],
        );
        if (!k && i % 2) p.tuft(i % 5 ? 0xffec93 : 0xf5795a, u, h - y + 0.33, v, 0.14, 0.14, 0.14, 0, 4);
      }
    }
  }
  for (const sign of [-1, 1]) {
    for (let j = 0; j < 4; j++) {
      const z = 22 - j * 10,
        width = [22.8, 24.6, 21.8, 17.4][j]!;
      tree(root.local(sign * width, 2 + 4 * j, z), 5.5 + r(j, sign) * 2, j + 72, j % 2 === 1);
      tree(root.local(sign * 2.22, 2 + 4 * j, z - 0.45), 4.6, j + 48, true);
      for (let i = 0; i < 10; i++) {
        const p = root.local(sign * (5 + i * 0.85), 2 + 4 * j, z + 1.47);
        if (j === 0 && i < 6) continue;
        p.tuft(0x668d38, 0, 0.16, 0, 0.82, 0.55, 0.61, Brush.leaves, 5);
        if (i % 3) p.tuft(i % 2 ? 0xff7954 : 0xf491af, 0, 0.39, 0.34, 0.38, 0.34, 0.37, 0, 5);
      }
    }
  }
}

function harbour(root: Pen): void {
  const oak = 0x7d5039;
  for (const [x, len] of [
    [-13, 12],
    [13, 9],
    [20, 5],
  ] as const) {
    const pier = root.local(x, 0, 24);
    for (let j = 0; j < len * 2; j++) pier.box(j % 3 ? 0xc98a50 : 0xe9aa64, 0, 1.08, j * 0.5 + 0.25, 2.72, 0.2, 0.48);
    for (const s of [-1, 1]) {
      for (let j = 0; j <= len; j += 3) {
        const p = pier.local(s * 1.27, 0, j);
        p.tower(oak, -0.5, 1.61, 0.18, 0.15, 7);
        p.tower(0xf6d499, 1.31, 1.46, 0.18, 0.18, 7);
      }
    }
    for (let i = 0; i < 5; i++) pier.box(0xdcb58d, 0, 1.95 - 0.17 * i, 0.15 + i * 0.26, 2.3, 0.27, 0.3);
    for (let i = 0; i < 3; i++) {
      const barrel = pier.local(-0.77, 1.18, len - 2 - 0.81 * i);
      barrel.tower(0x9a5c2c, 0, 1, 0.38, 0.35, 9);
      for (const y of [0.15, 0.76]) barrel.tower(oak, y, y + 0.11, 0.4, 0.4, 9);
    }
  }
  for (let i = -5; i <= 5; i++) {
    if (!i || Math.abs(i) === 3 || i === 5) continue;
    const p = root.local(i * 4, 2, 23.72);
    p.tower(oak, 0, 0.88, 0.19, 0.16, 7);
    p.tower(0x553836, 0.78, 0.92, 0.24, 0.24, 7);
  }
}

function boat(p: Pen, sail: number, s: number): void {
  const point = (i: number, y: number, k: number): Vec3 => {
    const a = (TAU * i) / 12;
    return [s * k * 3.5 * Math.cos(a), s * (y + 0.32 * Math.pow(Math.cos(a), 4)), s * k * 1.17 * Math.sin(a)];
  };
  for (let i = 0; i < 12; i++) {
    for (const [y, b, j, k, col] of [
      [-0.66, 0.56, 0.55, 0.96, 0x5d3632],
      [0.56, 0.81, 0.96, 1, sail],
      [0.81, 0.94, 1, 1, 0xffd697],
    ] as const)
      p.face(col, point(i, y, j), point(i, b, k), point(i + 1, b, k), point(i + 1, y, j), Brush.sail);
    p.face(0xcd8750, point(i, 0.88, 1), [0, 0.87 * s, 0], point(i + 1, 0.88, 1), undefined, Brush.sail);
  }
  p.beam(0x5c3830, [0, 0.8 * s, 0], [0, 8.48 * s, 0], s * 0.12, Brush.sail);
  p.beam(0x634032, [-3 * s, 1.68 * s, 0], [0.23 * s, 1.68 * s, 0], s * 0.09, Brush.sail);
  for (const side of [-1, 1]) {
    const q = (i: number, t: number): Vec3 => {
      const u = i / 8;
      return [side * s * (0.14 + (2.97 - u * 2.93) * t), s * (1.84 + u * (side < 0 ? 6.09 : 4.77)), s * Math.sin(t * Math.PI) * (1 - u) * 0.63];
    };
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < 4; j++) {
        const col = i === 1 || (i === 6 && side < 0) ? sail : 0xfff4d0;
        p.face(col, q(i, j / 4), q(i, (j + 1) / 4), q(i + 1, (j + 1) / 4), q(i + 1, j / 4), Brush.sail);
      }
  }
  p.face(sail, [0, s * 7.7, 0], [s * 1.97, s * 8.15, 0], [0, s * 8.57, 0], undefined, Brush.sail);
}

function afloat(p: Pen): void {
  boat(p.local(-20, 0, 37, 0.69), 0xd83e31, 1.34);
  boat(p.local(-9, 0, 30, 1.21), 0x19858b, 0.83);
  boat(p.local(8, 0, 36, -0.5), 0xd99229, 1.03);
  boat(p.local(31, 0, 32, 0.38), 0xe25b45, 0.76);
  boat(p.local(58, 0, -19, -0.8), 0xd74b30, 1.56);
  boat(p.local(-66, 0, -6, 0.56), 0x257982, 1.39);
  for (let i = 0; i < 13; i++) {
    const bird = p.local(18 + r(i, 71) * 19, 26 + 7 * r(i, 72), -10 + r(i, 73) * 32);
    for (const s of [-1, 1]) {
      bird.face(0xfffaf0, [0, 0, 0], [0, 0, 0.45], [s * 0.56, 0.51, 0.44], [s * 0.56, 0.51, 0.06], Brush.gull);
      bird.face(0xfffaf0, [s * 0.56, 0.51, 0.06], [s * 0.56, 0.51, 0.44], [s * 1.26, 0.08, -0.16], undefined, Brush.gull);
    }
  }
}

// Two broken ridgelines with a skirt below the water. A continuous bearing keeps the seam closed.
function horizon(p: Pen): void {
  for (const ring of [0, 1]) {
    const n = 950;
    const ridge = (i: number, row: number): Vec3 => {
      const a = (i * TAU) / n,
        x = Math.sin(a),
        z = Math.cos(a);
      const noise = (size: number) => valueNoise2(x * 260, z * 260, size, 574 + ring * 47);
      const h = Math.max(0, noise(95) * 0.68 + noise(31) * 0.21 + noise(8) * 0.11 - (ring ? 0.13 : 0.39));
      const radius = 187 + ring * 131 + noise(37) * 28 - row * 14;
      const altitude = h * (ring ? 114 : 83) * (1 - row * 0.31) + noise(5) * 1.6;
      return [x * radius, row === 3 ? -2 : altitude - 3, z * radius];
    };
    for (let j = 0; j < 3; j++)
      for (let i = 0; i < n; i++) {
        const a = ridge(i, j),
          b = ridge(i + 1, j),
          c = ridge(i + 1, j + 1),
          d = ridge(i, j + 1);
        const col = ring ? 0x9ab8ce : 0x60969b;
        p.face(col, a, c, b, undefined, Brush.far);
        p.face(col, a, d, c, undefined, Brush.far);
      }
  }
}

export function island(): Record<'land' | 'motion' | 'distance', MeshData> {
  const land = new Pen(),
    motion = new Pen(),
    distance = new Pen();
  town(land);
  meadow(land);
  harbour(land);
  landmarks(land);
  for (const [x, z, radius, from] of [
    [-34, -6.5, 5.1, -2.14],
    [35, 14, 4.7, 0.5],
  ] as const) {
    const posts: Vec3[] = [];
    for (let i = 0; i <= 12; i++) {
      const a = from + i * 0.226;
      const u = x + radius * Math.sin(a),
        v = z + radius * Math.cos(a);
      posts.push([u, ground(u, v) - 0.07, v]);
    }
    fence(land, posts, 1.12);
  }
  blades(motion);
  afloat(motion);
  horizon(distance);
  return { land: land.mesh(), motion: motion.mesh(), distance: distance.mesh() };
}
