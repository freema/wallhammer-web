import type { Vec3 } from 'wallhammer-web/base';
import { Pen, Brush, random } from './mesh.ts';

const rnd = random('market');
const dark = 0x4f3432,
  pine = 0xb57443,
  brass = 0xe7a735,
  iron = 0x373542;

export function lantern(p: Pen): void {
  p.box(iron, 0, 0, 0.44, 0.073, 0.09, 0.99);
  p.beam(iron, [0, -0.43, 0], [0, 0, 0.52], 0.07);
  p.box(iron, 0, -0.16, 0.84, 0.06, 0.32, 0.06);
  const light = p.local(0, -0.44, 0.84);
  light.tower(iron, 0, 0.23, 0.38, 0.07, 6);
  light.tower(0xffcb71, -0.47, 0, 0.21, 0.29, 6, Brush.glass);
  light.tower(iron, -0.59, -0.47, 0.13, 0.28, 6);
  for (let i = 0; i < 6; i++) light.local(0, 0, 0, (i * Math.PI) / 3).beam(iron, [0, 0, 0.29], [0, -0.48, 0.21], 0.035);
}

export function ivy(p: Pen, id: number): void {
  for (let strand = 0; strand < 4; strand++) {
    const length = Math.floor(rnd(id, strand) * 14) + 7;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const x = strand * 0.17 + Math.sin(i * 0.65 + id) * 0.13;
      const y = -i * 0.21;
      const s = 0.26 - 0.11 * t;
      p.tuft(rnd(id, strand, i) > 0.34 ? 0x578535 : 0x90ad31, x, y, 0, s, s * 1.29, s * 0.71, Brush.leaves, 4);
      if (rnd(id, i, strand) < 0.14) p.tuft(id % 2 ? 0xfd7194 : 0xffead1, x, y, 0.18, 0.11, 0.12, 0.11, 0, 4);
    }
  }
}

function counter(p: Pen, id: number): void {
  p.box(dark, 0, 0.46, 0, 2.52, 0.92, 0.93);
  for (let i = -3; i <= 3; i++) p.box(pine, i * 0.35, 0.48, 0.47, 0.33, 0.89, 0.086);
  for (const y of [0.11, 0.87]) p.box(0xdca76c, 0, y, 0, 2.64, 0.13, 1.148);
  for (let i = -1; i <= 1; i++) {
    const tray = p.local(i * 0.83, 0.98, 0);
    tray.box(0xe4b278, 0, 0, 0, 0.78, 0.21, 0.98);
    const col = [0xf45231, 0x90b922, 0xffba24, 0xfb9152, 0xa35a82][(id + i + 6) % 5]!;
    for (let j = 0; j < 12; j++) {
      const x = ((j % 3) - 1) * 0.24,
        z = (Math.floor(j / 3) - 1.5) * 0.224;
      tray.tuft(col, x, 0.19 + 0.12 * rnd(id, i, j), z, 0.14, 0.13, 0.14, 0, 5);
    }
  }
}

function resident(p: Pen, shirt: number, hat: number): void {
  for (const s of [-1, 1]) {
    const foot = 0.14 * s;
    p.box(dark, foot, 0.1, 0.047, 0.18, 0.2, 0.31);
    p.box(iron, foot, 0.46, 0, 0.15, 0.63, 0.16);
    p.beam(shirt, [s * 0.21, 1.16, 0], [s * 0.32, 0.82, 0.085], 0.16);
    p.tuft(0xe1a16e, s * 0.32, 0.81, 0.085, 0.09, 0.12, 0.09, 0, 5);
  }
  p.tower(shirt, 0.58, 1.22, 0.315, 0.24, 8);
  p.tower(0xe9b890, 1.14, 1.47, 0.113, 0.113, 6);
  p.tuft(0xeab086, 0, 1.5, 0.03, 0.26, 0.31, 0.24, 0);
  p.tuft(dark, 0, 1.57, -0.067, 0.28, 0.29, 0.235, 0);
  for (const s of [-1, 1]) p.box(iron, s * 0.107, 1.51, 0.25, 0.045, 0.063, 0.047);
  p.tower(hat, 1.64, 1.71, 0.44, 0.42, 10);
  p.tower(hat, 1.7, 1.91, 0.29, 0.21, 10);
  p.tower(shirt, 1.712, 1.78, 0.304, 0.287, 10);
}

export function fence(root: Pen, points: Vec3[], height: number): void {
  points.forEach(([x, y, z], i) => {
    root.box(0x865235, x, y + height / 2 - 0.1, z, 0.16, height + 0.2, 0.16);
    root.box(0xffdda1, x, y + height, z, 0.19, 0.11, 0.19);
    if (!i) return;
    const [a, b, c] = points[i - 1]!;
    for (const k of [0.38, 0.84]) root.beam(0xb67945, [a, b + k * height, c], [x, y + k * height, z], 0.11);
  });
}

export function market(root: Pen): void {
  for (const [i, x] of [-18.8, -11.2, -4.65, 7.23, 16.3].entries()) counter(root.local(x, 2, 21.03), i);
  resident(root.local(5.5, 2, 21.3, -0.4), 0x298585, 0xfac25c);
  resident(root.local(-3.85, 2, 22.07, -2.62), 0xe64c34, 0xe9b04a);
  resident(root.local(11.9, 2, 22.4, 1.04), 0x315e80, 0xefdca2);
  resident(root.local(-13.6, 1.18, 33.2, -1.23), 0xe25533, 0x344c61);
  for (const x of [-9, 9]) {
    const post = root.local(x, 2, 23);
    post.tower(iron, 0, 3.54, 0.1, 0.08, 8);
    post.tower(iron, 0, 0.62, 0.23, 0.14, 8);
    post.tower(brass, 3.43, 3.65, 0.17, 0.12, 8);
    lantern(post.local(0, 3.36, 0, x > 0 ? Math.PI / 2 : -Math.PI / 2));
  }
}
