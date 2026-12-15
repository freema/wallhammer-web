import assert from 'node:assert/strict';
import { WaterMovement } from '../../packages/wallhammer-web/src/world/water-movement.ts';
import { stepDampedWeight } from '../../packages/wallhammer-web/src/motion/damped-weight.ts';
import { pass, type Scenario } from './scenario.ts';

export const WATER_SCENARIOS: Scenario[] = [{
  name: 'water-depth-crossing',
  run() {
    assert.throws(() => new WaterMovement([], 1, 2));
    assert.throws(() => new WaterMovement([[0, 1, 2]], 2, 1));
    assert.throws(() => new WaterMovement([[1, 1, 2], [1, 2, 3]], 1, 2));
    assert.throws(() => new WaterMovement([[1, 1, NaN]], 1, 2));
    const curve = new WaterMovement([[0.25, 2, 5], [0.75, 1, 2], [1, 1.5, 1.5]], 1, 1.2);
    assert.deepEqual(curve.speedsAt(-1), { walk: 2, run: 5 });
    assert.deepEqual(curve.speedsAt(0.5), { walk: 1.5, run: 3.5 });
    assert.deepEqual(curve.speedsAt(9), curve.speedsAt(1));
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
}];
