// Scenarios of the engine's pieces for bodies that carry other bodies, on made-up worlds (no example code): free places
// to stand beside a carrier (`CollisionWorld.standSpot`, `firstStandSpot`) and the nearest one round a point
// (`nearestStandSpot`), getting off with the walker put where it
// will stand at once (`releaseToWalker`), fixed steps out of frame times (`FixedSteps` in core, behind `Walker` and
// `WheeledGroup`) and the group's hook after every step.

import { FrameSet, quatAxisTurns } from '../../packages/wallhammer-web/src/base/frames.ts';
import { FixedSteps } from '../../packages/wallhammer-web/src/core/fixed-steps.ts';
import { SeatTransition } from '../../packages/wallhammer-web/src/motion/seat-transition.ts';
import { CollisionWorld, newSlideResult } from '../../packages/wallhammer-web/src/world/collide.ts';
import type { StandSpotOptions } from '../../packages/wallhammer-web/src/world/collide.ts';
import { attachFromWalker, releaseToWalker } from '../../packages/wallhammer-web/src/world/seat-walker.ts';
import { Walker, newWalkIntent } from '../../packages/wallhammer-web/src/world/walker.ts';
import { WheeledBody, WheeledGroup, newWheeledIntent } from '../../packages/wallhammer-web/src/world/wheeled.ts';
import type { WheeledIntent } from '../../packages/wallhammer-web/src/world/wheeled.ts';
import { f, verdict } from './scenario.ts';
import type { Scenario } from './scenario.ts';

const flat = (): CollisionWorld => new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
const BODY: StandSpotOptions = { radiusM: 0.3, heightM: 1.7, maxStepUpM: 0.35 };

export const SEAT_SCENARIOS: Scenario[] = [
  {
    name: 'moving-support-takeoff',
    run() {
      const frames = new FrameSet();
      const world = frames.add('world');
      const deck = frames.add('turntable', world, { origin: [7, 3, 9], rotation: quatAxisTurns([0, 1, 0], 0.25) });
      frames.setMotion(deck, [4, 0, 2], [0, 0.5, 0]);
      const walker = new Walker(flat());
      walker.teleport(2, 0, 0, 0);
      const intent = newWalkIntent();
      walker.step(intent);
      const carried = frames.convertState([2, 0, 0], [0, 0, 0], deck, world);
      const close = (a: ArrayLike<number>, x: number, y: number, z: number) =>
        Math.hypot(a[0]! - x, a[1]! - y, a[2]! - z) < 1e-8;
      if (!close(carried.position, 7, 3, 7) || !close(carried.velocity, 3, 0, 2)) return verdict(false, 'stationary rider');
      // Jump from a moving local floor with a nonzero speed relative to that floor.
      walker.velocity[2] = 1;
      intent.jump = true;
      walker.step(intent);
      const p = walker.position, speed = walker.velocity;
      const x = p[0]!, y = p[1]!, z = p[2]!, u = speed[0]!, v = speed[1]!, w = speed[2]!;
      const released = frames.convertState([x, y, z], [u, v, w], deck, world);
      const back = frames.convertState(released.position, released.velocity, world, deck);
      const heading = frames.convertDirection([0, 0, -1], deck, world);
      frames.setOrigin(deck, [100, 0, 0]);
      return verdict(!walker.grounded && v > 0 && w > 0 && close(heading, -1, 0, 0)
        && close(released.position, 7 + z, 3 + y, 9 - x)
        && close(released.velocity, 4 + w - 0.5 * x, v, 2 - u - 0.5 * z)
        && close(back.position, x, y, z) && close(back.velocity, u, v, w),
      'local jump, translated and spinning floor, world release, inverse velocity and heading');
    },
  },
  {
    name: 'stand-spot-wall-drop-step',
    run() {
      // A carrier at the origin (its own box 1 × 2 m, a solid); candidates 1.2 m to each side. A wall 0.9 m to the
      // left blocks the left; a pit to the right is too deep, a low box (0.2 m) still stands, a high one (0.6 m) not.
      const w = flat();
      w.addBox({ x: 0, z: 0, halfX: 0.5, halfZ: 1, minY: 0, maxY: 1.5 });
      const left = [-0.85, 0, -1.2, 0];
      const right = [0.85, 0, 1.2, 0];
      const free = { l: w.standSpot(-0.85, 0, -1.2, 0, 0, BODY), r: w.standSpot(0.85, 0, 1.2, 0, 0, BODY) };
      const wall = w.addBox({ x: -0.95, z: 0, halfX: 0.05, halfZ: 3, minY: 0, maxY: 2 });
      const walled = w.standSpot(-0.85, 0, -1.2, 0, 0, BODY);
      const out = new Float64Array(3);
      const first = w.firstStandSpot([...left, ...right], 0, BODY, out);
      w.remove(wall);
      const low = w.addBox({ x: 1.2, z: 0, halfX: 0.5, halfZ: 0.5, minY: 0, maxY: 0.2, standable: true });
      const onLow = w.standSpot(0.85, 0, 1.2, 0, 0, BODY);
      w.remove(low);
      const high = w.addBox({ x: 1.2, z: 0, halfX: 0.5, halfZ: 0.5, minY: 0, maxY: 0.6, standable: true });
      const onHigh = w.standSpot(0.85, 0, 1.2, 0, 0, BODY);
      w.remove(high);
      const pit = new CollisionWorld({ heightAt: (x) => (x > 1 ? -0.8 : 0) });
      const overPit = pit.standSpot(0.85, 0, 1.2, 0, 0, BODY);
      const none = pit.firstStandSpot([0.85, 0, 1.2, 0], 0, BODY);
      const ok = free.l === 0 && free.r === 0 && Number.isNaN(walled) && first === 1 && out[0] === 1.2 && out[1] === 0 && Math.abs(onLow - 0.2) < 1e-12 && Number.isNaN(onHigh) && Number.isNaN(overPit) && none === -1;
      return verdict(ok, `open sides ${f(free.l)}/${f(free.r)}, left by the wall ${f(walled)}, first free ${first} at (${f(out[0]!)}, ${f(out[1]!)}), on a 0.2 m box ${f(onLow)}, on a 0.6 m box ${f(onHigh)}, over a 0.8 m pit ${f(overPit)} (none: ${none})`);
    },
  },
  {
    name: 'nearest-stand-spot-rings',
    run() {
      // A body of 0.3 × 1.7 m round points where it does not fit: inside a 2 × 2 m block, in a slot narrower than the
      // body (where pushing out fails), over a deep pit, under a low overhang; on a low crate it fits where it is.
      const out = new Float64Array(3);
      const at = (w: CollisionWorld, x: number, y: number, z: number, height = 1.7, o = {}): string => {
        const r = w.nearestStandSpot(x, y, z, 0.3, height, o, out);
        return r === null ? 'none' : `${f(r[0]!)},${f(r[1]!)},${f(r[2]!)}`;
      };
      const free = flat();
      const open = at(free, 2, 0, 3);
      const block = flat();
      block.addBox({ x: 0, z: 0, halfX: 1, halfZ: 1, minY: 0, maxY: 2 });
      const inBlock = at(block, 0, 0, 0);
      // The same block with a thin bar along +x: the first free candidate turns toward +z.
      const barred = flat();
      barred.addBox({ x: 0, z: 0, halfX: 1, halfZ: 1, minY: 0, maxY: 2 });
      barred.addBox({ x: 1.6, z: 0, halfX: 0.4, halfZ: 0.2, minY: 0, maxY: 2 });
      const r = barred.nearestStandSpot(0, 0, 0, 0.3, 1.7);
      const turned = r !== null && Math.abs(Math.hypot(r[0], r[2]) - 1.5) < 1e-12 && r[2] > 1 && r[0] > 0;
      // A slot 0.4 m wide between two walls 6 m long: the body cannot be pushed out across it.
      const slot = flat();
      slot.addBox({ x: -0.7, z: 0, halfX: 0.5, halfZ: 3, minY: 0, maxY: 2 });
      slot.addBox({ x: 0.7, z: 0, halfX: 0.5, halfZ: 3, minY: 0, maxY: 2 });
      const stuck = slot.slide(0, 0, 0.3, 0.35, 1.7, 0, 0, newSlideResult());
      let overlapping = false;
      slot.query(stuck.x, stuck.z, 0.3, (_id, _tag, d) => void (overlapping ||= d < 0.29));
      const inSlot = at(slot, 0, 0, 0);
      const pit = new CollisionWorld({ heightAt: (x) => (x < 1 ? -2 : 0) });
      const overPit = at(pit, 0, 0, 0);
      const roof = flat();
      roof.addBox({ x: 0, z: 0, halfX: 2, halfZ: 2, minY: 1, maxY: 3 });
      const tall = at(roof, 0, 0, 0);
      const short = at(roof, 0, 0, 0, 0.9);
      const crate = flat();
      crate.addBox({ x: 5, z: 5, halfX: 0.5, halfZ: 0.5, minY: 0, maxY: 0.2 });
      const onCrate = at(crate, 5, 0, 5);
      const big = flat();
      big.addBox({ x: 0, z: 0, halfX: 10, halfZ: 10, minY: 0, maxY: 3 });
      const none = big.nearestStandSpot(0, 0, 0, 0.3, 1.7, { reachM: 5 }, out);
      const same = block.nearestStandSpot(0, 0, 0, 0.3, 1.7, {}, out) === out;
      const ok = open === '2.000,0.000,3.000' && inBlock === '1.500,0.000,0.000' && turned && overlapping && inSlot === '1.500,0.000,0.000'
        && overPit === '1.000,0.000,0.000' && tall === '2.500,0.000,0.000' && short === '0.000,0.000,0.000' && onCrate === '5.000,0.200,5.000' && none === null && same;
      return verdict(ok, `free ${open}; in a block ${inBlock}; barred along +x ${r ? `${f(r[0])},${f(r[2])}` : 'none'}; in a slot ${inSlot} (still in a wall after slide ${overlapping}); over a pit ${overPit}; under an overhang ${tall} (0.9 m tall: ${short}); on a crate ${onCrate}; in a 20 m block within 5 m ${none}; out reused ${same}`);
    },
  },
  {
    name: 'release-walker-at-once',
    run() {
      // Getting on from the walker's place, then off: the walker is at the place it will stand from the first moment
      // of getting off, and a release while not held changes nothing.
      const w = flat();
      const walker = new Walker(w);
      walker.teleport(2, 0, 3, 0.5);
      const tr = new SeatTransition({ attach: { seconds: 1 }, release: { seconds: 1 } });
      const early = releaseToWalker(tr, walker, 9, 0, 9, 0);
      const stayed = walker.position[0] === 2 && walker.position[2] === 3;
      attachFromWalker(tr, walker, 0.5);
      const from = tr.from[0] === 2 && tr.from[2] === 3 && tr.from[3] === 0.5;
      for (let i = 0; i < 120; i++) tr.advance(1 / 60);
      const held = tr.phase === 'held';
      const released = releaseToWalker(tr, walker, 5, 0, 6, 1);
      const there = walker.position[0] === 5 && walker.position[2] === 6 && walker.yaw === 1 && tr.phase === 'release';
      return verdict(!early && stayed && from && held && released && there, `release before getting on refused ${!early} (walker kept ${stayed}), getting on from the walker ${from}, held ${held}, walker at the place as getting off starts ${there}`);
    },
  },
  {
    name: 'fixed-steps-frame-times',
    run() {
      // The same 2 s of frames at 1/30, 1/60 and uneven times run the same number of steps; a walker advanced by them
      // ends bit-equal to one stepped by hand; a pause of 1 s runs at most `maxSteps`.
      const count = (dts: number[]): number => {
        const fs = new FixedSteps(1 / 60, 15);
        let n = 0;
        for (const dt of dts) fs.advance(dt, () => n++);
        return n;
      };
      const uneven: number[] = [];
      for (let t = 0, i = 0; t < 2 - 1e-9; i++) {
        const dt = Math.min(2 - t, [0.011, 0.023, 0.0167, 0.031][i % 4]!);
        uneven.push(dt);
        t += dt;
      }
      const a = count(new Array(60).fill(1 / 30)), b = count(new Array(120).fill(1 / 60)), c = count(uneven);
      const stalled = count([1]);
      const w = flat();
      const i = newWalkIntent();
      i.moveZ = -1;
      const p = new Walker(w), q = new Walker(w);
      for (let k = 0; k < 60; k++) p.advance(1 / 30, i);
      for (let k = 0; k < 120; k++) q.step(i);
      const same = p.position[2] === q.position[2] && p.velocity[2] === q.velocity[2];
      return verdict(a === 120 && b === 120 && c === 120 && stalled === 15 && same, `steps of 2 s at 1/30 ${a}, at 1/60 ${b}, uneven ${c}; a 1 s stall ${stalled}; a walker by frames equals one by steps ${same} (z ${f(p.position[2]!)})`);
    },
  },
  {
    name: 'wheeled-group-after-step',
    run() {
      // The hook runs once after every step and may change the intents of the next one: a group advanced by frames
      // with a hook that switches the throttle on at step 30 ends bit-equal to one stepped by hand the same way.
      const run = (frames: boolean): { state: Uint8Array; calls: number; steps: number } => {
        const w = flat();
        const bodies = [new WheeledBody(w), new WheeledBody(w)];
        bodies[0]!.teleport(0, bodies[0]!.restHeight, 0, 0);
        bodies[1]!.teleport(4, bodies[1]!.restHeight, 0, 0);
        const g = new WheeledGroup(bodies);
        const go = newWheeledIntent();
        go.throttle = 1;
        const intents: (WheeledIntent | null)[] = [null, null];
        let calls = 0, steps = 0;
        const after = (): void => {
          calls++;
          if (calls === 30) intents[0] = go;
        };
        const hooks = { afterStep: after };
        if (frames) for (let k = 0; k < 45; k++) steps += g.advance(1 / 30, intents, hooks);
        else
          for (let k = 0; k < 90; k++) {
            g.step(intents);
            after();
            steps++;
          }
        const s0 = bodies[0]!.saveState(), s1 = bodies[1]!.saveState();
        const state = new Uint8Array(s0.length + s1.length);
        state.set(s0);
        state.set(s1, s0.length);
        return { state, calls, steps };
      };
      const a = run(true), b = run(false);
      let same = a.state.length === b.state.length;
      for (let i = 0; same && i < a.state.length; i++) same = a.state[i] === b.state[i];
      return verdict(same && a.calls === 90 && a.steps === 90, `hook called ${a.calls} times in ${a.steps} steps; by frames equal to by hand ${same}`);
    },
  },
];
