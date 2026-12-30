import type { Vec3 } from 'wallhammer-web/base';
import { ivy, lantern, market } from './market.ts';
import { Brush, Pen, random, TAU } from './mesh.ts';

const roll = random('quayside');
const oak = 0x714338,
  trim = 0x9c5e40,
  cream = 0xffedc4,
  gold = 0xfbb634,
  slate = 0x346071;
const plaster = [0xffe6bc, 0xffcd86, 0xffedcb, 0xf8a57e, 0xfbe9c7, 0xf5c079, 0xb9d7c6];
const doors = [0x287a77, 0x467984, 0x40668b, 0x963c37, 0x698345];
const tiles = [0xd95532, 0xc34c31, 0xed7745, 0xb14431, 0xe96137, 0x497888];
const flowers = [0xfa5350, 0xf994b3, 0xffc634];

function windowBox(p: Pen, color: number, bloom: number): void {
  p.box(oak, 0, 0, 0, 1.08, 1.52, 0.12);
  p.box(0x30485a, 0, 0, 0.07, 0.87, 1.31, 0.05, Brush.glass);
  p.box(cream, 0, 0, 0.115, 0.07, 1.3, 0.05);
  p.box(cream, 0, 0.09, 0.115, 0.9, 0.07, 0.05);
  for (const side of [-1, 1]) {
    const x = side * 0.77;
    p.box(color, x, 0, 0.055, 0.39, 1.41, 0.09);
    for (const y of [-0.46, 0.46]) p.box(color, x, y, 0.12, 0.42, 0.1, 0.09);
  }
  p.box(cream, 0, -0.79, 0.09, 1.3, 0.12, 0.35);
  if (!bloom) return;
  p.box(trim, 0, -0.66, 0.27, 1.24, 0.24, 0.35);
  p.tuft(0x49833e, 0, -0.5, 0.3, 0.75, 0.19, 0.28, Brush.leaves, 5);
  for (let i = -2; i <= 2; i++) p.tuft(i === 1 ? cream : bloom, i * 0.25, -0.39 + 0.07 * Math.sin(i * 8), 0.42, 0.15, 0.14, 0.14, 0, 4);
}

function awning(p: Pen, tint: number): void {
  for (let i = -4; i <= 4; i++) {
    const l = (i - 0.5) * 0.46,
      r = l + 0.46,
      cloth = i % 2 ? tint : cream;
    p.face(cloth, [l, -0.6, 1.5], [r, -0.6, 1.5], [r, 0, 0], [l, 0, 0]);
    p.box(cloth, l + 0.23, -0.73, 1.5, 0.46, 0.26, 0.04);
    p.face(cloth, [l, -0.86, 1.52], [l + 0.23, -1, 1.52], [r, -0.86, 1.52]);
  }
  for (const s of [-1, 1]) p.beam(oak, [s * 1.98, -1.6, 0], [s * 1.98, -0.6, 1.5], 0.07);
}

/** Pitched roof with eaves, deep fascia, a ridge cap and a timbered gable at each end. */
function roof(p: Pen, width: number, depth: number, rise: number, wall: number, tile: number): void {
  const x = width / 2,
    z = depth / 2,
    e = x + 0.39,
    f = z + 0.38,
    y = (-0.39 * rise) / x;
  for (const s of [-1, 1]) {
    const g = p.local(0, 0, s * z, s < 0 ? Math.PI : 0);
    g.face(wall, [-x, 0, 0], [x, 0, 0], [0, rise, 0]);
    g.box(oak, 0, 0, 0.045, width, 0.19, 0.15);
    g.box(oak, 0, rise / 2, 0.045, 0.16, rise, 0.15);
    for (const a of [-1, 1]) {
      g.beam(trim, [a * 0.48, 0, 0.06], [a * x * 0.53, rise * 0.47, 0.06], 0.14);
      g.beam(oak, [a * e, y, 0.35], [0, rise, 0.35], 0.23);
    }
    const panel = p.local(0, 0, 0, s < 0 ? Math.PI : 0);
    panel.face(tile, [0, rise + 0.11, f], [e, y + 0.11, f], [e, y + 0.11, -f], [0, rise + 0.11, -f], Brush.tiles);
    panel.box(oak, e - 0.04, y, 0, 0.15, 0.21, 2 * f);
  }
  p.box(tile, 0, rise + 0.16, 0, 0.31, 0.23, 2 * f + 0.16);
}

function house(p: Pen, id: number, w: number, d: number, floors: number, shop: boolean): void {
  const pick = (palette: number[], k: number) => palette[Math.floor(roll(id, k) * palette.length)]!;
  const wall = pick(plaster, 1),
    color = pick(doors, 2),
    tile = pick(tiles, 3),
    h = floors * 2.88 + 0.35;
  const halfTimber = roll(id, 7) > 0.41;
  p.box(wall, 0, h / 2 - 0.25, 0, w, h + 0.5, d);
  p.box(0xc09778, 0, 0.22, 0, w + 0.17, 0.55, d + 0.17, Brush.stone);
  for (let j = 1; j <= floors; j++) p.box(halfTimber ? oak : cream, 0, j * 2.88 + 0.2, 0, w + 0.23, 0.18, d + 0.23);
  for (const side of [-1, 1])
    for (const a of [-1, 1]) p.box(halfTimber ? oak : cream, side * (w / 2 - 0.05), h / 2, a * (d / 2 - 0.05), 0.24, h, 0.24);
  for (let j = 0; j < 4; j++) {
    const face = p.local(0, 0, 0, (j * Math.PI) / 2).local(0, 0, (j % 2 ? w : d) / 2);
    const span = j % 2 ? d : w;
    const bays = span > 6.8 ? 3 : 2;
    for (let f = 0; f < floors; f++) {
      for (let i = 0; i < bays; i++) {
        const x = span * ((i + 0.5) / bays - 0.5);
        if (!f && i === Math.floor((bays - 1) / 2) && (j === 0 || j === 1)) {
          face.box(oak, x, 1.21, 0.08, 1.41, 2.44, 0.23);
          face.box(color, x, 1.12, 0.215, 1.09, 2.23, 0.09);
          face.box(gold, x + 0.35, 1.06, 0.3, 0.13, 0.13, 0.1);
          face.box(0xdac6a5, x, 0.09, 0.33, 1.66, 0.18, 0.87);
        } else {
          windowBox(face.local(x, 1.72 + 2.88 * f, 0.018), color, f && roll(id, f, j, i) > 0.56 ? pick(flowers, 5 + i) : 0);
        }
        if (halfTimber && i && f) face.box(oak, x - span / bays / 2, 1.65 + 2.88 * f, 0.042, 0.13, 2.85, 0.13);
      }
    }
  }
  if (shop) {
    awning(p.local(0, 2.92, d / 2 + 0.15), id % 2 ? 0xdf4937 : 0x238883);
    lantern(p.local(w / 2 - 0.25, 3.34, d / 2));
  }
  if (floors >= 2 && (shop || id % 3 === 0)) ivy(p.local(-w / 2 + 0.035, h - 0.18, d / 2 + 0.22), id);
  const turned = roll(id, 4) > 0.62,
    rise = 1.8 + roll(id, 6) * 1.24;
  roof(p.local(0, h, 0, turned ? Math.PI / 2 : 0), turned ? d : w, turned ? w : d, rise, wall, tile);
  const stack = p.local(-w * 0.24, h, -d * 0.21);
  stack.box(0xe4b08a, 0, rise * 0.53, 0, 0.72, rise + 0.8, 0.68, Brush.stone);
  stack.box(oak, 0, rise + 0.43, 0, 0.92, 0.21, 0.85);
  stack.box(tile, 0, rise + 0.7, 0, 0.48, 0.4, 0.48);
}

function clockTower(p: Pen): void {
  p.box(0xffdf9f, 0, 6.85, 0, 5.4, 14.1, 5.4);
  for (const y of [0.6, 7.8, 13.7]) p.box(cream, 0, y, 0, 5.9, 0.46, 5.9);
  p.box(oak, 0, 14.1, 0, 6.2, 0.32, 6.2);
  for (let i = 0; i < 4; i++) {
    const g = p.local(0, 10.76, 0, (Math.PI * i) / 2).local(0, 0, 2.74);
    g.box(cream, 2.48, -3.9, 0, 0.38, 13.7, 0.22);
    g.box(0x4c3b39, 0, -8.8, 0, 2.2, 4, 0.16);
    for (const x of [-1, 1]) {
      g.box(oak, x, -5.27, 0, 0.78, 2.42, 0.16);
      g.box(oak, x, 5.23, -0.63, 0.45, 3.8, 0.42);
    }
    for (let j = 0; j < 24; j++) {
      const point = (k: number, r: number, z: number): Vec3 => [Math.cos((k * Math.PI) / 12) * r, Math.sin((k * Math.PI) / 12) * r, z];
      for (const [r, z, col] of [
        [1.94, 0.045, oak],
        [1.76, 0.075, gold],
        [1.61, 0.1, cream],
      ] as const)
        g.face(col, [0, 0, z], point(j, r, z), point(j + 1, r, z));
      if (!(j % 2)) g.beam(oak, point(j, 1.22, 0.14), point(j, 1.51, 0.14), 0.12);
    }
    g.beam(oak, [-0.81, 0.51, 0.18], [0, 0, 0.18], 0.18);
    g.beam(oak, [0, 0, 0.19], [0.61, 1.08, 0.19], 0.12);
  }
  p.tower(0xa3672c, 14.6, 16.9, 1.04, 0.49);
  p.tower(gold, 14.5, 14.8, 1.18, 1.08);
  p.box(slate, 0, 17.42, 0, 5.92, 0.45, 5.92);
  p.local(0, 0, 0, Math.PI / 4).tower(0x267d80, 17.55, 20, 4.35, 1.8, 4);
  p.tower(0x348b89, 19.92, 25, 1.86, 0, 8);
  p.tuft(gold, 0, 25.1, 0, 0.44, 0.49, 0.44, 0);
  pennant(p.local(0, 25, 0));
}

function pennant(p: Pen): void {
  p.box(oak, 0, 1.41, 0, 0.11, 2.82, 0.11);
  p.face(0xec3e30, [0, 1.36, 0], [3.58, 2.07, 0], [0, 2.75, 0], undefined, Brush.flag);
}

export const millHub: Vec3 = [-32.58, 20.05, -2.99];
export const millYaw = 0.39;
export function landmarks(root: Pen): void {
  const mill = root.local(millHub[0], millHub[1] - 8.35, millHub[2], millYaw);
  const base = mill.local(0, 0, -3.72);
  mill.box(oak, 0, 8.35, -1.37, 0.47, 0.47, 2.84);
  base.tower(cream, -1.95, 8.5, 3.19, 2.06, 14);
  base.tower(oak, 8.19, 8.6, 2.79, 2.69);
  base.tower(0xbe4a2d, 8.6, 12.25, 2.87, 0.2);
  for (let i = 0; i < 6; i++) {
    const face = base.local(0, 0, 0, (i * TAU) / 6);
    face.box(oak, 0, 4.1, 2.53, 0.79, 1.44, 0.2);
    if (!i) face.box(oak, 0, 1.15, 2.88, 1.29, 2.51, 0.27);
  }
  const lamp = root.local(35, 5, 14);
  lamp.tower(0xb79c82, -3, 0.8, 3.64, 3.31, 12, Brush.stone);
  for (let i = 0; i < 5; i++) lamp.tower(i % 2 ? 0xe54b38 : cream, 0.8 + 2.72 * i, 3.52 + 2.72 * i, 2.76 - 0.19 * i, 2.57 - 0.19 * i, 16);
  lamp.tower(0x374855, 14.4, 14.96, 2.77, 2.77, 16);
  lamp.tower(0xffd775, 14.96, 17.64, 1.44, 1.44, 12, Brush.glass);
  lamp.tower(oak, 17.64, 17.98, 2.02, 2.03);
  lamp.tower(0xd7432c, 17.98, 20.15, 2.12, 0);
  lamp.tuft(gold, 0, 20.16, 0, 0.28, 0.37, 0.28, 0);
  for (let i = 0; i < 12; i++) {
    const a = lamp.local(0, 0, 0, (TAU * i) / 12);
    a.box(slate, 0, 16.21, 1.43, 0.12, 2.77, 0.12);
    a.box(slate, 0, 15.46, 2.61, 0.09, 1.15, 0.09);
    a.box(slate, 0, 16, 2.61, 1.44, 0.09, 0.09);
    if (i % 3 === 0) a.box(0x253448, 0, 7.64, 2.28, 0.59, 1.29, 0.25);
  }
  lamp.box(0x344256, 0, 2.26, 2.59, 1.47, 2.86, 0.37);
}

export function blades(root: Pen): void {
  const hub = root.local(...millHub, millYaw);
  for (let i = 0; i < 4; i++) {
    const at = (x: number, y: number, z = 0): Vec3 => {
      const a = (Math.PI * i) / 2;
      return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
    };
    hub.beam(oak, at(0, 0), at(0, 7.9), 0.22, Brush.blades);
    hub.face(cream, at(0, 2), at(1.02, 2), at(1.68, 7.68), at(0, 7.68), Brush.blades);
    hub.beam(trim, at(1.02, 2), at(1.68, 7.68), 0.1, Brush.blades);
    for (let j = 0; j <= 5; j++) hub.beam(trim, at(0, 2 + 1.13 * j, 0.05), at(1.02 + j * 0.132, 2 + 1.13 * j, 0.05), 0.08, Brush.blades);
  }
  hub.box(oak, 0, 0, 0.21, 0.82, 0.82, 0.82, Brush.blades);
  hub.box(gold, 0, 0, 0.67, 0.39, 0.39, 0.24, Brush.blades);
}

export function town(root: Pen): void {
  const stone = 0xc49e80;
  for (let row = 0; row < 4; row++) {
    const y = 2 + row * 4,
      z = 17 - row * 10,
      width = [24, 26, 23, 19][row]!;
    root.box(stone, 0, y / 2 - 0.54, z + 1, 2 * width, y + 1, 12, Brush.stone);
    root.box(0xf1d09e, 0, y - 0.18, z + 1, 2 * width + 0.22, 0.36, 12.2, Brush.stone);
    for (const side of [-1, 1]) {
      let x = row === 3 ? 5.2 : 2.45;
      const count = row === 3 ? 2 : 3;
      for (let i = 0; i < count; i++) {
        const id = row * 12 + i + (side + 1) * 3;
        const w = (width - x) / (count - i) + (i === count - 1 ? 0 : (roll(id, 8) - 0.5) * 1.5);
        const floors = roll(id, 11) < 0.65 ? 2 : row === 0 && i === 2 ? 1 : 3;
        house(root.local(side * (x + w / 2), y, z + roll(id, 9) * 1.14 - 0.65, (roll(id, 10) - 0.5) * 0.16), id, w - 0.89, 5.15, floors, !row);
        x += w;
      }
    }
    if (!row) continue;
    // The upper landing is at z + 7. A flight is centred on the lane below it.
    for (let i = 0; i < 20; i++) {
      const rise = (20 - i) * 0.2;
      root.box(0xecd5b0, 0, y - 4 + rise / 2, z + 7.25 + i * 0.3, 3.55, rise, 0.3);
    }
    for (const s of [-1, 1]) root.beam(cream, [s * 1.79, y + 0.46, z + 7], [s * 1.79, y - 3.54, z + 13], 0.36);
  }
  clockTower(root.local(0, 14, -13));
  market(root);
  // Swags over the steps.
  for (const z of [21.6, 11.6, 1.6]) {
    const y = 7.6 + (21.6 - z) * 0.4;
    for (const x of [-4, 4]) root.box(oak, x, y - 2.7, z, 0.1, 5.65, 0.1);
    const pt = (x: number, fall = 0): Vec3 => [x, y - 1.11 + 0.07 * x * x - fall, z];
    for (let j = 0; j < 12; j++) {
      const a = (j * 2) / 3 - 4;
      root.beam(oak, pt(a), pt(a + 2 / 3), 0.035);
      root.face([0xdd4934, cream, 0x269ea0, gold][j % 4]!, pt(a + 0.035), pt(a + 0.33, 0.79), pt(a + 0.63));
    }
  }
}
