# Bodies on rails and nested frames

Bodies that move round each other, each with a surface you can stand on: plain math that runs in Node. One unit is one metre and y is up. Coordinates are 64-bit: at 100,000 km from the centre two neighbouring values are about 0.000015 mm apart.

## Reproducible trigonometry

`Math.sin` may differ in the last bit between machines. The `det` functions of `wallhammer-web/base` give the same bits everywhere (they are not bit-equal to `Math.sin`).

| Function | Input | Returns |
| --- | --- | --- |
| `detSinCosTurns(turns, out?)`, `detSinTurns`, `detCosTurns` | turns | `[sin, cos]`, or one of them |
| `detSinCos(radians, out?)`, `detSin`, `detCos` | radians | `[sin, cos]`, or one of them |
| `detAtan2(y, x)`, `detAtan`, `detAsin`, `detAcos` | numbers | radians (`detAtan2`: −π … π) |

- Keep an angle that grows with time in turns (`phase + t / period`): whole turns are dropped without a rounding step. Keep the count of turns small enough that the 64-bit number still holds the fraction you need.
- `detSinCos` keeps an absolute error near 1e-16 below 1.5 million radians and loses accuracy above.

## Orbits and spin from time

An orbit is a Kepler ellipse round the origin of the parent (`wallhammer-web/core`). `orbitPosition(orbit, t)` (metres, parent frame) and `orbitVelocity(orbit, t)` (m/s) are pure functions of time in seconds: stepping and jumping to a moment give the same bits.

| `OrbitElements` | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `semiMajorAxis` | m | required | Half of the long axis. Must be positive. |
| `periodS` | s | required | One round; negative goes the other way. Not 0 or NaN. |
| `eccentricity` | – | 0 | 0 … `ORBIT_MAX_ECCENTRICITY` (0.9). |
| `inclinationDeg` | ° | 0 | Tilt of the orbit plane against the xz plane. |
| `ascendingNodeDeg` | ° | 0 | Longitude where the orbit rises through the xz plane. |
| `periapsisDeg` | ° | 0 | Angle in the orbit plane from the node to the nearest point. |
| `phase` | turns | 0 | Mean anomaly at time 0. |

| `SpinElements` | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `periodS` | s | 0 | 0: no turning. NaN throws. |
| `tiltDeg`, `tiltLongitudeDeg` | ° | 0 | Angle between the axis and the parent's +y, and its longitude. |
| `phase` | turns | 0 | Turn at time 0. |

- `prepareOrbit(elements)` and `prepareSpin(elements)` make the values the functions take. `prepareOrbit` throws when `semiMajorAxis`, `periodS` or `eccentricity` breaks its limit; angles are not checked. Longitudes are measured in the xz plane from +x toward −z.
- `spinRotation(spin, t)` returns a unit quaternion `[x, y, z, w]`; `spinRate(spin)` the angular velocity in rad/s.
- `solveKepler(meanTurns, eccentricity, out?)` returns `[sin E, cos E, E]` (E in radians, −π … π) after exactly `ORBIT_SOLVER_STEPS` (8) Newton steps.

## A system of bodies

`BodySystem` takes a list of `BodyDef` (`name`, `radius` in metres, optional `parent`, `orbit`, `spin`, `influence`) and owns a `FrameSet` (`system.frames`, top frame `system.root`). Each body gets two frames:

- `carriedFrame`: the origin is the body's centre, the axes stay parallel to the system. Bodies that go round this one hang under it.
- `turningFrame`: the same origin, turned by the spin; +y is the axis. Everything that stands on the body hangs under it.

```ts
import { directionFromDeg } from 'wallhammer-web/base';
import { BodySystem } from 'wallhammer-web/core';

const system = new BodySystem([
  { name: 'light', radius: 300_000 },
  { name: 'home', radius: 100_000, orbit: { semiMajorAxis: 20_000_000, periodS: 5400 }, spin: { periodS: 600, tiltDeg: 23.5 } },
]);
system.setTick(36_000, 20); // 30 minutes in at 20 ticks per second
const home = system.body('home');
const light = system.body('light').carriedFrame;

// Day or night at latitude 50°, longitude 14°:
const up = directionFromDeg(50, 14);
const at: [number, number, number] = [up[0] * home.radius, up[1] * home.radius, up[2] * home.radius];
const { direction } = system.frames.directionTo(light, home.turningFrame, at);
const isDay = direction[0] * up[0] + direction[1] * up[1] + direction[2] * up[2] > 0;
console.log(isDay, system.subPoint(home.index, light)); // the place with the light overhead
```

- The constructor throws on a duplicate name, a radius that is not positive, or a parent not defined earlier in the list. `body(name)` throws on an unknown name.
- A body without an orbit stays at its parent's centre. `setTime` moves the carried frame of a body with an orbit and turns every turning frame.
- **Keep time as a whole number of ticks.** A `t` summed from fractional steps differs from one computed in one go; `setTick(tick, hz)` divides once.
- `pose(id).origin` is relative to the frame's parent. For a nested body, use `convertPoint` to get system coordinates.
- `fingerprint()` is a 32-bit hash of every frame's parent and numbers: a quick comparison between runs, not proof of equality.
- `subPoint(bodyIndex, target)` returns `{ latitudeDeg, longitudeDeg, direction, distance }`: the latitude is the season, the longitude where it is noon.
- **Lighting a scene.** Take `system.frames.directionTo(light, patch).direction` and pass it to `engine.env.setFixedLight(direction)` whenever it changes; the environment link writes `renderer.lightDirection` every frame. Without the link, assign `renderer.lightDirection` yourself.

## Nested frames

A frame is an origin and a rotation in its parent. `FrameSet` (`wallhammer-web/base`) converts between any two frames under the same top frame through the lowest frame they share, so large numbers never enter a conversion between neighbours. A tangent frame (`tangentPose(up, distance)`) has x east, y up and z south; at a pole, east is the parent's +x.

<!-- check: wrap -->
```ts
import { directionFromDeg, relativeMatrix, relativePoints, tangentPose } from 'wallhammer-web/base';
import { BodySystem } from 'wallhammer-web/core';

declare const system: BodySystem;
const frames = system.frames;
const home = system.body('home');
const patch = frames.add('patch', home.turningFrame, tangentPose(directionFromDeg(50, 14), home.radius));
const neighbour = frames.add('neighbour', home.turningFrame, tangentPose(directionFromDeg(50.5, 14), home.radius));

// Draw in the frame the camera is in; the eye is a 64-bit point of that frame.
const eye: [number, number, number] = [812.5, 1.7, -1340];
const pose = frames.relativePose(neighbour, patch);
const model = relativeMatrix(pose, eye); // 32-bit model matrix, relative to the eye
console.log(model, relativePoints(new Float64Array([0, 0, 0, 512, 3, -128]), pose, eye)); // or many points at once
```

- Keep every position in the frame where it is small.
- Never send an absolute position to the GPU. `relativeMatrix` and `relativePoints` subtract the eye in 64 bits and round once.
- The eye passed here and the origin the view matrix is built round must be the same point (`Renderer.worldOrigin` for a renderer that draws relative to a moving origin).

| `FrameSet` method | Result |
| --- | --- |
| `convertPoint(p, from, to, out?)`, `convertDirection`, `convertRotation(q, from, to)` | One value in the coordinates of `to`. |
| `relativePose(from, to)` | `{ origin, rotation }` of `from` in `to`. |
| `directionTo(target, frame, at = [0, 0, 0])` | `{ direction, distance }` from `at` to the origin of `target`. At distance 0 the direction is +y. |
| `convertState(position, velocity, from, to)` | `{ position, velocity }`, with the motion of the frames on the way. |
| `setMotion(id, velocity, spin?)` | Gives a frame its origin's velocity (m/s) and angular velocity (rad/s), in parent coordinates. Only `convertState` and `reparent` read them. |
| `reparent(id, parent)` | Hands a frame to another parent without moving it; pose and motion are rewritten. Throws on an invalid id, a top frame, a cycle or a parent under another top frame. Call it on a simulation step, never between steps. |

### Moving frames and reparenting

`system.dominantBody(p, frame, reach = 1)` returns the index of the body whose reach (`BodyDef.influence`, default `BODY_INFLUENCE_RADII` = 5 radii) holds the point, or −1. The most deeply nested body wins; at equal depth, the smallest distance divided by its reach. `reach` scales every influence radius.

To attach a craft without flipping on a boundary, ask twice per step: `enter = dominantBody(p, craft)` and `keep = dominantBody(p, craft, 1.1)`. Stay attached while `keep` is the current body; otherwise `reparent` the craft to `enter`'s `carriedFrame` (or `system.root` for −1).

Because all reaches grow together, a deeper body can take over before the current one is left. Reparent a camera's frame the same way, after converting its position and orientation with `convertPoint` and `convertRotation` ([The system example](system.md)).

## Checks

Golden recipes cover this page (`tools/golden/engine/frames-scenario.ts`, [Tools](tools.md#golden-hashes)).
