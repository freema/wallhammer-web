// Soundness of a generated mesh as structured findings, for a project's own checks (plain Node, it allocates): is it a
// closed shell wound outward, how many connected parts it has, do they reach the ground, does none hover on a slope,
// and does it stay within a triangle budget.
//
// The topology is read after welding equal positions (within `weld`), so a mesh with split vertices for flat shading
// counts as one surface. Then every undirected edge of a non-degenerate triangle should be used by exactly two
// triangles, once in each direction:
// - an edge used once is open (`open-edge`: a hole),
// - one used three times or more is not manifold (`non-manifold-edge`),
// - one used twice in the same direction has neighbours wound against each other (`flipped-edge`).
// Each connected part's signed volume tells outward from inward winding (`inward`). The ground checks, given
// `heightAt`, take the same parts as `MeshPart`s (world space, y up): `floating` lists parts that neither reach the
// ground nor touch a part that does (`floatingParts`), `hovering` the resting parts whose bottom (the vertices within
// `baseBandM` of the part's lowest one) stands more than `hoverToleranceM` over the ground somewhere: a flat base set on
// a slope by one corner. `parts` reports more parts than `maxParts`, `budget` more triangles than `maxTriangles`,
// `degenerate` triangles of no area, `empty` a mesh without a single triangle (closed or not), `incomplete` the one or
// two indices after the last whole triangle. Every finding names the kind, the label, a count and a point to look at.

import { floatingParts } from './mesh-checks.ts';
import type { MeshPart } from './mesh-checks.ts';

export type MeshFindingKind = 'open-edge' | 'non-manifold-edge' | 'flipped-edge' | 'inward' | 'degenerate' | 'parts' | 'budget' | 'floating' | 'hovering' | 'empty' | 'incomplete';

/** One finding of `meshSoundness`. */
export interface MeshFinding {
  kind: MeshFindingKind;
  /** The caller's name for the mesh. */
  label: string;
  /**
   * How many edges, triangles or parts (for `budget`: the triangles; for `hovering`: the vertices over the tolerance;
   * for `empty`: 0; for `incomplete`: the indices left over).
   */
  count: number;
  /** A point to look at (world space): an edge's middle, a part's lowest vertex, the highest gap. */
  at: [number, number, number];
  /** One line for a report. */
  detail: string;
}

export interface MeshSoundnessOptions {
  /** Name carried by every finding (default ''). */
  label?: string;
  /** Numbers per vertex in `positions`, the position being the first three. Default 3. */
  stride?: number;
  /** Mesh space → world: 12 numbers, linear part column by column then the translation (an instance record). */
  transform?: ArrayLike<number> | null;
  /** Positions closer than this are one point of the topology, m. Default 1e-5. */
  weld?: number;
  /** The mesh should be a closed shell wound outward (default true); false skips the edge and volume findings. */
  closed?: boolean;
  /** Most connected parts allowed (default: no limit). */
  maxParts?: number;
  /** Most triangles allowed (default: no limit). */
  maxTriangles?: number;
  /** Height of the ground under a point; without it there are no ground findings. */
  heightAt?(x: number, z: number): number;
  /** A part whose lowest vertex is at most this high over the ground rests on it, m. Default 0.05. */
  groundToleranceM?: number;
  /** Vertices of a resting part within this of its lowest one are its bottom, m. Default 0.05. */
  baseBandM?: number;
  /** Largest gap allowed under a bottom vertex of a resting part, m. Default 0.05. */
  hoverToleranceM?: number;
}

/** What `meshSoundness` found and measured. */
export interface MeshSoundness {
  /** No finding. */
  ok: boolean;
  findings: MeshFinding[];
  triangles: number;
  /** Connected parts of the welded topology. */
  parts: number;
  /** Signed volume of all triangles (positive when wound outward), m³. */
  volume: number;
}

/**
 * The soundness of a triangle mesh (see the head of the file). `indices` null reads the vertices in order, three to a
 * triangle (a triangle soup, `MeshData.indices` null).
 */
export function meshSoundness(positions: ArrayLike<number>, indices: ArrayLike<number> | null, o: MeshSoundnessOptions = {}): MeshSoundness {
  const stride = o.stride ?? 3;
  const label = o.label ?? '';
  const n = Math.floor(positions.length / stride);
  if (indices === null) indices = Uint32Array.from({ length: n - (n % 3) }, (_, k) => k);
  const m = o.transform ?? null;
  const P = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = positions[i * stride]!;
    const y = positions[i * stride + 1]!;
    const z = positions[i * stride + 2]!;
    if (m) {
      P[i * 3] = m[0]! * x + m[3]! * y + m[6]! * z + m[9]!;
      P[i * 3 + 1] = m[1]! * x + m[4]! * y + m[7]! * z + m[10]!;
      P[i * 3 + 2] = m[2]! * x + m[5]! * y + m[8]! * z + m[11]!;
    } else {
      P[i * 3] = x;
      P[i * 3 + 1] = y;
      P[i * 3 + 2] = z;
    }
  }
  const findings: MeshFinding[] = [];
  if (indices.length < 3) findings.push({ kind: 'empty', label, count: 0, at: n > 0 ? [P[0]!, P[1]!, P[2]!] : [0, 0, 0], detail: `${label}: no triangle` });
  if (indices.length % 3 !== 0) {
    const v = indices[indices.length - 1]!;
    findings.push({ kind: 'incomplete', label, count: indices.length % 3, at: v < n ? [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!] : [0, 0, 0], detail: `${label}: ${indices.length % 3} index(es) after the last whole triangle` });
  }
  const pt = (v: number): [number, number, number] => [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!];
  const mid = (a: number, b: number): [number, number, number] => [(P[a * 3]! + P[b * 3]!) / 2, (P[a * 3 + 1]! + P[b * 3 + 1]!) / 2, (P[a * 3 + 2]! + P[b * 3 + 2]!) / 2];

  // Weld equal positions.
  const weld = o.weld ?? 1e-5;
  const ids = new Map<string, number>();
  const W = new Int32Array(n);
  const firstOf: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(P[i * 3]! / weld)},${Math.round(P[i * 3 + 1]! / weld)},${Math.round(P[i * 3 + 2]! / weld)}`;
    let w = ids.get(k);
    if (w === undefined) {
      ids.set(k, (w = ids.size));
      firstOf.push(i);
    }
    W[i] = w;
  }
  const nw = ids.size;
  const parent = new Int32Array(nw);
  for (let i = 0; i < nw; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const union = (a: number, b: number): void => {
    const x = find(a);
    const y = find(b);
    if (x !== y) parent[x] = y;
  };

  // Directed edges of the welded, non-degenerate triangles, and the signed volume.
  const triangles = Math.floor(indices.length / 3);
  const directed = new Map<number, number>();
  const key = (a: number, b: number): number => a * nw + b;
  let degenerate = 0;
  let degenerateAt: [number, number, number] = [0, 0, 0];
  const volumeOf = new Float64Array(nw);
  let volume = 0;
  const used = new Uint8Array(nw);
  const ox = n > 0 ? P[0]! : 0;
  const oy = n > 0 ? P[1]! : 0;
  const oz = n > 0 ? P[2]! : 0;
  for (let t = 0; t < triangles; t++) {
    const ia = indices[t * 3]!;
    const ib = indices[t * 3 + 1]!;
    const ic = indices[t * 3 + 2]!;
    const a = W[ia]!;
    const b = W[ib]!;
    const c = W[ic]!;
    const ax = P[ia * 3]!, ay = P[ia * 3 + 1]!, az = P[ia * 3 + 2]!;
    const bx = P[ib * 3]!, by = P[ib * 3 + 1]!, bz = P[ib * 3 + 2]!;
    const cx = P[ic * 3]!, cy = P[ic * 3 + 1]!, cz = P[ic * 3 + 2]!;
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (a === b || b === c || c === a || Math.hypot(nx, ny, nz) <= weld * weld) {
      if (degenerate === 0) degenerateAt = pt(ia);
      degenerate++;
      continue;
    }
    used[a] = used[b] = used[c] = 1;
    union(a, b);
    union(a, c);
    // Taken about the first vertex, so a mesh far from the origin keeps its precision (a closed part's volume does not
    // depend on the point).
    const qx = ax - ox, qy = ay - oy, qz = az - oz, rx = bx - ox, ry = by - oy, rz = bz - oz, sx = cx - ox, sy = cy - oy, sz = cz - oz;
    const v = (qx * (ry * sz - rz * sy) - qy * (rx * sz - rz * sx) + qz * (rx * sy - ry * sx)) / 6;
    volume += v;
    volumeOf[a] = volumeOf[a]! + v;
    for (const [x, y] of [[a, b], [b, c], [c, a]] as const) directed.set(key(x, y), (directed.get(key(x, y)) ?? 0) + 1);
  }
  if (degenerate > 0) findings.push({ kind: 'degenerate', label, count: degenerate, at: degenerateAt, detail: `${label}: ${degenerate} triangle(s) of no area` });

  // Connected parts of the welded topology, with their volumes.
  const partVolume = new Map<number, number>();
  for (let w = 0; w < nw; w++) {
    if (!used[w]) continue;
    const r = find(w);
    partVolume.set(r, (partVolume.get(r) ?? 0) + volumeOf[w]!);
  }
  const parts = partVolume.size;

  if (o.closed ?? true) {
    let open = 0;
    let openAt: [number, number, number] | null = null;
    let many = 0;
    let manyAt: [number, number, number] | null = null;
    let flipped = 0;
    let flippedAt: [number, number, number] | null = null;
    for (const [k, c] of directed) {
      const a = Math.floor(k / nw);
      const b = k - a * nw;
      if (a > b && directed.has(key(b, a))) continue;
      const back = directed.get(key(b, a)) ?? 0;
      const total = c + back;
      const at = (): [number, number, number] => mid(firstOf[a]!, firstOf[b]!);
      if (total === 1) {
        open++;
        openAt ??= at();
      } else if (total > 2) {
        many++;
        manyAt ??= at();
      } else if (c === 2 || back === 2) {
        flipped++;
        flippedAt ??= at();
      }
    }
    if (open > 0) findings.push({ kind: 'open-edge', label, count: open, at: openAt!, detail: `${label}: ${open} open edge(s), first at ${fmt(openAt!)}` });
    if (many > 0) findings.push({ kind: 'non-manifold-edge', label, count: many, at: manyAt!, detail: `${label}: ${many} edge(s) shared by three or more triangles, first at ${fmt(manyAt!)}` });
    if (flipped > 0) findings.push({ kind: 'flipped-edge', label, count: flipped, at: flippedAt!, detail: `${label}: ${flipped} edge(s) between triangles wound against each other, first at ${fmt(flippedAt!)}` });
    let inward = 0;
    let inwardAt: [number, number, number] = [0, 0, 0];
    for (const [r, v] of partVolume) {
      if (v < 0) {
        if (inward === 0) inwardAt = pt(firstOf[r]!);
        inward++;
      }
    }
    if (inward > 0) findings.push({ kind: 'inward', label, count: inward, at: inwardAt, detail: `${label}: ${inward} part(s) wound inward (negative volume)` });
  }
  if (o.maxParts !== undefined && parts > o.maxParts) findings.push({ kind: 'parts', label, count: parts, at: pt(firstOf[0] ?? 0), detail: `${label}: ${parts} connected parts, at most ${o.maxParts} allowed` });
  if (o.maxTriangles !== undefined && triangles > o.maxTriangles) findings.push({ kind: 'budget', label, count: triangles, at: pt(0), detail: `${label}: ${triangles} triangles, budget ${o.maxTriangles}` });

  if (o.heightAt) {
    const heightAt = o.heightAt;
    const tol = o.groundToleranceM ?? 0.05;
    // The parts of the welded topology as `MeshPart`s (the shape `floatingParts` reads), each vertex's gap once.
    const gap = new Float64Array(n);
    const partOf = new Int32Array(n).fill(-1);
    const byRoot = new Map<number, number>();
    const list: MeshPart[] = [];
    for (let i = 0; i < n; i++) {
      const w = W[i]!;
      if (!used[w]) continue;
      const r = find(w);
      let k = byRoot.get(r);
      const x = P[i * 3]!;
      const y = P[i * 3 + 1]!;
      const z = P[i * 3 + 2]!;
      if (k === undefined) {
        byRoot.set(r, (k = list.length));
        list.push({ label, min: [x, y, z], max: [x, y, z], gap: Infinity, at: [x, z], vertices: 0 });
      }
      const p = list[k]!;
      partOf[i] = k;
      p.vertices++;
      for (let c = 0; c < 3; c++) {
        const v = P[i * 3 + c]!;
        if (v < p.min[c]!) p.min[c] = v;
        if (v > p.max[c]!) p.max[c] = v;
      }
      const g = (gap[i] = y - heightAt(x, z));
      if (g < p.gap) {
        p.gap = g;
        p.at = [x, z];
      }
    }
    const floating = floatingParts(list, { groundTolerance: tol });
    if (floating.length > 0) {
      const f0 = floating[0]!;
      findings.push({ kind: 'floating', label, count: floating.length, at: [f0.at[0], f0.min[1], f0.at[1]], detail: `${label}: ${floating.length} part(s) in the air, the first ${f0.gap.toFixed(3)} m over the ground` });
    }
    // The bottom of each part that rests on the ground (its vertices within the band of its lowest one) should not
    // stand over the ground anywhere.
    const band = o.baseBandM ?? 0.05;
    const hover = o.hoverToleranceM ?? 0.05;
    let count = 0;
    let worst = -Infinity;
    let worstAt: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const k = partOf[i]!;
      if (k < 0) continue;
      const p = list[k]!;
      if (p.gap > tol || P[i * 3 + 1]! > p.min[1] + band) continue;
      if (gap[i]! > hover) {
        count++;
        if (gap[i]! > worst) {
          worst = gap[i]!;
          worstAt = pt(i);
        }
      }
    }
    if (count > 0) findings.push({ kind: 'hovering', label, count, at: worstAt, detail: `${label}: ${count} bottom vertex(es) of resting parts over the ground, up to ${worst.toFixed(3)} m at ${fmt(worstAt)}` });
  }
  return { ok: findings.length === 0, findings, triangles, parts, volume };
}

const fmt = (p: readonly number[]): string => p.map((v) => v.toFixed(3)).join(', ');
