// Scenarios of the wheeled body's moving surfaces, torques, contact state, sign conventions and sleeping states
// (`WheeledBody` in world/wheeled.ts) and of the collision world's box tests it uses (`anySolidIn`, `solidBoundsIn`,
// `baseBelow`): a body parked and driving on a box that slides sideways, forward and up; a wall that moves into a
// hull; a torque and an angular impulse in the air; what a step met (a landing on the wheels, on the roof, a wall, a suspension at the end of its travel);
// which way yaw, steer and the body's axes turn; a sleeping body saved and restored; states of the earlier formats;
// a fixed run with a fixed fingerprint.
//
//   node tools/walk/check.ts wheeled-     the wheeled scenarios alone

import { hashBytes } from '../../packages/wallhammer-web/src/sim/bytes.ts';
import { CollisionWorld } from '../../packages/wallhammer-web/src/world/collide.ts';
import type { BoxShape } from '../../packages/wallhammer-web/src/world/collide.ts';
import { WheeledBody, WheeledGroup, newWheeledIntent } from '../../packages/wallhammer-web/src/world/wheeled.ts';
import type { WheeledBodySetup, WheeledIntent } from '../../packages/wallhammer-web/src/world/wheeled.ts';
import { f, seeded, verdict } from './scenario.ts';
import type { Scenario } from './scenario.ts';
import { earlierFormat } from './wheeled-load-scenarios.ts';

const HZ = 60;
const DT = 1 / HZ;
/**
 * The fingerprint of `wheeled-fingerprint`: the run uses nothing newer than 0.18.0, whose code gives the same value,
 * and a browser or a server running the same code must print the same.
 */
const FINGERPRINT = '1694a1f9c6d9412e';

function intent(throttle = 0, steer = 0, brake = 0, handbrake = false): WheeledIntent {
  const i = newWheeledIntent();
  i.throttle = throttle;
  i.steer = steer;
  i.brake = brake;
  i.handbrake = handbrake;
  return i;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** A deck (a box with its top at y 0) over a pit, and a body at rest on it. */
function onDeck(setup?: Partial<WheeledBodySetup>, halfX = 8, halfZ = 40): { w: CollisionWorld; box: BoxShape; id: number; b: WheeledBody } {
  const w = new CollisionWorld({ heightAt: () => -50, baseMinY: -50, baseMaxY: -50 });
  const box: BoxShape = { x: 0, z: 0, halfX, halfZ, minY: -1, maxY: 0 };
  const id = w.addBox(box);
  const b = new WheeledBody(w, setup);
  b.setDown(0, 0, 0);
  return { w, box, id, b };
}

/** Moves a deck by its velocity for one step, stating the velocity (or not), as a game does before the bodies step. */
function slide(d: { w: CollisionWorld; box: BoxShape; id: number }, vx: number, vy: number, vz: number, state = true): void {
  if (state) d.w.setSolidVelocity(d.id, vx, vy, vz);
  d.box.x += vx * DT;
  d.box.z += vz * DT;
  d.box.minY += vy * DT;
  d.box.maxY += vy * DT;
  d.w.setBox(d.id, d.box);
}

/** A body high over an empty world without gravity or drag: nothing but what is asked turns or moves it. */
function inSpace(): WheeledBody {
  const w = new CollisionWorld({ heightAt: () => -1000, baseMinY: -1000, baseMaxY: -1000 });
  const b = new WheeledBody(w, { gravity: 0, drag: 0 });
  b.teleport(0, 0, 0, 0);
  return b;
}

/** Turns a body about its own back axis by half a turn: upside down, the heading kept. */
function flip(b: WheeledBody): void {
  const q = b.orientation;
  const [x, y, z, w] = [q[0]!, q[1]!, q[2]!, q[3]!];
  // q · (0, 0, 1, 0)
  q[0] = y;
  q[1] = -x;
  q[2] = w;
  q[3] = -z;
}

/** The fixed run of `wheeled-fingerprint`: a track of ramps and solids, seeded inputs, blows; every step hashed. */
function fixedRun(): { print: string; steps: number; upright: boolean } {
  const heightAt = (x: number, z: number): number => {
    const k = z - Math.floor(z / 40) * 40;
    return (k < 8 ? k * 0.25 : k < 10 ? 2 : 0) + 0.002 * x * x;
  };
  const w = new CollisionWorld({ heightAt, baseMinY: 0, baseMaxY: 40 });
  const r = seeded(5);
  for (let i = 0; i < 90; i++) {
    const x = (r() - 0.5) * 100;
    const z = (r() - 0.5) * 300;
    const base = heightAt(x, z);
    const k = r();
    if (k < 0.4) w.addBox({ x, z, halfX: 1 + r() * 4, halfZ: 1 + r() * 4, yawRad: r() * 3, minY: base - 1, maxY: base + 0.1 + r() * 0.4 });
    else if (k < 0.7) w.addBox({ x, z, halfX: 0.2 + r() * 6, halfZ: 0.2 + r(), yawRad: r() * 3, minY: base - 1, maxY: base + 3 });
    else w.addCylinder(x, z, 0.2 + r() * 1.5, base - 1, base + 0.5 + r() * 3);
  }
  const b = new WheeledBody(w);
  b.setDown(0, 20, 0.4);
  b.setLoad(0, 120, 0.1, 0.5, 0.3);
  const it = newWheeledIntent();
  const buf = new Float64Array(3 + 4 + 3 + 3 + 2 + 4 * 4);
  const bytes = new Uint8Array(buf.buffer);
  let print = '';
  let until = 0;
  const steps = 2400;
  for (let i = 0; i < steps; i++) {
    if (i >= until) {
      until = i + 10 + Math.floor(r() * 70);
      const k = r();
      it.throttle = k < 0.6 ? 1 : k < 0.8 ? -1 : 0;
      it.steer = r() < 0.4 ? 0 : r() * 2 - 1;
      it.brake = r() < 0.15 ? r() : 0;
      it.handbrake = r() < 0.1;
    }
    const p = b.position;
    if (i % 300 === 299) b.applyImpulse(p[0]! + r() - 0.5, p[1]! + r(), p[2]! + r() - 0.5, (r() - 0.5) * 20000, r() * 9000, (r() - 0.5) * 20000);
    if (i % 5 === 0) b.applyForce(p[0]!, p[1]! + 0.3, p[2]!, (r() - 0.5) * 3000, 0, (r() - 0.5) * 3000);
    if (i % 900 === 899) b.setUpright();
    b.step(it);
    buf.set(b.position, 0);
    buf.set(b.orientation, 3);
    buf.set(b.velocity, 7);
    buf.set(b.angularVelocity, 10);
    buf[13] = b.steerAngle;
    buf[14] = b.groundedWheels * 100 + b.hullContacts + (b.asleep ? 1000 : 0);
    for (let k = 0; k < 4; k++) {
      const ws = b.wheels[k]!;
      buf[15 + k * 4] = ws.compression;
      buf[16 + k * 4] = ws.load;
      buf[17 + k * 4] = ws.slip;
      buf[18 + k * 4] = ws.spin;
    }
    print = hashBytes(new TextEncoder().encode(print + hashBytes(bytes)));
  }
  return { print, steps, upright: b.rotation[4]! > 0 };
}

export const WHEELED_API_SCENARIOS: Scenario[] = [
  {
    name: 'wheeled-carried-sideways',
    run() {
      // A deck that speeds up sideways to 3 m/s in half a second, runs 5 s and stops: a body parked on it, neither
      // braked nor driven, goes with it, stays awake while it moves and sleeps again after it stopped.
      const run = (state: boolean): { off: number; dv: number; slept: boolean; awake: boolean; asleepAfter: boolean; grounded: number } => {
        const d = onDeck();
        const it = intent();
        for (let i = 0; i < 120; i++) d.b.step(it);
        const slept = d.b.asleep;
        let off = 0;
        let awake = true;
        for (let i = 0; i < 330; i++) {
          slide(d, 3 * Math.min(1, i / 30), 0, 0, state);
          d.b.step(it);
          off = Math.max(off, Math.abs(d.b.position[0]! - d.box.x));
          if (i > 2 && d.b.asleep) awake = false;
        }
        const dv = Math.hypot(d.b.velocity[0]! - 3, d.b.velocity[1]!, d.b.velocity[2]!);
        const grounded = d.b.groundedWheels;
        for (let i = 0; i < 240; i++) {
          slide(d, 0, 0, 0, state);
          d.b.step(it);
        }
        return { off, dv, slept, awake, asleepAfter: d.b.asleep, grounded };
      };
      const stated = run(true);
      const silent = run(false);
      const ok = stated.slept && stated.off < 0.1 && stated.dv < 0.01 && stated.awake && stated.asleepAfter && stated.grounded === 4 && silent.off > 2;
      return verdict(ok, `velocity stated: at most ${f(stated.off)} m from its place on the deck (limit 0.1), ${f(stated.dv, 4)} m/s from the deck's 3 m/s, awake while carried ${stated.awake}, asleep again after the stop ${stated.asleepAfter}; not stated (as before): left behind by ${f(silent.off, 1)} m`);
    },
  },
  {
    name: 'wheeled-carried-forward-and-up',
    run() {
      // A deck moving along the body's rolling direction: a braked body holds its place, a free one rolls back on it
      // while it speeds up and then has its velocity. A deck rising at 1 m/s carries the body on unchanged springs.
      const along = (brake: number): { off: number; dv: number } => {
        const d = onDeck();
        const it = intent(0, 0, brake);
        for (let i = 0; i < 60; i++) d.b.step(it);
        let off = 0;
        for (let i = 0; i < 360; i++) {
          slide(d, 0, 0, -3 * Math.min(1, i / 30));
          d.b.step(it);
          off = Math.max(off, Math.abs(d.b.position[2]! - d.box.z));
        }
        return { off, dv: Math.abs(d.b.velocity[2]! + 3) };
      };
      const braked = along(1);
      const free = along(0);
      const d = onDeck();
      const it = intent();
      for (let i = 0; i < 120; i++) d.b.step(it);
      const c0 = d.b.wheels[0]!.compression;
      let sag = 0;
      for (let i = 0; i < 300; i++) {
        slide(d, 0, Math.min(1, i / 30), 0);
        d.b.step(it);
        if (i > 120) sag = Math.max(sag, Math.abs(d.b.wheels[0]!.compression - c0));
      }
      const rise = Math.abs(d.b.velocity[1]! - 1);
      const height = Math.abs(d.b.position[1]! - d.box.maxY - d.b.restHeight);
      const ok = braked.off < 0.1 && braked.dv < 0.01 && free.dv < 0.05 && free.off > 0.5 && sag < 0.002 && rise < 0.005 && height < 0.005 && d.b.groundedWheels === 4;
      return verdict(ok, `deck forward at 3 m/s: braked at most ${f(braked.off)} m from its place, free it rolls ${f(free.off, 2)} m back and ends ${f(free.dv, 3)} m/s from the deck's velocity; deck rising at 1 m/s: the body rises at ${f(d.b.velocity[1]!, 4)} m/s, springs within ${f(sag * 1000, 2)} mm of rest, ${f(height * 1000, 2)} mm from rest height`);
    },
  },
  {
    name: 'wheeled-drives-on-a-moving-deck',
    run() {
      // Without air drag, driving on a deck that moves at a steady velocity is driving on a deck at rest seen from
      // elsewhere: the same inputs give the same path against the deck, sideways and forward, brakes, reverse and turns.
      const drive = (vx: number, vz: number): { x: number[]; z: number[]; yaw: number; back: number } => {
        const d = onDeck({ drag: 0 }, 60, 120);
        const it = intent();
        for (let i = 0; i < 60; i++) d.b.step(it);
        d.b.wake();
        d.b.velocity[0] = vx;
        d.b.velocity[2] = vz;
        const xs: number[] = [];
        const zs: number[] = [];
        let back = 0;
        for (let i = 0; i < 600; i++) {
          // Forward and turning, a brake, then reverse from a standstill.
          it.throttle = i < 240 ? 0.6 : i < 330 ? 0 : -1;
          it.steer = i > 60 && i < 200 ? 0.5 : 0;
          it.brake = i >= 240 && i < 330 ? 1 : 0;
          slide(d, vx, 0, vz);
          d.b.step(it);
          xs.push(d.b.position[0]! - d.box.x);
          zs.push(d.b.position[2]! - d.box.z);
          if (i === 599) back = d.b.forwardSpeed + vx * d.b.rotation[6]! + vz * d.b.rotation[8]!;
        }
        return { x: xs, z: zs, yaw: d.b.yaw, back };
      };
      const still = drive(0, 0);
      let worst = 0;
      let yaw = 0;
      let slowest = -Infinity;
      for (const [vx, vz] of [[4, 0], [0, -5], [0, 6], [-3, 3]] as const) {
        const moved = drive(vx, vz);
        for (let i = 0; i < still.x.length; i++) worst = Math.max(worst, Math.hypot(moved.x[i]! - still.x[i]!, moved.z[i]! - still.z[i]!));
        yaw = Math.max(yaw, Math.abs(moved.yaw - still.yaw));
        slowest = Math.max(slowest, moved.back);
      }
      const path = Math.hypot(still.x[239]!, still.z[239]!);
      const ok = worst < 0.01 && yaw < 0.001 && path > 10 && still.back < -2 && slowest < -2;
      return verdict(ok, `four deck velocities (sideways, forward, backward, across) against a deck at rest: paths on the deck at most ${f(worst * 1000, 3)} mm apart over 10 s (${f(path, 1)} m driven before the brake), headings ${f(yaw, 6)} rad apart; reverse from a standstill on the deck reaches ${f(still.back, 2)} m/s at rest and at least ${f(slowest, 2)} m/s on a moving deck`);
    },
  },
  {
    name: 'wheeled-moving-wall-pushes-hull',
    run() {
      // A wall that moves sideways into a parked body at 1.5 m/s shoves it along: the hull takes the wall's velocity
      // and is never passed through.
      const w = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const wall: BoxShape = { x: -4, z: 0, halfX: 0.5, halfZ: 6, minY: 0, maxY: 3 };
      const id = w.addBox(wall);
      const b = new WheeledBody(w);
      b.setDown(0, 0, 0);
      const it = intent();
      for (let i = 0; i < 120; i++) b.step(it);
      let deepest = 0;
      let touched = 0;
      for (let i = 0; i < 300; i++) {
        w.setSolidVelocity(id, 1.5, 0, 0);
        wall.x += 1.5 * DT;
        w.setBox(id, wall);
        // The hull does not wake on a solid that arrives: the game wakes what a mover reaches.
        b.wake();
        b.step(it);
        const face = wall.x + wall.halfX;
        deepest = Math.max(deepest, face - (b.position[0]! - b.setup.halfWidthM));
        if (b.hullTouching) touched++;
      }
      const ok = deepest < 0.12 && Math.abs(b.velocity[0]! - 1.5) < 0.15 && touched > 100 && b.hullImpactSolid === id && b.rotation[4]! > 0.9;
      return verdict(ok, `pushed at ${f(b.velocity[0]!, 3)} m/s by a wall at 1.5 m/s, the wall at most ${f(deepest * 1000, 1)} mm into the hull box, ${touched} steps touching, upright ${f(b.rotation[4]!, 3)}`);
    },
  },
  {
    name: 'wheeled-solid-at-rest-keeps-its-bits',
    run() {
      // A velocity of zero stated for the deck (also as −0, and stated and taken back) changes no bit of a drive on it.
      const run = (mode: number): Uint8Array => {
        const d = onDeck();
        d.w.addBox({ x: 3, z: -20, halfX: 1, halfZ: 1, minY: 0, maxY: 2 });
        if (mode === 1) d.w.setSolidVelocity(d.id, 0, 0, 0);
        if (mode === 2) d.w.setSolidVelocity(d.id, -0, -0, -0);
        if (mode === 3) {
          d.w.setSolidVelocity(d.id, 2, 1, 0);
          d.w.setSolidVelocity(d.id, 0, 0, 0);
        }
        const it = intent(1, 0.12);
        for (let i = 0; i < 400; i++) d.b.step(it);
        return d.b.saveState();
      };
      const base = run(0);
      const same = [1, 2, 3].map((m) => sameBytes(base, run(m)));
      return verdict(same.every(Boolean), `400 steps on a deck and into a post, the whole state bit-equal with a zero velocity stated ${same[0]}, with −0 ${same[1]}, stated and taken back ${same[2]}`);
    },
  },
  {
    name: 'wheeled-torque',
    run() {
      // A torque about the body's right axis for one second, then none: the turning grows by torque × time / inertia
      // and then stays; the nose rises; the centre of mass does not move. The same through a pair of forces.
      const T = 3000;
      const s = inSpace().setup;
      const ix = (s.mass / 12) * 4 * (s.halfHeightM * s.halfHeightM + s.halfLengthM * s.halfLengthM);
      const b = inSpace();
      const it = intent();
      const local = new Float64Array(3);
      for (let i = 0; i < 30; i++) {
        b.applyLocalTorque(T, 0, 0);
        b.step(it);
      }
      const rate = b.localAngularVelocity(local)[0]!;
      const want = (T * 0.5) / ix;
      const noseUp = -b.rotation[7]! > 0;
      for (let i = 0; i < 30; i++) b.step(it);
      const kept = Math.abs(b.localAngularVelocity(local)[0]! - rate) < 1e-9;
      const moved = Math.hypot(b.position[0]!, b.position[1]!, b.position[2]!);
      // The same torque as two opposite forces a metre before and behind the centre, in the world's axes.
      const c = inSpace();
      for (let i = 0; i < 30; i++) {
        const R = c.rotation;
        const p = c.position;
        // Up at the nose (−z of the body), down at the tail: r × F = T about +x.
        c.applyForce(p[0]! - R[6]!, p[1]! - R[7]!, p[2]! - R[8]!, (R[3]! * T) / 2, (R[4]! * T) / 2, (R[5]! * T) / 2);
        c.applyForce(p[0]! + R[6]!, p[1]! + R[7]!, p[2]! + R[8]!, (-R[3]! * T) / 2, (-R[4]! * T) / 2, (-R[5]! * T) / 2);
        c.step(it);
      }
      const pair = Math.abs(c.localAngularVelocity(local)[0]! - rate);
      // About the world's axes: +y turns the nose to the left (yaw grows).
      const d = inSpace();
      for (let i = 0; i < 30; i++) {
        d.applyTorque(0, T, 0);
        d.step(it);
      }
      // A sleeping body wakes.
      const e = new WheeledBody(new CollisionWorld({ heightAt: () => 0 }));
      e.setDown(0, 0, 0);
      for (let i = 0; i < 120; i++) e.step(it);
      const slept = e.asleep;
      e.applyTorque(0, 1, 0);
      const ok = Math.abs(rate - want) < 1e-9 && noseUp && kept && moved < 1e-12 && pair < 1e-9 && d.yaw > 0.05 && d.angularVelocity[1]! > 0 && slept && !e.asleep;
      return verdict(ok, `${T} N·m about the right axis for 0.5 s: ${f(rate, 6)} rad/s (want ${f(want, 6)}), nose up ${noseUp}, kept after the torque ended ${kept}, centre moved ${moved.toExponential(1)} m; a pair of forces gives the same within ${pair.toExponential(1)} rad/s; about the world's +y the yaw grew to ${f(d.yaw, 3)} rad; wakes a sleeping body ${slept && !e.asleep}`);
    },
  },
  {
    name: 'wheeled-angular-impulse',
    run() {
      // An angular impulse changes the turning at once by impulse / inertia; with a load the centre of mass of the body
      // and its load keeps its velocity.
      const s = inSpace().setup;
      const iy = (s.mass / 12) * 4 * (s.halfWidthM * s.halfWidthM + s.halfLengthM * s.halfLengthM);
      const b = inSpace();
      b.applyLocalAngularImpulse(0, 500, 0);
      const local = new Float64Array(3);
      const got = b.localAngularVelocity(local)[1]!;
      const c = inSpace();
      c.setLoad(0, 400, 0.5, 0.8, -1);
      c.velocity[0] = 2;
      const m = c.totalMass;
      // Centre of mass of both in the body's frame (the body's own at the origin).
      const cm = [(400 * 0.5) / m, (400 * 0.8) / m, (400 * -1) / m];
      const comVelocity = (): number[] => {
        const R = c.rotation;
        const w = c.angularVelocity;
        const r = [R[0]! * cm[0]! + R[3]! * cm[1]! + R[6]! * cm[2]!, R[1]! * cm[0]! + R[4]! * cm[1]! + R[7]! * cm[2]!, R[2]! * cm[0]! + R[5]! * cm[1]! + R[8]! * cm[2]!];
        return [c.velocity[0]! + w[1]! * r[2]! - w[2]! * r[1]!, c.velocity[1]! + w[2]! * r[0]! - w[0]! * r[2]!, c.velocity[2]! + w[0]! * r[1]! - w[1]! * r[0]!];
      };
      const before = comVelocity();
      c.applyAngularImpulse(300, 700, -200);
      const after = comVelocity();
      const drift = Math.hypot(after[0]! - before[0]!, after[1]! - before[1]!, after[2]! - before[2]!);
      const turned = Math.hypot(c.angularVelocity[0]!, c.angularVelocity[1]!, c.angularVelocity[2]!);
      const ok = Math.abs(got - 500 / iy) < 1e-12 && local[0] === 0 && local[2] === 0 && drift < 1e-12 && turned > 0.1 && Math.abs(c.velocity[0]! - 2) > 1e-3;
      return verdict(ok, `500 N·m·s about the body's up axis: ${f(got, 6)} rad/s at once (want ${f(500 / iy, 6)}); with a load of 400 kg off the centre the common centre of mass keeps its velocity within ${drift.toExponential(1)} m/s while the frame's origin changes its own`);
    },
  },
  {
    name: 'wheeled-sign-conventions',
    run() {
      // Which way things turn: yaw, steer and the torques about the body's axes, as the guide states them.
      const flat = (): CollisionWorld => new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const a = new WheeledBody(flat());
      a.setDown(0, 0, 0);
      const faces0 = a.rotation[6] === 0 && a.rotation[8] === 1 && a.yaw === 0; // the back axis is +z: forward is −z
      a.setDown(0, 0, 0.5);
      // Yaw 0.5 rad: the nose has turned to the left, toward −x.
      const fx = -a.rotation[6]!;
      const fz = -a.rotation[8]!;
      const left = fx < 0 && fz < 0 && Math.abs(a.yaw - 0.5) < 1e-12 && Math.abs(fx + Math.sin(0.5)) < 1e-12;
      // Steer +1 while driving forward from yaw 0: to the right (+x), and the yaw falls.
      const b = new WheeledBody(flat());
      b.setDown(0, 0, 0);
      const it = intent(0.5, 1);
      for (let i = 0; i < 180; i++) b.step(it);
      const right = b.position[0]! > 1 && b.yaw < -0.2 && b.steerAngle > 0 && b.wheels[0]!.steer > 0 && b.angularVelocity[1]! < 0;
      // Throttle +1 moves along −z.
      const c = new WheeledBody(flat());
      c.setDown(0, 0, 0);
      for (let i = 0; i < 60; i++) c.step(intent(1));
      const forward = c.position[2]! < -0.5 && c.forwardSpeed > 0 && c.velocity[2]! < 0;
      // Torques about the body's own axes in the air.
      const turn = (x: number, y: number, z: number): WheeledBody => {
        const s = inSpace();
        for (let i = 0; i < 20; i++) {
          s.applyLocalTorque(x, y, z);
          s.step(intent());
        }
        return s;
      };
      const pitch = turn(4000, 0, 0); // about +x (right): the nose rises
      const yaw = turn(0, 4000, 0); // about +y (up): the nose turns left
      const roll = turn(0, 0, 4000); // about +z (back): the right side rises
      const noseUp = -pitch.rotation[7]! > 0.01;
      const noseLeft = yaw.yaw > 0.01 && -yaw.rotation[6]! < 0;
      const rightUp = roll.rotation[1]! > 0.01;
      const ok = faces0 && left && right && forward && noseUp && noseLeft && rightUp;
      return verdict(ok, `yaw 0 faces −z ${faces0}; positive yaw turns the nose left, to −x ${left}; steer +1 turns right and lowers the yaw ${right} (x ${f(b.position[0]!, 2)} m, yaw ${f(b.yaw, 3)}); throttle +1 drives to −z ${forward}; a torque about the body's +x lifts the nose ${noseUp}, about +y turns it left ${noseLeft}, about +z lifts the right side ${rightUp}`);
    },
  },
  {
    name: 'wheeled-contact-landing-on-wheels',
    run() {
      // Dropped from 1.5 m over its rest height: in the air until the wheels come down, which they report in one step
      // with the speed of the fall; on the ground from then on.
      const w = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const b = new WheeledBody(w);
      const drop = 1.5;
      b.teleport(0, b.restHeight + drop, 0, 0);
      const before = b.airborne;
      const it = intent();
      let air = 0;
      let downStep = -1;
      let speed = 0;
      let wheelsDown = 0;
      let rebounds = 0;
      let hardest = 0;
      let lateDowns = 0;
      let lateAir = 0;
      for (let i = 0; i < 360; i++) {
        b.step(it);
        if (downStep < 0) {
          if (b.airborne) air++;
          else {
            downStep = i;
            speed = b.wheelImpactSpeed;
            wheelsDown = b.wheels.filter((x) => x.touchedDown && x.impactSpeed > 0).length;
          }
        } else {
          // It may leave the ground again on the rebound: every later touch-down is softer.
          if (b.wheelImpactSpeed > 0) {
            rebounds++;
            hardest = Math.max(hardest, b.wheelImpactSpeed);
          }
          if (i >= 240 && (b.airborne || b.wheels.some((x) => x.touchedDown))) lateAir++;
          if (i >= 240 && b.wheelImpactSpeed > 0) lateDowns++;
        }
      }
      // The wheels reach the ground when the springs at full droop touch it.
      const ws = b.wheels[0]!;
      const fall = b.restHeight + drop - (ws.spec.restLengthM + ws.spec.radiusM - ws.spec.y);
      const want = Math.sqrt(2 * b.setup.gravity * fall);
      const ok = before && air === downStep && downStep > 20 && wheelsDown === 4 && Math.abs(speed - want) < 0.2 && hardest < 0.6 * speed && lateDowns === 0 && lateAir === 0 && b.asleep && !b.airborne;
      return verdict(ok, `airborne after the teleport ${before} and for ${air} steps; step ${downStep}: four wheels touched down ${wheelsDown === 4} at ${f(speed, 3)} m/s (free fall gives ${f(want, 3)}); ${rebounds} softer touch-downs on the rebound, the hardest at ${f(hardest, 2)} m/s; none and never airborne in the last two seconds ${lateDowns === 0 && lateAir === 0}; at rest and asleep ${b.asleep}`);
    },
  },
  {
    name: 'wheeled-contact-roof-and-wall',
    run() {
      // Upside down from 1 m: the hull reports the landing (speed of the fall, normal up, the base), then lies on its
      // roof: no wheel on the ground, not airborne. Into a wall at 12 m/s: the speed and a level normal, the wall's id.
      const w = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const b = new WheeledBody(w);
      const lowest = b.setup.halfHeightM + b.setup.hullY; // roof below the origin when upside down
      b.teleport(0, lowest + 1, 0, 0);
      flip(b);
      const it = intent();
      let hit = -1;
      let speed = 0;
      let ny = 0;
      let solid = 0;
      let air = 0;
      let old = 0; // steps the two counters alone would call "in the air" after the first touch
      let mine = 0;
      for (let i = 0; i < 400; i++) {
        b.step(it);
        if (hit < 0) {
          if (b.airborne) air++;
          else {
            hit = i;
            speed = b.hullImpactSpeed;
            ny = b.hullImpactNormal[1]!;
            solid = b.hullImpactSolid;
          }
        } else {
          if (b.groundedWheels === 0 && b.hullContacts === 0) old++;
          if (b.airborne) mine++;
        }
      }
      const want = Math.sqrt(2 * b.setup.gravity * 1);
      const onRoof = !b.airborne && b.hullTouching && b.groundedWheels === 0 && b.rotation[4]! < -0.9;
      const roofOk = air === hit && hit > 15 && Math.abs(speed - want) < 0.35 && ny > 0.99 && solid === -1 && onRoof && mine <= old;

      const w2 = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const wallId = w2.addBox({ x: 0, z: -20, halfX: 20, halfZ: 0.5, minY: 0, maxY: 3 });
      const c = new WheeledBody(w2);
      c.setDown(0, 0, 0);
      for (let i = 0; i < 30; i++) c.step(it);
      c.wake();
      c.velocity[2] = -12;
      let bonk = 0;
      let nz = 0;
      let nyWall = 0;
      let id = -9;
      let missed = 0;
      for (let i = 0; i < 200; i++) {
        c.step(it);
        if (c.hullImpactSpeed > bonk) {
          bonk = c.hullImpactSpeed;
          nz = c.hullImpactNormal[2]!;
          nyWall = c.hullImpactNormal[1]!;
          id = c.hullImpactSolid;
        }
        if (c.hullTouching && c.hullContacts === 0) missed++;
      }
      const wallOk = bonk > 10 && bonk < 12.5 && nz > 0.99 && Math.abs(nyWall) < 0.05 && id === wallId;
      return verdict(roofOk && wallOk, `on the roof from 1 m: airborne ${air} steps, then the hull met the base at ${f(speed, 2)} m/s (fall ${f(want, 2)}), normal up ${f(ny, 3)}; lies on the roof, not airborne, no wheel down ${onRoof}; steps called airborne after the first touch ${mine} (the two counters alone: ${old}); into a wall at 12 m/s: ${f(bonk, 2)} m/s, normal z ${f(nz, 3)}, the wall's id ${id === wallId}; ${missed} steps touched with hullContacts 0`);
    },
  },
  {
    name: 'wheeled-contact-bottomed-out',
    run() {
      // A level drop from 3 m: the springs go through their travel and the spheres at the four bump stops take the
      // blow (a wheel's index, every wheel bottomed out, normal up); saved in that step and loaded, the same reads.
      // A drop onto a block between the wheels: the hull's own shape takes it (−1), no wheel bottoms out or stands.
      const it = intent();
      const flat = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const a = new WheeledBody(flat);
      a.teleport(0, a.restHeight + 3, 0, 0);
      let bottomSteps = 0;
      let bottomWheels = 0;
      let part = -2;
      let speed = 0;
      let up = 0;
      let restored = false;
      let afterRest = 0;
      for (let i = 0; i < 360; i++) {
        a.step(it);
        const n = a.wheels.filter((x) => x.bottomedOut).length;
        if (n > 0) {
          bottomSteps++;
          if (i >= 240) afterRest++;
          if (bottomSteps === 1) {
            bottomWheels = n;
            part = a.hullImpactWheel;
            speed = a.hullImpactSpeed;
            up = a.hullImpactNormal[1]!;
            const c = new WheeledBody(flat);
            c.loadState(a.saveState());
            restored = c.hullImpactWheel === part && c.wheels.every((x, k) => x.bottomedOut === a.wheels[k]!.bottomedOut) && sameBytes(c.saveState(), a.saveState());
          }
        }
      }
      const block = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
      const id = block.addBox({ x: 0, z: 0, halfX: 0.4, halfZ: 0.8, minY: 0, maxY: 0.6 });
      const b = new WheeledBody(block);
      b.teleport(0, b.restHeight + 1, 0, 0);
      let bellySpeed = 0;
      let bellyPart = -2;
      let bellySolid = -2;
      let bellyBottomed = 0;
      for (let i = 0; i < 360; i++) {
        b.step(it);
        if (b.hullImpactSpeed > bellySpeed) {
          bellySpeed = b.hullImpactSpeed;
          bellyPart = b.hullImpactWheel;
          bellySolid = b.hullImpactSolid;
        }
        if (b.wheels.some((x) => x.bottomedOut)) bellyBottomed++;
      }
      const ok = bottomSteps >= 1 && bottomWheels === 4 && part >= 0 && part < 4 && speed > 2 && up > 0.99 && restored && afterRest === 0 && a.hullImpactWheel === -1 &&
        bellySpeed > 2 && bellyPart === -1 && bellySolid === id && bellyBottomed === 0 && b.groundedWheels === 0 && b.hullTouching;
      return verdict(ok, `drop from 3 m: ${bottomWheels} wheels bottomed out in ${bottomSteps} step(s), the hardest hull contact at wheel ${part}'s bump stop at ${f(speed, 2)} m/s, normal up ${f(up, 3)}; saved and loaded in that step equal ${restored}; none at rest ${afterRest === 0}; onto a block between the wheels: the hull's own shape (${bellyPart}) at ${f(bellySpeed, 2)} m/s on solid ${bellySolid}, steps with a wheel bottomed out ${bellyBottomed}, wheels on the ground ${b.groundedWheels}`);
    },
  },
  {
    name: 'wheeled-sleeping-state',
    run() {
      // A state saved asleep restores asleep into a fresh body, into a moving one and into the same one later, and the
      // steps after it give the same bits: still asleep while idle, awake on throttle. A state saved awake wakes a
      // sleeping body. Loading drops a waiting force.
      const flat = (): CollisionWorld => new CollisionWorld({ heightAt: (x) => 0.05 * x });
      const idle = intent(0, 0, 1);
      const a = new WheeledBody(flat());
      a.setDown(0, 0, 0.3);
      const awakeState = a.saveState();
      for (let i = 0; i < 300; i++) a.step(idle);
      const slept = a.asleep;
      const saved = a.saveState();
      const go = (b: WheeledBody): Uint8Array => {
        for (let i = 0; i < 90; i++) b.step(idle);
        const still = b.asleep;
        const it = intent(1, 0.2);
        for (let i = 0; i < 200; i++) b.step(it);
        const out = b.saveState();
        return still ? out : new Uint8Array(0);
      };
      const end = go(a);
      const fresh = new WheeledBody(flat());
      fresh.loadState(saved);
      const freshAsleep = fresh.asleep;
      const moving = new WheeledBody(flat());
      moving.setDown(30, 5, 2);
      for (let i = 0; i < 50; i++) moving.step(intent(1, -0.5));
      moving.applyForce(0, 0, 0, 5000, 5000, 5000);
      moving.loadState(saved);
      const movingAsleep = moving.asleep && moving.speed === 0;
      a.loadState(saved);
      const again = a.asleep;
      const same = [go(fresh), go(moving), go(a)].map((x) => x.length > 0 && sameBytes(x, end));
      // The other way round: a state saved awake, loaded into a sleeping body.
      const b = new WheeledBody(flat());
      b.loadState(saved);
      b.loadState(awakeState);
      const woke = !b.asleep;
      const ref = new WheeledBody(flat());
      ref.loadState(awakeState);
      for (let i = 0; i < 120; i++) {
        b.step(idle);
        ref.step(idle);
      }
      const sameAwake = sameBytes(b.saveState(), ref.saveState());
      const ok = slept && freshAsleep && movingAsleep && again && same.every(Boolean) && woke && sameAwake;
      return verdict(ok, `saved asleep ${slept}; restored asleep into a fresh body ${freshAsleep}, into a moving one with a force waiting ${movingAsleep}, into itself ${again}; 90 idle steps asleep and 200 driven ones bit-equal to the original ${same.join(', ')}; a state saved awake wakes a sleeping body ${woke} and runs on bit-equal ${sameAwake}`);
    },
  },
  {
    name: 'wheeled-state-formats',
    run() {
      // The state carries what the last step met, and states of the two earlier formats (in a body and in a group) load
      // and run on to the same bits as the state of today.
      const mk = (): { w: CollisionWorld; b: WheeledBody } => {
        const w = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
        w.addBox({ x: 0, z: -25, halfX: 20, halfZ: 0.5, minY: 0, maxY: 3 });
        const b = new WheeledBody(w);
        b.setDown(0, 0, 0);
        return { w, b };
      };
      const it = intent(1);
      const one = mk();
      let saved: Uint8Array | null = null;
      let met = 0;
      let normalZ = 0;
      for (let i = 0; i < 400 && !saved; i++) {
        one.b.step(it);
        if (one.b.hullImpactSpeed > 3) {
          saved = one.b.saveState();
          met = one.b.hullImpactSpeed;
          normalZ = one.b.hullImpactNormal[2]!;
        }
      }
      if (!saved) return verdict(false, 'the body never met the wall');
      const two = mk();
      two.b.loadState(saved);
      const carried = two.b.hullImpactSpeed === met && two.b.hullImpactNormal[2] === normalZ && two.b.hullTouching && !two.b.airborne && two.b.hullImpactSolid === one.b.hullImpactSolid;
      const run = (b: WheeledBody): Uint8Array => {
        for (let i = 0; i < 200; i++) b.step(it);
        return b.saveState();
      };
      const end = run(one.b);
      const now = sameBytes(run(two.b), end);
      const v2 = mk();
      const bytes2 = earlierFormat(saved, 4, 2);
      v2.b.loadState(bytes2);
      const old2 = v2.b.savedStateBytes(bytes2) === bytes2.length && sameBytes(run(v2.b), end);
      const v1 = mk();
      const bytes1 = earlierFormat(saved, 4, 1);
      v1.b.loadState(bytes1);
      const old1 = v1.b.savedStateBytes(bytes1) === bytes1.length && sameBytes(run(v1.b), end);
      // A group whose two bodies were saved in the format of version 2.
      const g1 = new WheeledGroup([mk().b, mk().b]);
      g1.bodies[1]!.setDown(6, 0, 0);
      for (let i = 0; i < 100; i++) g1.step([it, null]);
      const gs = g1.saveState();
      const a2 = earlierFormat(gs.subarray(24, 24 + g1.bodies[0]!.stateBytes), 4, 2);
      const b2 = earlierFormat(gs.subarray(24 + g1.bodies[0]!.stateBytes), 4, 2);
      const oldGroup = new Uint8Array(24 + a2.length + b2.length);
      oldGroup.set(gs.subarray(0, 24));
      oldGroup.set(a2, 24);
      oldGroup.set(b2, 24 + a2.length);
      const g2 = new WheeledGroup([mk().b, mk().b]);
      g2.loadState(oldGroup);
      for (let i = 0; i < 100; i++) {
        g1.step([it, null]);
        g2.step([it, null]);
      }
      const group = sameBytes(g1.saveState(), g2.saveState());
      let refused = 0;
      for (const bad of [() => g2.loadState(oldGroup.subarray(0, oldGroup.length - 8)), () => one.b.loadState(saved!.subarray(0, saved!.length - 8)), () => one.b.savedStateBytes(new Uint8Array(16))]) {
        try {
          bad();
        } catch {
          refused++;
        }
      }
      const ok = carried && now && old2 && old1 && group && refused === 3;
      return verdict(ok, `a state saved in the step of an impact at ${f(met, 2)} m/s restores the impact, its normal and the touching ${carried}; 200 steps on bit-equal from today's format ${now}, from version 2 (${bytes2.length} bytes) ${old2}, from version 1 (${bytes1.length} bytes) ${old1}; a group of two saved in version 2 runs on bit-equal ${group}; cut states refused ${refused} of 3; ${saved.length} bytes today`);
    },
  },
  {
    name: 'wheeled-world-box-tests',
    run() {
      // The box tests the hull asks the world: which solids' bounds reach into a box, and a base known to lie below.
      const w = new CollisionWorld({ heightAt: () => 0, baseMinY: -2, baseMaxY: 1 });
      const a = w.addBox({ x: 10, z: 0, halfX: 1, halfZ: 2, minY: 0, maxY: 3, tag: 4 });
      w.addCylinder(-10, 5, 1, 2, 6);
      const out = new Float64Array(12);
      const none = w.solidBoundsIn(-5, -5, -5, 5, 5, 5, out);
      const box = w.solidBoundsIn(8, 0, -1, 9.5, 1, 1, out);
      const bounds = [...out.subarray(0, 6)];
      const above = w.anySolidIn(8, 3.1, -1, 12, 9, 1);
      const skipped = w.anySolidIn(8, 0, -1, 12, 1, 1, 4);
      const both = w.solidBoundsIn(-20, -20, -20, 20, 20, 20, out);
      const short = w.solidBoundsIn(-20, -20, -20, 20, 20, 20, new Float64Array(6));
      w.remove(a);
      const gone = w.anySolidIn(8, 0, -1, 12, 1, 1);
      const base = [w.baseBelow(1.001), w.baseBelow(1), new CollisionWorld({ heightAt: () => 0 }).baseBelow(1e9)];
      const ok = none === 0 && box === 1 && bounds.join() === '9,0,-2,11,3,2' && !above && !skipped && both === 2 && short === -1 && !gone && base.join() === 'true,false,false';
      return verdict(ok, `no solid in an empty box ${none === 0}; one with bounds ${bounds.join(', ')}; none above its top ${!above}; left out by its tag ${!skipped}; two in a wide box ${both === 2}, −1 when the output is too short ${short === -1}; gone after its removal ${!gone}; base below 1.001 with baseMaxY 1 ${base[0]}, not below 1 ${!base[1]}, never without baseMaxY ${!base[2]}`);
    },
  },
  {
    name: 'wheeled-fingerprint',
    run() {
      const a = fixedRun();
      const b = fixedRun();
      return verdict(a.print === FINGERPRINT && b.print === a.print, `fingerprint ${a.print} (want ${FINGERPRINT}) after ${a.steps} steps of a fixed run over ramps and among solids with blows, forces and a load; twice the same ${a.print === b.print}`);
    },
  },
];
