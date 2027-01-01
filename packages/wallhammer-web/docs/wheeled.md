# Wheeled body

`WheeledBody` (in `wallhammer-web/world`) is a rigid body on wheel rays over a `CollisionWorld`: springs, tyres with a slip curve, drive, brakes, a handbrake, steering and a hull of spheres. Moving solids carry it, forces and torques act on it, and it reports what each step met. It runs in fixed steps, also in plain Node, with the same bits for the same inputs. Other numbers make a cart, a sled (no driven wheels) or a six-wheeled hauler. `examples/movement` drives two in a `WheeledGroup`.

## Frames, signs and units

- The body's frame: +x right, +y up, **−z forward** (+z is the back). Its origin is the centre of mass of the body **without loads**.
- The world: +y up, gravity along −y (flat worlds only). Metres, seconds, kilograms, newtons, radians.
- Rotations follow the right-hand rule: a positive turn about an axis is counter-clockwise seen from the axis' tip.

| Quantity | Zero | Positive |
| --- | --- | --- |
| `yaw`, `renderYaw()`, the `yaw` of `teleport` and `setDown` | The nose faces −z. | The nose turns **left**, toward −x (a turn about +y). The forward axis is (−sin yaw, 0, −cos yaw). |
| `WheeledIntent.steer`, `steerAngle`, `WheelState.steer` | Straight. | Turns **right**: driving forward, the yaw falls. |
| `WheeledIntent.throttle`, `forwardSpeed` | At rest. | Forward, along the body's −z. |
| Turning about the body's +x (right): `applyLocalTorque(t, 0, 0)`, `localAngularVelocity(out)[0]` | | The nose **rises** (pitch up). |
| Turning about the body's +y (up): `applyLocalTorque(0, t, 0)`, `localAngularVelocity(out)[1]` | | The nose turns **left** (the yaw grows). |
| Turning about the body's +z (back): `applyLocalTorque(0, 0, t)`, `localAngularVelocity(out)[2]` | | The **right side rises** (a roll to the left). |
| `angularVelocity`, `applyTorque`, `applyAngularImpulse` | | About the **world's** axes: +y turns the nose left whatever the body's attitude. |
| `WheelState.spin` | | Rolling forward. |

`rotation` holds the body's axes in the world, column by column: `rotation[0..2]` is its right, `rotation[3..5]` its up, `rotation[6..8]` its back. So the forward axis is minus the third column, `rotation[4]` is 1 upright, 0 on the side and −1 on the roof, and the nose points up by `-rotation[7]` (the sine of the pitch). `orientation` is the same as a unit quaternion (x, y, z, w). There are no Euler angles in the body; read what you need from the columns:

<!-- check: wrap -->
```ts
import { CollisionWorld, WheeledBody } from 'wallhammer-web/world';

const world = new CollisionWorld({ heightAt: () => 0 });
const body = new WheeledBody(world);
body.setDown(0, 0, 0.5); // yaw 0.5 rad: the nose has turned left of −z, toward −x

const R = body.rotation;
const forward = [-R[6]!, -R[7]!, -R[8]!]; // (−sin 0.5, 0, −cos 0.5)
const noseUp = -R[7]!; // sine of the pitch: above 0 with the nose up
const rightSideUp = R[1]!; // sine of the roll: above 0 with the right side up (leaning left)
const upright = R[4]!; // 1 on the wheels, 0 on a side, −1 on the roof
const rates = body.localAngularVelocity([0, 0, 0]); // rad/s about right, up, back: pitch up, turn left, right side up
const heading = body.yaw; // 0.5
```

Checked by `wheeled-sign-conventions` of `pnpm check:walk`.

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

**Sleep.** A body sleeps (`asleep`) after `sleepS` with a wheel or hull contact, no throttle and both its speed and its turning below `sleepSpeed` (m/s and rad/s). It wakes on throttle, on releasing all held brakes, when a wheel loses its ground or its compression changes by more than 0.01 m, when the solid under a wheel gets a velocity ([Moving solids](#moving-solids)), on a collision with another body, and on `wake()`, `applyImpulse`, `applyAngularImpulse`, `applyForce`, `applyTorque` and a changed load. A body on a moving solid does not fall asleep. A solid moved into a sleeping hull does not wake it: call `wake()`. A sleeping body's step still counts (`steps`), eases the steer angle and casts the wheel rays; it moves nothing.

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
| `surfaceVelocity` | The velocity of the solid under the wheel, m/s (world); zeros on the base, on a solid at rest and in the air. See [Moving solids](#moving-solids). |
| `touchedDown`, `impactSpeed` | Whether the wheel came to the ground in this step, and how fast, m/s. See [What the last step met](#what-the-last-step-met). |

## What the last step met

Read-only fields of the body and its wheels say what happened in the last step; no bookkeeping of your own is needed. They are part of the saved state.

| Field | Meaning |
| --- | --- |
| `airborne` | Nothing carries or meets the body: no wheel on the ground, and the hull touched neither the base nor a solid. True from `teleport` to the first step. |
| `groundedWheels` | Wheels whose ray found ground. 0 also on the roof: use `airborne` for "in the air". |
| `hullTouching` | The hull touched the base or a solid in the step: resting, sliding, or an impact that bounced off within the step. |
| `hullContacts` | The most hull contacts in touch at the start of one sub-step. It can be 0 in a step whose impact bounced; `hullTouching` is not. |
| `hullImpactSpeed` | The hardest approach of the hull in the step, m/s: the speed along the contact's normal at first contact, against the surface's own velocity. 0 when the hull touched nothing; about gravity × step (0.16 m/s at 60 Hz) while it rests. |
| `hullImpactNormal`, `hullImpactSolid` | That contact's unit normal, out of what was met (up for a landing, level for a wall, down for a ceiling), and what it was: −1 the base, a solid's id, −2 nothing. Valid while `hullImpactSpeed` is above 0. |
| `hullImpactWheel` | Which part of the hull made that contact: the index of the wheel whose bump stop it was (the hull has one sphere at each wheel's end of travel), or −1 for the hull's own shape. A wheel's index with the normal up is a suspension that bottomed out; −1 is a hit on the body itself (the underside, a side, the roof). |
| `wheelImpactSpeed` | The largest `impactSpeed` of the wheels that touched down in the step, m/s; 0 when none did. |
| `WheelState.touchedDown`, `WheelState.impactSpeed` | The wheel is on the ground now and was in the air the step before; the speed of its mount toward the ground along the ground's normal at that moment, before the spring answered. 0 in every other step. |
| `WheelState.bottomedOut` | The wheel's suspension went through its whole travel in the step: its bump stop was pushed from below (a contact normal within 60° of the body's up axis). True in every step it stays so. |

<!-- check: wrap -->
```ts
import type { WheeledBody } from 'wallhammer-web/world';
declare const body: WheeledBody;
declare function play(sound: 'land' | 'crash' | 'scrape' | 'thump', strength: number): void;

let airSteps = 0;
function afterStep(): void {
  if (body.airborne) {
    airSteps++;
    return;
  }
  const n = body.hullImpactNormal;
  if (body.wheelImpactSpeed > 4) play('land', body.wheelImpactSpeed); // a hard landing on the wheels
  const bottomed = body.hullImpactWheel >= 0 && body.wheels[body.hullImpactWheel]!.bottomedOut;
  if (bottomed) play('thump', body.hullImpactSpeed); // a suspension at the end of its travel
  else if (body.hullImpactSpeed > 3) play(n[1]! > 0.7 ? 'land' : 'crash', body.hullImpactSpeed); // the underside or roof on the ground; a wall
  const onRoof = body.groundedWheels === 0 && body.hullTouching && body.rotation[4]! < 0;
  if (onRoof && body.speed > 1) play('scrape', body.speed);
  airSteps = 0;
}
body.advance(1 / 60, { throttle: 0, brake: 0, steer: 0, handbrake: false }, { afterStep });
```

- A landing is usually the wheels first (`wheelImpactSpeed`) and, when the springs go through their travel, the hull a step or two later (`hullImpactSpeed`, normal up): the bump stops first (`bottomedOut`, `hullImpactWheel` a wheel's index), after a harder fall the body's own shape too (`hullImpactWheel` −1 when that was the harder contact, while `bottomedOut` still names the wheels).
- After a hard landing the body may leave the ground again for a few steps: `touchedDown` then reports each softer landing too.
- The first step after `setDown` or `teleport` reports a touch-down of every wheel that finds ground, at speed 0 when the body was set down at rest.
- Another wheeled body is not counted in these fields: `collide` and `WheeledGroup.touching` report those.
- A sleeping body's step meets nothing new: the impact speeds, `touchedDown` and `bottomedOut` are zero and false, `hullImpactWheel` is −1, `airborne` and `hullTouching` stay.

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

## Moving solids

A solid that moves (a lift, a sliding block, a ferry) carries the body when the world knows its velocity. Before every step of the bodies, move the box with `setBox` by velocity × step and state the velocity with `setSolidVelocity`; set it to 0 when the box stops.

<!-- check: wrap -->
```ts
import { CollisionWorld, WheeledBody, newWheeledIntent } from 'wallhammer-web/world';

const world = new CollisionWorld({ heightAt: () => 0 });
const deck = { x: 0, z: 0, halfX: 4, halfZ: 6, minY: 0, maxY: 0.5 };
const deckId = world.addBox(deck);
const body = new WheeledBody(world);
body.setDown(0, 0);
const intent = newWheeledIntent();

const hooks = {
  beforeStep: (): void => {
    const vx = 2; // m/s, sideways
    deck.x += vx * body.stepSeconds;
    world.setBox(deckId, deck);
    world.setSolidVelocity(deckId, vx, 0, 0);
  },
};
body.advance(1 / 60, intent, hooks);
```

- **Wheels.** Each tyre works against the velocity of the solid under it (`WheelState.surfaceVelocity`): a parked body goes with a deck that slides sideways; along its rolling direction it needs a brake or the handbrake, as on a slope, or it rolls back while the deck speeds up. The spring is measured against the moving surface, so a body on a lift ends every step at rest on the deck where the deck is drawn.
- **Driving.** Throttle, braking against the motion, the drive curve and the steering's fall with speed read the forward speed against the ground (`groundVelocity`, the mean under the wheels). Without air drag, driving on a deck at a steady velocity is bit for bit the drive on a deck at rest. `forwardSpeed`, `speed` and `velocity` stay in the world.
- **Hull.** Hull contacts work against the solid's velocity too: a wall that moves into the hull pushes it along, and a body lying on its roof on a deck goes with it.
- **Sleep.** A body on a moving solid stays awake; a sleeping one wakes when the solid under a wheel gets a velocity.
- Without `setSolidVelocity` a moved box shifts nothing sideways: the body stays behind as it did before 0.19.0, and a rising box lifts it through the springs only.
- A solid has one velocity and no turning: a turntable does not turn the body. The body never pushes a solid; moving the solid is the game's.
- A solid is where you put it for the whole step. One that moves farther in a step than a hull sphere's radius (0.45 m for the reference body: 27 m/s at 60 Hz) can jump past the hull; the wheels and the ground under them are not affected.
- A solid whose stated velocity is zero changes no bit of a step.

Checked by `wheeled-carried-sideways`, `wheeled-carried-forward-and-up`, `wheeled-drives-on-a-moving-deck` and `wheeled-moving-wall-pushes-hull` of `pnpm check:walk`.

## Loads and forces

`setLoad(slot, mass, x = 0, y = 0, z = 0)` fixes a point mass (kg) at a point of the body's frame. Slots are the integers 0 to `WHEELED_LOAD_SLOTS` − 1 (7); mass 0 empties a slot and `clearLoads()` all of them. A bad slot, a negative mass or a value that is not finite throws. A change wakes the body.

With loads the steps run about the common centre of mass with the combined mass and inertia. On the reference springs, 300 kg at the centre sinks the body about 25 mm. `position`, `velocity` and the frame stay those of the body alone; `loadMass` and `totalMass` read the masses.

`applyForce(px, py, pz, fx, fy, fz)` adds a force (N, world axes) at a world point to **the next step only**. Calls add up and each wakes the body. For a lasting force, ask it before every step. `applyImpulse` (N·s) acts at once. `teleport` and `loadState` drop a waiting force or torque; it is not saved.

| Member | Acts | Meaning |
| --- | --- | --- |
| `applyForce(px, py, pz, fx, fy, fz)` | Next step | A force (N, world axes) at a world point. |
| `applyTorque(tx, ty, tz)` | Next step | A torque (N·m) about the world's axes: a turning with no push. |
| `applyLocalTorque(tx, ty, tz)` | Next step | The same about the body's own axes as they are at the call: x lifts the nose, y turns it left, z lifts the right side. |
| `applyImpulse(px, py, pz, jx, jy, jz)` | At once | An impulse (N·s, world axes) at a world point. |
| `applyAngularImpulse(lx, ly, lz)`, `applyLocalAngularImpulse(lx, ly, lz)` | At once | An angular impulse (N·m·s) about the world's or the body's axes: the turning changes, the centre of mass keeps its velocity. |
| `localAngularVelocity(out)` | | The angular velocity about the body's axes, rad/s (`angularVelocity` is about the world's). |

All of them wake the body. Torques and the moments of the forces of one step add up. With loads the torque turns the body about the common centre of mass.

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

**Tilting in the air.** A torque about the body's right axis pitches it; limit the rate with the local angular velocity, and ask only while nothing is touched:

<!-- check: wrap -->
```ts
import type { WheeledBody, WheeledIntent } from 'wallhammer-web/world';
declare const body: WheeledBody;
declare const intent: WheeledIntent;
declare const tilt: number; // −1 nose down … 1 nose up, from the input of this step

const rates: [number, number, number] = [0, 0, 0];
const hooks = {
  beforeStep: (): void => {
    if (!body.airborne) return;
    const pitchRate = body.localAngularVelocity(rates)[0]; // rad/s, positive while the nose rises
    if (tilt * pitchRate < 3) body.applyLocalTorque(tilt * 9000, 0, 0); // N·m, up to 3 rad/s
  },
};
body.advance(1 / 60, intent, hooks);
```

The numbers are the game's; the torque that gives an angular acceleration `a` about the right axis is about `a × mass × (halfHeightM² + halfLengthM²) / 3 × inertiaScale`.

## Saving and restoring

- `saveState(out?, offset?)` writes the moving state and returns the array: pose, velocities, the previous pose for drawing, leftover time, steering, sleep, what the last step met, every wheel's outputs and the loads. `stateBytes` is 320 + 192 per wheel + 256 bytes: 1,344 with four wheels.
- `loadState(bytes, offset?)` restores it into a body of the same setup. It checks only the length, the version and the wheel count. States of the earlier formats load too: version 2 (up to 0.18; 1,136 bytes with four wheels) and version 1 (no loads; 880 bytes), which leaves the slots empty. They leave the touch-downs, the impact speeds and the surface velocities at zero until the next step. `savedStateBytes(bytes, offset?)` returns the length of a state of any of these formats.
- `sim.addState(body.simState(name, sim))` registers the state with a `Simulation`; `simState` throws unless `sim.hz` equals `stepHz`. Step the body from a system.
- `WheeledGroup` has the same members. Its state is a 24-byte header (version, body count, leftover time) and then every body's state in the order of `bodies`. Save the group, not its bodies one by one.

**Not in the state**: the setup (also what `retune` changed), the collision world (its solids, their places and velocities), the obstacle box of `syncObstacle`, and a force or torque waiting for the next step.

**A sleeping body.** Sleep is part of the state, with the count toward it and the spring compressions the body fell asleep at.

- A state saved asleep leaves the body asleep, whatever it was doing before the load (its velocities are the saved zeros). A state saved awake leaves it awake. `loadState` itself wakes nothing and puts nothing to sleep.
- The steps after a load give the same bits as the steps after the save, in another body of the same setup too: still asleep while idle, awake on the same step on throttle.
- What wakes the restored body is what wakes any sleeping body ([Sleep](#create-and-step)), tested at its next step against the world as it is then. Restore the world first: a box that is not where it was under a sleeping wheel wakes the body at once.

**A replay** (a server that runs an input log again, a rollback) gives the same bits when it repeats everything a step reads:

1. The same setup, and the same `retune` calls at the same steps.
2. The same world at every step: the solids, each `setBox` and each `setSolidVelocity` before the same step.
3. `loadState` (or the same `teleport` or `setDown`), then for every step the same intent and the same calls of `applyForce`, `applyTorque`, the impulses and `setLoad`, in the same order. A force that was waiting at the save is not saved: ask it again before the first step.
4. `step(intent)` once per logged step, or `advance` with the same `dt` values (the leftover time is saved).

A call that wakes (`applyForce`, `applyTorque`, `wake()`) belongs to the inputs: a replay that leaves it out, or adds one, may keep a body asleep or wake it and part ways from there.

Checked by `wheeled-sleeping-state` and `wheeled-state-formats` of `pnpm check:walk`; `wheeled-fingerprint` pins the bits of a fixed run.

## A follow camera

Follow with `rig.follow(x, y, z)` from `body.renderTransform(out)` and `rig.followHeading(degrees)` from `body.renderYaw()` (radians). Give the rig `{ clearance: body.world.boomClearance(0.25) }`, or the boom passes through solids ([FollowRig](cameras.md#followrig)). The rig does not take the body's pitch or roll, and the body's obstacle box does not block the boom. For a figure that gets in and out, see [A follow camera for a carried or driven body](cookbook.md#a-follow-camera-for-a-carried-or-driven-body) and [A body on wheels](cookbook.md#a-body-on-wheels).

## Limits

- **Flat worlds only.** There is no chart wrapper for a sphere.
- **Cost.** A step takes a few microseconds in Node. Give the world `baseMinY` and `baseMaxY` when the base's range is known: the wheel rays search less, and a hull above `baseMaxY` with no solid near skips its contact queries. Keep the bounds of a recorded run: other bounds can change the last digits of the wheel rays' hits ([options of the world](walking.md#collision-world)), and a replay then drifts. Solids near the hull (within its box) cost more than open ground.
- **Solver caps**: 8 sub-steps per step, 4 contacts per hull sphere, 64 per sub-step, 5 mm of overlap left alone. Extreme speed or a start inside a solid can exceed them.
- **Body against body is sphere against sphere after each step**, with no sweep: fast bodies can overlap for a step. A body outside a group passes through another unless you call `collideWheeledBodies`.
- **Wheels are rays.** A wheel does not feel the front of a step it rolls into. The springs climb a low kerb (0.15 m is checked); a higher step meets the hull spheres.
- **No drivetrain**: no gears, differential, wheel inertia or anti-roll bar; drive is split evenly and both steered wheels take the same angle.
- **Airborne wheels** lose 1 % of their spin rate per step, so the decay per second depends on `stepHz`. It changes the drawing only.
- **Loads** have no size, do not move and do not grow the hull. Tyre `loadSensitivity` still measures against the weight of the body alone, and `restHeight` shares the loads evenly among the wheels.
- **Parking.** On the 15° check slope a braked body moves less than 0.15 m while it settles and then drifts less than 5 mm.
