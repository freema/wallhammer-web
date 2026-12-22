// A finished mesh made cheaper to draw: equal vertices shared. Pure; for meshes from any generator.

import type { MeshData } from '../base/data.ts';

/**
 * The same triangles with every vertex stored once: vertices equal in all their bytes become one, triangles that lose
 * a corner by it are left out. A mesh written face by face has three vertices to a triangle and a graphics card
 * computes each; welded, neighbours that share position, normal and colour share the work too. Order of the triangles
 * is kept. Cut a large scene with `chunkMeshes` afterwards.
 */
export function weldMesh(mesh: MeshData): MeshData {
  if ((mesh.primitive ?? 'triangles') !== 'triangles') throw new Error('weldMesh: triangles only');
  const from = mesh.indices ?? Uint32Array.from({ length: mesh.count }, (_, i) => i);
  const { stride } = mesh.layout;
  const bytes = new Uint8Array(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
  const total = Math.floor(bytes.byteLength / stride);
  if (stride % 4 !== 0) throw new Error('weldMesh: the stride must be a multiple of four bytes');
  const words = stride >> 2;
  // Whole words compare faster than bytes; an aligned copy where the stream does not start on one.
  const data = bytes.byteOffset % 4 === 0 ? new Uint32Array(bytes.buffer, bytes.byteOffset, (total * stride) >> 2) : new Uint32Array(bytes.slice().buffer);
  let size = 16;
  while (size < total * 2) size *= 2;
  /** Open addressing: slot → kept vertex + 1. */
  const table = new Uint32Array(size);
  const kept = new Uint32Array(total);
  const to = new Uint32Array(total).fill(0xffffffff);
  let count = 0;
  const find = (v: number): number => {
    let h = 0;
    for (let w = 0; w < words; w++) h = Math.imul(h ^ data[v * words + w]!, 0x9e3779b1) ^ (h >>> 15);
    h ^= h >>> 13;
    for (let slot = h & (size - 1); ; slot = (slot + 1) & (size - 1)) {
      const at = table[slot]!;
      if (at === 0) {
        table[slot] = count + 1;
        kept[count] = v;
        return count++;
      }
      const other = kept[at - 1]!;
      let same = true;
      for (let w = 0; w < words && same; w++) same = data[v * words + w] === data[other * words + w];
      if (same) return at - 1;
    }
  };
  const indices = new Uint32Array(mesh.count);
  let n = 0;
  for (let i = 0; i + 2 < mesh.count; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = from[i + k]!;
      if (to[v] === 0xffffffff) to[v] = find(v);
      indices[n + k] = to[v]!;
    }
    if (indices[n] !== indices[n + 1] && indices[n + 1] !== indices[n + 2] && indices[n] !== indices[n + 2]) n += 3;
  }
  const out = new Uint32Array(count * words);
  for (let i = 0; i < count; i++) out.set(data.subarray(kept[i]! * words, (kept[i]! + 1) * words), i * words);
  return { ...mesh, vertices: new Uint8Array(out.buffer), indices: count <= 65536 ? Uint16Array.from(indices.subarray(0, n)) : indices.slice(0, n), count: n };
}
