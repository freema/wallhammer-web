// Octahedral normals of a sphere patch (`normalEncoding: 'oct16'` of `spherePatchMesh`): each of the two normals
// (the vertex's own and the parent's) in two signed 16-bit numbers instead of four, the kind (surface or skirt) in a
// byte of its own. Positions, the shift toward the parent, colours, cover and extra bytes are those of the plain
// layouts, bit for bit; each record is 4 bytes shorter.
//
// The encoding: the unit direction divided by the sum of its absolute components lies on the octahedron
// |x| + |y| + |z| = 1; the half with z < 0 is folded over the half above it; x and y are written × 32767, rounded to
// the nearest. The sign of a zero component counts as +1 on the CPU and in GLSL alike (GLSL's own `sign(0.0)` is 0,
// which would fold a point on an axis wrongly). A zero (or not finite) direction is written as +z. A shader decodes
// each normal on its own (`spherePatchOctDecode`) and only then blends the two; two codes are never blended across
// the fold.

import type { VertexLayout } from '../base/data.ts';

/** How a sphere patch stores its two normals: `'xyz16'` (default, the plain layouts) or `'oct16'` (octahedral). */
export type SpherePatchNormalEncoding = 'xyz16' | 'oct16';

const signNotZero = (v: number): number => (v >= 0 ? 1 : -1);

/**
 * Octahedral code of a direction (any length): two integers in −32767 … 32767. A zero or not finite direction gives
 * the code of +z (0, 0).
 */
export function octEncode16(x: number, y: number, z: number): [number, number] {
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (!(l1 > 0) || !Number.isFinite(l1)) return [0, 0];
  let u = x / l1;
  let v = y / l1;
  if (z < 0) {
    const ou = u;
    u = (1 - Math.abs(v)) * signNotZero(ou);
    v = (1 - Math.abs(ou)) * signNotZero(v);
  }
  return [Math.round(u * 32767), Math.round(v * 32767)];
}

/** The unit direction of an octahedral code, as a shader reads it (the codes as normalized 16-bit numbers). */
export function octDecode16(cx: number, cy: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  let u = Math.max(cx / 32767, -1);
  let v = Math.max(cy / 32767, -1);
  const z = 1 - Math.abs(u) - Math.abs(v);
  if (z < 0) {
    const ou = u;
    u = (1 - Math.abs(v)) * signNotZero(ou);
    v = (1 - Math.abs(ou)) * signNotZero(v);
  }
  const l = Math.sqrt(u * u + v * v + z * z);
  out[0] = u / l;
  out[1] = v / l;
  out[2] = z / l;
  return out;
}

/**
 * GLSL of the decoding: `vec3 spherePatchOctDecode(vec2 e)`, the unit direction of a code read as a normalized
 * 16-bit attribute (`a_octNormal`, `a_octCoarseNormal`). The same arithmetic as `octDecode16`.
 */
export const SPHERE_PATCH_OCT_GLSL = /* glsl */ `
vec3 spherePatchOctDecode(vec2 e) {
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return normalize(n);
}
`;

/**
 * Locations a material should give the attributes of an `oct16` patch. `a_kind` (0 surface, 1 skirt) has a location
 * of its own after the optional channels.
 */
export const SPHERE_PATCH_OCT_ATTRIBS = { a_pos: 0, a_octNormal: 1, a_color: 2, a_coarseShift: 3, a_octCoarseNormal: 4, a_coarseColor: 5, a_kind: 10 } as const;
/** Locations for an `oct16` patch made with `coverAt`. */
export const SPHERE_PATCH_OCT_COVER_ATTRIBS = { ...SPHERE_PATCH_OCT_ATTRIBS, a_cover: 6, a_coarseCover: 7 } as const;
/** Locations for an `oct16` patch made with `extraAt` (no `coverAt`). */
export const SPHERE_PATCH_OCT_EXTRA_ATTRIBS = { ...SPHERE_PATCH_OCT_ATTRIBS, a_extra: 6, a_coarseExtra: 7 } as const;
/** Locations for an `oct16` patch made with `coverAt` and `extraAt`. */
export const SPHERE_PATCH_OCT_COVER_EXTRA_ATTRIBS = { ...SPHERE_PATCH_OCT_COVER_ATTRIBS, a_extra: 8, a_coarseExtra: 9 } as const;

/**
 * Layout of an `oct16` patch, 36 bytes: position 3× float (as the plain layout); `a_octNormal` and
 * `a_octCoarseNormal`, 2× int16 normalized each, the octahedral codes of the vertex's normal and the parent's;
 * `a_coarseShift` float; `a_color`, `a_coarseColor` 4× u8 normalized; `a_kind` u8 (0 surface, 1 skirt), then three
 * zero bytes.
 */
export const SPHERE_PATCH_OCT_LAYOUT: VertexLayout = {
  stride: 36,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_octNormal', size: 2, type: 'i16', normalized: true, offset: 12 },
    { name: 'a_octCoarseNormal', size: 2, type: 'i16', normalized: true, offset: 16 },
    { name: 'a_coarseShift', size: 1, type: 'f32', offset: 20 },
    { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 24 },
    { name: 'a_coarseColor', size: 4, type: 'u8', normalized: true, offset: 28 },
    { name: 'a_kind', size: 1, type: 'u8', offset: 32 },
  ],
};

/** Layout of an `oct16` patch made with `coverAt`, 44 bytes: the base followed by `a_cover` and `a_coarseCover`. */
export const SPHERE_PATCH_OCT_COVER_LAYOUT: VertexLayout = {
  stride: 44,
  attribs: [
    ...SPHERE_PATCH_OCT_LAYOUT.attribs,
    { name: 'a_cover', size: 4, type: 'u8', normalized: true, offset: 36 },
    { name: 'a_coarseCover', size: 4, type: 'u8', normalized: true, offset: 40 },
  ],
};

/** Layout of an `oct16` patch made with `extraAt` (no `coverAt`), 44 bytes: the base followed by `a_extra` and `a_coarseExtra`. */
export const SPHERE_PATCH_OCT_EXTRA_LAYOUT: VertexLayout = {
  stride: 44,
  attribs: [
    ...SPHERE_PATCH_OCT_LAYOUT.attribs,
    { name: 'a_extra', size: 4, type: 'u8', normalized: true, offset: 36 },
    { name: 'a_coarseExtra', size: 4, type: 'u8', normalized: true, offset: 40 },
  ],
};

/** Layout of an `oct16` patch made with `coverAt` and `extraAt`, 52 bytes: the cover layout followed by the extra pair. */
export const SPHERE_PATCH_OCT_COVER_EXTRA_LAYOUT: VertexLayout = {
  stride: 52,
  attribs: [
    ...SPHERE_PATCH_OCT_COVER_LAYOUT.attribs,
    { name: 'a_extra', size: 4, type: 'u8', normalized: true, offset: 44 },
    { name: 'a_coarseExtra', size: 4, type: 'u8', normalized: true, offset: 48 },
  ],
};
