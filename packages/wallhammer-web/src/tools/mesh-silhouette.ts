import type { MeshData } from '../base/data.ts';

/** Both variants use the same pixel grid. Keep the whole object inside the frame. */
export interface SilhouetteView {
  width: number;
  height: number;
  project(x: number, y: number, z: number): readonly [number, number];
  /** Float32 xyz attribute. Defaults to a_pos. */
  position?: string;
}

export interface SilhouetteDifference {
  /** Counts of covered pixel centres. */
  reference: number;
  candidate: number;
  missing: number;
  added: number;
  /** Fraction of the union covered by only one mesh. Null when neither covers a sample. */
  mismatch: number | null;
}

// Snap to 1/256 pixel so shared edges and opposite windings give exact integer edge tests.
const unit = 256;
type Point = readonly [number, number];
function edge(a: Point, b: Point, x: number, y: number): number {
  return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
}

function mask(mesh: MeshData, view: SilhouetteView, pixels: Uint8Array, bit: number): void {
  const { layout, vertices, indices, count } = mesh;
  const { width, height } = view;
  const attr = layout.attribs.find(a => a.name === (view.position ?? 'a_pos'));
  const stride = layout.stride;
  if (!attr || attr.type !== 'f32' || attr.size < 3 || !Number.isInteger(attr.offset) || attr.offset < 0 ||
      !Number.isSafeInteger(stride) || stride < attr.offset + 12 || vertices.byteLength % stride !== 0) {
    throw new RangeError('Expected interleaved float32 xyz positions');
  }
  const n = vertices.byteLength / stride;
  if ((mesh.primitive ?? 'triangles') !== 'triangles' || !Number.isSafeInteger(count) || count < 0 ||
      count % 3 || count > (indices?.length ?? n)) throw new RangeError('Expected complete triangles');
  const data = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
  const points = new Map<number, Point>();
  function point(i: number): Point {
    const index = indices ? indices[i]! : i;
    if (index >= n) throw new RangeError('Vertex index outside mesh');
    const hit = points.get(index);
    if (hit) return hit;
    const off = index * stride + attr!.offset;
    const x = data.getFloat32(off, true), y = data.getFloat32(off + 4, true), z = data.getFloat32(off + 8, true);
    if (![x, y, z].every(Number.isFinite)) throw new RangeError('Non-finite position');
    const [u, v] = view.project(x, y, z);
    if (!(u >= 0 && u <= width && v >= 0 && v <= height)) throw new RangeError('Projection outside silhouette view');
    const p: Point = [Math.round(u * unit), Math.round(v * unit)];
    if (indices) points.set(index, p);
    return p;
  }
  for (let i = 0; i < count; i += 3) {
    const a = point(i);
    let b = point(i + 1), c = point(i + 2);
    const area = edge(a, b, c[0], c[1]);
    if (!area) continue;
    if (area < 0) [b, c] = [c, b];
    const left = Math.floor(Math.min(a[0], b[0], c[0]) / unit), right = Math.max(a[0], b[0], c[0]) / unit;
    const top = Math.floor(Math.min(a[1], b[1], c[1]) / unit), bottom = Math.max(a[1], b[1], c[1]) / unit;
    for (let y = top; y < bottom; y++) {
      const v = (y + 0.5) * unit;
      for (let x = left; x < right; x++) {
        const u = (x + 0.5) * unit;
        if (edge(a, b, u, v) >= 0 && edge(b, c, u, v) >= 0 && edge(c, a, u, v) >= 0) {
          const k = y * width + x;
          pixels[k] = pixels[k]! | bit;
        }
      }
    }
  }
}

/** Offline, two-sided opaque coverage at pixel centres. No shader, depth, clipping or LOD decisions. */
export function compareMeshSilhouettes(reference: MeshData, candidate: MeshData, view: SilhouetteView): SilhouetteDifference {
  if (![view.width, view.height].every(n => Number.isInteger(n) && n > 0 && n <= 4096)) {
    throw new RangeError('Silhouette dimensions must be integers in [1, 4096]');
  }
  const pixels = new Uint8Array(view.width * view.height);
  mask(reference, view, pixels, 1);
  mask(candidate, view, pixels, 2);
  let missing = 0, added = 0, both = 0;
  for (const p of pixels) {
    if (p === 1) missing++;
    if (p === 2) added++;
    if (p === 3) both++;
  }
  const union = both + missing + added;
  return { reference: both + missing, candidate: both + added, missing, added, mismatch: union ? (missing + added) / union : null };
}
