// Scenarios over the real test course of the movement example (examples/movement/src/course.ts): every station walked
// the way the page's `__wh.walkTo` walks it (examples/movement/src/drive.ts), so a change of the engine that breaks an
// ability shows up here before anyone opens the page; and the figure's poses through a jump (examples/movement/src/pose.ts).

import { Walker, newWalkIntent } from '../../packages/wallhammer-web/src/world/walker.ts';
import { HEADROOM_LANES, HEADROOM_STEP_M, PIT, PILLAR_GAPS_M, PILLAR_RADIUS_M, PILLAR_Z, PLATFORMS, RAMP_HEIGHT_M, buildCourse, pillarGapX } from '../../examples/movement/src/course.ts';
import type { Course } from '../../examples/movement/src/course.ts';
import { driveTo } from '../../examples/movement/src/drive.ts';
import type { DriveOptions, WalkState } from '../../examples/movement/src/drive.ts';
import { FigureMotion, HIP_M, legReach } from '../../examples/movement/src/pose.ts';
import { f, verdict } from './scenario.ts';
import type { Scenario } from './scenario.ts';

let shared: Course | null = null;
/** The course of the page's default seed, built once for all scenarios. */
function course(): Course {
  shared ??= buildCourse(7);
  return shared;
}

/** A walker standing on the ground at (x, z). */
function standAt(x: number, z: number, yaw = 0): Walker {
  const c = course();
  const w = new Walker(c.world);
  w.teleport(x, c.world.groundAt(x, z, 1e3, 0), z, yaw);
  return w;
}

interface Track {
  minY: number;
  maxY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Walks to (x, z) and records the extremes of the path. */
function go(w: Walker, x: number, z: number, seconds: number, o: DriveOptions = {}): { end: WalkState; t: Track } {
  const t: Track = { minY: Infinity, maxY: -Infinity, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const end = driveTo(w, course().world, x, z, seconds, o, (k) => {
    const p = k.position;
    t.minY = Math.min(t.minY, p[1]!);
    t.maxY = Math.max(t.maxY, p[1]!);
    t.minX = Math.min(t.minX, p[0]!);
    t.maxX = Math.max(t.maxX, p[0]!);
    t.minZ = Math.min(t.minZ, p[2]!);
    t.maxZ = Math.max(t.maxZ, p[2]!);
  });
  return { end, t };
}

const R = 0.3;

const walls: Scenario = {
  name: 'course-walls',
  run() {
    // Into the corner of the L (faces at x = 10 and z = 10), then along the long wall (face at z = 30) at 30°.
    const a = go(standAt(14, 14), 4, 4, 4);
    const corner = Math.abs(a.end.x - 10 - R) < 0.01 && Math.abs(a.end.z - 10 - R) < 0.01 && a.t.minX >= 10 + R - 1e-6;
    const b = go(standAt(16, 26), 16 + 17.32, 26 + 10, 6);
    const slid = b.t.maxZ <= 30 - R + 1e-6 && b.end.x > 22 && Math.abs(b.end.z - (30 - R)) < 0.01;
    return verdict(corner && slid, `corner rest (${f(a.end.x)}, ${f(a.end.z)}) want (10.3, 10.3); along the wall to x ${f(b.end.x)}, closest z ${f(b.t.maxZ)} (face 30, radius ${R})`);
  },
};

const pillars: Scenario = {
  name: 'course-pillars',
  run() {
    // Straight through each gap from z 23 toward z 17: gaps wider than the body pass, narrower ones stop it.
    const out: string[] = [];
    let ok = true;
    PILLAR_GAPS_M.forEach((gap, i) => {
      const x = pillarGapX(i);
      const r = go(standAt(x, PILLAR_Z + 3), x, PILLAR_Z - 3, 6);
      const passed = r.end.z < PILLAR_Z - 2;
      const want = gap > 2 * PILLAR_RADIUS_M + 0.001 ? true : gap < 2 * PILLAR_RADIUS_M - 0.001 ? false : null;
      if (want !== null && passed !== want) ok = false;
      out.push(`${gap.toFixed(1)} m ${passed ? 'passed' : `stopped at z ${f(r.end.z, 2)}`}`);
    });
    return verdict(ok, out.join(', '));
  },
};

const steps: Scenario = {
  name: 'course-steps',
  run() {
    const stairs = go(standAt(88, 16), 97, 16, 8);
    const low = go(standAt(88, 21.5), 95, 21.5, 6);
    const high = go(standAt(88, 26.5), 95, 26.5, 6);
    const ok = Math.abs(stairs.end.y - 1.6) < 0.01 && stairs.end.x > 96 && Math.abs(low.end.y - 0.3) < 0.01 && high.end.x <= 92 - R + 1e-6 && Math.abs(high.end.y) < 0.01;
    return verdict(ok, `stairs: y ${f(stairs.end.y)} at x ${f(stairs.end.x)}; 0.3 m: y ${f(low.end.y)}; 0.5 m: stopped at x ${f(high.end.x)} y ${f(high.end.y)}`);
  },
};

const ramps: Scenario = {
  name: 'course-ramps',
  run() {
    const r20 = go(standAt(92, 52), 108, 52, 12);
    const r35 = go(standAt(92, 60), 108, 60, 12);
    const r55 = go(standAt(98, 68), 108, 68, 6);
    const top = RAMP_HEIGHT_M;
    const ok = Math.abs(r20.end.y - top) < 0.01 && Math.abs(r35.end.y - top) < 0.01 && r55.end.y < 0.5 && r55.end.x < 103;
    return verdict(ok, `20°: y ${f(r20.end.y)} x ${f(r20.end.x)}; 35°: y ${f(r35.end.y)} x ${f(r35.end.x)}; 55°: highest y ${f(r55.t.maxY)}, end x ${f(r55.end.x)} y ${f(r55.end.y)}`);
  },
};

const platforms: Scenario = {
  name: 'course-platforms',
  run() {
    // Running with jumps from the ground over all four gaps onto the last platform; walking (no run) falls short of
    // the 2 m gap.
    const last = PLATFORMS[PLATFORMS.length - 1]!;
    const run = go(standAt(87, 98), (last[0] + last[1]) / 2, 98, 10, { run: true, jump: true });
    const onLast = run.end.x > last[0] && Math.abs(run.end.y - last[2]) < 0.01 && run.end.grounded;
    const third = PLATFORMS[3]!;
    const walk = go(standAt(87, 98), (third[0] + third[1]) / 2, 98, 14, { jump: true });
    const short = !(walk.end.x > third[0] && Math.abs(walk.end.y - third[2]) < 0.01);
    return verdict(onLast && short, `run: end x ${f(run.end.x)} y ${f(run.end.y)} (last top ${last[2]}); walk: end x ${f(walk.end.x)} y ${f(walk.end.y)}, ${short ? 'falls short of the 2 m gap' : 'made the 2 m gap'}`);
  },
};

const headroom: Scenario = {
  name: 'course-step-headroom',
  run() {
    // Up the middle of each lane toward the step (face at z = 100) and on to z 103: under the slab at 1.8 m the body
    // (1.7 m) meets the step as a wall and its head stays under the slab; under the one at 2 m it goes up the step.
    const lane = (i: number): { end: WalkState; t: Track } => {
      const x = HEADROOM_LANES[i]![0] + 1.2;
      return go(standAt(x, 95), x, 103, 8);
    };
    const low = lane(0);
    const high = lane(1);
    const under = HEADROOM_LANES[0]![1];
    const ok = low.t.maxY === 0 && low.end.z <= 100 - R + 1e-3 && low.end.z > 100 - R - 0.05 && low.t.maxY + 1.7 <= under
      && Math.abs(high.end.y - HEADROOM_STEP_M) < 1e-9 && high.end.z > 102.5;
    return verdict(ok, `slab at ${under} m: stopped at z ${f(low.end.z)} (face 100), highest feet ${f(low.t.maxY)}; slab at ${HEADROOM_LANES[1]![1]} m: up to y ${f(high.end.y)} at z ${f(high.end.z)}`);
  },
};

const passages: Scenario = {
  name: 'course-passages',
  run() {
    const low = go(standAt(53, 92), 53, 106, 10);
    const high = go(standAt(65, 92), 65, 106, 10);
    const ok = low.end.z <= 96 - R + 1e-6 && high.end.z > 105;
    return verdict(ok, `ceiling 1.5 m: stopped at z ${f(low.end.z)} (opening 96); ceiling 2 m: through to z ${f(high.end.z)}, head room kept (top y ${f(high.t.maxY + 1.7)})`);
  },
};

const thinWall: Scenario = {
  name: 'course-thin-wall',
  run() {
    const r = go(standAt(20, 94), 20, 106, 4, { run: true });
    const ok = r.t.maxZ <= 99.95 - R + 1e-6;
    return verdict(ok, `running at it: closest z ${f(r.t.maxZ, 4)} (face 99.95, radius ${R})`);
  },
};

const footbridge: Scenario = {
  name: 'course-footbridge',
  run() {
    const across = go(standAt(31, 60), 9, 60, 16);
    const crossed = across.end.x < 10 && across.t.minY > -0.01;
    const off = go(standAt(20, 60), 20, 56, 3);
    const fell = Math.abs(off.end.y + PIT.depth) < 0.01 && off.end.grounded;
    const out = go(standAt(20, 58), 20, 76, 12);
    const climbed = out.end.z > 73 && Math.abs(out.end.y) < 0.6;
    return verdict(crossed && fell && climbed, `across: end x ${f(across.end.x)}, lowest y ${f(across.t.minY)}; off the side: y ${f(off.end.y)}; out of the pit by the ramp: z ${f(out.end.z)} y ${f(out.end.y)}`);
  },
};

const jumpPose: Scenario = {
  name: 'course-figure-jump-pose',
  run() {
    // A running jump on the start pad with a turn held in the air, the figure's motion (examples/movement/src/pose.ts) fed
    // every step as the page feeds it. A second motion gets the distance walked shifted in the air: equal channels
    // mean no stride in the air. The phases must read: feet drawn up while rising, legs reaching down before landing,
    // a squat on landing, standing again 0.6 s later.
    const w = standAt(60, 66, 0);
    const a = new FigureMotion(w.setup);
    const b = new FigureMotion(w.setup);
    const it = newWalkIntent();
    const sample = (m: FigureMotion, shift: number): void =>
      m.update({ time: w.steps * w.stepSeconds, travelled: w.travelled + shift, speed: Math.hypot(w.velocity[0]!, w.velocity[2]!), vy: w.velocity[1]!, grounded: w.grounded });
    const same = (): boolean => ['hip', 'knee', 'toe', 'arm', 'spread'].every((k) => {
      const p = a[k as 'hip'], q = b[k as 'hip'];
      return p[0] === q[0] && p[1] === q[1];
    }) && a.drop === b.drop && a.lean === b.lean;
    let airSteps = 0;
    let swung = 0;
    let tuck = Infinity;
    let reach = 0;
    let squat = 0;
    let standDrop = Infinity;
    let landedAt = -1;
    let yawAir = NaN;
    let yawMoved = 0;
    const lowest = (m: FigureMotion): number => Math.max(legReach(m.hip[0]!, m.knee[0]!, m.toe[0]!), legReach(m.hip[1]!, m.knee[1]!, m.toe[1]!));
    // Settle onto the ground first (a teleported body touches down in its first step).
    w.step(it);
    sample(a, 0);
    sample(b, 0);
    for (let s = 0; s < 240; s++) {
      const wasAir = !w.grounded;
      it.moveX = s < 90 ? 0 : landedAt < 0 ? 1 : 0;
      it.moveZ = s < 90 ? -1 : 0;
      it.run = s < 90;
      it.jump = s === 90;
      w.step(it);
      const air = !w.grounded;
      sample(a, 0);
      sample(b, air && wasAir ? 0.4 + s * 0.01 : 0);
      if (air) {
        airSteps++;
        if (Number.isNaN(yawAir)) yawAir = w.yaw;
        yawMoved = Math.max(yawMoved, Math.abs(w.yaw - yawAir));
        if (!same()) swung++;
        const u = w.velocity[1]! / w.setup.jumpSpeed;
        if (u > 0.2 && u < 0.5) tuck = Math.min(tuck, lowest(a));
        if (u < -0.85) reach = Math.max(reach, lowest(a));
      } else if (wasAir && landedAt < 0) {
        landedAt = s;
        squat = a.drop;
      } else if (landedAt >= 0 && s === landedAt + 36) standDrop = Math.abs(a.drop);
      if (landedAt >= 0 && s > landedAt + 36) break;
    }
    // Standing still after landing: the turn input stopped on landing, so the figure stands.
    const ok = airSteps > 40 && swung === 0 && yawMoved === 0 && tuck < HIP_M - 0.18 && reach > HIP_M - 0.06 && squat > 0.08 && standDrop < 0.02;
    return verdict(ok,
      `${airSteps} steps in the air, ${swung} with a stride, heading change ${f(yawMoved, 6)} rad; soles below the hips: rising ${f(tuck)} m, before landing ${f(reach)} m (straight ${HIP_M}); squat on landing ${f(squat)} m, 0.6 s later ${f(standDrop)} m`);
  },
};

export const COURSE_SCENARIOS: Scenario[] = [walls, pillars, steps, ramps, platforms, passages, headroom, thinWall, footbridge, jumpPose];
