// Scenarios of the rolling sphere (`RollingBody` in world/rolling.ts) and of what the collision world offers it
// (`solidTag`, `setSolidVelocity`): stopping distance, slopes, bends of the base, bounces off walls, a corner, clutter, thin
// walls at top speed, seams between solids, an edge, a moving box, surface tags, rest, frame rates, save and restore,
// a fixed run with a fixed fingerprint, CPU time.
//
//   node tools/walk/check.ts rolling-     these scenarios alone

import { CollisionWorld, newSphereContacts } from '../../packages/wallhammer-web/src/world/collide.ts';
import type { BoxShape } from '../../packages/wallhammer-web/src/world/collide.ts';
import { DEFAULT_ROLLING_BODY, ROLLING_BODY_STATE_BYTES, RollingBody } from '../../packages/wallhammer-web/src/world/rolling.ts';
import type { RollingBodySetup } from '../../packages/wallhammer-web/src/world/rolling.ts';
import { f, meanMs, seeded, verdict } from './scenario.ts';
import type { Scenario } from './scenario.ts';

const HZ = 60;
const DEG = Math.PI / 180;
const R = DEFAULT_ROLLING_BODY.radiusM;
const G = DEFAULT_ROLLING_BODY.gravity;
/** The fingerprint of `rolling-fingerprint`; a browser or a server running the same code must print the same. */
const FINGERPRINT = 'f9eddd15';

function flat(): CollisionWorld {
  return new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
}

function sphere(w: CollisionWorld, setup?: Partial<RollingBodySetup>, x = 0, z = 0): RollingBody {
  const b = new RollingBody(w, setup);
  b.setDown(x, z);
  return b;
}

/** Steps until the body rests (at most `max`); returns the number of steps. */
function untilRest(b: RollingBody, max: number): number {
  let n = 0;
  while (!b.resting && n < max) {
    b.step();
    n++;
  }
  return n;
}

/** Kinetic energy of the way and of the rolling, plus height, per kilogram. */
function energy(b: RollingBody): number {
  return 0.5 * (1 + b.setup.inertiaShare) * b.speed * b.speed + b.setup.gravity * b.position[1]!;
}

/** Kinetic energy of the way alone, plus height, per kilogram. */
function wayEnergy(b: RollingBody): number {
  return 0.5 * b.speed * b.speed + b.setup.gravity * b.position[1]!;
}

/** Gap between a sphere and a turned box in x, z (negative: inside), worked out apart from the engine. */
function boxGap(b: RollingBody, box: BoxShape): number {
  const c = Math.cos(box.yawRad ?? 0), s = Math.sin(box.yawRad ?? 0);
  const dx = b.position[0]! - box.x, dz = b.position[2]! - box.z;
  const lx = Math.abs(dx * c - dz * s) - box.halfX;
  const lz = Math.abs(dx * s + dz * c) - box.halfZ;
  const out = Math.hypot(Math.max(lx, 0), Math.max(lz, 0));
  return (out > 0 ? out : Math.max(lx, lz)) - b.setup.radiusM;
}

function fnv(h: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193) >>> 0;
  return h;
}

const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A world with everything in it and a fixed run of launches over it: a wavy base (only + − × and floor), turned
 * walls, a cylinder, a low box, a slow patch and a box that slides to and fro. `each` is called after every step.
 */
function course(each?: (b: RollingBody) => void): { hash: number; body: RollingBody; rests: number } {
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
  const b = sphere(w, { resistanceAt: (tag) => (tag === 5 ? 3 : 0.6) }, -3, -3);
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
  return { hash, body: b, rests };
}

export const ROLLING_SCENARIOS: Scenario[] = [
  {
    name: 'rolling-stopping-distance',
    run() {
      let ok = true;
      const out: string[] = [];
      for (const [v, a] of [[1, 0.6], [4, 0.6], [7, 1.5], [12, 4]] as const) {
        const b = sphere(flat(), { rollingResistanceMps2: a });
        b.launch(v * 0.6, 0, v * 0.8);
        const n = untilRest(b, 3000);
        const d = Math.hypot(b.position[0]!, b.position[2]!);
        const want = (v * v) / (2 * a);
        const seconds = n / HZ;
        if (!(Math.abs(d - want) < 1e-3 && Math.abs(seconds - v / a) < 0.05 && b.resting && b.grounded && b.groundSolid === -1 && b.speed === 0 && Math.abs(b.position[1]! - R) < 1e-9)) ok = false;
        out.push(`${v} m/s at ${a} m/s²: ${f(d, 4)} m (want ${f(want, 4)}) in ${f(seconds, 2)} s`);
      }
      return verdict(ok, out.join('; '));
    },
  },
  {
    name: 'rolling-slope',
    run() {
      // The plane falls toward (+0.6, −0.8); a full sphere gains 5/7 of g·sin less the resistance × cos.
      let ok = true;
      const out: string[] = [];
      for (const deg of [10, 30, 55]) {
        const t = Math.tan(deg * DEG);
        const b = sphere(new CollisionWorld({ heightAt: (x, z) => -t * (0.6 * x - 0.8 * z) }));
        const y0 = b.position[1]!;
        for (let i = 0; i < HZ; i++) b.step();
        const want = (G * Math.sin(deg * DEG)) / 1.4 - 0.6 * Math.cos(deg * DEG);
        const dir = (b.velocity[0]! * 0.6 - b.velocity[2]! * 0.8) / Math.hypot(b.velocity[0]!, b.velocity[2]!);
        const over = (b.position[1]! + t * (0.6 * b.position[0]! - 0.8 * b.position[2]!)) * Math.cos(deg * DEG) - R;
        if (!(Math.abs(b.speed - want) < 1e-6 && dir > 1 - 1e-9 && Math.abs(over) < 1e-9 && b.position[1]! < y0 && b.grounded)) ok = false;
        out.push(`${deg}°: ${f(b.speed, 4)} m/s after 1 s (want ${f(want, 4)}), off the plane by ${over.toExponential(1)} m`);
      }
      // The limit: g·tan / 1.4 = resistance.
      const limit = Math.atan((0.6 * 1.4) / G) / DEG;
      const at = (deg: number): RollingBody => {
        const t = Math.tan(deg * DEG);
        const b = sphere(new CollisionWorld({ heightAt: (x) => -t * x }));
        for (let i = 0; i < 5 * HZ; i++) b.step();
        return b;
      };
      const held = at(limit * 0.97), gone = at(limit * 1.03);
      if (!(held.resting && Math.abs(held.position[0]!) < 1e-2 && !gone.resting && gone.position[0]! > 0.1)) ok = false;
      out.push(`limit ${f(limit, 2)}°: 3 % under it rests ${held.resting}, 3 % over it rolls ${f(gone.position[0]!, 2)} m in 5 s`);
      return verdict(ok, out.join('; '));
    },
  },
  {
    name: 'rolling-bends',
    run() {
      // A bowl without resistance keeps its energy; a crest is left only above the speed gravity can hold.
      const bowl = new CollisionWorld({ heightAt: (x, z) => 0.25 * (x * x + z * z) });
      const b = sphere(bowl, { rollingResistanceMps2: 0 }, 1.5, 0);
      b.launch(0, 0, 0.8);
      const e0 = energy(b);
      let lo = Infinity, hi = -Infinity, air = 0;
      for (let i = 0; i < 20 * HZ; i++) {
        b.step();
        const e = energy(b);
        lo = Math.min(lo, e);
        hi = Math.max(hi, e);
        if (!b.grounded) air++;
      }
      // Crest y = −x²/4: radius of curvature 2 m under the sphere, 2.1 m at its centre; it lifts off above √(g·2) at the top.
      const crest = (v: number): number => {
        const c = sphere(new CollisionWorld({ heightAt: (x) => -0.25 * x * x }), { rollingResistanceMps2: 0 });
        c.launch(v, 0, 0);
        let first = 0;
        for (let i = 0; i < 6; i++) {
          c.step();
          if (!c.grounded) first++;
        }
        return first;
      };
      const vMax = Math.sqrt(G * 2.1);
      const slow = crest(0.8 * vMax), fast = crest(1.2 * vMax);
      const ok = air === 0 && lo > e0 * 0.97 && hi < e0 * 1.0001 && slow === 0 && fast >= 5;
      return verdict(ok, `bowl for 20 s without resistance: energy ${f(lo / e0, 4)} to ${f(hi / e0, 4)} of the start, ${air} steps in the air; crest (limit ${f(vMax, 2)} m/s): at 80 % ${slow} of 6 steps in the air, at 120 % ${fast}`);
    },
  },
  {
    name: 'rolling-wall-bounce',
    run() {
      let ok = true;
      const out: string[] = [];
      const still = { rollingResistanceMps2: 0, impactFriction: 0 };
      const e = DEFAULT_ROLLING_BODY.restitution;
      // Head-on and at 45° against a wall across +x, straight and turned with the wall by 25°; box and cylinder.
      for (const yaw of [0, 25 * DEG]) {
        for (const angle of [0, 45 * DEG]) {
          const w = flat();
          const nx = Math.cos(yaw), nz = -Math.sin(yaw);
          const box: BoxShape = { x: nx * 2, z: nz * 2, halfX: 0.2, halfZ: 6, yawRad: yaw, minY: 0, maxY: 1 };
          const id = w.addBox(box);
          const b = sphere(w, still);
          const vn = 5 * Math.cos(angle), vt = 5 * Math.sin(angle);
          b.launch(nx * vn - nz * vt, 0, nz * vn + nx * vt);
          let gap = Infinity, impact = 0, solid = -2;
          for (let i = 0; i < HZ; i++) {
            b.step();
            gap = Math.min(gap, boxGap(b, box));
            if (b.impactSpeed > impact) {
              impact = b.impactSpeed;
              solid = b.impactSolid;
            }
          }
          const n = b.velocity[0]! * nx + b.velocity[2]! * nz;
          const t = -b.velocity[0]! * nz + b.velocity[2]! * nx;
          if (!(Math.abs(n + e * vn) < 1e-6 && Math.abs(t - vt) < 1e-6 && gap > -1e-5 && Math.abs(impact - vn) < 1e-6 && solid === id)) ok = false;
          out.push(`wall at ${f(yaw / DEG, 0)}°, hit at ${f(angle / DEG, 0)}°: ${f(vn, 2)} → ${f(-n, 4)} m/s across (want ${f(e * vn, 4)}), ${f(t, 4)} along (want ${f(vt, 4)})`);
        }
      }
      const w = flat();
      w.addCylinder(2, 0, 0.5, 0, 1);
      const b = sphere(w, still);
      b.launch(5, 0, 0);
      for (let i = 0; i < HZ; i++) b.step();
      if (!(Math.abs(b.velocity[0]! + e * 5) < 1e-6 && Math.abs(b.velocity[2]!) < 1e-9)) ok = false;
      out.push(`cylinder head-on: ${f(-b.velocity[0]!, 4)} m/s back`);
      // Friction takes speed along the wall, never more than 2/7 of it.
      const w2 = flat();
      w2.addBox({ x: 2, z: 0, halfX: 0.2, halfZ: 9, minY: 0, maxY: 1 });
      const r = sphere(w2, { rollingResistanceMps2: 0, impactFriction: 0.1 });
      r.launch(3, 0, 4);
      for (let i = 0; i < HZ; i++) r.step();
      const wantT = 4 - 0.1 * 3 * (1 + e);
      if (!(Math.abs(r.velocity[2]! - wantT) < 1e-6)) ok = false;
      out.push(`friction 0.1: 4 → ${f(r.velocity[2]!, 4)} m/s along the wall (want ${f(wantT, 4)})`);
      return verdict(ok, out.join('; '));
    },
  },
  {
    name: 'rolling-corner',
    run() {
      // Into corners of 90°, 60° and 30° between two boxes, from many directions.
      let ok = true;
      const out: string[] = [];
      for (const deg of [90, 60, 30]) {
        let worstGap = Infinity, grew = 0, rested = 0, flips = 0, runs = 0;
        for (let q = 0; q < 24; q++) {
          const w = flat();
          // The corner's tip at the origin, its middle line along +x.
          const boxes: BoxShape[] = [];
          for (const side of [-1, 1]) {
            const a = (side * deg * DEG) / 2;
            const dx = Math.cos(a), dz = Math.sin(a);
            // Outward from the middle line.
            const ox = -dz * side, oz = dx * side;
            boxes.push({ x: dx * 3 + ox * 0.25, z: dz * 3 + oz * 0.25, halfX: 3.5, halfZ: 0.25, yawRad: -a, minY: 0, maxY: 1 });
          }
          for (const box of boxes) w.addBox(box);
          const b = sphere(w, {}, 1.5, 0);
          const a = Math.PI + (q - 11.5) * 0.04;
          const v = 2 + q * 0.5;
          b.launch(v * Math.cos(a), 0, v * Math.sin(a));
          let e = energy(b);
          let px = b.velocity[0]!, pz = b.velocity[2]!;
          for (let i = 0; i < 30 * HZ && !b.resting; i++) {
            b.step();
            const now = energy(b);
            if (now > e + 1e-9) grew++;
            e = now;
            for (const box of boxes) worstGap = Math.min(worstGap, boxGap(b, box));
            // Turned back without an impact: jitter.
            if (b.impactSpeed === 0 && px * b.velocity[0]! + pz * b.velocity[2]! < 0) flips++;
            px = b.velocity[0]!;
            pz = b.velocity[2]!;
          }
          runs++;
          if (b.resting) rested++;
        }
        if (!(worstGap > -1e-5 && grew === 0 && rested === runs && flips === 0)) ok = false;
        out.push(`${deg}°: ${rested} of ${runs} rest, deepest overlap ${(-Math.min(worstGap, 0)).toExponential(1)} m, energy grew in ${grew} steps, ${flips} reversals without an impact`);
      }
      // Pressed into a corner by a slope: rests there and does not move again.
      const w = new CollisionWorld({ heightAt: (x, z) => 0.3 * x + 0.2 * z });
      w.addBox({ x: -1, z: 0, halfX: 0.2, halfZ: 3, minY: -3, maxY: 3 });
      w.addBox({ x: 0, z: -1, halfX: 3, halfZ: 0.2, minY: -3, maxY: 3 });
      const b = sphere(w, {}, 1, 1);
      const n = untilRest(b, 30 * HZ);
      const at = b.saveState();
      for (let i = 0; i < 100; i++) b.step();
      const moved = Math.hypot(b.position[0]! + 0.7, b.position[2]! + 0.7);
      const kept = equal(at.slice(8, 32), b.saveState().slice(8, 32));
      if (!(b.resting && moved < 1e-5 && kept)) ok = false;
      out.push(`down a slope into a corner: rests after ${f(n / HZ, 1)} s, ${moved.toExponential(1)} m off the corner, stays bit-equal ${kept}`);
      return verdict(ok, out.join('; '));
    },
  },
  {
    name: 'rolling-clutter',
    run() {
      // Random boxes and cylinders, low and high, in a walled yard on a slope: every shot ends at rest, and no step
      // leaves the sphere inside anything.
      const touching = newSphereContacts(16);
      let runs = 0, rested = 0, inside = 0, out = 0, longest = 0;
      for (let seed = 1; seed <= 24; seed++) {
        const radiusM = seed % 2 === 0 ? 0.02 : 0.1;
        const rnd = seeded(seed);
        const base = (x: number, z: number): number => 0.15 * x + 0.05 * z;
        const w = new CollisionWorld({ heightAt: base });
        for (const [x, z, halfX, halfZ] of [[0, -3.1, 3.2, 0.1], [0, 3.1, 3.2, 0.1], [-3.1, 0, 0.1, 3.2], [3.1, 0, 0.1, 3.2]] as const) w.addBox({ x, z, halfX, halfZ, minY: -3, maxY: 30 });
        for (let i = 0; i < 12; i++) {
          const x = rnd() * 5 - 2.5, z = rnd() * 5 - 2.5, y = base(x, z);
          const maxY = y + (rnd() < 0.5 ? radiusM * 2 * rnd() : 1);
          if (i % 3 === 0) w.addCylinder(x, z, 0.05 + rnd() * 0.3, y - 2, maxY);
          else w.addBox({ x, z, halfX: 0.05 + rnd() * 0.6, halfZ: 0.02 + rnd() * 0.3, yawRad: rnd() * 6, minY: y - 2, maxY });
        }
        const b = sphere(w, { radiusM }, rnd() * 4 - 2, rnd() * 4 - 2);
        for (let shot = 0; shot < 3; shot++) {
          b.launch(rnd() * 20 - 10, rnd() < 0.3 ? rnd() * 5 : 0, rnd() * 20 - 10);
          let n = 0;
          for (; n < 30 * HZ && !b.resting; n++) {
            b.step();
            const p = b.position;
            w.sphereContacts(p[0]!, p[1]!, p[2]!, radiusM, touching);
            for (let k = 0; k < touching.count; k++) if (touching.depth[k]! > 1e-5) inside++;
            if (!(Math.abs(p[0]!) < 3 && Math.abs(p[2]!) < 3)) out++;
          }
          runs++;
          if (b.resting) rested++;
          longest = Math.max(longest, n);
        }
      }
      return verdict(rested === runs && inside === 0 && out === 0, `${rested} of ${runs} shots end at rest (the longest after ${f(longest / HZ, 1)} s), ${inside} contacts deeper than 0.01 mm after a step, ${out} steps outside the yard`);
    },
  },
  {
    name: 'rolling-thin-wall-top-speed',
    run() {
      // Walls 4 mm thick, straight and turned, hit at the highest speed any setup allows, from many phases of a step.
      let through = 0, runs = 0, hits = 0;
      for (const radiusM of [0.02, 0.1]) {
        const top = 32 * radiusM * HZ;
        for (const maxSpeedMps of [20, 1000]) {
          for (let q = 0; q < 60; q++) {
            const w = flat();
            const yaw = (q % 5) * 0.25;
            w.addBox({ x: 3, z: 0, halfX: 0.002, halfZ: 40, yawRad: yaw, minY: 0, maxY: 50 });
            const b = sphere(w, { radiusM, maxSpeedMps, rollingResistanceMps2: 0 });
            b.teleport(-q * 0.037, radiusM, 0);
            const v = Math.min(maxSpeedMps, top);
            b.launch(v, 0, v * 0.1);
            const nx = Math.cos(yaw), nz = -Math.sin(yaw);
            for (let i = 0; i < 40; i++) {
              b.step();
              if ((b.position[0]! - 3) * nx + b.position[2]! * nz > 0) through++;
              if (b.impactSolid === 0) hits++;
            }
            runs++;
          }
        }
      }
      return verdict(through === 0 && hits >= runs, `${runs} shots at 20 m/s and at the cap (${32 * 0.02 * HZ} and ${32 * 0.1 * HZ} m/s) at a 4 mm wall: ${through} steps beyond it, ${hits} impacts`);
    },
  },
  {
    name: 'rolling-seams',
    run() {
      // Along a wall and over a deck, each made of many boxes end to end: no bump at a seam.
      const w = flat();
      for (let i = 0; i < 40; i++) {
        w.addBox({ x: i * 0.5, z: 0, halfX: 0.25, halfZ: 1, minY: -1, maxY: 0.5 });
        w.addBox({ x: i * 0.5, z: -1.2, halfX: 0.25, halfZ: 0.2, minY: 0, maxY: 2 });
      }
      const b = new RollingBody(w, { rollingResistanceMps2: 0, impactFriction: 0 });
      b.teleport(0, 0.5 + R, -1 + R);
      b.launch(6, 0, -0.05);
      let up = 0, side = 0, air = 0;
      for (let i = 0; i < 170; i++) {
        b.step();
        up = Math.max(up, Math.abs(b.position[1]! - 0.5 - R));
        side = Math.max(side, Math.abs(b.position[2]! + 1 - R));
        if (!b.grounded) air++;
      }
      const ok = up < 1e-4 && side < 1e-3 && air === 0 && Math.abs(b.speed - 6) < 0.01;
      return verdict(ok, `17 m over 34 seams: ${up.toExponential(1)} m up, ${side.toExponential(1)} m off the wall, ${air} steps in the air, ${f(b.speed, 4)} of 6 m/s`);
    },
  },
  {
    name: 'rolling-edge',
    run() {
      // Off a box 1 m high at 3 m/s: a parabola, a landing, and on.
      const w = flat();
      const id = w.addBox({ x: -2, z: 0, halfX: 2, halfZ: 1, minY: 0, maxY: 1 });
      const b = sphere(w, { rollingResistanceMps2: 0, impactFriction: 0 }, -1, 0);
      const onTop = Math.abs(b.position[1]! - 1 - R) < 1e-9;
      b.launch(3, 0, 0);
      let e = wayEnergy(b), grew = 0, first = 0, landing = 0, off = 0;
      let carried = false;
      for (let i = 0; i < 3 * HZ; i++) {
        b.step();
        if (i === 5) carried = b.grounded && b.groundSolid === id;
        const now = wayEnergy(b);
        if (now > e + 1e-6) grew++;
        e = now;
        if (!first && !b.grounded) off = b.position[0]!;
        if (!first && !b.grounded) first = i;
        if (!landing && b.impactSolid === -1) landing = b.impactSpeed;
      }
      const wantLanding = Math.sqrt(2 * G * 1);
      const ok = onTop && carried && off < 0.06 && Math.abs(landing - wantLanding) < 0.02 && b.grounded && b.groundSolid === -1 && Math.abs(b.velocity[0]! - 3) < 0.03 && Math.abs(b.position[1]! - R) < 1e-6 && grew === 0;
      // Slowly over the edge: it rolls round it and does not hang.
      const s = sphere(w, { rollingResistanceMps2: 0.05 }, -0.1, 0);
      s.launch(0.3, 0, 0);
      const n = untilRest(s, 60 * HZ);
      const down = Math.abs(s.position[1]! - R) < 1e-6 && s.position[0]! > R;
      return verdict(ok && down && s.resting, `off a 1 m box at 3 m/s: in the air from x ${f(off, 3)}, lands at ${f(landing, 3)} m/s (want ${f(wantLanding, 3)}), goes on at ${f(b.velocity[0]!, 3)} m/s, energy grew in ${grew} steps; at 0.3 m/s it falls off and rests at x ${f(s.position[0]!, 2)} after ${f(n / HZ, 1)} s`);
    },
  },
  {
    name: 'rolling-moving-box',
    run() {
      let ok = true;
      const out: string[] = [];
      // A box sweeping along +x at 1 to 5 m/s (5 m/s is 83 % of a radius per step) into a resting sphere.
      for (const [v, e, yaw] of [[1, 0, 0], [2, 0.6, 0], [5, 0, 0], [5, 0.6, 0.5], [0.1, 0.6, 0]] as const) {
        const w = flat();
        const box: BoxShape = { x: -1, z: 0, halfX: 0.1, halfZ: 1, yawRad: yaw, minY: 0, maxY: 1 };
        const id = w.addBox(box);
        const b = sphere(w, { restitution: e, impactFriction: 0 });
        b.step();
        const wasResting = b.resting;
        w.setSolidVelocity(id, v, 0, 0);
        let gap = Infinity, first = 0;
        const steps = Math.ceil((1.5 / v) * HZ);
        for (let i = 0; i < steps; i++) {
          box.x += v / HZ;
          w.setBox(id, box);
          b.step();
          gap = Math.min(gap, boxGap(b, box));
          if (!first && b.speed > 0) first = b.speed;
        }
        const c = Math.cos(yaw);
        const share = v * c > DEFAULT_ROLLING_BODY.bounceSpeedMps ? 1 + e : 1;
        const want = v * c * share;
        if (!(wasResting && gap > -1e-5 && Math.abs(first - want) < 0.02 && b.position[0]! > 0.2)) ok = false;
        out.push(`${v} m/s, restitution ${e}, turned ${f(yaw, 1)}: sphere at ${f(first, 3)} m/s (want ${f(want, 3)}), deepest overlap ${(-Math.min(gap, 0)).toExponential(1)} m`);
      }
      // A thin box to and fro across a sphere shot at it: never through it.
      const w = flat();
      const box: BoxShape = { x: 0, z: 0, halfX: 0.01, halfZ: 5, minY: 0, maxY: 1 };
      const id = w.addBox(box);
      let through = 0;
      for (let q = 0; q < 40; q++) {
        const b = sphere(w, {}, 1.5, 0);
        b.launch(-2 - q * 0.4, 0, 0);
        for (let i = 0; i < 2 * HZ; i++) {
          const v = i % 40 < 20 ? 4 : -4;
          box.x += v / HZ;
          w.setBox(id, box);
          w.setSolidVelocity(id, v, 0, 0);
          b.step();
          if (b.position[0]! < box.x) through++;
        }
      }
      if (through > 0) ok = false;
      out.push(`40 shots at a 2 cm box moving to and fro at 4 m/s: ${through} steps behind it`);
      // Pinched against a thin wall by a box that goes on through both and comes back: never beyond the wall.
      let beyond = 0, fastest = 0, left = 0;
      for (const v of [0.5, 1, 4]) {
        for (const halfX of [0.2, 0.03]) {
          for (const first of [true, false]) {
            const p = flat();
            const wall = { x: 0.5, z: 0, halfX: 0.02, halfZ: 3, minY: 0, maxY: 3 };
            if (first) p.addBox(wall);
            const press: BoxShape = { x: -0.5, z: 0, halfX, halfZ: 3, minY: 0, maxY: 3 };
            const pid = p.addBox(press);
            if (!first) p.addBox(wall);
            const b = sphere(p);
            const n = Math.round((1 / v) * HZ);
            for (let i = 0; i < 2 * n; i++) {
              const u = i < n ? v : -v;
              press.x += u / HZ;
              p.setBox(pid, press);
              p.setSolidVelocity(pid, u, 0, 0);
              b.step();
              if (!(b.position[0]! < 0.48 - R + 1e-4)) beyond++;
              fastest = Math.max(fastest, b.speed / v);
            }
            p.setSolidVelocity(pid, 0, 0, 0);
            untilRest(b, 30 * HZ);
            if (b.resting) left++;
          }
        }
      }
      if (beyond > 0 || left !== 12 || fastest > 3.3) ok = false;
      out.push(`pinched against a 4 cm wall by a box that goes through it and back, 12 ways: ${beyond} steps in or beyond the wall, at most ${f(fastest, 2)} × the box's speed, ${left} rest after it`);
      return verdict(ok, out.join('; '));
    },
  },
  {
    name: 'rolling-carried-and-woken',
    run() {
      // On a box that slides, the sphere takes its speed; a resting one is woken by its support or a wall going away.
      const w = flat();
      const box: BoxShape = { x: 0, z: 0, halfX: 1, halfZ: 1, minY: 0, maxY: 0.5 };
      const id = w.addBox({ ...box, tag: 9 });
      const b = sphere(w, { rollingResistanceMps2: 2 }, -0.5, 0);
      b.step();
      const tagged = b.resting && b.groundTag === 9 && b.groundSolid === id && w.solidTag(id) === 9 && w.solidTag(99) === -1;
      w.setSolidVelocity(id, 1, 0, 0);
      for (let i = 0; i < 2 * HZ; i++) {
        box.x += 1 / HZ;
        w.setBox(id, box);
        b.step();
      }
      const taken = Math.abs(b.velocity[0]! - 1) < 1e-9 && b.grounded;
      w.setSolidVelocity(id, 0, 0, 0);
      untilRest(b, 600);
      const again = b.resting;
      w.remove(id);
      const gone = w.solidTag(id) === -1 && w.solidVelocity(id, [1, 1, 1]).every((x) => x === 0);
      untilRest(b, 1);
      b.step();
      const fell = !b.resting && !b.grounded && b.groundTag === -1;
      untilRest(b, 600);
      const s = new CollisionWorld({ heightAt: (x) => 0.3 * x });
      const wall = s.addBox({ x: -1, z: 0, halfX: 0.2, halfZ: 3, minY: -3, maxY: 3 });
      const l = sphere(s);
      untilRest(l, 1200);
      const leant = l.resting;
      s.remove(wall);
      for (let i = 0; i < 30; i++) l.step();
      const left = l.velocity[0]! < -0.5;
      const ok = tagged && taken && again && gone && fell && b.resting && leant && left;
      return verdict(ok, `on a sliding box ${f(b.velocity[0]!, 1)}, takes its 1 m/s ${taken}, rests when it stops ${again}, falls when it is removed ${fell} and rests on the base ${b.resting}; leaning on a wall down a slope rests ${leant}, rolls on without the wall ${left}`);
    },
  },
  {
    name: 'rolling-surface-tags',
    run() {
      const w = new CollisionWorld({ heightAt: () => 0, baseTagAt: (x) => (x >= 2 && x < 4 ? 5 : 1) });
      const slow = { resistanceAt: (tag: number) => (tag === 5 ? 4 : 0.5) };
      const b = sphere(w, slow);
      b.launch(3, 0, 0);
      untilRest(b, 3000);
      // 9 = 2·0.5·2 + 2·4·d.
      const want = 2 + (9 - 2) / 8;
      const plain = sphere(w, { rollingResistanceMps2: 0.5 });
      plain.launch(3, 0, 0);
      untilRest(plain, 3000);
      const past = sphere(w, slow);
      past.launch(5, 0, 0);
      untilRest(past, 3000);
      // 25 = 2 + 16 + 2·0.5·d.
      const wantPast = 4 + 7;
      const ok = Math.abs(b.position[0]! - want) < 0.03 && b.groundTag === 5 && Math.abs(plain.position[0]! - 9) < 1e-3 && Math.abs(past.position[0]! - wantPast) < 0.25 && past.groundTag === 1;
      return verdict(ok, `3 m/s into a slow patch at 2 m stops at ${f(b.position[0]!, 3)} m (want ${f(want, 3)}), without the tag at ${f(plain.position[0]!, 3)} m (want 9); 5 m/s crosses the patch and stops at ${f(past.position[0]!, 3)} m (want ${wantPast})`);
    },
  },
  {
    name: 'rolling-drop-comes-to-rest',
    run() {
      // Drops with bounces: height of the first bounce, and an end.
      let ok = true;
      const out: string[] = [];
      for (const e of [0, 0.3, 0.8]) {
        const b = new RollingBody(flat(), { baseRestitution: e });
        b.teleport(0, 1 + R, 0);
        let landed = false, peak = 0, grew = 0, was = wayEnergy(b);
        let n = 0;
        for (; n < 30 * HZ && !b.resting; n++) {
          b.step();
          const now = wayEnergy(b);
          if (now > was + 1e-6) grew++;
          was = now;
          if (b.impactSpeed > 0) {
            if (landed) break;
            landed = true;
          } else if (landed) peak = Math.max(peak, b.position[1]! - R);
        }
        n += untilRest(b, 30 * HZ);
        if (!(Math.abs(peak - e * e) < 0.01 && grew === 0 && b.resting && Math.abs(b.position[1]! - R) < 1e-5)) ok = false;
        out.push(`restitution ${e}: from 1 m back to ${f(peak, 3)} m (want ${f(e * e, 3)}), rests after ${f(n / HZ, 1)} s, energy grew in ${grew} steps`);
      }
      return verdict(ok, out.join('; '));
    },
  },
  {
    name: 'rolling-frame-rate-independent',
    run() {
      const runs: Uint8Array[] = [];
      const counts: number[] = [];
      for (const fps of [30, 60, 144]) {
        const w = flat();
        w.addBox({ x: 3, z: 0, halfX: 0.3, halfZ: 2, yawRad: 0.3, minY: 0, maxY: 1 });
        const box: BoxShape = { x: -2, z: 0, halfX: 0.2, halfZ: 2, minY: 0, maxY: 1 };
        const id = w.addBox(box);
        w.setSolidVelocity(id, 1, 0, 0);
        const b = sphere(w);
        b.launch(6, 2, 0.5);
        const hooks = {
          beforeStep: (): void => {
            box.x += 1 / HZ;
            w.setBox(id, box);
          },
        };
        let steps = 0;
        for (let k = 0; k < 2 * fps; k++) steps += b.advance(1 / fps, hooks);
        counts.push(steps);
        runs.push(b.saveState().slice(8, 13 * 8));
      }
      const same = runs.every((r) => equal(r, runs[0]!));
      return verdict(counts.every((c) => c === 120) && same, `steps ${counts.join(', ')} (120) at 30, 60 and 144 frames/s; position, velocity and normal bit-equal: ${same}`);
    },
  },
  {
    name: 'rolling-save-restore',
    run() {
      const w = new CollisionWorld({ heightAt: (x, z) => 0.05 * (x * x + z * z) });
      w.addBox({ x: 1.5, z: 0, halfX: 0.1, halfZ: 1, yawRad: 0.4, minY: -1, maxY: 2 });
      const start = sphere(w, {}, -2, 0.3);
      start.launch(5, 1, 0.4);
      let ok = true;
      let resting = 0;
      // From every 7th step on, up to the rest and beyond.
      for (let i = 0; i < 700; i++) {
        start.step();
        if (i % 7 !== 0) continue;
        const saved = start.saveState();
        const a = new RollingBody(w), b = new RollingBody(w);
        a.loadState(saved);
        b.loadState(saved);
        if (a.resting) resting++;
        if (!equal(a.saveState(), saved)) ok = false;
        for (let k = 0; k < 20; k++) a.step();
        for (let k = 0; k < 10; k++) b.step();
        const mid = b.saveState(new Uint8Array(ROLLING_BODY_STATE_BYTES + 8), 8);
        b.loadState(mid, 8);
        for (let k = 0; k < 10; k++) b.step();
        if (!equal(a.saveState(), b.saveState())) ok = false;
      }
      let refused = 0;
      for (const bad of [() => start.loadState(new Uint8Array(8)), () => start.loadState(new Uint8Array(ROLLING_BODY_STATE_BYTES)), () => start.simState('r', { hz: 20 })]) {
        try {
          bad();
        } catch {
          refused++;
        }
      }
      const bytes = new Uint8Array(ROLLING_BODY_STATE_BYTES);
      const part = start.simState('r', { hz: 60 });
      part.save({ bytes: (a) => bytes.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) });
      const viaSim = equal(bytes, start.saveState());
      return verdict(ok && refused === 3 && viaSim && resting > 0 && resting < 100, `100 saves (${resting} of them at rest) restored and run on bit-equal: ${ok}; bad states and a wrong rate refused ${refused} of 3; simState writes the same bytes ${viaSim}; ${ROLLING_BODY_STATE_BYTES} bytes`);
    },
  },
  {
    name: 'rolling-fingerprint',
    run() {
      const a = course();
      // The drawn turning changed and drawn all the time: no influence.
      const pose = new Float64Array(12);
      let lowest = Infinity, unit = 0, fast = 0;
      const b = course((x) => {
        x.orientation[0] = 0.6;
        x.orientation[3] = 0.8;
        x.renderMatrix(pose, 0.3);
        unit = Math.max(unit, Math.abs(Math.hypot(pose[0]!, pose[1]!, pose[2]!) - 1));
        lowest = Math.min(lowest, x.position[1]!);
        fast = Math.max(fast, x.speed);
      });
      const print = a.hash.toString(16).padStart(8, '0');
      const p = a.body.position;
      const inside = Math.abs(p[0]!) < 4 && Math.abs(p[2]!) < 4;
      const ok = a.hash === b.hash && print === FINGERPRINT && inside && unit < 1e-6 && lowest > R - 1e-6 && fast <= DEFAULT_ROLLING_BODY.maxSpeedMps + 1e-9;
      return verdict(ok, `fingerprint ${print} (want ${FINGERPRINT}) after 8 launches and ${a.body.steps} steps, ${a.rests} ended at rest; same with the drawn turning changed ${a.hash === b.hash}; ends at ${f(p[0]!, 6)}, ${f(p[1]!, 6)}, ${f(p[2]!, 6)}`);
    },
  },
  {
    name: 'rolling-spin',
    run() {
      // One circumference turns the drawn sphere once about the axis across its way; half of it upside down.
      const b = sphere(flat(), { rollingResistanceMps2: 0 });
      b.launch(1, 0, 0);
      const pose = new Float64Array(12);
      const steps = Math.round(Math.PI * R * HZ);
      for (let i = 0; i < steps; i++) b.step();
      b.renderMatrix(pose, 1);
      const turned = b.position[0]! / R;
      // Rolling toward +x turns the top toward +x.
      const ok = Math.abs(pose[3]! - Math.sin(turned)) < 1e-9 && Math.abs(pose[4]! - Math.cos(turned)) < 1e-9 && pose[9] === b.position[0];
      return verdict(ok, `after ${f(b.position[0]!, 4)} m its up axis points to (${f(pose[3]!, 4)}, ${f(pose[4]!, 4)}), want (${f(Math.sin(turned), 4)}, ${f(Math.cos(turned), 4)})`);
    },
  },
  {
    name: 'rolling-step-cpu',
    kind: 'timing',
    run() {
      const w = new CollisionWorld({ heightAt: (x, z) => 0.1 * Math.sin(x * 0.5) * Math.cos(z * 0.5) });
      const rnd = seeded(3);
      for (let i = 0; i < 2000; i++) w.addBox({ x: (rnd() - 0.5) * 80, z: (rnd() - 0.5) * 80, halfX: 0.1 + rnd(), halfZ: 0.1, yawRad: rnd() * 3, minY: -1, maxY: 1 });
      const b = sphere(w, { radiusM: 0.05 });
      let k = 0;
      const ms = meanMs(5000, () => {
        if (k++ % 60 === 0) {
          b.setDown(0, 0);
          b.launch(rnd() * 16 - 8, 0, rnd() * 16 - 8);
        }
        b.step();
      });
      return verdict(ms * 1000 < 50, `${f(ms * 1000, 2)} µs per step at up to 11 m/s with a radius of 5 cm among 2,000 solids (target 50 µs)`);
    },
  },
];
