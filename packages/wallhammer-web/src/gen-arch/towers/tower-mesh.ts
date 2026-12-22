// Tall buildings from a short recipe: a base, a shaft with setbacks or cut corners, ledges, a parapet, machinery and a
// top. One indexed mesh for a whole district (plain data). The mesh carries no windows: every wall vertex knows its place
// on its wall in metres and the wall's size, and `FACADE_GLSL` (facade-glsl.ts) draws the façade from that. Heights
// snap to whole storeys and the shader divides a wall into whole bays, so no window is ever cut by an edge.

import type { MeshData, RGB, Vec3, VertexLayout } from '../../base/index.ts';
import { detCos, detSin } from '../../base/index.ts';
import { rand, streamSeed } from '../../gen-core/index.ts';
import { MeshBuilder } from '../../gen-mesh/index.ts';
import type { VertexFormat } from '../../gen-mesh/index.ts';

/** What a wall shows; the first component of `a_code`. Values 0–3 have windows. */
export const TOWER_WALL = {
  /** Single windows set deep into a wall. */
  punched: 0,
  /** Bands of glass between solid bands. */
  ribbon: 1,
  /** Glass from floor to floor behind thin frames. */
  glass: 2,
  /** Tall strips of glass between upright fins. */
  fins: 3,
  /** Bare wall. */
  plain: 4,
  roof: 5,
  /** A storey that gives light. */
  lantern: 6,
  /** Slats in front of machinery. */
  louvre: 7,
} as const;

export type TowerFacade = 'punched' | 'ribbon' | 'glass' | 'fins';
export type TowerForm = 'slab' | 'steps' | 'cut' | 'notched' | 'pair';
export type TowerTop = 'flat' | 'machinery' | 'lantern' | 'mast';

/** Sizes the mesh and the shader share, in metres. */
export const TOWER_DIM = {
  /** Height of the ground floor. */
  ground: 5,
  /** Blank wall above the top storey. */
  parapet: 1.2,
  /** Storey heights by façade: punched, ribbon, glass, fins. */
  storey: [3.3, 3.7, 3.9, 3.8],
  /** Bay widths by façade. */
  bay: [3, 3.6, 1.8, 2.1],
} as const;

export interface TowerSpec {
  /** Middle of the footprint. */
  x: number;
  z: number;
  /** Height of the ground there. Default 0. */
  y?: number;
  /** Footprint along x and z before `yaw`, metres. The building never leaves it (ledges stand out 0.35 m). */
  width: number;
  depth: number;
  /** Height wanted; the walls end at the nearest whole storey, a mast stands above. */
  height: number;
  /** Turn about the vertical, radians. */
  yaw?: number;
  /** Everything left out below follows from this number. */
  seed: number;
  form?: TowerForm;
  facade?: TowerFacade;
  top?: TowerTop;
  /** Colour of the wall, 0–1. */
  wall: RGB;
  /** A tall ground floor of shop windows. Default true. */
  shops?: boolean;
}

export const TOWER_ATTRIBS = { a_pos: 0, a_normal: 1, a_wall: 2, a_code: 3, a_color: 4 } as const;

const STRIDE = 40;

/**
 * Position; normal; place on the wall in metres (from its left edge as seen from outside, and from its foot) with the
 * wall's width and height; `TOWER_WALL`, seed of the building, seed of the wall and flags (1: ground floor of shops);
 * colour.
 */
export const TOWER_LAYOUT: VertexLayout = {
  stride: STRIDE,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 4, type: 'i8', normalized: true, offset: 12 },
    { name: 'a_wall', size: 4, type: 'f32', offset: 16 },
    { name: 'a_code', size: 4, type: 'u8', integer: true, offset: 32 },
    { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 36 },
  ],
};

export interface TowerMesh {
  mesh: MeshData;
  /** The highest point of every building, in the order of `specs`: the place for a warning light. */
  tops: Vec3[];
  /** Vertices of every building: first and one past the last. */
  spans: [number, number][];
}

interface Payload {
  wall: readonly [number, number, number, number];
  code: readonly [number, number, number, number];
  color: RGB;
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));

const FORMAT: VertexFormat<Payload> = {
  layout: TOWER_LAYOUT,
  stride: STRIDE,
  write(view, o, p, n, v) {
    for (let i = 0; i < 3; i++) {
      view.setFloat32(o + i * 4, p[i]!, true);
      view.setInt8(o + 12 + i, Math.round(n[i]! * 127));
    }
    view.setInt8(o + 15, 0);
    for (let i = 0; i < 4; i++) {
      view.setFloat32(o + 16 + i * 4, v.wall[i]!, true);
      view.setUint8(o + 32 + i, v.code[i]!);
    }
    for (let i = 0; i < 3; i++) view.setUint8(o + 36 + i, byte(v.color[i]!));
    view.setUint8(o + 39, 255);
  },
};

/** A plan: corners in order, walls between neighbours, the outside on the right hand of the way round. */
type Plan = readonly (readonly [number, number])[];

const rect = (w: number, d: number, x = 0, z = 0): Plan => [
  [x - w / 2, z + d / 2],
  [x + w / 2, z + d / 2],
  [x + w / 2, z - d / 2],
  [x - w / 2, z - d / 2],
];

function cutPlan(w: number, d: number, c: number): Plan {
  const [a, b] = [w / 2, d / 2];
  return [[-a + c, b], [a - c, b], [a, b - c], [a, -b + c], [a - c, -b], [-a + c, -b], [-a, -b + c], [-a, b - c]];
}

function notchedPlan(w: number, d: number, c: number): Plan {
  const [a, b] = [w / 2, d / 2];
  return [[-a + c, b], [a - c, b], [a - c, b - c], [a, b - c], [a, -b + c], [a - c, -b + c], [a - c, -b], [-a + c, -b], [-a + c, -b + c], [-a, -b + c], [-a, b - c], [-a + c, b - c]];
}

const scaled = (plan: Plan, k: number): Plan => plan.map(([x, z]) => [x * k, z * k]);

const FORMS: readonly TowerForm[] = ['slab', 'steps', 'cut', 'notched', 'pair'];
const FACADES: readonly TowerFacade[] = ['punched', 'ribbon', 'glass', 'fins'];
const TOPS: readonly TowerTop[] = ['machinery', 'machinery', 'flat', 'lantern', 'mast'];

/** Builds all buildings into one mesh. The same recipes give the same bytes. */
export function buildTowerMesh(specs: readonly TowerSpec[]): TowerMesh {
  const b = new MeshBuilder<Payload>(FORMAT);
  const tops: Vec3[] = [];
  const spans: [number, number][] = [];
  for (const s of specs) {
    const first = b.vertexCount;
    const c = detCos(s.yaw ?? 0);
    const n = detSin(s.yaw ?? 0);
    b.push([c, 0, -n, 0, 1, 0, n, 0, c, s.x, s.y ?? 0, s.z]);
    const top = tower(b, s);
    b.pop();
    tops.push([s.x + c * top[0] + n * top[2], (s.y ?? 0) + top[1], s.z - n * top[0] + c * top[2]]);
    spans.push([first, b.vertexCount]);
  }
  return { mesh: b.build(), tops, spans };
}

function tower(b: MeshBuilder<Payload>, s: TowerSpec): Vec3 {
  const stream = streamSeed(String(s.seed), 'tower');
  let draws = 0;
  const rnd = (): number => rand(stream, draws++);
  const pick = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))]!;
  const facadeDraw = pick(FACADES);
  const formDraw = pick(FORMS);
  const topDraw = pick(TOPS);
  const facade = TOWER_WALL[s.facade ?? facadeDraw];
  const storey = TOWER_DIM.storey[facade]!;
  const { ground, parapet } = TOWER_DIM;
  // Low houses are plain blocks: setbacks need height to read as such.
  const form = s.form ?? (s.height < 32 ? 'slab' : formDraw);
  const crown = s.top ?? (s.height < 32 ? 'machinery' : topDraw);
  const [w, d] = [s.width, s.depth];
  const small = Math.min(w, d);
  const building = Math.floor(rnd() * 256);
  const shops = s.shops !== false;
  const trim: RGB = [s.wall[0] * 0.72, s.wall[1] * 0.72, s.wall[2] * 0.75];
  let wallNo = 0;

  const wall = (p: readonly [number, number], q: readonly [number, number], y0: number, y1: number, kind: number, color: RGB, flags = 0): void => {
    const [dx, dz] = [q[0] - p[0], q[1] - p[1]];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return;
    const normal: Vec3 = [-dz / len, 0, dx / len];
    const h = y1 - y0;
    const code = [kind, building, wallNo++ & 255, flags] as const;
    const v = (e: readonly [number, number], y: number, u: number): number => b.vertex([e[0], y, e[1]], normal, { wall: [u, y - y0, len, h], code, color });
    b.quad(v(p, y0, 0), v(q, y0, len), v(q, y1, len), v(p, y1, 0));
  };
  /** A flat lid over a plan, or with `down` its underside. */
  const cap = (plan: Plan, y: number, color: RGB, down = false): void => {
    const code = [TOWER_WALL.roof, building, 0, 0] as const;
    let [cx, cz] = [0, 0];
    for (const [x, z] of plan) {
      cx += x / plan.length;
      cz += z / plan.length;
    }
    const up: Vec3 = [0, down ? -1 : 1, 0];
    const v = (x: number, z: number): number => b.vertex([x, y, z], up, { wall: [x, z, w, d], code, color });
    const mid = v(cx, cz);
    const ring = plan.map(([x, z]) => v(x, z));
    ring.forEach((a, i) => {
      const next = ring[(i + 1) % ring.length]!;
      b.tri(mid, down ? next : a, down ? a : next);
    });
  };
  const prism = (plan: Plan, y0: number, y1: number, kind: number, color: RGB, flags = 0): void => {
    plan.forEach((p, i) => wall(p, plan[(i + 1) % plan.length]!, y0, y1, kind, color, flags));
    cap(plan, y1, trim);
  };
  /** A ledge that stands out round a plan: the line that ends a volume. */
  const ledge = (plan: Plan, y: number, high: number): void => {
    const reach = Math.max(...plan.map(([x, z]) => Math.max(Math.abs(x), Math.abs(z))));
    const out = scaled(plan, 1 + 0.35 / reach);
    prism(out, y - high, y, TOWER_WALL.plain, trim);
    // Its underside, seen from the street.
    cap(out, y - high, trim, true);
  };
  /** Walls of whole storeys from `y0` to about `y1`; returns where they end. */
  const volume = (plan: Plan, y0: number, y1: number, foot: boolean): number => {
    const base = foot && shops ? ground : 0;
    const rows = Math.max(1, Math.round((y1 - y0 - base - parapet) / storey));
    const end = y0 + base + rows * storey + parapet;
    prism(plan, y0, end, facade, s.wall, base > 0 ? 1 : 0);
    ledge(plan, end + 0.12, 0.42);
    return end;
  };

  let plan: Plan = rect(w, d);
  let y = 0;
  if (form === 'pair') {
    // Two blocks of different height, moved against each other.
    const share = 0.46 + rnd() * 0.12;
    const deep = d * (0.78 + rnd() * 0.1);
    const low = volume(rect(w * share, deep, -w / 2 + (w * share) / 2, -(d - deep) / 2), 0, s.height * (0.62 + rnd() * 0.2), true);
    plan = rect(w * (1 - share), deep, w / 2 - (w * (1 - share)) / 2, (d - deep) / 2);
    y = Math.max(low, volume(plan, 0, s.height, true));
  } else if (form === 'steps') {
    const tiers = s.height > 90 ? 4 : 3;
    let k = 1;
    for (let i = 0; i < tiers; i++) {
      const to = s.height * [0.42, 0.7, 0.88, 1][i + (tiers === 3 ? 1 : 0)]!;
      y = volume(scaled(rect(w, d), k), y, to, i === 0);
      plan = scaled(rect(w, d), k);
      k *= 0.76 + rnd() * 0.08;
    }
  } else {
    // A wide base, then the shaft.
    const based = s.height > 45 && rnd() < 0.65;
    if (based) y = volume(rect(w, d), 0, ground + storey * (1 + Math.floor(rnd() * 3)), true);
    const k = based ? 0.8 + rnd() * 0.08 : 1;
    const [sw, sd] = [w * k, d * k];
    plan = form === 'cut' ? cutPlan(sw, sd, small * k * (0.12 + rnd() * 0.1)) : form === 'notched' ? notchedPlan(sw, sd, small * k * (0.09 + rnd() * 0.07)) : rect(sw, sd);
    y = volume(plan, y, s.height, !based);
  }
  const span = plan.reduce((m, [x]) => Math.max(m, x), -Infinity) + plan.reduce((m, [x]) => Math.min(m, x), Infinity);
  const deepMid = plan.reduce((m, [, z]) => Math.max(m, z), -Infinity) + plan.reduce((m, [, z]) => Math.min(m, z), Infinity);
  const [mx, mz] = [span / 2, deepMid / 2];
  const topW = plan.reduce((m, [x]) => Math.max(m, x), -Infinity) - mx;
  const topD = plan.reduce((m, [, z]) => Math.max(m, z), -Infinity) - mz;
  let peak: Vec3 = [mx, y, mz];
  if (crown === 'machinery' || crown === 'mast') {
    const high = 2.6 + rnd() * 2.6;
    prism(rect(topW * (0.8 + rnd() * 0.5), topD * (0.7 + rnd() * 0.5), mx, mz), y, y + high, TOWER_WALL.louvre, trim);
    const bx = mx + topW * (rnd() - 0.5);
    const bz = mz + topD * (rnd() - 0.5);
    prism(rect(1.6 + rnd() * 1.6, 1.6 + rnd() * 1.6, bx, bz), y, y + high + 0.8 + rnd() * 1.6, TOWER_WALL.plain, trim);
    peak = [bx, y + high + 1, bz];
    if (crown === 'mast') {
      const tall = Math.min(36, s.height * (0.16 + rnd() * 0.12));
      for (const [r, a, e] of [[0.55, 0, 0.6], [0.28, 0.6, 1]] as const) prism(rect(r * 2, r * 2, mx, mz), y + high + tall * a, y + high + tall * e, TOWER_WALL.plain, trim);
      peak = [mx, y + high + tall, mz];
    }
  } else if (crown === 'lantern') {
    const high = 4.5 + rnd() * 5;
    prism(rect(topW * 1.7, topD * 1.7, mx, mz), y, y + high, TOWER_WALL.lantern, s.wall);
    ledge(rect(topW * 1.7, topD * 1.7, mx, mz), y + high + 0.4, 0.4);
    peak = [mx, y + high + 0.4, mz];
  }
  return peak;
}
