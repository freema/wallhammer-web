# Wheeled body

`WheeledBody` (in `wallhammer-web/world`) is a rigid body on wheel rays over a `CollisionWorld`: springs, tyres with a slip curve, drive, brakes, a handbrake, steering and a hull of spheres. It runs in fixed steps, also in plain Node. Other numbers make a cart, a sled (no driven wheels) or a six-wheeled hauler. `examples/movement` drives two in a `WheeledGroup`.

## Frames and units

- The body's frame: +x right, +y up, **−z forward**. Its origin is the centre of mass of the body **without loads**. Yaw 0 faces −z; `yaw` is in radians.
- `steer` positive turns right; `throttle` positive drives forward.
- Metres, seconds, kilograms, newtons. Gravity is along −y: flat worlds only.

## Create and step

<!-- check: wrap -->
```ts
import { CollisionWorld, WheeledBody, fourWheels, newWheeledIntent } from 'wallhammer-web/world';
import { mat34Identity } from 'wallhammer-web/base';

const world = new CollisionWorld({ heightAt: (x, z) => 0.02 * x });
const body = new WheeledBody(world, { mass: 1100, wheels: fourWheels({ drive: 'all', body: { mass: 1100 } }) });
body.setDown(0, 0, 0);

const intent = newWheeledIntent();
const pose = mat34Identity();
function frame(dt: number, forward: number, right: number, handbrake: boolean): void {
  intent.throttle = forward; // −1…1
  intent.steer = right; // −1…1
  intent.handbrake = handbrake;
  body.advance(dt, intent);
  body.renderMatrix(pose); // between the last two steps
}
frame(1 / 60, 1, 0, false);
```

Fields left out take `DEFAULT_WHEELED_BODY`. The constructor throws unless `stepHz`, `mass` and the half extents are positive, there are 1–64 wheels, and every wheel has a positive radius, rest length and stiffness.

| Member | Meaning |
| --- | --- |
| `advance(dt, intent, hooks?)`, `step(intent)` | The fixed steps due (returns their number; past `maxStepsPerAdvance` the rest is dropped), or exactly one. |
| `hooks` (`StepHooks`) | `beforeStep(intent, i)` may change the intent of step `i` of the call; `afterStep(i)` follows it. |
| `setDown(x, z, yaw?)`, `teleport(x, y, z, yaw?)` | At rest on the highest ground at (x, z); the origin at a point, upright, at rest. |
| `setUpright()` | Upright at rest height where the body is, keeping the heading. |
| `renderMatrix(out, alpha?)`, `renderTransform(out, alpha?)`, `renderYaw(alpha?)` | Between the last two steps: a matrix; x, y, z and a quaternion; the heading in radians. |

Other members: [Reference](reference.md#wallhammer-webworld-layer-5).

With the same intent at every fixed step and no dropped time, frames of 1/30, 1/60 and 1/144 s give the same poses and velocities.

**Throttle and brake.** A throttle against the motion brakes while the body rolls faster than `reverseEngageSpeedMps` (1 m/s) and drives the asked way at or below it. The larger of that throttle and `brake` (0–1) sets the braking; `brakeForce` is split equally among the wheels. `handbrake` locks the wheels marked `handbrake` (the rear ones of `fourWheels`).

**Sleep.** A body sleeps (`asleep`) after `sleepS` with a wheel or hull contact, no throttle and both its speed and its turning below `sleepSpeed` (m/s and rad/s). It wakes on throttle, on releasing all held brakes, when a wheel loses its ground or its compression changes by more than 0.01 m, on a collision with another body, and on `wake()`, `applyImpulse`, `applyForce` and a changed load. A solid moved into a sleeping hull does not wake it: call `wake()`.

## Drawing the wheels

`wheelMatrix(i, out, alpha?)` returns `out`: wheel `i` at its centre, turned by its steer and rolled by its spin, between the last two steps. The wheel mesh has its axle along x. An unknown index throws.

<!-- check: wrap -->
```ts
import type { WheeledBody } from 'wallhammer-web/world';
import { mat34Identity } from 'wallhammer-web/base';
declare const body: WheeledBody;
declare function drawWheel(matrix: ArrayLike<number>, radius: number): void;

const wheelPose = mat34Identity();
for (let i = 0; i < body.wheels.length; i++) drawWheel(body.wheelMatrix(i, wheelPose), body.wheels[i]!.spec.radiusM);
const skidding = body.wheels.some((w) => w.grounded && w.slip > 2);
```

`body.wheels[i]` is a `WheelState` of the last step:

| Field | Meaning |
| --- | --- |
| `grounded` | The ray found ground within the spring's reach. |
| `compression`, `length` | Spring compression from `restLengthM` (above `travelM`: on the bump stop); mount to wheel centre. Metres. |
| `contact`, `normal` | World point and unit normal. Valid only while `grounded`; otherwise they keep old values. |
| `load` | Normal force, N. |
| `slip` | Sliding speed at the contact, m/s (tyre marks, sound). |
| `spin`, `steer` | Angle rolled and steer angle, radians. |
| `surface`, `surfaceTag` | The solid's id, −1 for the base, −2 in the air; the surface tag, −1 in the air. |

## Tuning

`DEFAULT_WHEELED_BODY` is a reference set; pass your own hull box, mass and wheel places. `retune(tuning)` changes the fields marked ✓ (`WHEELED_TUNING_KEYS`); the others are fixed at construction. Units follow the name's suffix (`Mps` m/s, `Rad`, `RadPerS`, `S` s, `M` m); other units are noted.

| Field | Default | Retune | Meaning |
| --- | --- | --- | --- |
| `mass` | 1200 |  | Kg. |
| `halfWidthM`, `halfHeightM`, `halfLengthM` | 0.9, 0.6, 2.1 |  | The hull box; it also gives the inertia. |
| `inertiaScale` | 1 |  | Above 1: slower to turn and roll. |
| `hullY` | 0.3 |  | m. Height of the box's centre above the origin. |
| `hullRadiusM` | 0 |  | Radius of the hull spheres; 0 means 0.75 × the smaller of `halfWidthM` and `halfHeightM`. |
| `wheels` | `fourWheels()` |  | `WheelSpec[]`. |
| `driveForce`, `topSpeedMps` | 4600, 52 | ✓ | N, m/s. Force at a standstill, falling as 1 − (v / `topSpeedMps`)². |
| `reverseForce`, `reverseSpeedMps` | 3000, 9 | ✓ | N, m/s. The same backward. |
| `brakeForce`, `engineBrake` | 11000, 500 | ✓ | N. All wheels together at `brake` 1; on the driven wheels without drive. |
| `rollingResistance`, `drag` | 0.015, 0.42 | ✓ | Share of load, N/(m/s)². |
| `grip`, `peakSlipRad`, `slideGrip` | 1, 0.15, 0.8 | ✓ | –, rad, share. Peak friction; slip angle of the peak; share left when sliding (from 3 × `peakSlipRad`). |
| `handbrakeGrip`, `loadSensitivity` | 0.4, 0.1 | ✓ | Share. Sideways grip of a locked wheel; grip lost per extra share of load. |
| `lowSpeedMps` | 2 | ✓ | Below it the lateral grip blends toward a full static hold, reached at a standstill. |
| `maxSteerRad`, `steerRadPerS`, `steerFallSpeedMps` | 0.45, 2.5, 14 | ✓ | Full steer at a standstill; fastest change; speed at which full steer is halved (0: never). |
| `restitution`, `hullFriction` | 0.2, 0.4 | ✓ | Of the hull against the ground, solids and other bodies. |
| `bounceSpeedMps` | 1 |  | Slower hull impacts do not bounce. |
| `bumpStopFactor` | 10 |  | × stiffness. Stiffness past a spring's `travelM`. |
| `wheelSphereShare` | 0.8 |  | × radius. Hull sphere at each wheel's bump stop. |
| `reverseEngageSpeedMps` | 1 |  | See throttle and brake. |
| `uprightProbeHeightM` | 1 |  | Height `setUpright` looks down from. |
| `sleepSpeed`, `sleepS` | 0.03, 0.5 |  | m/s and rad/s, s. See sleep. |
| `stepHz`, `maxStepsPerAdvance`, `gravity` | 60, 15, 9.81 |  | Hz, –, m/s². Fixed steps. |
| `obstacleTag` | −7 |  | `WHEELED_OBSTACLE_TAG`; see obstacles. |

A `WheelSpec` has the mount `x`, `y`, `z` in the body's frame, `radiusM`, `restLengthM`, `travelM`, `stiffness` (N/m), `damping` (N·s/m), `steers`, `driven`, `handbrake` and `grip` (a factor on the body's `grip`).

`fourWheels(options?)` makes front left, front right, rear left, rear right; the front wheels steer and the rear ones hold the handbrake. Defaults (`DEFAULT_FOUR_WHEELS`):

| Option | Default | Meaning |
| --- | --- | --- |
| `halfTrackM` | 0.78 | Half the distance between left and right wheels, m. |
| `frontZ`, `rearZ` | −1.3, 1.3 | Axle positions in the body's frame, m. |
| `mountY` | 0.03 | Mount height, m. |
| `radiusM`, `restLengthM`, `travelM` | 0.33, 0.35, 0.22 | m. |
| `stiffness`, `damping` | 30000, 2200 | N/m, N·s/m; sized for 1,200 kg. |
| `frontGrip`, `rearGrip` | 1, 1.05 | Less front grip than rear grip understeers more. |
| `drive` | `'rear'` | `'front'`, `'rear'` or `'all'`. |
| `body` | none | `{ mass }`: scales the `stiffness` and `damping` you leave out by mass / 1,200. |

## Obstacles and other bodies

The hull hits the base surface and every solid of the world except those tagged with its `obstacleTag`. Each wheel casts a ray along the body's own −y and stands on the base and on solids that block sight.

- **For walkers.** `syncObstacle()` adds (first call) or moves an upright box around the body's rotated hull box, `standable: false`, `blocksSight: false`, tagged `obstacleTag`, and returns its solid id. Call it after the steps of a frame. Wheels and loads may reach outside it. `removeObstacle()` removes it.
- **Same tag.** Bodies with the same `obstacleTag` ignore each other's boxes, grouped or not. Keep one tag and let a group resolve their hulls.
- **Other bodies.** `WheeledGroup` steps every body, then pushes apart each pair whose hull spheres overlap, with equal and opposite impulses; the lighter body is moved farther. `collideWheeledBodies(a, b)` (or `a.collide(b)`) is the pair step alone; call it after both took the same step.

<!-- check: wrap -->
```ts
import { CollisionWorld, WheeledBody, WheeledGroup, newWheeledIntent } from 'wallhammer-web/world';

const world = new CollisionWorld({ heightAt: () => 0 });
const mine = new WheeledBody(world);
const parked = new WheeledBody(world);
const group = new WheeledGroup([mine, parked]);
const drive = newWheeledIntent();
drive.throttle = 1;

function frame(dt: number): void {
  group.advance(dt, [drive, null]); // null: idle
  for (const b of group.bodies) b.syncObstacle();
}
frame(1 / 60);
```

A group's bodies must be distinct, in no other group and share `stepHz`; the first body's `maxStepsPerAdvance` is the group's. `group.step(intents)` returns the pairs that touched (`group.touching`). The hooks get the whole `intents` array and may change the intent objects. A grouped body draws at `group.alpha`. Its `advance` throws; its `step` does not, so do not call it.

## Loads and forces

`setLoad(slot, mass, x = 0, y = 0, z = 0)` fixes a point mass (kg) at a point of the body's frame. Slots are the integers 0 to `WHEELED_LOAD_SLOTS` − 1 (7); mass 0 empties a slot and `clearLoads()` all of them. A bad slot, a negative mass or a value that is not finite throws. A change wakes the body.

With loads the steps run about the common centre of mass with the combined mass and inertia. On the reference springs, 300 kg at the centre sinks the body about 25 mm. `position`, `velocity` and the frame stay those of the body alone; `loadMass` and `totalMass` read the masses.

`applyForce(px, py, pz, fx, fy, fz)` adds a force (N, world axes) at a world point to **the next step only**. Calls add up and each wakes the body. For a lasting force, ask it before every step. `applyImpulse` (N·s) acts at once. `teleport` and `loadState` drop a waiting force; it is not saved.

<!-- check: wrap -->
```ts
import type { WheeledBody, WheeledIntent } from 'wallhammer-web/world';
declare const body: WheeledBody;
declare const intent: WheeledIntent;

body.setLoad(0, 80, -0.4, 0.1, 0.2); // 80 kg left of the origin, a little up and back
let pulling = true;
const hooks = {
  beforeStep: (): void => {
    const p = body.position;
    if (pulling) body.applyForce(p[0]!, p[1]!, p[2]!, 2000, 0, 0); // 2 kN toward +x
  },
};
body.advance(1 / 60, intent, hooks);
pulling = false;
```

In a group, ask the forces from the group's hooks.

## Saving and restoring

- `saveState(out?, offset?)` writes the moving state, loads included, and returns the array. `stateBytes` is 240 + 160 per wheel + 256 bytes: 1,136 with four wheels.
- `loadState(bytes, offset?)` restores it into a body of the same setup. It checks only the length, the version and the wheel count. A version-1 state (no loads; 880 bytes with four wheels) loads with empty slots.
- `sim.addState(body.simState(name, sim))` registers the state with a `Simulation`; `simState` throws unless `sim.hz` equals `stepHz`. Step the body from a system.
- `WheeledGroup` has the same members. Its state is a 24-byte header (version, body count, leftover time) and then every body's state in the order of `bodies`. Save the group, not its bodies one by one.

## A follow camera

Follow with `rig.follow(x, y, z)` from `body.renderTransform(out)` and `rig.followHeading(degrees)` from `body.renderYaw()` (radians). Give the rig `{ clearance: body.world.boomClearance(0.25) }`, or the boom passes through solids ([FollowRig](cameras.md#followrig)). The rig does not take the body's pitch or roll, and the body's obstacle box does not block the boom. For a figure that gets in and out, see [A follow camera for a carried or driven body](cookbook.md#a-follow-camera-for-a-carried-or-driven-body) and [A body on wheels](cookbook.md#a-body-on-wheels).

## Limits

- **Flat worlds only.** There is no chart wrapper for a sphere.
- **Solver caps**: 8 sub-steps per step, 4 contacts per hull sphere, 64 per sub-step, 5 mm of overlap left alone. Extreme speed or a start inside a solid can exceed them.
- **Body against body is sphere against sphere after each step**, with no sweep: fast bodies can overlap for a step. A body outside a group passes through another unless you call `collideWheeledBodies`.
- **Wheels are rays.** A wheel does not feel the front of a step it rolls into. The springs climb a low kerb (0.15 m is checked); a higher step meets the hull spheres.
- **No drivetrain**: no gears, differential, wheel inertia or anti-roll bar; drive is split evenly and both steered wheels take the same angle.
- **Airborne wheels** lose 1 % of their spin rate per step, so the decay per second depends on `stepHz`. It changes the drawing only.
- **Loads** have no size, do not move and do not grow the hull. Tyre `loadSensitivity` still measures against the weight of the body alone, and `restHeight` shares the loads evenly among the wheels.
- **Parking.** On the 15° check slope a braked body moves less than 0.15 m while it settles and then drifts less than 5 mm.
