// Cases of the octahedral normals of the sphere patch for check:mesh (cases `oct-…`): the codes at the axes, across
// the fold of the lower half, at the poles and for a zero direction, with the angular error over many directions; the
// four `oct16` layouts against the plain ones for both splits and both `coarseExtra` rules (positions, shift, colours,
// cover, extra, kind and indices bit for bit, the two normals each within the error); the numbers of a 32 × 32 patch;
// the ground's shaders (the plain text pinned, the `oct16` text reading only attributes its material binds); and an
// `oct16` patch with a declared grid through the cell format. The GLSL is compiled by the `shaders` service, not here.

import type { VertexLayout } from '../../packages/wallhammer-web/src/base/data.ts';
import { sphereGroundDepthVs, sphereGroundVs } from '../../packages/wallhammer-web/src/env/sphere-ground.ts';
import { hashInts, hashString, unit } from '../../packages/wallhammer-web/src/gen-core/hash.ts';
import { valueNoise3 } from '../../packages/wallhammer-web/src/gen-core/noise.ts';
import { SPHERE_PATCH_COVER_ATTRIBS, SPHERE_PATCH_COVER_EXTRA_ATTRIBS, spherePatchMesh } from '../../packages/wallhammer-web/src/gen-core/sphere-patch.ts';
import type { SpherePatch, SpherePatchOptions } from '../../packages/wallhammer-web/src/gen-core/sphere-patch.ts';
import { SPHERE_PATCH_OCT_COVER_ATTRIBS, SPHERE_PATCH_OCT_COVER_EXTRA_ATTRIBS, SPHERE_PATCH_OCT_EXTRA_ATTRIBS, SPHERE_PATCH_OCT_GLSL, octDecode16, octEncode16 } from '../../packages/wallhammer-web/src/gen-core/sphere-patch-encoding.ts';
import { decodeCell, encodeCell } from '../../packages/wallhammer-web/src/world/cell-format.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

const R = 100_000;
const heightAt = (px: number, py: number, pz: number): number => 400 * valueNoise3(px, py, pz, 5000, 7) + (valueNoise3(px, py, pz, 700, 9) > 0.5 ? 120 : 0);
const colorAt = (_x: number, _y: number, _z: number, h: number): [number, number, number, number] => [90, Math.max(0, Math.min(255, Math.round(100 + h * 0.2))), 60, 0];
const coverAt = (px: number, py: number, pz: number): [number, number, number, number] => [40, 90, 30, Math.round(255 * valueNoise3(px, py, pz, 3000, 11))];
const extraAt = (px: number, py: number, pz: number, h: number): [number, number, number, number] => [85 * Math.min(3, Math.floor(4 * valueNoise3(px, py, pz, 900, 31))), Math.max(0, Math.min(255, Math.round(h / 2))), 7, 255];
const options = (more: Partial<SpherePatchOptions>): SpherePatchOptions => ({ radiusM: R, face: 4, level: 7, x: 21, y: 90, quads: 16, heightAt, colorAt, skirtDepth: 20, ...more });

/** Angle in degrees between two directions. */
function angleDeg(a: readonly number[], b: readonly number[]): number {
  const la = Math.hypot(a[0]!, a[1]!, a[2]!);
  const lb = Math.hypot(b[0]!, b[1]!, b[2]!);
  const c = (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / (la * lb);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}
const roundTrip = (d: readonly [number, number, number]): [number, number, number] => {
  const [cx, cy] = octEncode16(d[0], d[1], d[2]);
  return octDecode16(cx, cy);
};

/** Byte offsets of the fields in a plain and an oct16 record of the same options. */
function offsets(cover: boolean, extra: boolean): { plain: Record<string, number>; oct: Record<string, number> } {
  return {
    plain: { pos: 0, normal: 12, kind: 18, color: 20, shift: 24, coarseNormal: 28, coarseColor: 36, ...(cover ? { cover: 40 } : {}), ...(extra ? { extra: cover ? 48 : 40 } : {}) },
    oct: { pos: 0, normal: 12, coarseNormal: 16, shift: 20, color: 24, coarseColor: 28, kind: 32, ...(cover ? { cover: 36 } : {}), ...(extra ? { extra: cover ? 44 : 36 } : {}) },
  };
}

/** Compares an xyz16 and an oct16 patch of the same options: everything but the normals bit for bit, the normals within an angle. */
function compare(a: SpherePatch, b: SpherePatch, cover: boolean, extra: boolean): { bad: string | null; fineDeg: number; coarseDeg: number; vertices: number } {
  const off = offsets(cover, extra);
  const sa = a.mesh.layout.stride;
  const sb = b.mesh.layout.stride;
  const va = new DataView((a.mesh.vertices as Uint8Array).buffer);
  const vb = new DataView((b.mesh.vertices as Uint8Array).buffer);
  const n = a.mesh.vertices.byteLength / sa;
  if (b.mesh.vertices.byteLength / sb !== n) return { bad: 'vertex counts differ', fineDeg: 0, coarseDeg: 0, vertices: n };
  if (sb !== sa - 4) return { bad: `strides ${sa} and ${sb}`, fineDeg: 0, coarseDeg: 0, vertices: n };
  // The layout's own offsets are the ones written.
  const attr = (name: string): number => b.mesh.layout.attribs.find((x) => x.name === name)?.offset ?? -1;
  const named: [string, string][] = [['normal', 'a_octNormal'], ['coarseNormal', 'a_octCoarseNormal'], ['shift', 'a_coarseShift'], ['color', 'a_color'], ['coarseColor', 'a_coarseColor'], ['kind', 'a_kind'], ...(cover ? [['cover', 'a_cover'] as [string, string]] : []), ...(extra ? [['extra', 'a_extra'] as [string, string]] : [])];
  for (const [field, name] of named) if (attr(name) !== off.oct[field]) return { bad: `${name} at ${attr(name)} in the layout, written at ${off.oct[field]}`, fineDeg: 0, coarseDeg: 0, vertices: n };
  const same = (oa: number, ob: number, len: number): boolean => {
    for (let k = 0; k < len; k++) if (va.getUint8(oa + k) !== vb.getUint8(ob + k)) return false;
    return true;
  };
  let fineDeg = 0;
  let coarseDeg = 0;
  for (let v = 0; v < n; v++) {
    const pa = v * sa;
    const pb = v * sb;
    const o = off;
    if (!same(pa, pb, 12)) return { bad: `vertex ${v}: position`, fineDeg, coarseDeg, vertices: n };
    if (!same(pa + o.plain.shift!, pb + o.oct.shift!, 4)) return { bad: `vertex ${v}: shift`, fineDeg, coarseDeg, vertices: n };
    if (!same(pa + o.plain.color!, pb + o.oct.color!, 4) || !same(pa + o.plain.coarseColor!, pb + o.oct.coarseColor!, 4)) return { bad: `vertex ${v}: colours`, fineDeg, coarseDeg, vertices: n };
    if (cover && !same(pa + o.plain.cover!, pb + o.oct.cover!, 8)) return { bad: `vertex ${v}: cover`, fineDeg, coarseDeg, vertices: n };
    if (extra && !same(pa + o.plain.extra!, pb + o.oct.extra!, 8)) return { bad: `vertex ${v}: extra`, fineDeg, coarseDeg, vertices: n };
    if (va.getInt16(pa + 18, true) !== vb.getUint8(pb + 32) || vb.getUint8(pb + 33) || vb.getUint8(pb + 34) || vb.getUint8(pb + 35)) return { bad: `vertex ${v}: kind or its padding`, fineDeg, coarseDeg, vertices: n };
    const fa = [va.getInt16(pa + 12, true), va.getInt16(pa + 14, true), va.getInt16(pa + 16, true)];
    const ca = [va.getInt16(pa + 28, true), va.getInt16(pa + 30, true), va.getInt16(pa + 32, true)];
    const fb = octDecode16(vb.getInt16(pb + 12, true), vb.getInt16(pb + 14, true));
    const cb = octDecode16(vb.getInt16(pb + 16, true), vb.getInt16(pb + 18, true));
    fineDeg = Math.max(fineDeg, angleDeg(fa, fb));
    coarseDeg = Math.max(coarseDeg, angleDeg(ca, cb));
  }
  const ia = a.mesh.indices!;
  const ib = b.mesh.indices!;
  if (ia.constructor !== ib.constructor || ia.length !== ib.length || ia.some((x, k) => x !== ib[k]) || a.mesh.count !== b.mesh.count) return { bad: 'indices differ', fineDeg, coarseDeg, vertices: n };
  const meta = (p: SpherePatch): string => JSON.stringify([p.origin, p.bounds, p.minHeight, p.maxHeight, p.error, p.skirtDepth]);
  if (meta(a) !== meta(b)) return { bad: 'origin, bounds, heights, error or skirt depth differ', fineDeg, coarseDeg, vertices: n };
  return { bad: null, fineDeg, coarseDeg, vertices: n };
}

/** A layout as text with its fields in one order (a decoded layout lists them in the reader's order). */
const layoutKey = (l: VertexLayout): string => JSON.stringify([l.stride, l.attribs.map((a) => [a.name, a.size, a.type, a.offset, !!a.normalized, !!a.integer])]);

/** The `in` attributes a vertex shader declares. */
const inputs = (glsl: string): string[] => [...glsl.matchAll(/^in \w+ (\w+);/gm)].map((m) => m[1]!);

// The ground's shader text of 0.8 for these options (FNV-1a of `hashString`), pinned so the plain path stays byte for byte.
const GROUND_BASE = { thinRank: [0.1, 0.2, 0.3, 0.4], thinFrom: [0.5, 0.5, 0.5, 0.5], lift: 'float coverLift(float a, float b, float c) { return 0.0; }' };
const HOOK = 'vec3 groundVertex(vec3 p, vec4 e) { return p; }';
const PINNED: [string, object, number, number][] = [
  ['plain', {}, 320537144, 34241854],
  ['waterline', { waterline: true }, 1652745122, 34241854],
  ['extra', { extra: {} }, 3755240811, 34241854],
  ['extra hook', { extra: { vertex: HOOK } }, 2246284161, 3753658572],
  ['extra hook waterline', { waterline: true, extra: { vertex: HOOK } }, 574990897, 3753658572],
];

export const SPHERE_OCT_CASES: [string, () => Result][] = [
  ['oct-axes-fold-poles', () => {
    const axes: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    for (const a of axes) {
      const d = roundTrip(a);
      if (angleDeg(a, d) > 1e-9) return fail(`axis ${a}: decoded ${d}`);
    }
    // On the fold (z < 0) with a zero component: the sign of zero counts as +1 both ways.
    const fold: [number, number, number][] = [[0.6, 0, -0.8], [-0.6, 0, -0.8], [0, 0.6, -0.8], [0, -0.6, -0.8], [0.5, -0.5, -Math.SQRT1_2], [-1e-9, 0, -1]];
    let foldDeg = 0;
    for (const f of fold) foldDeg = Math.max(foldDeg, angleDeg(f, roundTrip(f)));
    const poles: [number, number, number][] = [[1e-7, 1e-7, 1], [1e-7, -1e-7, -1], [-1e-7, 1e-7, -1], [0, 1e-9, -1]];
    let poleDeg = 0;
    for (const p of poles) poleDeg = Math.max(poleDeg, angleDeg(p, roundTrip(p)));
    const zero = octEncode16(0, 0, 0);
    const nan = octEncode16(NaN, 0, 1);
    if (zero[0] !== 0 || zero[1] !== 0 || nan[0] !== 0 || nan[1] !== 0) return fail('a zero or NaN direction is not written as +z');
    // Many directions over the sphere from a named stream, and the equator of the fold.
    let worst = 0;
    for (let k = 0; k < 200_000; k++) {
      const z = 2 * unit(hashInts(0x0c7, k, 1)) - 1;
      const t = 2 * Math.PI * unit(hashInts(0x0c7, k, 2));
      const r = Math.sqrt(1 - z * z);
      const d: [number, number, number] = [r * Math.cos(t), r * Math.sin(t), k % 50 === 0 ? 0 : z];
      worst = Math.max(worst, angleDeg(d, roundTrip(d)));
    }
    const glslOk = SPHERE_PATCH_OCT_GLSL.includes('>= 0.0 ? 1.0 : -1.0') && !/\bsign\(/.test(SPHERE_PATCH_OCT_GLSL);
    const ok = foldDeg < 0.01 && poleDeg < 0.01 && worst < 0.01 && glslOk;
    return { ok, detail: `6 axes exact; fold with zero components ${foldDeg.toExponential(2)}°, poles ${poleDeg.toExponential(2)}°; 200,000 directions at most ${worst.toFixed(5)}°; zero and NaN → +z; GLSL folds without sign() ${glslOk ? 'yes' : 'NO'}` };
  }],
  ['oct-four-layouts', () => {
    const out: string[] = [];
    let fine = 0;
    let coarse = 0;
    for (const cover of [false, true]) {
      for (const extra of [false, true]) {
        for (const split of ['fixed', 'shorter'] as const) {
          for (const coarseExtra of extra ? (['blend', 'nearest'] as const) : (['blend'] as const)) {
            const o = options({ split, ...(cover ? { coverAt } : {}), ...(extra ? { extraAt, coarseExtra } : {}) });
            const a = spherePatchMesh(o);
            const explicit = spherePatchMesh({ ...o, normalEncoding: 'xyz16' });
            const b = spherePatchMesh({ ...o, normalEncoding: 'oct16' });
            const same = (a.mesh.vertices as Uint8Array).every((x, k) => x === (explicit.mesh.vertices as Uint8Array)[k]);
            if (!same) return fail(`explicit xyz16 differs from the default (${cover}, ${extra}, ${split})`);
            const r = compare(a, b, cover, extra);
            if (r.bad) return fail(`cover ${cover} extra ${extra} ${split} ${coarseExtra}: ${r.bad}`);
            fine = Math.max(fine, r.fineDeg);
            coarse = Math.max(coarse, r.coarseDeg);
            if (split === 'fixed' && coarseExtra === 'blend') out.push(`${a.mesh.layout.stride}→${b.mesh.layout.stride}`);
          }
        }
      }
    }
    const ok = fine < 0.01 && coarse < 0.01 && out.join(',') === '40→36,48→44,48→44,56→52';
    return { ok, detail: `strides ${out.join(', ')}; both splits, both coarseExtra rules: positions, shift, colours, cover, extra, kind, indices and bounds bit for bit; normals within ${fine.toFixed(5)}° (own) and ${coarse.toFixed(5)}° (parent's) of the int16 ones` };
  }],
  ['oct-fixture-numbers', () => {
    const o = options({ quads: 32, split: 'shorter', coverAt });
    const a = spherePatchMesh(o);
    const b = spherePatchMesh({ ...o, normalEncoding: 'oct16' });
    const r = compare(a, b, true, false);
    const saved = a.mesh.vertices.byteLength - b.mesh.vertices.byteLength;
    const ok = !r.bad && r.vertices === 1353 && saved === 5412;
    return { ok, detail: `oct16: ${r.vertices} vertices; ${saved} vertex bytes saved; changed position or index values: ${r.bad ? r.bad : 0}` };
  }],
  ['oct-ground-shaders', () => {
    for (const [name, more, vs, depth] of PINNED) {
      const o = { ...GROUND_BASE, ...more };
      if (hashString(sphereGroundVs(o)) !== vs || hashString(sphereGroundDepthVs(o)) !== depth) return fail(`${name}: the plain shader text changed`);
      if (sphereGroundVs({ ...o, normals: 'xyz16' }) !== sphereGroundVs(o)) return fail(`${name}: explicit xyz16 differs`);
      if (sphereGroundDepthVs({ ...o, normals: 'oct16' }) !== sphereGroundDepthVs(o)) return fail(`${name}: the oct16 shadow pass differs from the plain one`);
    }
    const out: string[] = [];
    for (const [extra, octMap, plainMap] of [[false, SPHERE_PATCH_OCT_COVER_ATTRIBS, SPHERE_PATCH_COVER_ATTRIBS], [true, SPHERE_PATCH_OCT_COVER_EXTRA_ATTRIBS, SPHERE_PATCH_COVER_EXTRA_ATTRIBS]] as const) {
      const o = { ...GROUND_BASE, ...(extra ? { extra: { vertex: HOOK } } : {}) };
      const oct = sphereGroundVs({ ...o, normals: 'oct16' });
      const plain = sphereGroundVs(o);
      const octIn = inputs(oct);
      const missing = octIn.filter((a) => !(a in octMap));
      const plainMissing = inputs(plain).filter((a) => !(a in plainMap));
      if (missing.length || plainMissing.length) return fail(`attributes without a location: ${[...missing, ...plainMissing].join(', ')}`);
      if (/\ba_normal\b|\ba_coarseNormal\b/.test(oct) || !oct.includes('spherePatchOctDecode(a_octNormal)') || !oct.includes('spherePatchOctDecode(a_octCoarseNormal)') || !octIn.includes('a_kind')) return fail('the oct16 colour pass does not read the octahedral attributes alone');
      // Apart from the normals the two texts are the same.
      const strip = (s: string): string => s.split('\n').filter((l) => !/normal|Normal|a_kind/.test(l)).join('\n');
      if (strip(oct.replace(SPHERE_PATCH_OCT_GLSL, '')) !== strip(plain)) return fail('the oct16 colour pass differs from the plain one beyond its normals');
      out.push(`${extra ? 'with' : 'without'} extra: ${octIn.length} inputs`);
    }
    const unknown = (() => {
      try {
        sphereGroundVs({ ...GROUND_BASE, normals: 'oct8' as 'oct16' });
        return false;
      } catch {
        return true;
      }
    })();
    void SPHERE_PATCH_OCT_EXTRA_ATTRIBS;
    return { ok: unknown, detail: `${PINNED.length} plain variants pinned (colour and shadow), xyz16 = default, oct16 shadow = plain; oct16 colour ${out.join(', ')}, all bound by the oct attribute maps; an unknown encoding ${unknown ? 'refused' : 'taken'}` };
  }],
  ['oct-with-grid', () => {
    const p = spherePatchMesh(options({ quads: 32, split: 'shorter', coverAt, extraAt, coarseExtra: 'nearest', normalEncoding: 'oct16', declareGridTopology: true }));
    const cell = { cell: { face: 4, level: 7, x: 21, y: 90 }, domainVersion: 1, bounds: p.bounds, meshes: [{ material: 'ground', mesh: p.mesh, gridTopology: p.gridTopology! }], instances: [] };
    const bytes = encodeCell(cell);
    const back = decodeCell(bytes);
    const m = back.meshes[0]!.mesh;
    const same = m.vertices.byteLength === p.mesh.vertices.byteLength && new Uint8Array(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength).every((x, k) => x === (p.mesh.vertices as Uint8Array)[k]) && m.indices!.every((x, k) => x === p.mesh.indices![k]) && m.indices!.constructor === p.mesh.indices!.constructor;
    const layoutOk = layoutKey(m.layout) === layoutKey(p.mesh.layout);
    const plain = encodeCell({ ...cell, meshes: [{ material: 'ground', mesh: spherePatchMesh(options({ quads: 32, split: 'shorter', coverAt, extraAt, coarseExtra: 'nearest' })).mesh }] });
    return { ok: same && layoutOk, detail: `oct16 cover+extra patch with a declared grid: ${bytes.length} bytes against ${plain.length} plain (${plain.length - bytes.length} saved), vertices, indices and layout restored` };
  }],
];
