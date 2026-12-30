// A fixed run of launches whose hash must come out the same in every JavaScript engine: the page prints it, and
// `tools/walk/rolling-scenarios.ts` (scenario `rolling-fingerprint`) holds the value Node gives. No drawing, no page.

import { CollisionWorld, RollingBody } from 'wallhammer-web/world';
import type { BoxShape } from 'wallhammer-web/world';

const HZ = 60;

export interface FixedRun {
  /** The hash of the states along the run: eight hexadecimal digits. */
  fingerprint: string;
  body: RollingBody;
  /** Launches of the run, and how many of them ended at rest. */
  launches: number;
  rests: number;
}

function fnv(h: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193) >>> 0;
  return h;
}

/**
 * A world with everything in it and a fixed run of launches over it: a wavy base (only + − × and floor), turned
 * walls, a cylinder, a low box, a slow patch and a box that slides to and fro. `each` is called after every step.
 */
export function fixedRun(each?: (b: RollingBody) => void): FixedRun {
  const wave = (u: number): number => {
    const t = u - Math.floor(u);
    return 16 * t * t * (1 - t) * (1 - t);
  };
  const w = new CollisionWorld({ heightAt: (x, z) => 0.12 * wave(x * 0.25) * wave(z * 0.2 + 0.3), baseTagAt: (x, z) => (x > 1 && z > 1 ? 5 : 0) });
  for (const [x, z, halfX, halfZ] of [[0, -4, 4, 0.1], [0, 4, 4, 0.1], [-4, 0, 0.1, 4], [4, 0, 0.1, 4]] as const) w.addBox({ x, z, halfX, halfZ, minY: -1, maxY: 1 });
  w.addBox({ x: 1.5, z: -1.5, halfX: 0.8, halfZ: 0.05, yawRad: 0.6, minY: -1, maxY: 1 });
  w.addCylinder(-1.5, 1.2, 0.3, -1, 1);
  w.addBox({ x: -2, z: -2, halfX: 0.5, halfZ: 0.4, yawRad: -0.3, minY: -1, maxY: 0.2 });
  const box: BoxShape = { x: 0, z: 2.5, halfX: 0.4, halfZ: 0.08, yawRad: 0, minY: -1, maxY: 1 };
  const slider = w.addBox({ ...box });
  const b = new RollingBody(w, { resistanceAt: (tag) => (tag === 5 ? 3 : 0.6) });
  b.setDown(-3, -3);
  let hash = 0x811c9dc5;
  let rests = 0;
  const shots = [[6, 0, 1], [-3, 0, 7], [9, 0, -4], [2, 3, 2], [-8, 0, -8], [0, 0, 20], [5, 1, -3], [-1, 0, 4]] as const;
  for (const [vx, vy, vz] of shots) {
    b.launch(vx, vy, vz);
    for (let i = 0; i < 6 * HZ; i++) {
      const k = b.steps % 240;
      const v = k < 120 ? 1 : -1;
      box.x += v / HZ;
      w.setBox(slider, box);
      w.setSolidVelocity(slider, v, 0, 0);
      b.step();
      each?.(b);
      if (i % 30 === 0) hash = fnv(hash, b.saveState());
    }
    if (b.resting) rests++;
    hash = fnv(hash, b.saveState());
  }
  return { fingerprint: hash.toString(16).padStart(8, '0'), body: b, launches: shots.length, rests };
}
