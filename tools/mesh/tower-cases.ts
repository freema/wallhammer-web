// Cases of the tower generator for check:mesh: the walls close, face outwards, stay on the footprint and end at whole
// storeys; the same recipe gives the same bytes. The shader that draws the windows is not compiled here.

import { TOWER_DIM, TOWER_WALL, buildTowerMesh } from '../../packages/wallhammer-web/src/gen-arch/index.ts';
import type { TowerForm, TowerSpec } from '../../packages/wallhammer-web/src/gen-arch/index.ts';

interface Result {
  ok: boolean;
  detail: string;
}

const FORMS: readonly TowerForm[] = ['slab', 'steps', 'cut', 'notched', 'pair'];
const specs: TowerSpec[] = [];
for (let i = 0; i < 60; i++) {
  specs.push({ x: (i % 10) * 60, z: Math.floor(i / 10) * 60, width: 18 + (i % 7) * 3, depth: 16 + (i % 5) * 4, height: 10 + ((i * 37) % 170), seed: i * 7919, wall: [0.4, 0.42, 0.5], form: FORMS[i % 5]!, yaw: i % 3 === 0 ? 0.4 : 0 });
}

const read = (list: readonly TowerSpec[]) => {
  const { mesh, tops, spans } = buildTowerMesh(list);
  const bytes = mesh.vertices as Uint8Array;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const f = (v: number, o: number): number => view.getFloat32(v * mesh.layout.stride + o, true);
  return { mesh, tops, spans, bytes, view, f };
};

export const TOWER_CASES: [string, () => Result][] = [
  ['tower-faces', () => {
    // Winding agrees with the stored normal, and no triangle is empty.
    const { mesh, view, f } = read(specs);
    let wrong = 0;
    let empty = 0;
    for (let i = 0; i < mesh.count; i += 3) {
      const [a, b, c] = [mesh.indices![i]!, mesh.indices![i + 1]!, mesh.indices![i + 2]!];
      const u = [0, 4, 8].map((o) => f(b, o) - f(a, o));
      const v = [0, 4, 8].map((o) => f(c, o) - f(a, o));
      const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      if (Math.hypot(...n) < 1e-7) empty++;
      const stored = [0, 1, 2].map((k) => view.getInt8(a * mesh.layout.stride + 12 + k) / 127);
      if (n[0]! * stored[0]! + n[1]! * stored[1]! + n[2]! * stored[2]! <= 0) wrong++;
    }
    return { ok: wrong === 0 && empty === 0, detail: `${mesh.count / 3} triangles, ${wrong} against their normal, ${empty} empty` };
  }],
  ['tower-footprint', () => {
    // Nothing but a ledge (0.35 m along each axis) leaves the footprint, and the top is the highest point.
    const { spans, tops, f } = read(specs);
    let out = 0;
    let over = 0;
    specs.forEach((s, i) => {
      const [c, n] = [Math.cos(s.yaw ?? 0), Math.sin(s.yaw ?? 0)];
      for (let v = spans[i]![0]; v < spans[i]![1]; v++) {
        const [dx, dz] = [f(v, 0) - s.x, f(v, 8) - s.z];
        const lx = Math.abs(c * dx - n * dz) - s.width / 2;
        const lz = Math.abs(n * dx + c * dz) - s.depth / 2;
        out = Math.max(out, lx, lz);
        over = Math.max(over, f(v, 4) - tops[i]![1]);
      }
    });
    return { ok: out < 0.36 && over < 3, detail: `at most ${out.toFixed(3)} m outside, ${over.toFixed(2)} m above the reported top` };
  }],
  ['tower-storeys', () => {
    // Every wall with windows holds a whole number of storeys, so no window is cut.
    const { mesh, view, f } = read(specs);
    let worst = 0;
    let walls = 0;
    for (let v = 0; v < view.byteLength / mesh.layout.stride; v++) {
      const at = v * mesh.layout.stride + 32;
      const kind = view.getUint8(at);
      if (kind > TOWER_WALL.fins) continue;
      walls++;
      const rows = (f(v, 28) - TOWER_DIM.parapet - (view.getUint8(at + 3) & 1 ? TOWER_DIM.ground : 0)) / TOWER_DIM.storey[kind]!;
      worst = Math.max(worst, Math.abs(rows - Math.round(rows)), rows < 0.5 ? 1 : 0);
    }
    return { ok: walls > 0 && worst < 1e-3, detail: `${walls / 4} walls, at most ${worst.toExponential(1)} of a storey off` };
  }],
  ['tower-repeat', () => {
    const a = read(specs).bytes;
    const b = read(specs).bytes;
    const alone = read([specs[23]!]);
    const [from, to] = read(specs).spans[23]!;
    const same = a.length === b.length && a.every((x, i) => x === b[i]);
    const cut = a.subarray(from * 40, to * 40);
    const single = cut.length === alone.bytes.length && cut.every((x, i) => x === alone.bytes[i]);
    return { ok: same && single, detail: `same bytes twice: ${same}; a building alone as in the district: ${single}` };
  }],
];
