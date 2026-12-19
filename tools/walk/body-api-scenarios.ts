// Scenarios of the shared body API (world/body.ts and the bodies): the vertical queries of the collision world in
// (x, y, z) order and the top of a column, setting a body down there, the per-step hooks of `advance`, the rate check
// of `simState`, the walker's own step-down limit and the flying body's retune.
//
//   node tools/walk/check.ts body-     these scenarios alone

import { CollisionWorld } from '../../packages/wallhammer-web/src/world/collide.ts';
import { FLYING_TUNING_KEYS, FlyingBody } from '../../packages/wallhammer-web/src/world/flying.ts';
import { Walker, newWalkIntent } from '../../packages/wallhammer-web/src/world/walker.ts';
import type { WalkIntent } from '../../packages/wallhammer-web/src/world/walker.ts';
import { WheeledBody, WheeledGroup } from '../../packages/wallhammer-web/src/world/wheeled.ts';
import { verdict } from './scenario.ts';
import type { Scenario } from './scenario.ts';

/** Flat base at 0 with a standable box (top 0.5 m) round the origin and a slab from 2 m to 2.5 m over (10, 0). */
function room(): CollisionWorld {
  const w = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
  w.addBox({ x: 0, z: 0, halfX: 1, halfZ: 1, minY: 0, maxY: 0.5, tag: 3 });
  w.addBox({ x: 10, z: 0, halfX: 1, halfZ: 1, minY: 2, maxY: 2.5 });
  return w;
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.prototype.every.call(a, (x: number, i: number) => x === b[i]);

export const BODY_API_SCENARIOS: Scenario[] = [
  {
    name: 'body-vertical-queries-and-set-down',
    run() {
      const w = room();
      const got = [
        w.groundBelow(0, 0.2, 0, 0.35), // 0.5: the top is within a step
        w.groundBelow(0, 0, 0, 0.35), // 0: the top is too high
        w.groundTagBelow(0, 0.2, 0, 0.35), // 3
        w.ceilingAbove(10, 1, 0), // 2
        w.topAt(0, 0), // 0.5
        w.topAt(1.2, 0), // 0: off the box
        w.topAt(1.2, 0, 0.3), // 0.5: the disc reaches it
        w.topAt(10, 0), // 2.5
      ];
      const want = [0.5, 0, 3, 2, 0.5, 0, 0.5, 2.5];
      const walker = new Walker(w);
      walker.setDown(1.2, 0, 1);
      const flyer = new FlyingBody(w);
      flyer.setDown(10, 0, -1);
      const car = new WheeledBody(w);
      car.setDown(5, 0, 0.5);
      const ok = same(got, want) && walker.position[1] === 0.5 && walker.yaw === 1 && flyer.grounded && flyer.position[1] === 2.5 && flyer.yaw === -1
        && car.position[1] === car.restHeight && car.yaw > 0.49 && car.yaw < 0.51;
      return verdict(ok, `queries ${got.join(', ')} (want ${want.join(', ')}); walker set down at ${walker.position[1]} m, flyer at ${flyer.position[1]} m grounded ${flyer.grounded}, wheeled at rest height ${car.position[1] === car.restHeight}`);
    },
  },
  {
    name: 'body-step-hooks',
    run() {
      // A walker retuned before every step from the step's number and asked to jump in the third, against the same
      // steps by hand.
      const speedOf = (i: number): number => 1 + i * 0.25;
      const a = new Walker(new CollisionWorld({ heightAt: () => 0 }));
      a.setDown(0, 0, 0);
      const it = newWalkIntent();
      it.moveZ = -1;
      const order: string[] = [];
      let k = 0;
      const hooks = {
        beforeStep: (intent: WalkIntent, i: number): void => {
          order.push(`b${i}`);
          a.retune({ walkSpeedMps: speedOf(k) });
          intent.jump = k++ === 2;
        },
        afterStep: (i: number): void => void order.push(`a${i}`),
      };
      const n = a.advance(6 / 60, it, hooks);
      const b = new Walker(new CollisionWorld({ heightAt: () => 0 }));
      b.setDown(0, 0, 0);
      const by = newWalkIntent();
      by.moveZ = -1;
      for (let i = 0; i < 6; i++) {
        b.retune({ walkSpeedMps: speedOf(i) });
        by.jump = i === 2;
        b.step(by);
      }
      const ok = n === 6 && same(a.position, b.position) && same(a.velocity, b.velocity) && !a.grounded && order.join() === 'b0,a0,b1,a1,b2,a2,b3,a3,b4,a4,b5,a5';
      return verdict(ok, `${n} steps; hooks ${order.join(' ')}; ${same(a.position, b.position) ? 'bit-equal to' : 'differs from'} the same steps by hand; in the air after the hook's jump ${!a.grounded}`);
    },
  },
  {
    name: 'body-sim-state-rate',
    run() {
      const w = room();
      const walker = new Walker(w);
      const flyer = new FlyingBody(w);
      const car = new WheeledBody(w);
      const group = new WheeledGroup([new WheeledBody(w)]);
      let refused = 0;
      let message = '';
      for (const make of [() => walker.simState('w', { hz: 20 }), () => flyer.simState('f', { hz: 20 }), () => car.simState('c', { hz: 20 }), () => group.simState('g', { hz: 20 })]) {
        try {
          make();
        } catch (e) {
          refused++;
          message ||= e instanceof Error ? e.message : String(e);
        }
      }
      const fine = [walker.simState('w', { hz: 60 }), flyer.simState('f', { hz: 60 }), car.simState('c', { hz: 60 }), group.simState('g', { hz: 60 })].every((p) => typeof p.save === 'function');
      return verdict(refused === 4 && fine && message.includes('20 Hz') && message.includes('60 Hz'), `20 Hz refused by ${refused} of 4 bodies ("${message}"); 60 Hz taken ${fine}`);
    },
  },
  {
    name: 'walker-max-step-down',
    run() {
      // A 0.5 m ledge at z −1: the default (step down = step up, 0.35 m) falls off it, 0.6 m follows it down.
      const ledge = (): CollisionWorld => {
        const w = new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 });
        w.addBox({ x: 0, z: 2, halfX: 5, halfZ: 3, minY: 0, maxY: 0.5 });
        return w;
      };
      const run = (setup: { maxStepDownM?: number }): { airSteps: number; w: Walker } => {
        const w = new Walker(ledge(), setup);
        w.setDown(0, 0, 0);
        const it = newWalkIntent();
        it.moveZ = -1;
        let airSteps = 0;
        for (let i = 0; i < 90; i++) {
          w.step(it);
          if (!w.grounded) airSteps++;
        }
        return { airSteps, w };
      };
      const byDefault = run({});
      const sameAsUp = run({ maxStepDownM: 0.35 });
      const deep = run({ maxStepDownM: 0.6 });
      const equal = same(byDefault.w.saveState(), sameAsUp.w.saveState());
      const ok = byDefault.airSteps > 0 && deep.airSteps === 0 && equal && deep.w.position[1] === 0;
      return verdict(ok, `steps in the air off a 0.5 m ledge: default ${byDefault.airSteps}, maxStepDownM 0.6 ${deep.airSteps}; default equals maxStepDownM = maxStepUpM ${equal}`);
    },
  },
  {
    name: 'flying-retune',
    run() {
      const b = new FlyingBody(room());
      const hull = b.setup.hull;
      const tuning = { skipTag: 3, glideRatio: 6 };
      b.retune(tuning);
      // Fields outside FlyingTuning are not changed by retune.
      b.retune({ gravity: 1, stepHz: 10, hull: [0, 0, 0, 9] } as unknown as Parameters<FlyingBody['retune']>[0]);
      const fixed = ['hull', 'groundHull', 'gravity', 'stepHz', 'maxStepsPerAdvance', 'maxStepUpM', 'maxStepDownM'].every((k) => !(FLYING_TUNING_KEYS as readonly string[]).includes(k));
      const ok = b.setup.skipTag === 3 && b.setup.glideRatio === 6 && b.setup.gravity === 9.81 && b.setup.stepHz === 60 && b.setup.hull === hull && fixed;
      return verdict(ok, `skipTag ${b.setup.skipTag}, glideRatio ${b.setup.glideRatio}; gravity ${b.setup.gravity}, stepHz ${b.setup.stepHz} and the hull kept; ${FLYING_TUNING_KEYS.length} tuning keys, none of the fixed fields ${fixed}`);
    },
  },
];
