# Rolling body

`RollingBody` (in `wallhammer-web/world`) is a sphere over a `CollisionWorld`: it rolls along the base and the tops of solids, follows slopes, flies off edges, bounces off what it hits and comes to rest. It runs in fixed steps, also in plain Node, and gives the same bits in every JavaScript engine, so a run can be replayed elsewhere from its launches.

The example `rolling` (`examples/rolling` in the repository) shows it on a table with a sliding box and prints the hash of a fixed run, which `pnpm check:walk` holds for Node.

## Create and step

<!-- check: wrap -->
```ts
import { CollisionWorld, RollingBody } from 'wallhammer-web/world';
import { mat34Identity } from 'wallhammer-web/base';

const world = new CollisionWorld({ heightAt: (x, z) => 0.02 * x });
world.addBox({ x: 4, z: 0, halfX: 0.1, halfZ: 2, yawRad: 0.3, minY: -1, maxY: 1 });
const body = new RollingBody(world, { radiusM: 0.05, rollingResistanceMps2: 0.8 });
body.setDown(0, 0);
body.launch(3, 0, 0.5); // m/s

const pose = mat34Identity();
function frame(dt: number): void {
  body.advance(dt);
  body.renderMatrix(pose); // between the last two steps; a sphere of radius 1 still needs the scale
  if (body.resting) body.launch(-1, 0, 0);
}
frame(1 / 60);
```

Metres, seconds, +y up. Fields left out take `DEFAULT_ROLLING_BODY`. The constructor throws unless `radiusM` and `stepHz` are positive and `gravity` and `inertiaShare` are not negative.

| Member | Meaning |
| --- | --- |
| `setDown(x, z)`, `teleport(x, y, z)` | Without speed on the highest surface at (x, z); the centre at a point. |
| `launch(vx, vy, vz)`, `addVelocity(dvx, dvy, dvz)` | Sets the velocity or adds to it (an impulse over the mass). Both wake the body. |
| `advance(dt, hooks?)`, `step()` | The fixed steps due (returns their number; past `maxStepsPerAdvance` the rest is dropped), or exactly one. `beforeStep(body, i)` and `afterStep(i)` run round each step. |
| `renderMatrix(out, alpha?)`, `renderTransform(out, alpha?)` | Between the last two steps: a matrix; x, y, z and a quaternion (7 numbers). |

Read after a step: `position` (the centre), `velocity`, `speed`, `grounded`, `resting`, `groundSolid` (−1 the base, a solid's id, −2 none), `groundTag` (−1 in the air), `groundNormal`, and for sound `impactSpeed` with `impactSolid`: the strongest impact of that step, measured across the surface. With several steps in one `advance`, read them in `afterStep`.

## Setup

`retune(tuning)` changes the fields marked ✓ (`ROLLING_TUNING_KEYS`) and wakes the body.

| Field | Default | Retune | Meaning |
| --- | --- | --- | --- |
| `radiusM`, `gravity` | 0.1, 9.81 |  | m, m/s². |
| `stepHz`, `maxStepsPerAdvance` | 60, 15 |  | Fixed steps. |
| `inertiaShare` | 0.4 |  | Moment of inertia over mass × radius²: 0.4 a full sphere. Down a slope the sphere gains 1 / (1 + this) of g·sin. |
| `rollingResistanceMps2` | 0.6 | ✓ | Deceleration on level ground, m/s²: a launch at v stops after v² / (2 × this). |
| `resistanceAt` | `null` | ✓ | The same by [surface tag](#surface-tags). |
| `restitution`, `baseRestitution` | 0.6, 0.3 | ✓ | Share of the speed across the surface given back by solids and by the base. |
| `bounceSpeedMps` | 0.15 | ✓ | Slower impacts do not bounce. Against a surface from above, gravity × one step (0.16 m/s) is added. |
| `impactFriction` | 0.1 | ✓ | Speed along the surface lost in an impact, per change of the speed across it; at most 2/7 of it for a full sphere. |
| `restSpeedMps` | 0.02 | ✓ | Below it the sphere rests where the slope cannot move it. |
| `maxSpeedMps` | 20 | ✓ | Also at most 32 radii per step. |
| `skipTag` | `NaN` | ✓ | Tag of the solids the sphere passes through; `NaN`: none. |

**Rest.** A slope holds the sphere while g × tan(slope) / (1 + `inertiaShare`) is at most the resistance: up to 4.9° with the defaults. A sphere held by walls rests after 15 steps without motion. It wakes on `launch`, `addVelocity`, `retune`, `wake()`, when a solid is moved into it, when one that touched it goes away, and when one near it has a velocity.

## Surface tags

`resistanceAt(tag)` gives the resistance on a surface: the tag of the solid the sphere is on, or the base's `baseTagAt` under its centre.

<!-- check: wrap -->
```ts
import { CollisionWorld, RollingBody } from 'wallhammer-web/world';

const SLOW = 5;
const world = new CollisionWorld({ heightAt: () => 0, baseTagAt: (x) => (x > 2 && x < 4 ? SLOW : 0) });
const body = new RollingBody(world, { resistanceAt: (tag) => (tag === SLOW ? 4 : 0.6) });
```

## Moving boxes

Before every step, move the box with `setBox` and tell the world how fast it moves with `setSolidVelocity`. The sphere is pushed or bounced with the relative velocity, and one that lies on a moving box is taken along through its rolling resistance.

<!-- check: wrap -->
```ts
import type { BoxShape, CollisionWorld, RollingBody } from 'wallhammer-web/world';
declare const world: CollisionWorld;
declare const body: RollingBody;

const box: BoxShape = { x: 0, z: 3, halfX: 0.5, halfZ: 0.1, minY: 0, maxY: 0.4 };
const id = world.addBox(box);
const hooks = {
  beforeStep: (): void => {
    const v = body.steps % 240 < 120 ? 1 : -1; // m/s, from the step count, so a replay does the same
    box.x += v * body.stepSeconds;
    world.setBox(id, box);
    world.setSolidVelocity(id, v, 0, 0);
  },
};
body.advance(1 / 60, hooks);
```

- Keep the way of a box per step below the sphere's radius. Within that limit it does not pass the sphere, however thin it is.
- Without `setSolidVelocity` a moved box shifts the sphere but gives it no speed. The velocity stays until you set it again: set 0 when the box stops.
- The velocity is one vector for the whole solid. A box that turns shifts the sphere without giving it the speed of its turning.
- A sphere pinched between a moving box and a standing solid stays on its side of the standing one, and the moving box passes over it: a box with a velocity does not act while the sphere's centre is inside it. Do not stop a box there (velocity 0); it would then push the sphere out the shortest way.

## Determinism

A step computes with + − × ÷, `Math.sqrt`, rounding and `detSinCos` only; `pnpm check:layers` enforces it (rule `inexact-arithmetic`). The same world, setup, launches and box moves per step give the same bits on a server and in a page, whatever the frame rate. That holds only if your part keeps to it:

- `heightAt`, `baseTagAt` and `resistanceAt` must be pure and exact: `detSin` and `detCos` of `wallhammer-web/base` instead of `Math.sin` and `Math.cos`, no `Math.hypot`, `Math.pow` or `**`.
- Add the solids in the same order, and drive moving ones from the step count, never from the clock.
- Launch between steps: record the step (`steps`) with the velocity.

`saveState(out?, offset?)` writes the moving state (`ROLLING_BODY_STATE_BYTES`, 192 bytes) and `loadState(bytes, offset?)` restores it into a body of the same setup; `simState(name, sim)` registers it with a `Simulation` and throws unless `sim.hz` equals `stepHz`. The solids' places and velocities are yours to restore. `orientation`, the turning you see, is worked out for drawing, is not saved and has no influence on the motion.

## Limits

- **Smooth base.** The base's normal comes from heights 0.05 m to each side. Model steps, kerbs and pits narrower than about 0.1 m as solids: a vertical step in `heightAt` tilts the normal beside it and throws the sphere sideways. The base touches the sphere under its centre only.
- **Flat tops.** Solids have flat tops and upright sides; slopes are made of the base.
- **No spin in the motion**: no side spin, back spin or curve, and no sliding before rolling.
- **One sphere.** Two bodies do not meet, and the sphere does not push solids.
- **Curves lose a little.** Without resistance a sphere in a bowl loses about 0.1 % of its energy per second; rolling round the edge of a solid it can gain a few hundredths of a J/kg.
- A step makes at most 160 moves; time left after them is dropped. A place reads at most 16 solids.
- Flat worlds only; there is no chart form for a sphere world.
