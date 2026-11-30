// The people on the pavements: who walks where and who stands under a lit sign or a big screen. Pure: (seed, block
// plan) → a list, in block metres. Nothing moves on the CPU: a walker is a stretch of pavement walked to and fro at a
// whole number of round trips per WALK_PERIOD_S, so the vertex shader places it from the bounded clock alone; a
// standing figure has no stretch and only sways. People keep to the pavements (the four strips of SIDEWALK_M round
// the lot), cross the corner plazas and walk the parks' lit paths; none stands on a roadway or in a building.

import { hashInts, unit } from 'wallhammer-web/gen-core';
import { BLOCK_M, KIND, SIDEWALK_M, type BlockPlan } from './blocks.ts';

/** The walkers' period: each walks a whole number of round trips in it (four car periods of 64 s). */
export const WALK_PERIOD_S = 256;
/** A figure's height (head top) and its reach sideways (the umbrella's radius), metres. */
export const WALKER_TOP_M = 2.15;
export const WALKER_REACH_M = 0.6;

/** The near figure is drawn to WALKER_NEAR_M from the eye, the far quad to WALKER_FAR_M (and faded out by the dither). */
export const WALKER_NEAR_M = 70;
export const WALKER_FAR_M = 230;

const TAG_CROWD = 0x51c0;

/** One figure: a stretch walked to and fro, or a place to stand. */
export interface Walker {
  /** Start of the stretch (or the place), block metres. */
  x: number;
  z: number;
  /** Unit direction of the stretch (for a standing figure the way it faces). */
  dx: number;
  dz: number;
  /** Length of the stretch, metres (0 standing). */
  length: number;
  /** Round trips per WALK_PERIOD_S (0 standing). */
  rate: number;
  /** Where in its round trip the figure is at time 0, 0–1. */
  phase: number;
  /** 16 bits of the figure's own hash: clothes, height, umbrella, a lit accent. */
  look: number;
}

/** The pavement strips of a lot: [x0, z0, x1, z1], west, east, south and north. */
function strips(lot: readonly number[]): [number, number, number, number][] {
  const [x0, z0, x1, z1] = lot as [number, number, number, number];
  const w = SIDEWALK_M;
  return [
    [x0, z0, x0 + w, z1],
    [x1 - w, z0, x1, z1],
    [x0 + w, z0, x1 - w, z0 + w],
    [x0 + w, z1 - w, x1 - w, z1],
  ];
}

/** Whether a point (with a figure's half width) lies on the lot's pavement ring, clear of the roadway. */
export function onPavement(lot: readonly number[], x: number, z: number, pad = 0.3): boolean {
  const [x0, z0, x1, z1] = lot as [number, number, number, number];
  if (x < x0 + pad || x > x1 - pad || z < z0 + pad || z > z1 - pad) return false;
  return x < x0 + SIDEWALK_M - pad || x > x1 - SIDEWALK_M + pad || z < z0 + SIDEWALK_M - pad || z > z1 - SIDEWALK_M + pad;
}

/** How busy a block's pavements are, walkers per metre of pavement. */
function density(p: BlockPlan): number {
  const base = 0.018 + 0.11 * Math.pow(p.core, 1.4);
  if (p.kind === KIND.industry) return base * 0.25;
  if (p.kind === KIND.low) return base * 1.15;
  if (p.kind === KIND.plaza) return base * 1.5;
  return base;
}

/** A walker on a stretch of `length` metres at about `speed` m/s: a whole number of round trips per period. */
function walker(x: number, z: number, dx: number, dz: number, length: number, speed: number, phase: number, look: number): Walker {
  const rate = Math.max(1, Math.round((speed * WALK_PERIOD_S) / (2 * length)));
  return { x, z, dx, dz, length, rate, phase, look };
}

/** The people of one block. */
export function crowdOf(seed: number, p: BlockPlan): Walker[] {
  const out: Walker[] = [];
  const h0 = hashInts(seed, TAG_CROWD, p.face, p.bi, p.bj);
  let n = 0;
  const r = (): number => unit(hashInts(h0, n++));
  const look = (): number => hashInts(h0, n++, 7) & 0xffff;
  const dens = density(p);
  if (p.kind === KIND.water || p.kind === KIND.field) return out;
  if (p.kind === KIND.park) {
    // The lit diagonal path (the park's lamps stand along it): a few walkers, both ways.
    const flip = (hashInts(seed, 0x51ad, p.face, p.bi, p.bj) >>> 4) % 2 === 0;
    const count = Math.round(2 + 6 * p.core);
    const diag = BLOCK_M * Math.SQRT2;
    for (let k = 0; k < count; k++) {
      const a = 10 + r() * (diag - 40);
      const len = 12 + r() * Math.min(60, diag - 20 - a);
      const t = a / diag;
      const dx = Math.SQRT1_2;
      const dz = flip ? Math.SQRT1_2 : -Math.SQRT1_2;
      const side = (r() - 0.5) * 1.6;
      out.push(walker(BLOCK_M * t - dz * side, BLOCK_M * (flip ? t : 1 - t) + dx * side, dx, dz, len, 1 + 0.5 * r(), r(), look()));
    }
    return out;
  }
  // Walkers along each pavement strip, on stretches of their own (people turn round where they want, not only at the
  // corners), keeping a lateral place of the strip.
  for (const [x0, z0, x1, z1] of strips(p.lot)) {
    const alongX = x1 - x0 > z1 - z0;
    const L = alongX ? x1 - x0 : z1 - z0;
    const count = Math.round(L * dens * (0.75 + 0.5 * r()));
    for (let k = 0; k < count; k++) {
      const a = 0.5 + r() * (L - 9);
      const len = Math.max(6, Math.min(L - a - 0.5, 15 + r() * 70));
      const lat = 0.5 + r() * (SIDEWALK_M - 1);
      const speed = 1 + 0.6 * r();
      if (alongX) out.push(walker(x0 + a, z0 + lat, 1, 0, len, speed, r(), look()));
      else out.push(walker(x0 + lat, z0 + a, 0, 1, len, speed, r(), look()));
    }
  }
  // The corner plazas: walkers crossing the open lot every way.
  if (p.kind === KIND.plaza) {
    const [x0, z0, x1, z1] = p.lot;
    const count = Math.round(10 + 30 * p.core);
    for (let k = 0; k < count; k++) {
      const ang = r() * 2 * Math.PI;
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      const sx = x0 + 6 + r() * (x1 - x0 - 12);
      const sz = z0 + 6 + r() * (z1 - z0 - 12);
      // As far as the lot allows along the heading, at most 50 m.
      let len = 50;
      if (dx > 1e-6) len = Math.min(len, (x1 - 1 - sx) / dx);
      if (dx < -1e-6) len = Math.min(len, (x0 + 1 - sx) / dx);
      if (dz > 1e-6) len = Math.min(len, (z1 - 1 - sz) / dz);
      if (dz < -1e-6) len = Math.min(len, (z0 + 1 - sz) / dz);
      if (len < 6) continue;
      out.push(walker(sx, sz, dx, dz, len, 1 + 0.5 * r(), r(), look()));
    }
  }
  // Standing groups: under the shop signs at the street (more in bright districts), and a crowd under a big screen
  // looking up at it. The facade's outward normal from the sign's facing.
  const stand = (cx: number, cz: number, nx: number, nz: number, k: number, spread: number, faceIn: boolean): void => {
    for (let i = 0; i < k; i++) {
      const out1 = 0.8 + r() * (SIDEWALK_M - 1.4);
      const along = (r() - 0.5) * spread;
      const x = cx + nx * out1 + nz * along;
      const z = cz + nz * out1 - nx * along;
      if (!onPavement(p.lot, x, z, 0.35)) continue;
      // Facing: toward the facade (a screen above), or each other round the group's middle.
      const a = faceIn ? Math.atan2(-nz, -nx) + (r() - 0.5) * 0.8 : r() * 2 * Math.PI;
      out.push({ x, z, dx: Math.cos(a), dz: Math.sin(a), length: 0, rate: 0, phase: r(), look: look() });
    }
  };
  const normal = (f: number): [number, number] => (f === 0 ? [1, 0] : f === 1 ? [-1, 0] : f === 2 ? [0, 1] : [0, -1]);
  for (const s of p.signs) {
    const [nx, nz] = normal(s.facing);
    if (s.style === 'screen' && s.w >= 6 && s.y < 90) {
      // A crowd under a big screen, 3–10 people.
      stand(s.x, s.z, nx, nz, 3 + Math.floor(r() * (4 + 6 * p.core)), Math.min(s.w, 14), true);
    } else if (s.y < 9 && r() < 0.15 + 0.45 * p.core) {
      // One to four under a shop's sign.
      stand(s.x, s.z, nx, nz, 1 + Math.floor(r() * 3.99), 3, false);
    }
  }
  return out;
}
