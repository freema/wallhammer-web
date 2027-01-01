# Walking

Moving a body over a world: a collision world answers where the ground and the sides are, and a walker moves over it in fixed steps. Lengths are metres, times seconds, angles radians; y is up. A heading has the convention of a view's yaw: yaw 0 faces −z, and the facing direction is (−sin yaw, −cos yaw). Everything here runs in plain Node, without DOM or graphics; `pnpm check:walk` checks it (`tools/walk/` in the repository). The camera behind a walker is [`FollowRig`](cameras.md#followrig); a whole page wiring is [A walking figure with a follow camera](cookbook.md#a-walking-figure-with-a-follow-camera).

```ts
import { CollisionWorld, Walker, newWalkIntent } from 'wallhammer-web/world';

const world = new CollisionWorld({ heightAt: () => 0 });
world.addBox({ x: 6, z: 0, halfX: 2, halfZ: 2, minY: 0, maxY: 0.3 }); // a step the body walks up
const body = new Walker(world, { runSpeedMps: 5 }); // the rest from DEFAULT_WALKER
body.setDown(0, 0); // on the ground at x 0, z 0
const intent = newWalkIntent(); // allocate once, reuse
intent.moveX = 1; // a world direction, length at most 1
for (let i = 0; i < 240; i++) body.advance(1 / 60, intent); // 4 s toward +x: onto the step
const drawAt = body.renderPosition(new Float64Array(3)); // the pose between the last two steps
console.log(drawAt, body.renderYaw(), body.grounded, body.travelled);
```

## Collision world

`CollisionWorld` (`wallhammer-web/world`) is a base surface given as a height function, plus upright solids: prisms over an outline, cylinders and turned boxes (a box is a prism with four corners). Solids are listed in a uniform grid, which queries use to gather candidates. Results go into objects you pass and reuse (`newRayHit()`, `newSlideResult()`); `forEachSolid` allocates, and `nearestStandSpot` allocates its result unless given `out`. The same inputs give the same bits, provided your `heightAt` and `baseTagAt` do.

| Constructor option | Default | Meaning |
| --- | --- | --- |
| `heightAt(x, z)` | required | The base surface. Asked everywhere, also outside `baseExtent`. |
| `cellSize` | 8 m | The grid's cell. Positive. |
| `baseMinY`, `baseMaxY` | none | Bounds of the base: a ray searches for it only between them. They are part of the world: the same bounds give the same bits, other bounds (or none) can change the last digits of where a ray meets the base, about 1e-10 m, and with them a body that stands on rays (`WheeledBody`). A recorded run must be replayed with the bounds it was recorded with. |
| `baseStep` | 0.5 m | Horizontal spacing of the samples a ray takes on the base. Positive. A ridge narrower than it can be missed. |
| `baseExtent` | none | `[minX, minZ, maxX, maxZ]`: a ray stops searching the base outside it. Without it and without a finite `maxT`, a ray that misses everything searches 100,000 lengths, which takes milliseconds. |
| `baseTagAt(x, z)` | none | The base's [surface tag](#surface-tags). |

**Solids.** Every `add…` returns a new id, or throws for a shape it cannot use: an outline with an odd count of numbers, fewer than three corners or no area, a radius that is not positive, `maxY` not above `minY`, or a place outside the grid's range. Ids are never reused.

| Member | Meaning |
| --- | --- |
| `addPrism(outline, minY, maxY, options?)` | An upright prism over a closed outline of x, z pairs (either winding, may be concave, a repeated closing point is dropped). |
| `addCylinder(x, z, radius, minY, maxY, options?)` | An upright cylinder. |
| `addBox({ x, z, halfX, halfZ, yawRad?, minY, maxY, ...options })` | A box (type `BoxShape`) turned by `yawRad` (default 0; its local +x points to (cos yaw, −sin yaw)). |
| `setBox(id, box)` | Moves a box in place. The id, the tag and the flags stay; options in `box` are ignored. Throws for an id that is not a live box, a wrong shape or a place out of range. |
| `setSolidVelocity(id, vx, vy, vz)`, `solidVelocity(id, out)` | How fast a solid moves, m/s (default 0), for bodies that touch it ([Rolling body](rolling.md#moving-boxes), [Wheeled body](wheeled.md#moving-solids)). It does not move the solid, and the walker does not read it. |
| `solidTag(id)` | The solid's tag; −1 for an unknown or removed id. |
| `SolidOptions` | `standable` (default true: its top is ground), `blocksSight` (default true: stops rays and booms; false for invisible limits), `tag` (your number, default 0, returned in hits). |
| `remove(id)`, `has(id)`, `solidCount` | A removed or unknown id is ignored. |
| `forEachSolid(fn)`, type `SolidInfo` | Every solid with its shape and options, for debug drawing. |

**Queries.**

| Member | Meaning |
| --- | --- |
| `baseHeightAt(x, z)`, `baseSlopeAt(x, z, out)` | The base height; its gradient (rise per metre along x and z, from samples at ±0.05 m) into `out`, returning its length, the tangent of the slope. |
| `groundBelow(x, y, z, maxStepUp, radius?)` | The highest of the base and of the standable tops at most `y + maxStepUp`. The base always counts. With `radius`, a top counts when the solid comes within that distance of the point (a body stands on an edge). |
| `topAt(x, z, radius?)` | The highest ground at (x, z) from any height: where to put a body down. |
| `ceilingAbove(x, y, z, radius?)` | The y of the lowest underside at or above `y`; Infinity when open. Every solid counts. Headroom is that y minus the head's. |
| `groundTagBelow(x, y, z, maxStepUp, radius?)`, `baseTagAt(x, z)` | The [surface tag](#surface-tags) of the ground `groundBelow` finds, and of the base alone. |
| `slide(x, z, radius, minY, maxY, dx, dz, out)` | Moves a circle against the sides of the solids whose height span overlaps `minY`..`maxY` (touching does not count). It slides along a side and stops in a corner; `out.x`, `out.z` are where it ends, `out.hit`, `out.nx`, `out.nz`, `out.solid` the last contact. A circle that starts inside a solid is pushed out the shortest way first. |
| `raycast(ox, oy, oz, dx, dy, dz, maxT, out)` | The first hit with the base and the solids that block sight; `t` in lengths of the direction, up to the smaller of `maxT` and 100,000. The base is found only from above. The normal is unit and turned against the ray; `solid` is −1 for the base, and `tag` then its base tag. Returns false for no hit. |
| `clearance(ox, oy, oz, dx, dy, dz, maxDist, radius)` | How far a sphere gets along the direction, metres, at most `maxDist`; 0 when it overlaps something at the origin. Against the base it compares heights, not the shortest distance to a slope. A radius of 0 or less is a ray. `boomClearance(radius)` wraps it as a `FollowRig`'s `clearance`. |
| `query(x, z, radius, visit)` | Every solid whose outline comes within `radius` of the point horizontally, whatever its height span and options: `visit(id, tag, distance)`, the distance negative inside. Returns the count. `visit` must not query the same world. |

- The base is not a side: a mover decides what slope it climbs. `slide` sees sides only; pass `minY` above the feet by the step height so a low step is not a side, and take the standing height from `groundBelow` or `topAt`.
- `slide` cuts a move into pieces of about half the radius (at least 0.02 m, at most 4,096 pieces), so it does not pass a side thinner than that; do not rely on it for extreme moves. A piece that ends inside a solid is tried shorter; the move then stops there.
- A circle that starts inside is pushed out in up to 32 passes. Where the shortest way out leads into another solid, or the gap is narrower than the circle, it stays stuck: put such a body at `nearestStandSpot` ([below](#free-places-to-stand)).

<!-- check: wrap -->
```ts
import { CollisionWorld, newRayHit, newSlideResult } from 'wallhammer-web/world';
declare const world: CollisionWorld;

// One step of a mover of radius 0.3 m, height 1.7 m, step height 0.35 m.
const slid = newSlideResult();
let y = world.groundBelow(1, 0, -1, 0.35, 0.3);
world.slide(1, -1, 0.3, y + 0.35, y + 1.7, 0.05, 0.02, slid);
y = world.groundBelow(slid.x, y, slid.z, 0.35, 0.3);
const headroom = world.ceilingAbove(slid.x, y + 1.7, slid.z, 0.3) - (y + 1.7); // Infinity when open

const hit = newRayHit();
if (world.raycast(slid.x, y + 1.6, slid.z, 1, -0.2, 0, 50, hit)) console.log(hit.t, hit.solid, hit.tag, hit.nx, hit.ny, hit.nz);
const boom = world.clearance(slid.x, y + 1.6, slid.z, -1, 0.5, 0, 4, 0.2); // a sphere of 0.2 m, at most 4 m
```

### Free places to stand

`standSpot(sx, sz, tx, tz, y, options)` asks whether a body may stand at (tx, tz) when it comes there from (sx, sz) at height `y`. A cylinder of `radiusM`, from `maxStepUpM` to `heightM` over `y`, is slid from the start to the place. It returns the ground height there, or NaN when the slide touches anything, ends farther than `toleranceM` (default 0.02 m) from the place, or the ground differs from `y` by more than `maxRiseM` (default `maxStepUpM`).

`firstStandSpot(spots, y, options, out?)` takes candidates of four numbers each (start x, z, then place x, z) in the order you prefer and returns the index of the first free one, −1 for none, with its x, ground y and z in `out`. Typical use: where a carried body gets off, left before right.

<!-- check: wrap -->
```ts
import { CollisionWorld } from 'wallhammer-web/world';
import type { StandSpotOptions } from 'wallhammer-web/world';
declare const world: CollisionWorld;
declare const x: number, y: number, z: number, yaw: number; // the carrier

const body: StandSpotOptions = { radiusM: 0.3, heightM: 1.7, maxStepUpM: 0.35 };
// The left of a body facing `yaw` is (−cos yaw, sin yaw): start 0.6 m out on its side, stand 1.2 m out.
const lx = -Math.cos(yaw), lz = Math.sin(yaw);
const spots = [
  x + 0.6 * lx, z + 0.6 * lz, x + 1.2 * lx, z + 1.2 * lz, // left
  x - 0.6 * lx, z - 0.6 * lz, x - 1.2 * lx, z - 1.2 * lz, // right
];
const at = new Float64Array(3);
const side = world.firstStandSpot(spots, y, body, at); // −1: stay on
```

`nearestStandSpot(x, y, z, radius, height, options?, out?)` finds a place round a point where a body fits and stands, without a way to it: the ground lies within `maxRiseM` of `y`, and the cylinder from `maxStepUpM` to `height` over that ground overlaps no solid. It tries the point, then rings `ringM` apart (default 0.5 m, positive) out to `reachM` (default 12 m, not negative, at most 1,000 rings), each at evenly spaced turns from +x toward +z, and returns the first sample that fits (x, ground y, z), or null. `maxStepUpM` defaults to 0.35 m and `maxRiseM` to `maxStepUpM`. Use it for a body teleported to a place nobody checked, or one stuck inside solids, and `teleport` the walker to the result.

### Surface tags

What the ground is made of (grass, sand, a deck) is a number you choose. A solid carries its `tag` (default 0); the base gets one from the option `baseTagAt(x, z)`, and is −1 without it. `groundTagBelow` returns the tag of the ground `groundBelow` finds with the same arguments: a standable solid's when the point stands on its top, otherwise the base's. A ray that hits the base reports its tag in `hit.tag`, and a `WheeledBody` keeps the tag under each wheel in `WheelState.surfaceTag` (−1 in the air). What to leave there is yours: [Prints, tyre marks and dust](cookbook.md#prints-tyre-marks-and-dust).

## Walker

`Walker` (`wallhammer-web/world`) is a kinematic body: an upright cylinder with its feet at `position` that moves over a `CollisionWorld` in fixed steps of `1 / stepHz` seconds.

| Setup option | Default | Unit | Meaning |
| --- | --- | --- | --- |
| `radiusM`, `heightM` | 0.3, 1.7 | m | The cylinder. `radiusM` positive, `heightM` above `maxStepUpM`. |
| `walkSpeedMps`, `runSpeedMps` | 1.6, 4.5 | m/s | The wanted speed at a full intent. |
| `accelerationMps2` | 20 | m/s² | Rate at which the horizontal velocity moves toward the wanted one. |
| `decelerationMps2`, `runAccelerationMps2`, `turnSpeedAtRunRadPerS` | 0 (off) | | [Momentum](#momentum). |
| `airControl` | 0 | share | Steering in the air, at `airControl × accelerationMps2`. |
| `turnSpeedRadPerS`, `airTurnSpeedRadPerS` | 12, 0 | rad/s | Fastest turn of the yaw on the ground and in the air. |
| `jumpSpeedMps` | 4.2 | m/s | Take-off speed; 0: no jumps. |
| `gravity` | 9.81 | m/s² | |
| `maxStepUpM` | 0.35 | m | The step the body climbs. |
| `maxStepDownM` | `maxStepUpM` | m | The drop the feet follow without a fall. Not negative. |
| `maxSlopeDeg` | 45 | ° | A base steeper than this is slid down. |
| `stepHz` | 60 | Hz | Fixed steps per second. Positive. |
| `maxStepsPerAdvance` | 15 | steps | Most steps per `advance`; the rest of a long stall is dropped. |
| `stepSmoothingS` | 0.1 | s | Time in which the drawn height closes about 95 % of a step up or down. |
| `uphillSpeedLoss`, `downhillSpeedGain`, `downhillSpeedLoss`, `slopeSpeedFloor`, `gradeProbeM`, `gradeSmoothingS` | 0, 0, 0, 0.25, 1 m, 0.3 s | | [Slopes and speed](#slopes-and-speed). |

A setup that breaks a bound throws. `retune(tuning)` changes the keys of `WALKER_TUNING_KEYS` (the speeds, the rates, `airControl`, `jumpSpeedMps` and the four slope factors; type `WalkerTuning`) from the next step on and keeps the state. The size, the step rate, the ground limits and the probe are fixed at construction. `WALKER_PRESETS` holds tunings to spread into a setup: `human`, `humanHeavy`, `humanLight` and `largeQuadruped` (radius 0.75 m, height 3.1 m, no jump).

**What a step does.**

- **Velocity.** On the ground the horizontal velocity moves toward the intent's direction times the walk or run speed at `accelerationMps2`. In the air it changes only at `airControl × accelerationMps2`: with the default 0 the body keeps the velocity it left the ground with.
- **Jump.** `intent.jump` starts a jump only from ground contact, not from a slope too steep to stand on; a jump on the first step after a placement can be lost. The top of a free jump is `jumpSpeedMps² / (2 × gravity)` (0.9 m by default); the highest fixed step can lie a little below it.
- **Sides.** A step up to `maxStepUpM` is not a side. The body takes a rise only where it fits under what is over it; otherwise the step is a wall. Velocity into a touched side is dropped. A solid that appears over a standing body pushes it out.
- **Ground.** The feet follow `groundBelow` with the body's radius. On the base the ground may drop by `maxStepDownM` plus the distance moved times the base's slope; a bigger drop starts a fall.
- **Steep ground.** On a base steeper than `maxSlopeDeg` (`steep`) the body slides downhill; the intent steers it across and may speed it downhill but not brake or climb.
- **Heading.** `yaw` turns toward the wanted direction (without an intent, the direction moved) at `turnSpeedRadPerS`, in the air at `airTurnSpeedRadPerS`: by default the body keeps its take-off heading until it lands.

`advance(dt, intent, hooks?)` takes real seconds, runs the steps due and carries the rest over. With the same intent at every step and no dropped time, the path does not depend on how the time is cut into frames. A jump asked while no step is due is kept for the next one. A step uses only arithmetic, `Math.sqrt` and the reproducible `detAtan2` and `detSinCos`.

- **Stepping.** `advance` returns the steps run. `hooks` (type `StepHooks`): `beforeStep(intent, i)` may change the intent or `retune` before step `i` of the call; `afterStep(i)` reads the result. `step(intent)` runs one fixed step of `stepSeconds`, for scripts and simulations.
- **Intent.** `newWalkIntent()` gives `{ moveX, moveZ, run, jump }` (a world direction of length at most 1). `walkIntentFromView(view, input, out)` fills it from `{ forward, right, run, jump }` (what `bindWalkInput` reads) and a view with `forward(out)` (a `FollowRig`, a `FreeRig`) or a yaw in radians.
- **State.** `position`, `velocity` (`Float64Array`s, read only), `yaw`, `grounded`, `steep`, `grade`, `travelled` (horizontal metres), `steps`, `lastStepDistance` (÷ `stepSeconds`: the speed).
- **Drawing.** `renderPosition(out, alpha?)`, `renderYaw(alpha?)` and `renderTravelled(alpha?)` give the state between the last two steps; `alpha` is the walker's own share of the way to the next step.
- **Placing.** `teleport(x, y, z, yaw?)` puts the feet exactly there and clears the velocity, the contact and the eased grade; a body put above the ground falls. `setDown(x, z, yaw?)` teleports onto the highest ground at (x, z) (`topAt` with the body's radius).

`yawToward(dx, dz)` of `base` is the reproducible heading toward a direction.

### Momentum

Three options give a body weight. Each is 0 (off) by default and applies only on the ground.

| Option | Unit | Effect |
| --- | --- | --- |
| `decelerationMps2` | m/s² | The rate when the wanted speed is lower than the current one. A body at speed v stops in about v² / (2 × deceleration) metres. 0: `accelerationMps2`. |
| `runAccelerationMps2` | m/s² | The rate while running and speeding up: a run-up slower than a start to a walk. 0: `accelerationMps2`. |
| `turnSpeedAtRunRadPerS` | rad/s | The fastest turn at `runSpeedMps`. The turn rate falls linearly from `turnSpeedRadPerS` at `walkSpeedMps` to this at `runSpeedMps`, and the velocity's direction turns no faster, so a runner turns in an arc of radius speed / rate. 0: `turnSpeedRadPerS` at every speed, and the velocity moves straight toward the wanted one. |

For example, from 4.5 m/s a `decelerationMps2` of 5 stops in about 2 m; with `turnSpeedAtRunRadPerS` 3 a run reversed at 4.5 m/s swings 3 m sideways (2 × speed / rate).

### Slopes and speed

Four options scale the wanted speed on the ground by the grade g of the ground along the wanted direction (rise over run, positive uphill). `retune` changes them.

| Option | Default | Effect |
| --- | --- | --- |
| `uphillSpeedLoss` | 0 | Uphill the factor is 1 − loss × g. 0.85 walks a 20° slope (g 0.36) 31 % slower. |
| `downhillSpeedGain`, `downhillSpeedLoss` | 0, 0 | Downhill at d = −g the factor is 1 + d × (gain − loss × d). Gain 0.5 and loss 1.8 are fastest at d 0.14 (8°, +3.5 %), as fast as the flat at d 0.28 (15.5°) and 6 % slower at 20°. |
| `slopeSpeedFloor` | 0.25 | The least factor, so a body never stalls on a slope it may stand on. |

Two setup fields, fixed at construction, set the probe:

| Field | Default | Meaning |
| --- | --- | --- |
| `gradeProbeM` | 1 m | The probe averages the ground over this length ahead of the feet and again behind them. A longer body may take more. Positive. |
| `gradeSmoothingS` | 0.3 s | The probed grade is eased: the share kept per step is exp(−step / `gradeSmoothingS`). 0: no easing. |

- The probe runs only while one of the three rates is not 0, the body stands on ground and the intent is not zero. It then costs eight ground queries a step. With the rates at 0 a step is the same, bit for bit, as without the options.
- The grade is that of the ground the body could step over, base or tops: the mean height of four points ahead less that of four points behind, over `gradeProbeM`. The change between two neighbouring points is limited to `maxStepUpM`, and the grade to the smaller of tan(`maxSlopeDeg`) and 2. Stairs read as their mean slope; a wall or a ledge does not read as a slope.
- Only the wanted speed is scaled, so the acceleration rates ease the change. In the air nothing is scaled.
- `grade` reads the eased grade. It is kept while the probe does not run, is part of the saved state and is 0 after a `teleport`.

A sample with these numbers: [A walker that slows uphill](cookbook.md#a-walker-that-slows-uphill).

### Water movement

`WaterMovement` gives a body's walk and run speeds over the depth of water and whether it floats. You measure the depth, keep the afloat flag of each body and decide what floating means (the supporting surface, jumps, currents).

- `speeds` are knots `[depthM, walkSpeedMps, runSpeedMps]` (type `WaterSpeed`): at least one, depths strictly increasing, every number finite and not negative. Speeds are linear between knots and held beyond the ends.
- A body floats from `floatDepthM` and stands again below `standDepthM`, so a depth that wavers between them does not flip it. Required: 0 < `standDepthM` < `floatDepthM`, finite. A profile that breaks a rule throws a `RangeError`.
- For one swim speed across both thresholds, give the knots around them the same speeds.

```ts
import { CollisionWorld, Walker, WaterMovement, newWalkIntent } from 'wallhammer-web/world';

const world = new CollisionWorld({ heightAt: (x) => -0.05 * x }); // a bed sloping into the water
const walker = new Walker(world);
const water = new WaterMovement({
  speeds: [[0, 1.6, 4.5], [0.4, 1.1, 2.2], [0.9, 0.7, 1], [1.4, 0.7, 1]],
  standDepthM: 1.1,
  floatDepthM: 1.25,
});
const surfaceY = 0;
let afloat = false;
const intent = newWalkIntent();
intent.moveX = 1;
// Before every fixed step: the speeds for the depth over the bed. Make the hooks once, pass them every frame.
const hooks = {
  beforeStep: () => {
    afloat = water.apply(walker, surfaceY - world.baseHeightAt(walker.position[0]!, walker.position[2]!), afloat);
  },
};
walker.advance(1 / 60, intent, hooks);
```

`apply(body, depthM, wasAfloat)` retunes the walk and run speeds of a `Walker` or `ChartWalker` and returns whether it floats now; it allocates nothing. Its halves are `speedsAt(depthM, out)` and `afloat(depthM, wasAfloat)`; a depth that is not a number is dry.

The scenario `water-walker-crossing` of `check:walk` (`tools/walk/water-scenarios.ts` in the repository) walks into deep water and back and blends an arm pose toward a stroke with `stepDampedWeight` of `wallhammer-web/motion`. To restore such a blend, save all four fields of its `DampedWeight` (`x`, `v`, `a`, `av`).

### Saving and restoring

`saveState(out?, offset?)` writes the walker's whole moving state as `WALKER_STATE_BYTES` (160) bytes, also `walker.stateBytes`: 20 doubles, the first a format version. Without `out` it returns a new array that is yours; pass a buffer to reuse one (too short throws). `loadState(bytes, offset?)` restores it into a walker of the same setup and world; too few bytes or another version throw.

`simState(name, sim)` wraps both as a part of a fixed-step simulation's state (type `BodySimState`), so `Simulation.addState` saves, restores and hashes the walker with the rest ([Simulation](simulation.md)). It throws when `sim.hz` differs from the walker's `stepHz`. Step the walker from a system with `step(intent)`, once per tick, and draw it with the simulation's alpha.

```ts
import { Simulation } from 'wallhammer-web/sim';
import { CollisionWorld, Walker, newWalkIntent } from 'wallhammer-web/world';

const world = new CollisionWorld({ heightAt: () => 0 });
const walker = new Walker(world, { stepHz: 60 });
const sim = new Simulation({ seed: 'walk', hz: 60 });
sim.addState(walker.simState('walker', sim));
const intent = newWalkIntent();
intent.moveX = 1;
sim.addSystem('walk', () => walker.step(intent));

const kept = walker.saveState(); // its own bytes
walker.loadState(kept);
const at = walker.renderPosition([0, 0, 0], sim.alpha);
const stride = walker.renderTravelled(sim.alpha) / 1.4; // passes of a 1.4 m walk cycle
const speed = walker.lastStepDistance / walker.stepSeconds; // m/s over the last tick
```

### Solids from a mesh

For compact things whose solid is roughly their footprint:

- `meshPrismFootprint(positions, options?)` is the upright prism over the convex hull (in x, z) of a mesh's vertices, from its lowest to its highest vertex.
- `meshCylinderFootprint(positions, options?)` is the upright cylinder centred on the mean of that hull's corners, reaching the farthest one.
- `addMeshSolid(world, positions, options?)` adds either (`shape: 'prism'`, the default, or `'cylinder'`) with the usual `SolidOptions` and returns the id, or −1 when no footprint can be formed. A footprint without height throws, as any such solid.
- `convexHullXZ(points)` is the hull itself: x, z pairs, counter-clockwise, no collinear points.

| Option (`MeshFootprintOptions`) | Default | Meaning |
| --- | --- | --- |
| `stride` | 3 | Numbers per vertex, the position first. |
| `indices` | none | Only the vertices these name count. |
| `from`, `to` | whole buffer | A vertex range; ignored with `indices`. |
| `transform` | none | 12 numbers, mesh → world (a `Mat34`, the layout of an instance record). |
| `below` | all | Metres: only vertices at most this far above the lowest one shape the outline, so an overhang the body passes under is left out. The height span is not changed. |
| `grow` | 0 | Metres the corners move outward (negative: inward). |
| `snap` | 0.05 | Metres: outline points are rounded to this grid before the hull (0: exact). |

These run at build time and allocate. A hull fills in concave shapes: an L-shaped thing needs one solid per arm.

### Seeing the solids

`collisionLines(world, options?)` of `wallhammer-web/tools` builds the solids of a collision world as line `MeshData` (`LINE_LAYOUT`) for a debugging layer with a one-colour line material. A prism is its outline at the bottom and the top with an upright at each corner; a cylinder two circles with uprights (four at the default 16 `segments`). `select(info, id)` keeps only some solids, and `floorY` cuts off the bottom of solids that reach far below the ground. Build it after the solids are added. The movement example shows it with key `C`.

## Walking on a sphere

`ChartWalker` (`wallhammer-web/world`) walks a body on a sphere with the flat `CollisionWorld` and `Walker`. It keeps a local chart (`SurfaceChart` of `base`): flat coordinates round one point of the sphere, in which chart x and z are metres along the sphere from the chart's origin and chart y is the height above the reference radius. The ground of the chart's collision world is `radiusAt(direction) − radiusM`.

When the body gets farther than `rechartM` from the chart's origin (default the smaller of 48 m and radius / 64), a new chart is anchored under it at the next step boundary. Position, velocity, heading and the drawn interpolation carry over; a new, empty collision world is made, and `onRechart(chart, world)` lets you add the solids near the body again. A rechart is a pure function of the state.

| Option | Meaning |
| --- | --- |
| `radiusM` | Reference radius of the sphere. |
| `radiusAt(x, y, z)` | The ground's distance from the centre in a unit direction. Called many times per step. |
| `center` | The sphere's centre in world metres (default the origin). |
| `walker` | A partial `WalkerSetup`. |
| `rechartM` | See above. |
| `collision` | Options of each chart's collision world besides `heightAt`. |
| `onRechart(chart, world)` | Called for every new chart: the constructor's, and after a rechart, a `teleport`, a `setDown` and a `loadState` whose chart differs from the current one. |

<!-- check: wrap -->
```ts
import { ChartWalker, newWalkIntent } from 'wallhammer-web/world';

const R = 2000;
const tower: [number, number, number] = [0, R, -120]; // a world point a solid is kept at
const walker = new ChartWalker({
  radiusM: R,
  radiusAt: () => R,
  onRechart: (chart, world) => {
    const at = chart.fromWorld(tower[0], tower[1], tower[2], [0, 0, 0] as [number, number, number]);
    // Only what lies near the new chart's origin; x and z are metres along the sphere.
    if (at[0] * at[0] + at[2] * at[2] < 500 * 500) world.addCylinder(at[0], at[2], 3, at[1] - 1, at[1] + 6);
  },
}, [0, 1, 0]);
walker.setDown([0.1, 1, 0], [0, 0, -1]); // on the highest ground in that direction, facing world −z

const intent = newWalkIntent();
intent.moveZ = -1; // in the chart: the intent is the flat walker's
walker.advance(1 / 60, intent);
const at = walker.renderPosition([0, 0, 0]); // world metres, between the last two steps
const up = walker.renderUp([0, 0, 0]);
```

- In the constructor's `onRechart` call the variable you assign the `ChartWalker` to is not set yet: use the `chart` and `world` arguments.
- `chart`, `world` and `walker` are the current ones and are replaced at every rechart: read the getters, do not keep them.
- Besides the `Walker`'s members (poses in world metres) it has `renderUp`, `renderFacing`, `renderChartPosition`, `renderFrame(out, alpha?, origin?)` (the body's 3 × 4 matrix, x right, y up, −z facing), `teleport(point, facing?)`, `teleportDirection(dir, above?, facing?)`, `setDown(dir, facing?)`, `rechart()`, `toChart(point, out, reach?)`, `heightAboveGround`, `chartDistance`, `recharts` and `boomClearance(radiusM)`: [Reference](reference.md).
- `saveState`, `loadState`, `stateBytes` (`CHART_WALKER_STATE_BYTES`) hold the chart's anchor and axis with the walker's state; `simState(name, sim)` as for `Walker`. `loadState` checks the size and the format versions; a refused state throws and leaves the walker as it was.

The view of a walking body on a sphere is [`ChartFollowView`](cameras.md#on-a-sphere-chartfollowview).

Limits:

- The 2 km and 100 km scenarios of `check:walk` keep the feet within 1e-6 m of `radiusAt`.
- A chart stretches lengths across the direction from its origin by about θ² / 6 (θ = distance / radius): 1e-4 at 48 m on a sphere of 2 km. Use a radius much larger than `rechartM`.
- A solid is laid flat in its chart: a long one far from the chart's origin does not bend with the sphere. Add solids again in `onRechart`, from world positions.
- Slopes are measured in the chart, where the ground of a perfect sphere is flat. Gravity is the chart's −y.
- One chart per walker: two bodies walking near each other do not see each other.

## Solids of streamed cells

Instances of streamed cells (houses, trees, rocks) are records in their cells; a walker meets them only as solids of its collision world. Three parts make them so:

**1. A descriptor per archetype**, `InstanceSolid` (`wallhammer-web/base`). Fields named as offsets are float offsets into an instance record; an archetype without a descriptor is not solid.

| Field | Meaning |
| --- | --- |
| `position` | Offset of the base point (three floats). |
| `radius` or `radiusM`, `radiusScale` | Offset of the radius, or a constant in metres; a factor on it. |
| `height` or `heightM`, `heightScale` | The same for the height. |
| `belowM` | How far the solid reaches under its base. |
| `up` | `'y'` on a flat world, `'radial'` on a sphere. |
| `standable`, `blocksSight`, `minRadiusM` | The solid's flags; solids smaller than `minRadiusM` are skipped. |
| `box: { turn, sizeX, sizeZ?, scale? }` | An upright box turned about up as `addBox` turns: offsets of the turn and the two sizes. A half extent is the size times `scale` (default 0.5). Without `sizeZ`, or where the float it names is 0, the depth is the width. |

**2. `SolidIndex`** (`wallhammer-web/world`): the solids of the cells added to it, in world metres (doubles), in a spatial hash of cubes of `bucketM` (default 32 m, positive).

- `new SolidIndex({ solids, shape, center?, bucketM?, keep? })`; `keep(archetype, data, offset)` filters instances by their record.
- `addCell(content)` reads the records; new content of a cell replaces its solids. It is all or nothing: a solid outside the hash's range (cube indices −65,536 to 65,535 per axis), or a layout of a solid archetype whose stride is not a positive multiple of 4 bytes, throws and leaves the index as it was. `removeCell(cell)` drops a cell's solids.
- `within(point, radius, visit)` visits every solid whose axis comes within `radius` plus its own radius of the point, on a flat world and on a sphere alike. `visit` gets one reused `SolidHit` (base point, up, radius, height, box, archetype, `idHigh`, `idLow`, cell, and `distance` to the axis less the radius): copy what you keep, and do not call `within` or `forEachOfCell` of the same index from it.
- Feed it by hand, or from a `StreamedWorld` with `streamSolids` of `runtime` ([Solids of resident cells](streaming.md#solids-of-resident-cells)).

**3. `SolidFeed`** (`wallhammer-web/world`) keeps a `CollisionWorld` in step with the index: one upright cylinder or turned box per solid, with `tag` the slot in the index (`index.get(slot, hit)` reads it back). On a flat world call `feed.attach(world)` once. On a sphere call `feed.attach(world, chart)` from `onRechart`: the solids within `reachM` (default 160 m) of the chart's origin are added in chart coordinates, and cells that arrive or leave before the next rechart are added or taken out. Attaching again first takes this feed's solids out of the world attached before. The camera boom (`world.clearance`) sees the solids as well.

<!-- check: wrap -->
```ts
import type { InstanceSolid } from 'wallhammer-web/base';
import { ChartWalker, SolidFeed, SolidIndex, SphereWorld } from 'wallhammer-web/world';
import type { CellContent } from 'wallhammer-web/gen-core';
declare const arrived: CellContent; // a cell's content, from your streaming

const shape = new SphereWorld(100_000);
// Records of 8 floats: base x, y, z, reach | height, turn, width, depth.
const solids: Record<string, InstanceSolid> = {
  column: { position: 0, radius: 3, radiusScale: 0.1, height: 4, belowM: 1, up: 'radial', standable: false },
  block: { position: 0, height: 4, belowM: 1, up: 'radial', box: { turn: 5, sizeX: 6, sizeZ: 7 } },
};
const index = new SolidIndex({ solids, shape, center: shape.centerM });
index.addCell(arrived); // and index.removeCell(cell) when it leaves

const feed = new SolidFeed(index);
const walker = new ChartWalker({
  radiusM: 100_000,
  center: shape.centerM,
  radiusAt: () => 100_000,
  onRechart: (chart, world) => void feed.attach(world, chart),
});
// What stands within 5 m of the feet?
const feet = walker.position([0, 0, 0] as [number, number, number]);
index.within(feet, 5, (hit) => console.log(hit.archetype, hit.distance, hit.radius, hit.idHigh, hit.idLow, hit.cell));
```

A flat world takes the same index with `up: 'y'` descriptors: `new SolidIndex({ solids, shape: new FlatWorld() })`, then `new SolidFeed(index).attach(world)` with a `CollisionWorld` in world coordinates.

The scenarios `solids-*` of `check:walk` compare `within` with a brute-force answer and check a walker against cylinders and boxes on a flat world (within 2 mm) and on a sphere (within 1 cm), through recharts and cells that come and go. The planet example (walk mode) makes its trees and rocks solid this way.

## Jumping from a moving platform

Moving a collision solid does not carry a walker that stands on it. Step the walker in the platform's own collision world instead, and track the platform in a `FrameSet` (`base`): update its pose and `setMotion` every fixed step. At release, `frames.convertState(position, velocity, platform, world)` gives the position and the velocity in the world's frame, with the platform's velocity and the velocity of its spin at the rider's offset; `convertDirection` converts the heading. On landing, convert the other way. When the body leaves and which floor or water rules apply is yours.

In the repository, `node tools/walk/check.ts moving-support` runs a turntable scenario of this (`tools/walk/seat-scenarios.ts`).

## Not built

- A general up inside the collision world and the walker. A sphere is walked through a moving chart ([Walking on a sphere](#walking-on-a-sphere)), which does not fit a body walking round a small asteroid or inside a ring.
- Sloped or shaped tops: the top of a solid is flat at `maxY`. Ramps are made of the base surface or of thin steps.
- Solids of streamed cells are upright cylinders and turned boxes read from instance records, not the meshes of their archetypes. An index holds the cells of the levels it is fed; which level holds the solids near a walker is your choice (`streamSolids`).
- Moving solids other than boxes: `setBox` moves a box in place; remove and add any other shape. A walker standing on a solid is not carried with it.
- Jump timing aids: a jump asked a step after running off an edge, or a step before landing, is dropped. A game can keep `intent.jump` set for a few frames until `grounded`.
- For the walker: crouching, swimming, ledges to hang from, being pushed by other bodies (two walkers do not see each other). A solid lower than `maxStepUpM` with `standable: false` is neither a side nor ground: the body walks through it.
