// Scenarios of the water movement profile (engine `world/water-movement.ts`) and the damped blend weight (engine
// `motion/damped-weight.ts`): the profile's speeds and its afloat bit with hysteresis, a blend that resumes exactly
// from a saved state, and a walker that wades into deep water over a scripted bed, swims and walks back out.

import assert from 'node:assert/strict';
import { WaterMovement } from '../../packages/wallhammer-web/src/world/water-movement.ts';
import type { WaterSpeed } from '../../packages/wallhammer-web/src/world/water-movement.ts';
import { CollisionWorld } from '../../packages/wallhammer-web/src/world/collide.ts';
import { Walker, newWalkIntent } from '../../packages/wallhammer-web/src/world/walker.ts';
import { stepDampedWeight } from '../../packages/wallhammer-web/src/motion/damped-weight.ts';
import type { DampedWeight } from '../../packages/wallhammer-web/src/motion/damped-weight.ts';
import { blendPose, setBoneEuler } from '../../packages/wallhammer-web/src/motion/pose-ops.ts';
import { Pose, Skeleton } from '../../packages/wallhammer-web/src/motion/skeleton.ts';
import { f, pass, type Scenario } from './scenario.ts';

/** Depth of the bed below a still surface at y 0 at the end of each leg of the crossing, metres. */
const CROSSING_DEPTHS = [0, 0.6, 1.1, 1.2, 1.1, 1.22, 1.02, 0.95, 0.6, 0];
/** Fixed steps of one leg; the bed moves linearly from the last leg's depth to this one's over them. */
const LEG_STEPS = 60;
/** Depth of the feet of a floating body below the surface: the supporting surface while afloat. */
const FLOAT_FEET = 1.2;

interface CrossingLeg {
  depth: number;
  afloat: boolean;
  /** Horizontal speed in the leg's last step, m/s, and the profile's walking speed at the leg's depth. */
  speed: number;
  want: number;
  mix: number;
  z: number;
  y: number;
}

/**
 * A walker that walks +z all the time while the bed under it follows `CROSSING_DEPTHS`. Each step samples the depth,
 * retunes the walker with the profile's speeds (no jump above 0.6 m of water), keeps the afloat bit and blends a dry
 * pose toward a stroke with a damped weight, as an application would.
 */
function crossing(): { legs: CrossingLeg[]; transitions: number; flips: number; weight: DampedWeight; minMix: number; maxMix: number } {
  const profile = new WaterMovement({ speeds: [[0, 2, 4], [0.6, 1, 1.5], [1, 1.4, 1.4]], standDepthM: 1, floatDepthM: FLOAT_FEET });
  let bed = 0;
  let afloat = false;
  // The application chooses the supporting surface: the bed while standing, the floating depth while afloat.
  const world = new CollisionWorld({ heightAt: () => (afloat ? Math.max(bed, -FLOAT_FEET) : bed), baseMinY: -2, baseMaxY: 0 });
  const walker = new Walker(world);
  walker.teleport(0, 0, 0, 0);
  const intent = newWalkIntent();
  intent.moveZ = 1;
  const skeleton = new Skeleton([
    { name: 'root', parent: -1, joint: [0, 0, 0] },
    { name: 'arm', parent: 0, joint: [0.2, 1, 0] },
  ]);
  const dry = new Pose(skeleton), stroke = new Pose(skeleton), pose = new Pose(skeleton);
  const weight: DampedWeight = { x: 0, v: 0, a: 0, av: 0 };
  const dt = walker.stepSeconds;
  const legs: CrossingLeg[] = [];
  let transitions = 0, flips = 0, above = false, minMix = Infinity, maxMix = -Infinity;
  for (const depth of CROSSING_DEPTHS) {
    const from = bed;
    for (let step = 1; step <= LEG_STEPS; ++step) {
      const t = step / LEG_STEPS;
      bed = (1 - t) * from + t * -depth; // exactly -depth at the leg's end
      const d = -bed;
      const next = profile.apply(walker, d, afloat);
      walker.retune({ jumpSpeedMps: d < 0.6 ? 4 : 0 });
      if (next !== afloat) transitions++;
      afloat = next;
      // What a single threshold at the floating depth would do: the waterline crosses it again and again.
      if (d >= FLOAT_FEET !== above) flips++;
      above = d >= FLOAT_FEET;
      walker.step(intent);
      const mix = stepDampedWeight(weight, afloat ? 1 : 0, 12, dt);
      minMix = Math.min(minMix, mix);
      maxMix = Math.max(maxMix, mix);
      setBoneEuler(stroke, 1, -1 + Math.sin(step * Math.PI / 30) * 0.4, 0, 0);
      blendPose(pose, dry, stroke, mix);
      assert(pose.rot.every(Number.isFinite), 'blended pose is finite');
    }
    legs.push({
      depth,
      afloat,
      speed: walker.lastStepDistance / dt,
      want: profile.speedsAt(depth, { walkSpeedMps: 0, runSpeedMps: 0 }).walkSpeedMps,
      mix: weight.x,
      z: walker.position[2]!,
      y: walker.position[1]!,
    });
  }
  return { legs, transitions, flips, weight: { ...weight }, minMix, maxMix };
}

export const WATER_SCENARIOS: Scenario[] = [{
  name: 'water-depth-crossing',
  run() {
    const profile = (speeds: WaterSpeed[], standDepthM: number, floatDepthM: number): WaterMovement => new WaterMovement({ speeds, standDepthM, floatDepthM });
    assert.throws(() => profile([], 1, 2));
    assert.throws(() => profile([[0, 1, 2]], 2, 1));
    assert.throws(() => profile([[1, 1, 2], [1, 2, 3]], 1, 2));
    assert.throws(() => profile([[1, 1, NaN]], 1, 2));
    const curve = profile([[0.25, 2, 5], [0.75, 1, 2], [1, 1.5, 1.5]], 1, 1.2);
    const at = (d: number): { walkSpeedMps: number; runSpeedMps: number } => curve.speedsAt(d, { walkSpeedMps: 0, runSpeedMps: 0 });
    assert.deepEqual(at(-1), { walkSpeedMps: 2, runSpeedMps: 5 });
    assert.deepEqual(at(0.5), { walkSpeedMps: 1.5, runSpeedMps: 3.5 });
    assert.deepEqual(at(9), at(1));
    // `apply` retunes the walk and run speeds to the depth and returns the afloat bit.
    const w = new Walker(new CollisionWorld({ heightAt: () => 0 }));
    const floats = curve.apply(w, 0.5, false);
    assert(!floats && w.setup.walkSpeedMps === 1.5 && w.setup.runSpeedMps === 3.5 && curve.apply(w, 1.2, false));
    let afloat = false;
    const states = [0, 1.1, 1.2, 1.1, 1.2, 1, 0.99, 1.1].map(d => afloat = curve.afloat(d, afloat));
    assert.deepEqual(states, [false, false, true, true, true, true, false, false]);
    return pass('continuous speed, threshold equality and reversal without chatter');
  },
}, {
  name: 'water-pose-replay',
  run() {
    const w = { x: 0, v: 0, a: 0, av: 0 };
    const start = { ...w };
    assert.throws(() => stepDampedWeight(w, 1, 0, 1));
    assert.throws(() => stepDampedWeight(w, 1, 10, -1));
    assert.throws(() => stepDampedWeight(w, NaN, 10, 1));
    assert.equal(stepDampedWeight(w, 1, 10, 0), 0);
    assert.deepEqual(w, start);
    for (let i = 0; i < 40; ++i) {
      const last = w.x;
      stepDampedWeight(w, 1, 9, 1 / 60);
      assert(w.x > last && w.x < 1);
    }
    const saved = { ...w };
    for (const state of [w, saved]) {
      for (let i = 0; i < 120; ++i) stepDampedWeight(state, 0, 9, i % 2 ? 1 / 30 : 1 / 90);
    }
    assert.deepEqual(w, saved);
    assert(w.x >= 0 && w.x < 0.001);
    return pass('saved blend resumes exactly after reversal with uneven time steps');
  },
}, {
  name: 'water-walker-crossing',
  run() {
    const run = crossing();
    const { legs } = run;
    const at = (depth: number, from = 0): CrossingLeg => legs[CROSSING_DEPTHS.indexOf(depth, from)]!;
    // Every leg ends at the profile's walking speed for its depth: slower while wading, the swim speed afloat.
    for (const leg of legs) assert(Math.abs(leg.speed - leg.want) < 0.02, `depth ${leg.depth}: speed ${f(leg.speed)}, want ${f(leg.want)}`);
    // Entry: dry ground, then wading slows the body down.
    assert(!legs[0]!.afloat && Math.abs(legs[0]!.speed - 2) < 0.02);
    assert(!at(0.6).afloat && at(0.6).speed < legs[0]!.speed - 0.9);
    assert(!at(1.1).afloat);
    // The waterline wavers across the floating depth (1.2 → 1.1 → 1.22 → 1.02): the body floats from the first
    // crossing on and stays afloat until the water is shallower than the standing depth (0.95).
    assert.deepEqual(legs.map((l) => l.afloat), [false, false, false, true, true, true, true, false, false, false]);
    assert(run.flips >= 4, `a single threshold would flip ${run.flips} times`);
    assert.equal(run.transitions, 2);
    // The swim: the body moves on afloat, held at the floating depth over the deepest bed.
    const swum = at(1.02).z - at(1.2).z;
    assert(swum > 3 * 1.4 - 0.1, `swum ${f(swum)} m in three legs`);
    assert(Math.abs(at(1.22).y + FLOAT_FEET) < 0.01, `afloat at ${f(at(1.22).y)} over a bed at -1.22`);
    // The arm blend follows the bit without leaving 0 to 1 and is back on the dry pose at the end.
    assert(run.minMix >= 0 && run.maxMix <= 1 && run.maxMix > 0.95, `mix ${f(run.minMix)} to ${f(run.maxMix)}`);
    // The return: dry, standing at the surface's height, walking at the dry speed.
    const end = legs[legs.length - 1]!;
    assert(!end.afloat && run.weight.x < 0.01 && Math.abs(end.y) < 0.01 && end.z > 10);
    // The same script gives the same bits.
    assert.deepEqual(crossing(), run);
    return pass(`${run.transitions} transitions where one threshold flips ${run.flips} times, wading ${f(at(0.6).speed, 2)} m/s, swimming ${f(at(1.22).speed, 2)} m/s over ${f(swum, 2)} m, back on dry ground at z ${f(end.z, 2)}`);
  },
}];
