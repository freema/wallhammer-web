// Case of `weldMesh` for check:mesh: the same triangles come out, no vertex twice.

import type { MeshData } from '../../packages/wallhammer-web/src/base/index.ts';
import { weldMesh } from '../../packages/wallhammer-web/src/gen-mesh/index.ts';

interface Result {
  ok: boolean;
  detail: string;
}

/** A bumpy sheet written face by face, three vertices to a triangle, as a hand-written builder does. */
function sheet(n: number): MeshData {
  const v: number[] = [];
  const h = (x: number, z: number): number => Math.sin(x * 1.7) * Math.cos(z * 0.9);
  for (let x = 0; x < n; x++)
    for (let z = 0; z < n; z++)
      for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]) v.push(x + a!, h(x + a!, z + b!), z + b!, (x + z) % 2);
  const vertices = new Float32Array(v);
  return { layout: { stride: 16, attribs: [{ name: 'a_position', size: 3, type: 'f32', offset: 0 }, { name: 'a_kind', size: 1, type: 'f32', offset: 12 }] }, vertices, indices: null, count: vertices.length / 4 };
}

/** The triangles as sorted text, each from its bytes. */
function faces(m: MeshData): string[] {
  const b = new Uint8Array(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength);
  const s = m.layout.stride;
  const out: string[] = [];
  for (let i = 0; i < m.count; i += 3) out.push([0, 1, 2].map((k) => { const v = m.indices ? m.indices[i + k]! : i + k; return b.subarray(v * s, (v + 1) * s).join(); }).join('/'));
  return out.sort();
}
const vertexCount = (m: MeshData): number => m.vertices.byteLength / m.layout.stride;
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export const WELD_CASES: [string, () => Result][] = [
  ['weld-mesh', () => {
    const m = sheet(24);
    const w = weldMesh(m);
    const again = weldMesh(w);
    // Checkerboard colours: a corner has two kinds of vertex, but one at the sheet's own four corners.
    const want = 25 * 25 * 2 - 4;
    const empty = weldMesh({ ...m, vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1]), count: 3 });
    const ok = same(faces(m), faces(w)) && vertexCount(w) === want && vertexCount(again) === want && again.count === w.count && w.indices instanceof Uint16Array && empty.count === 0;
    return { ok, detail: `${vertexCount(m)} → ${vertexCount(w)} vertices (wanted ${want}), ${w.count / 3} triangles, the same ones; welding twice changes nothing; a triangle without area leaves` };
  }],
];
