// A fixed-step shoreline crossing. The waterline moves back and forth inside the hysteresis band.
import assert from 'node:assert/strict';
import { blendPose, Pose, setBoneEuler, Skeleton, stepDampedWeight } from 'wallhammer-web/motion';
import { CollisionWorld, newWalkIntent, Walker, WaterMovement } from 'wallhammer-web/world';

const profile = new WaterMovement([[0, 2, 4], [0.6, 1, 1.5], [1, 1.4, 1.4]], 1, 1.2);
let bottom = 0;
const walker = new Walker(new CollisionWorld({ heightAt: () => Math.max(-1.2, bottom), baseMinY: -2, baseMaxY: 0 }));
walker.teleport(0, 0, 0, 0);
const intent = newWalkIntent();
intent.forward = 1;
const skeleton = new Skeleton([
  { name: 'root', parent: -1, joint: [0, 0, 0] },
  { name: 'arm', parent: 0, joint: [0.2, 1, 0] },
]);
const dry = new Pose(skeleton), stroke = new Pose(skeleton), pose = new Pose(skeleton);
const weight = { x: 0, v: 0, a: 0, av: 0 };
let afloat = false, transitions = 0;
const dt = 1 / walker.setup.stepHz;
for (const depth of [0, 0.6, 1.1, 1.2, 1.1, 1.22, 1.02, 0.95, 0.6, 0]) {
  const start = bottom;
  for (let step = 1; step <= 60; ++step) {
    bottom = start + (-depth - start) * step / 60;
    const speeds = profile.speedsAt(-bottom);
    walker.retune({ walkSpeed: speeds.walk, runSpeed: speeds.run, jumpSpeed: -bottom < 0.6 ? 4 : 0 });
    const next = profile.afloat(-bottom, afloat);
    if (next !== afloat) transitions++;
    afloat = next;
    walker.step(intent);
    const mix = stepDampedWeight(weight, afloat ? 1 : 0, 12, dt);
    setBoneEuler(stroke, 1, -1 + Math.sin(step * Math.PI / 30) * 0.4, 0, 0);
    blendPose(pose, dry, stroke, mix);
    assert(pose.rot.every(Number.isFinite) && mix >= 0 && mix <= 1);
  }
  console.log({ depth, afloat, speed: walker.setup.walkSpeed, arm: pose.rot[4], height: walker.position[1] });
}
assert.equal(transitions, 2);
assert(!afloat && weight.x < 0.01 && Math.abs(walker.position[1]!) < 0.01);
