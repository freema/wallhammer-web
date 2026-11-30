// A place on the ground of a sphere some metres from a home direction: the point `alongAM` along the home's first
// horizon axis and `alongBM` along its second (walked along the great circle that way, so the metres are metres on the
// sphere), set on the ground by a height callback, with a facing laid into the horizon there.
//
// The axes are those of `directionTangents(home)` unless the caller gives its own (two unit vectors at right angles
// in the home's horizon). The facing is an angle in the home's horizon from the first axis toward the second; it is
// carried to the place and laid into the horizon there (the part along the place's up removed), so every member of a
// group placed from one home faces the way its habit says, wherever it stands. The frame of the place: `up` away from
// the centre, `forward` the facing, `side = up × forward`; a mesh with +z forward, +y up and +x to the side is placed
// by `sphereGroundMat34`. Pure: arithmetic, Math.sqrt / sin / cos / hypot and the callback.

import type { Vec3 } from '../base/math.ts';
import { directionTangents } from './cube-sphere.ts';

type V3 = readonly [number, number, number];

export interface SphereGroundPlaceOptions {
  /** Unit direction of the home, from the sphere's centre. */
  home: V3;
  /** Metres along the first and the second horizon axis of the home. */
  alongAM: number;
  alongBM: number;
  /** Facing in the home's horizon, radians from the first axis toward the second. */
  facing: number;
  /** Radius of the base sphere, m. */
  radiusM: number;
  /** Height of the ground above the base sphere at a point of it (metres from the centre). */
  heightAt(x: number, y: number, z: number): number;
  /** The home's horizon axes (unit, at right angles, in its horizon). Default `directionTangents(home)`. */
  axes?: { a: V3; b: V3 };
}

/** A place on the ground with its frame. Vectors from the sphere's centre. */
export interface SphereGroundPlace {
  /** The point on the ground, m from the centre. */
  position: Vec3;
  /** Height of the ground there above the base sphere, m. */
  groundM: number;
  /** Away from the centre. */
  up: Vec3;
  /** The facing, in the horizon of the place. */
  forward: Vec3;
  /** `up × forward`. */
  side: Vec3;
}

/** A fresh place to write into. */
export function newSphereGroundPlace(): SphereGroundPlace {
  return { position: [0, 0, 0], groundM: 0, up: [0, 1, 0], forward: [0, 0, 1], side: [1, 0, 0] };
}

/** The place `o` names, written into `out` (a fresh one without it) and returned. */
export function sphereGroundPlace(o: SphereGroundPlaceOptions, out: SphereGroundPlace = newSphereGroundPlace()): SphereGroundPlace {
  const h = o.home;
  let a: V3;
  let b: V3;
  if (o.axes) {
    a = o.axes.a;
    b = o.axes.b;
  } else {
    const t = directionTangents(h);
    a = t.t1;
    b = t.t2;
  }
  // The direction of the place: along the great circle from the home toward the tangent, by the arc of its length.
  const vx = a[0] * o.alongAM + b[0] * o.alongBM;
  const vy = a[1] * o.alongAM + b[1] * o.alongBM;
  const vz = a[2] * o.alongAM + b[2] * o.alongBM;
  const len = Math.sqrt(vx * vx + vy * vy + vz * vz);
  let dx = h[0];
  let dy = h[1];
  let dz = h[2];
  if (len > 0) {
    const ang = len / o.radiusM;
    const c = Math.cos(ang);
    const s = Math.sin(ang) / len;
    dx = h[0] * c + vx * s;
    dy = h[1] * c + vy * s;
    dz = h[2] * c + vz * s;
  }
  const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
  dx /= dl;
  dy /= dl;
  dz /= dl;
  const R = o.radiusM;
  const g = o.heightAt(dx * R, dy * R, dz * R);
  const r = R + g;
  out.position[0] = dx * r;
  out.position[1] = dy * r;
  out.position[2] = dz * r;
  out.groundM = g;
  out.up[0] = dx;
  out.up[1] = dy;
  out.up[2] = dz;
  // The facing in the home's horizon, laid into the horizon of the place.
  const cf = Math.cos(o.facing);
  const sf = Math.sin(o.facing);
  let fx = a[0] * cf + b[0] * sf;
  let fy = a[1] * cf + b[1] * sf;
  let fz = a[2] * cf + b[2] * sf;
  const along = fx * dx + fy * dy + fz * dz;
  fx -= dx * along;
  fy -= dy * along;
  fz -= dz * along;
  let fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  if (!(fl > 1e-9)) {
    // Only a quarter of the sphere away does the facing fold onto the up: take the second axis laid in instead.
    const ab = b[0] * dx + b[1] * dy + b[2] * dz;
    fx = b[0] - dx * ab;
    fy = b[1] - dy * ab;
    fz = b[2] - dz * ab;
    fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  }
  out.forward[0] = fx / fl;
  out.forward[1] = fy / fl;
  out.forward[2] = fz / fl;
  const f = out.forward;
  out.side[0] = dy * f[2] - dz * f[1];
  out.side[1] = dz * f[0] - dx * f[2];
  out.side[2] = dx * f[1] - dy * f[0];
  return out;
}

/**
 * The 3 × 4 matrix (`base/mat34.ts` order: columns side, up, forward, then the translation) that places a mesh with
 * +x to the side, +y up and +z forward at the place, its origin on the ground, relative to `origin` (a cell's or the
 * render origin, in the same space as `position`). Written into `out` and returned.
 */
export function sphereGroundMat34(p: SphereGroundPlace, origin: V3, out: Float32Array | Float64Array = new Float64Array(12)): Float32Array | Float64Array {
  out[0] = p.side[0];
  out[1] = p.side[1];
  out[2] = p.side[2];
  out[3] = p.up[0];
  out[4] = p.up[1];
  out[5] = p.up[2];
  out[6] = p.forward[0];
  out[7] = p.forward[1];
  out[8] = p.forward[2];
  out[9] = p.position[0] - origin[0];
  out[10] = p.position[1] - origin[1];
  out[11] = p.position[2] - origin[2];
  return out;
}
