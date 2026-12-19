# Flying body

`FlyingBody` (in `wallhammer-web/world`) crawls on the ground, leaps, and glides over a `CollisionWorld`: lift, drag, gravity, beats and a flare trade height and speed, and no speed is ever set. A hull of spheres collides with the ground and solids. It runs in fixed steps, also in plain Node. `examples/movement` flies one.

## Frames and units

- `position` is the point under the middle of the body, the origin of its frame: +x right, +y up, **−z forward**. Yaw 0 faces −z.
- `pitch` turns the nose up (+); `bank` rolls the right side down (+, a right turn).
- The body is a point mass. The bank turns the lift; pitch and bank turn the hull. A contact changes the velocity, never the attitude.
- Metres, seconds, radians. Gravity is along −y.

## Create and fly

<!-- check: wrap -->
```ts
import { CollisionWorld, FlyingBody, newFlyingIntent } from 'wallhammer-web/world';
import { mat34Identity } from 'wallhammer-web/base';

const world = new CollisionWorld({ heightAt: () => 0 });
const body = new FlyingBody(world, { hull: [0, 0.6, 0, 0.45, -1.6, 0.8, 0, 0.35, 1.6, 0.8, 0, 0.35], trimSpeedMps: 11 });
body.setDown(0, 0, 0);

const intent = newFlyingIntent();
const pose = mat34Identity();
function frame(dt: number, leap: boolean): void {
  intent.forward = body.grounded ? 1 : 0;
  intent.beat = body.grounded ? 0 : 1;
  intent.takeOff = leap && body.grounded;
  body.advance(dt, intent);
  intent.takeOff = false; // the body never clears it
  body.renderMatrix(pose);
}
frame(1 / 60, true);
```

Fields left out take `DEFAULT_FLYING_BODY`. The constructor throws unless `stepHz`, `trimSpeedMps` and `glideRatio` are positive and each hull is spheres of four numbers with a positive radius.

Intent fields: `forward` −1…1 (the crawl); `turn` −1…1, + right (the heading on the ground, the bank in the air); `pitch` −1…1, + nose up (lift coefficient from `minLift` to `maxLift`, 1 at 0); `beat` 0…1; `brake` 0…1 (a flare in the air, a stop on the ground); `takeOff` (a leap).

| Member | Meaning |
| --- | --- |
| `advance(dt, intent, hooks?)`, `step(intent)` | The fixed steps due (returns their number; past `maxStepsPerAdvance` the rest is dropped), or exactly one. `hooks`: see [Wheeled body](wheeled.md#create-and-step). |
| `setDown(x, z, yaw?)` | At rest on the highest ground at (x, z). |
| `teleport(x, y, z, yaw?)` | At rest at a point; it snaps onto ground at most `maxStepUpM` below, else it is airborne. |
| `renderMatrix(out, alpha?)`, `renderPosition`, `renderYaw`, `renderPitch`, `renderBank`, `renderBeatPhase` | The drawn state between the last two steps. |

Read after a step: `grounded`, `perched`, `speed`, `forwardSpeed`, `altitude` (above the ground under it), `groundY`, `liftCoefficient`, `load` (lift in weights), `stalled`, `beatPhase` (cycles, 0–1), `beatEffort`, `flare`, `takeOffs`, `touchDowns`, `touchDownSpeed`, `contacts`, `impactSpeed`.

**`takeOff` is an edge.** The first step of an `advance` call uses it, even in the air; a call too short for a step keeps it (it is saved with the state). Clear the flag after every frame: a held flag asks again on every call.

## Setup

Units follow the name's suffix (`Mps` m/s, `Mps2` m/s², `Rad`, `RadPerS`, `PerS` 1/s, `S` s, `M` m, `Hz`); other units are noted. `retune(tuning)` changes, from the next step on, every field except `hull`, `groundHull`, `gravity`, `stepHz`, `maxStepsPerAdvance`, `maxStepUpM`, `maxStepDownM`, `floorNormalY`, `landGapM` and `perchSpeedMps`.

| Field | Default | Meaning |
| --- | --- | --- |
| `hull` | one sphere `[0, 0.5, 0, 0.5]` | m. Spheres `x, y, z, radius` in the body's frame. |
| `groundHull` | `null` | m. The hull on the ground; `null`: `hull`. |
| `gravity`, `stepHz`, `maxStepsPerAdvance` | 9.81, 60, 15 | m/s², Hz, –. |
| `groundSpeedMps`, `groundBackSpeedMps` | 1.5, 0.6 |  |
| `groundAccelerationMps2`, `groundDecelerationMps2` | 3, 5 |  |
| `landingDecelerationMps2` | 6 | Braking of a speed above the crawl's after a touch-down. |
| `groundTurnSpeedRadPerS` | 1.5 |  |
| `maxStepUpM`, `maxStepDownM` | 0.3, 0.4 | Highest step crawled up; a deeper drop ends the ground. |
| `leapSpeedMps`, `leapForwardSpeedMps` | 4, 2 | Up and forward, added to the crawl. |
| `trimSpeedMps`, `glideRatio` | 10, 8 | m/s, –. Speed at which lift equals weight at lift coefficient 1; lift over drag there. |
| `minLift`, `maxLift`, `maxLoad` | 0.3, 1.8, 3 | –, –, weights. Lift coefficient at full pitch down and up; most lift. |
| `turnLift` | 1 | share. Extra lift a bank asks by itself: 1 a level turn, 0 it sinks. |
| `stallSpeedMps`, `stallBandMps`, `stallLift` | 6, 1, 0.3 | m/s, m/s, share. Lift falls to `stallLift` across `stallSpeedMps` ± half the band. `stalled` is true below `stallSpeedMps`. |
| `pathDamping` | 1 | Damps the swing between climb and dive; 0: none. |
| `maxBankRad`, `bankRadPerS` | 0.8, 1.5 |  |
| `noseAngleRad`, `attitudePerS` | 0.25, 4 | Drawn nose pitch per unit of lift coefficient above 1; rate the drawn pitch follows the path. |
| `beatHz`, `softBeatHz` | 2, `NaN` | Beat cycles per second. With `softBeatHz` set, the rate runs from it at the lightest effort to `beatHz` at full. |
| `beatThrustMps2`, `beatLiftMps2` | 5, 4 | Push along the path and up at full `beat`. |
| `beatPulse`, `beatEaseS` | 0, 0.25 | share, s. Share of the push in the down stroke; easing of beat and flare. |
| `flareDrag`, `flareLift` | 3, 0.6 | × drag, –. Added at full `brake`. |
| `fastDrag` | 0 | Drag growing above the trim speed (a soft top speed); 0: none. |
| `ceilingM`, `ceilingBandM` | `Infinity`, 10 | Lift and beats fade from full at `ceilingM − ceilingBandM` to none at `ceilingM` (world y). |
| `restitution`, `scrapeFriction` | 0, 0.3 | Of the hull's contacts. |
| `skipTag` | `NaN` | Tag of solids the hull does not touch; `NaN`: none. |
| `floorNormalY` | 0.7 | A contact is a floor when its normal's y is above this. |
| `landGapM` | 0.03 | See touch-down. |
| `perchSpeedMps` | 1 | See perching. |

## Ground and air

- **Lift.** Stall, ceiling, `pathDamping` and `maxLoad` change the lift of the table: with the default damping, a level glide at trim starts with 0.875 g of lift.
- **Heading.** In the air the heading follows the horizontal velocity while it is above 0.5 m/s and points forward.
- **Ceiling.** The position is not clamped: momentum can carry the body above `ceilingM`.
- **Touch-down.** A body within `landGapM` of the ground that rises no faster than 0.5 m/s lands. It keeps its speed along the heading; `landingDecelerationMps2` brakes it while that is above the crawl's.
- **Perching.** An airborne body slower than `perchSpeedMps` and held from below by a contact is put down there (`perched`, `grounded`), stopped. It can stand above `groundY`.

## Flight assist

`FlightAssist` flies a `FlyingBody` from a throttle, a climb and a turn, each −1…1. It writes `pitch`, `beat`, `brake` and `turn` of the intent before every fixed step. It sets targets; the speed and height reached depend on the body's forces.

<!-- check: wrap -->
```ts
import { FlightAssist, newFlightAssistInput } from 'wallhammer-web/world';
import type { FlyingBody, FlyingIntent } from 'wallhammer-web/world';
declare const body: FlyingBody;
declare const intent: FlyingIntent;

const assist = new FlightAssist(body, { minSpeedMps: 8.7, cruiseSpeedMps: 13, maxSpeedMps: 20 });
const input = newFlightAssistInput();
function frame(dt: number, faster: number, up: number, right: number): void {
  input.throttle = faster;
  input.climb = up;
  input.turn = right;
  assist.advance(dt, input, intent); // in place of body.advance
  intent.takeOff = false;
}
```

On the ground the assist writes the turn only (pitch, beat and brake 0); `forward` and `takeOff` stay yours. The constructor throws when `maxSpeedMps` is below `minSpeedMps` or `speedTimeS` or `climbTimeS` is not positive.

Defaults (`DEFAULT_FLIGHT_ASSIST`):

| Field | Default | Meaning |
| --- | --- | --- |
| `minSpeedMps`, `maxSpeedMps`, `cruiseSpeedMps` | 8, 16, 10 | Range of `wantedSpeed`; its start. |
| `speedChangeMps2` | 5 | How fast a full throttle moves `wantedSpeed`. |
| `speedTimeS` | 0.6 | Time constant of the speed's approach. |
| `maxDecelerationMps2`, `maxBrake` | 4, 0.7 | m/s², 0–1. Most deceleration asked; most flare used. |
| `climbRateMps`, `descentRateMps` | 3, 3 | Vertical speed at full `climb`. |
| `climbTimeS`, `maxVerticalAccelerationMps2` | 0.5, 4 |  |
| `holdGainPerS` | 1 | Vertical speed asked per metre off the held height. |
| `stallMarginMps`, `stallDiveRatio` | 1, 1.5 | See stall guard. |
| `turnReserve` | 0.25 | 0–1. Share of the lift margin at `maxLift` kept back from a turn. |
| `departHeightM` | 3 | See below. |
| `landingHeightM`, `landingSinkMps` | 4, 0.8 | Below this height a descent eases to this sink and the turn eases out. |
| `blockShare`, `blockTimeS` | 0.5, 0.4 | 0–1, s. See blocked. |

- **Speed.** `wantedSpeed` stays within `minSpeedMps`…`maxSpeedMps`; the assist aims for the larger of it and `safeSpeed`. `safeSpeed` is the highest of `minSpeedMps`, the body's `stallSpeedMps` + `stallMarginMps`, and the speed at which 80 % of the lift at `maxLift` holds the weight.
- **Height.** With `climb` 0 the assist holds `holdY` (world y). Near `ceilingM − ceilingBandM` it asks for less climb.
- **Stall guard.** More than `stallMarginMps / 2` under `safeSpeed`, it asks no climb and dives back to speed (`guarding`).
- **Take-off.** On the first airborne step the held height is at least `departHeightM` over the ground; a climb input or a guard can replace it at once.
- **Blocked.** After `blockTimeS` of contact (added up) with the speed under `blockShare` of the wanted one, `blocked` is set: no beats, no flare, no held height. Landing, or `blockTimeS` without contact, clears it.
- **Outputs.** `askedClimb` (m/s) and `askedAcceleration` (m/s²) are the last step's requests.
- **Calls.** `step(input, intent)` is one fixed step. `steer(input, out)` writes the intent without stepping the body, for your own `beforeStep` hook. `reset(speed = cruiseSpeedMps)` sets the speed and `holdY` and clears the assist's history.
- **Saving.** `wantedSpeed` and `holdY` can be saved; the rest of the assist's history cannot. For an exact replay, record the intents it wrote or rerun it from a known start.

## Contacts

A step moves in sub-steps of half the smallest sphere's radius, at most 24; beyond that a thin solid can be missed. Each hull sphere reads up to 6 contacts.

`skipTag` filters hull contacts only: ground queries still find a tagged standable solid.

## Saving and restoring

`saveState(out?, offset?)` writes the moving state (`FLYING_BODY_STATE_BYTES`, 320 bytes); `loadState(bytes, offset?)` restores it into a body with the same setup and throws on too few bytes or another version. `sim.addState(body.simState(name, sim))` registers it and throws unless `sim.hz` equals `stepHz`. The state holds neither the setup nor the assist.

## Limits

- Flat worlds only; there is no chart form for a sphere.
- No wind and no ground effect.
- Two flying bodies pass through each other.
