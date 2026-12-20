// Blob shadows: a soft dark disc on the ground under each caster that asks for one. No shadow map is involved, so
// nothing in them can flicker, and a disc costs two triangles. They are the shadows of the kind `'blob'`
// (`ShadowOptions.kind`) and, in the kind `'static'`, of the casters that move (which that kind leaves out of its
// map). The discs lie across the local up (`localUp` of the header: +y, or away from the centre with `radialUp`),
// or across the ground's own normal where a disc gives one (`BlobShadow.normal`: a slope), blended over the scene
// without writing depth. Draw the layer after the ground and before the casters themselves.

import type { MaterialDesc, MeshData, Vec3, VertexLayout } from '../base/index.ts';
import type { InstanceBuffer, Mesh } from '../gpu/index.ts';
import type { DrawContext, Layer, Material, Renderer } from './renderer.ts';

/** One disc. */
export interface BlobShadow {
  /** Where the caster stands on the ground, render space. */
  position: Vec3;
  /**
   * The ground's normal at `position` (need not be of unit length): the disc lies across it, so on a slope it lies on
   * the slope and neither floats on the downhill side nor sinks on the uphill one. Default: the local up.
   */
  normal?: Vec3;
  /** Radius of the disc on the ground, metres. */
  radiusM: number;
  /** Darkness at the centre, 0–1. Default 0.45. */
  strength?: number;
  /**
   * How high the caster is over the ground at `position`, metres. The disc fades and widens with the height and is
   * gone at four radii. Default 0.
   */
  heightM?: number;
  /** The caster moves: it is a dynamic caster, which the kind `'static'` leaves out of its map. Default false. */
  moving?: boolean;
}

/** Options of `BlobShadowLayer`. */
export interface BlobShadowOptions {
  /** The most discs the layer holds. Default 256. */
  capacity?: number;
  /**
   * When the discs are drawn. `'auto'` (default): by the renderer's `shadowKind`: all of them in `'blob'`, the moving
   * ones in `'static'`, none otherwise. `'always'`: all of them, whatever the renderer draws. `'never'`: none.
   */
  show?: 'auto' | 'always' | 'never';
  /**
   * What stands up to this many metres over a disc is darkened with it (grass, low stones) instead of hiding it: the
   * disc is drawn with the depth of a point this much nearer the eye. Whatever is drawn after the layer (the casters)
   * is not darkened. Default 0: the disc lies on the ground alone.
   */
  coverM?: number;
}

const QUAD_LAYOUT: VertexLayout = { stride: 8, attribs: [{ name: 'a_corner', size: 2, type: 'f32', offset: 0 }] };
const BLOB_LAYOUT: VertexLayout = {
  stride: 48,
  attribs: [
    { name: 'i_place', size: 4, type: 'f32', offset: 0 },
    { name: 'i_look', size: 4, type: 'f32', offset: 16 },
    { name: 'i_normal', size: 4, type: 'f32', offset: 32 },
  ],
};
/** Numbers a disc takes in the layer's instance data: place and radius, strength and height, the ground's normal. */
export const BLOB_SHADOW_FLOATS = 12;
const BLOB_FLOATS = BLOB_SHADOW_FLOATS;
/** How far a disc is lifted off its ground along the ground's normal, metres. */
export const BLOB_SHADOW_LIFT_M = 0.03;

/**
 * A corner of a disc's square as the layer's vertex shader places it (its twin on the CPU, for checks and for an
 * application that wants to know what a disc covers): `corner` is (±1, ±1), `up` the local up at the disc's place.
 * The square lies across the disc's `normal` (across `up` without one), `radiusM` wide to each side, wider by the
 * caster's height, lifted `BLOB_SHADOW_LIFT_M` off the ground.
 */
export function blobShadowCorner(blob: BlobShadow, up: Vec3, corner: readonly [number, number]): Vec3 {
  const n = blob.normal;
  const nl = n ? Math.hypot(n[0], n[1], n[2]) : 0;
  const u: Vec3 = n && nl > 1e-6 ? [n[0] / nl, n[1] / nl, n[2] / nl] : up;
  const ref: Vec3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  let side: Vec3 = [u[1] * ref[2] - u[2] * ref[1], u[2] * ref[0] - u[0] * ref[2], u[0] * ref[1] - u[1] * ref[0]];
  const sl = Math.hypot(side[0], side[1], side[2]) || 1;
  side = [side[0] / sl, side[1] / sl, side[2] / sl];
  const fore: Vec3 = [side[1] * u[2] - side[2] * u[1], side[2] * u[0] - side[0] * u[2], side[0] * u[1] - side[1] * u[0]];
  const lift = Math.min(1, Math.max(0, (blob.heightM ?? 0) / Math.max(4 * blob.radiusM, 1e-3)));
  const r = blob.radiusM * (1 + lift);
  const p = blob.position;
  return [0, 1, 2].map((k) => p[k]! + (side[k]! * corner[0] + fore[k]! * corner[1]) * r + u[k]! * BLOB_SHADOW_LIFT_M) as unknown as Vec3;
}

const BLOB_VS = /* glsl */ `#include <header>
in vec2 a_corner;
in vec4 i_place;  // xyz the place on the ground, w radius (m)
in vec4 i_look;   // x strength, y height over the ground (m)
in vec4 i_normal; // xyz the ground's normal (zero: the local up)
uniform float u_blobCover; // metres toward the eye the disc's depth is taken from
out vec2 v_local;
out float v_strength;
void main() {
  vec3 up = dot(i_normal.xyz, i_normal.xyz) > 1e-12 ? normalize(i_normal.xyz) : localUp(i_place.xyz);
  vec3 ref = abs(up.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
  vec3 side = normalize(cross(up, ref));
  vec3 fore = cross(side, up);
  // Higher over the ground: wider and fainter, gone at four radii.
  float lift = clamp(i_look.y / max(4.0 * i_place.w, 1e-3), 0.0, 1.0);
  float r = i_place.w * (1.0 + lift);
  vec3 p = i_place.xyz + (side * a_corner.x + fore * a_corner.y) * r + up * ${BLOB_SHADOW_LIFT_M};
  v_local = a_corner;
  v_strength = i_look.x * (1.0 - lift) * (1.0 - lift);
  gl_Position = u_viewProj * vec4(p, 1.0);
  if (u_blobCover > 0.0) {
    // The depth of the point u_blobCover nearer the eye's plane: what stands that high over the disc does not hide it.
    vec4 near = u_viewProj * vec4(p - u_camForward.xyz * u_blobCover, 1.0);
    if (near.w > 1e-4) gl_Position.z = near.z / near.w * gl_Position.w;
  }
}`;

const BLOB_FS = /* glsl */ `#include <header>
in vec2 v_local;
in float v_strength;
out vec4 o_color;
void main() {
  float d = length(v_local);
  o_color = vec4(0.0, 0.0, 0.0, v_strength * (1.0 - smoothstep(0.25, 1.0, d)));
}`;

/** The discs' material: blended, no depth written, lifted off the ground by a depth offset. */
export const BLOB_SHADOW_MATERIAL: MaterialDesc = {
  name: 'blob-shadow',
  attribs: { a_corner: 0, i_place: 1, i_look: 2, i_normal: 3 },
  passes: { color: { vs: BLOB_VS, fs: BLOB_FS } },
  state: { color: { depthWrite: false, cullBack: false, blend: { src: 'src-alpha', dst: 'one-minus-src-alpha' }, polygonOffset: [-1, -2] } },
};

/** How many of `count` discs, `moving` of them moving, a renderer of the kind `kind` shows (`BlobShadowOptions.show`). */
export function blobShadowsShown(show: 'auto' | 'always' | 'never', kind: string | null, count: number, moving: number): number {
  if (show === 'never') return 0;
  if (show === 'always' || kind === 'blob') return count;
  return kind === 'static' ? moving : 0;
}

/** Packs discs for the layer: the moving ones first, so that the first `moving` instances are the kind `'static'`'s. */
export function packBlobShadows(blobs: readonly BlobShadow[], out: Float32Array): { count: number; moving: number } {
  const capacity = Math.floor(out.length / BLOB_FLOATS);
  let count = 0;
  let moving = 0;
  for (const wanted of [true, false]) {
    for (const b of blobs) {
      if ((b.moving ?? false) !== wanted || count >= capacity) continue;
      const o = count * BLOB_FLOATS;
      out[o] = b.position[0];
      out[o + 1] = b.position[1];
      out[o + 2] = b.position[2];
      out[o + 3] = b.radiusM;
      out[o + 4] = b.strength ?? 0.45;
      out[o + 5] = b.heightM ?? 0;
      out[o + 6] = 0;
      out[o + 7] = 0;
      out[o + 8] = b.normal?.[0] ?? 0;
      out[o + 9] = b.normal?.[1] ?? 0;
      out[o + 10] = b.normal?.[2] ?? 0;
      out[o + 11] = 0;
      count++;
      if (wanted) moving++;
    }
  }
  return { count, moving };
}

/** Soft discs on the ground under casters (see the head of this file). */
export class BlobShadowLayer implements Layer {
  name = 'blob-shadows';
  show: 'auto' | 'always' | 'never';
  /** `BlobShadowOptions.coverM`; may be changed between frames. */
  coverM: number;
  private readonly renderer: Renderer;
  private readonly material: Material;
  private readonly data: Float32Array;
  private readonly instances: InstanceBuffer;
  private readonly mesh: Mesh;
  private count = 0;
  private moving = 0;
  private uploaded = true;

  constructor(renderer: Renderer, o: BlobShadowOptions = {}) {
    this.renderer = renderer;
    this.show = o.show ?? 'auto';
    this.coverM = Math.max(0, o.coverM ?? 0);
    this.material = renderer.material(BLOB_SHADOW_MATERIAL);
    this.data = new Float32Array(Math.max(1, Math.floor(o.capacity ?? 256)) * BLOB_FLOATS);
    this.instances = renderer.createInstances({ layout: BLOB_LAYOUT, data: this.data });
    const quad: MeshData = { layout: QUAD_LAYOUT, vertices: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), indices: new Uint32Array([0, 2, 1, 0, 3, 2]), count: 6 };
    this.mesh = renderer.createMesh(quad, this.material, this.instances);
    this.mesh.instances = 0;
  }

  /** The discs to draw from now on (those beyond the capacity are left out). May be called every frame. */
  set(blobs: readonly BlobShadow[]): void {
    const packed = packBlobShadows(blobs, this.data);
    this.count = packed.count;
    this.moving = packed.moving;
    this.uploaded = false;
  }

  /** Discs a frame draws now. */
  get shown(): number {
    return blobShadowsShown(this.show, this.renderer.shadowKind, this.count, this.moving);
  }

  draw(ctx: DrawContext): void {
    if (ctx.pass !== 'color') return;
    const n = this.shown;
    if (n === 0) return;
    if (!this.uploaded) {
      ctx.device.writeBuffer(this.instances.buffer, this.data, this.count * BLOB_FLOATS);
      this.uploaded = true;
    }
    this.mesh.instances = n;
    const program = this.material.program('color')!;
    ctx.device.setState(this.material.state.color ?? {});
    ctx.device.use(program);
    program.float('u_blobCover', this.coverM);
    ctx.device.draw(this.mesh);
    ctx.count(2 * n);
  }
}
