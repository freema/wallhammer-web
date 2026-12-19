// Scenarios of the flying body's take-off as an edge (`FlyingIntent.takeOff` in world/flying.ts): a leap pressed for
// one frame shorter than a fixed step is kept until a step runs (frames above the step rate lost it before), the body
// never writes the caller's intent, a call of several steps leaps once, a kept take-off travels in the saved state,
// and a take-off that a `beforeStep` hook turns on counts for its step.
//
//   node tools/walk/flying-latch-scenarios.ts     these scenarios alone (check.ts runs them with the rest)

import { pathToFileURL } from 'node:url';
import { CollisionWorld } from '../../packages/wallhammer-web/src/world/collide.ts';
import { FlyingBody, newFlyingIntent } from '../../packages/wallhammer-web/src/world/flying.ts';
import type { FlyingIntent } from '../../packages/wallhammer-web/src/world/flying.ts';
import { verdict } from './scenario.ts';
import type { Scenario } from './scenario.ts';

function grounded(): FlyingBody {
  const b = new FlyingBody(new CollisionWorld({ heightAt: () => 0, baseMinY: 0, baseMaxY: 0 }));
  b.teleport(0, 0, 0, 0);
  return b;
}

function intent(o: Partial<FlyingIntent> = {}): FlyingIntent {
  return Object.assign(newFlyingIntent(), o);
}

/** Frames of `dt` until `steps` steps ran; the take-off flag is set for the first frame only and cleared after it, as a caller does. */
function frames(b: FlyingBody, dt: number, steps: number, it: FlyingIntent): void {
  it.takeOff = true;
  while (b.steps < steps) {
    b.advance(dt, it);
    it.takeOff = false;
  }
}

export const FLYING_LATCH_SCENARIOS: Scenario[] = [
  {
    name: 'flying-take-off-short-frames',
    run() {
      // 240 Hz frames, four to a 60 Hz step: the press lands in a frame with no step due.
      const b = grounded();
      frames(b, 1 / 240, 60, intent({ beat: 1 }));
      // The reference: 60 fixed steps, the take-off in the first.
      const c = grounded();
      const it = intent({ beat: 1, takeOff: true });
      for (let i = 0; i < 60; i++) {
        c.step(it);
        it.takeOff = false;
      }
      const same = b.position.every((x, i) => x === c.position[i]) && b.velocity.every((x, i) => x === c.velocity[i]);
      const ok = b.takeOffs === 1 && c.takeOffs === 1 && same && b.position[1]! > 0.5;
      return verdict(ok, `one frame's press at 240 Hz: take-offs ${b.takeOffs}, ${b.position[1]!.toFixed(3)} m up after 60 steps; ${same ? 'bit-equal to' : 'differs from'} the leap in the first of 60 fixed steps`);
    },
  },
  {
    name: 'flying-take-off-intent-untouched',
    run() {
      const b = grounded();
      const it = intent({ takeOff: true, beat: 1 });
      // Six steps in one call: one leap, and the caller's flag stays as the caller set it.
      const n = b.advance(0.1, it);
      const kept = it.takeOff;
      const ok = n === 6 && b.takeOffs === 1 && kept === true;
      return verdict(ok, `${n} steps in one call: take-offs ${b.takeOffs}, the caller's takeOff afterwards ${kept}`);
    },
  },
  {
    name: 'flying-take-off-kept-in-state',
    run() {
      const b = grounded();
      const it = intent({ takeOff: true });
      b.advance(1 / 240, it);
      const saved = b.saveState();
      const c = grounded();
      c.loadState(saved);
      it.takeOff = false;
      b.advance(1 / 60, it);
      c.advance(1 / 60, it);
      const same = b.saveState().every((x, i) => x === c.saveState()[i]);
      const ok = b.takeOffs === 1 && c.takeOffs === 1 && same;
      return verdict(ok, `a take-off kept over a short frame, saved and loaded: take-offs ${b.takeOffs} and ${c.takeOffs}, states ${same ? 'bit-equal' : 'differ'}`);
    },
  },
  {
    name: 'flying-take-off-from-before-step',
    run() {
      const b = grounded();
      const it = intent();
      let k = 0;
      let at = -1;
      // A controller that asks for the leap in the third step of the call.
      const prepare = (i: FlyingIntent): void => {
        i.takeOff = k++ === 2;
      };
      b.advance(0.1, it, {
        beforeStep: (i) => {
          prepare(i);
          if (i.takeOff) at = b.steps;
        },
      });
      const ok = b.takeOffs === 1 && at === 2 && !b.grounded;
      return verdict(ok, `beforeStep turns takeOff on before step ${at}: take-offs ${b.takeOffs}, grounded ${b.grounded}`);
    },
  },
];

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let failed = 0;
  for (const sc of FLYING_LATCH_SCENARIOS) {
    let r;
    try {
      r = sc.run();
    } catch (e) {
      r = { ok: false, detail: `threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}` };
    }
    if (!r.ok) failed++;
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${sc.name}: ${r.detail}`);
  }
  console.log(`flying take-off: ${FLYING_LATCH_SCENARIOS.length - failed} of ${FLYING_LATCH_SCENARIOS.length} scenarios ok`);
  if (failed > 0) process.exitCode = 1;
}
