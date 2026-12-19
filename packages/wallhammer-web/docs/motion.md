# Motion

`wallhammer-web/motion` moves skeletons on the CPU: poses as data, a graph of states and layers, events, and post steps on the solved pose. It holds **no motion of its own**: every pose comes from a `MotionSource` you write. Nothing reads the clock or `Math.random`. Full member lists: [Reference](reference.md#wallhammer-webmotion-layer-2).

A frame uses the pieces in this order:

1. `graph.update(dt)`, then `graph.evaluate(pose)`. `evaluate` resets the pose first.
2. `solvePose(skeleton, pose, root, world)`: 3 × 4 world matrices, 12 floats per bone, column by column.
3. Post steps: `fitToGround`, aims, reaches, lagging chains. Each changes `pose` in place and re-solves `world` below the bones it turned, so each sees what the ones before it did.
4. Sockets and drawing. Read a socket after the last step that moves its bone or an ancestor of it.

Without a graph, call `pose.reset()` and write the pose again before every `solvePose`: a post step run twice on the same pose turns it twice. Lengths are metres, angles radians, times seconds; +y is up.

## Writing a source

- `Skeleton(bones)`: `{ name, parent, joint }` per bone, parents (an index, −1 for a root) before children. More than 32 767 bones, a duplicate name or a misplaced parent throw. `index(name)` throws on an unknown name; `find(name)` returns −1.
- `Pose(skeleton)`: per bone a rotation (quaternion x, y, z, w) and an offset added to the joint. `reset()` gives the rest pose.
- `boneMask(skeleton, names, options?)`: a weight per bone, by default 1 on the named bones and everything below them.
- `MotionSource`: `sample(out, t, input)` writes the bones it moves into a pose that is at rest.

| `MotionSource` field | Default | Meaning |
| --- | --- | --- |
| `duration` | none | Seconds of one pass. A source without it is endless and does not advance the state's phase. |
| `unit` | `'seconds'` | `t` is seconds into the pass (with no `duration`: seconds since the state was entered, times its rate); `'phase'` makes it the share 0–1 of the pass. |
| `loop` | `true` | `false` holds the end of the pass. |
| `marks` | none | `{ name, at }`, `at` a share 0–1 of the pass. |
| `speed` | none | `[min, ideal, max]`, to weight several sources of one state. |

<!-- check: wrap -->
```ts
import { Pose, Skeleton, setBoneAxisAngle } from 'wallhammer-web/motion';
import type { MotionSource } from 'wallhammer-web/motion';

const chain = new Skeleton([
  { name: 'base', parent: -1, joint: [0, 0, 0] },
  { name: 'link', parent: 0, joint: [0, 0.6, 0] },
  { name: 'tip', parent: 1, joint: [0, 0.5, 0] },
]);
const LINK = chain.index('link');
const TIP = chain.index('tip');

// Rotations are local: the tip turns 1.5 × the link's angle against the base.
const swing: MotionSource = {
  duration: 1,
  marks: [{ name: 'apex', at: 0.25 }],
  sample(out: Pose, t: number) {
    const a = 0.6 * Math.sin(2 * Math.PI * t);
    setBoneAxisAngle(out, LINK, 0, 0, 1, a);
    setBoneAxisAngle(out, TIP, 0, 0, 1, 0.5 * a);
  },
};
const rest: MotionSource = { sample: (out) => setBoneAxisAngle(out, LINK, 0, 0, 1, 0.2) };
```

## A graph with two states and a layer

`compileMotionGraph(desc)` compiles a description once; every figure has its own `MotionGraph(def, input?)`. `input` is handed to every `sample`.

<!-- check: wrap -->
```ts
import { MotionGraph, Pose, Skeleton, compileMotionGraph, solvePose } from 'wallhammer-web/motion';
import type { MotionSource } from 'wallhammer-web/motion';
declare const chain: Skeleton;
declare const swing: MotionSource;
declare const rest: MotionSource;

const def = compileMotionGraph({
  skeleton: chain,
  params: { moving: 0 },
  layers: [
    {
      name: 'main',
      states: [{ name: 'rest', source: rest }, { name: 'swing', source: swing }],
      transitions: [
        { from: 'rest', to: 'swing', seconds: 0.3, when: [{ param: 'moving', op: '>', value: 0.5 }] },
        { from: 'swing', to: 'rest', seconds: 0.45, when: [{ param: 'moving', op: '<=', value: 0.5 }] },
      ],
    },
  ],
});

const graph = new MotionGraph(def);
const pose = new Pose(chain);
const world = new Float32Array(chain.count * 12);
const root = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 4, 0, 2]); // the figure's place, 3 × 4

function frame(dt: number, moving: boolean): void {
  graph.setParam('moving', moving ? 1 : 0);
  graph.update(dt);
  graph.evaluate(pose);
  solvePose(chain, pose, root, world);
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `params` | `{}` | Parameters and start values; names used elsewhere are added with 0. |
| `triggers` | `[]` | One-shot names, at most 31. Names used by transitions are added. |
| `maxBlend` | 4 | Most active states per layer. |
| `maxEvents` | 32 | Events kept between two `drainEvents` calls. |
| layer `mode` | `'override'` | Blends the layer over the layers before it; `'additive'` adds it. Layers run in order. |
| layer `mask`, `weight`, `initial` | all bones, 1, first state | `weight` is a number or a parameter's name. |
| state `source`, `sources` | none | With neither, the state passes the layers below through (override) or adds nothing (additive). |
| state `by` | none | Parameter that weights `sources` by their `speed` ranges. |
| state `rate` | 1 | A number or a parameter's name. |
| state `drive` | none | `{ param, per }`: phase = `param / per` (a distance and a stride). `per` must be positive. |
| state `sync` | none | States of one group carry the phase over a transition between them. |
| transition `seconds`, `ease` | required, `'smooth'` | 0 switches at once; `'linear'` is the other ease. |

No layers, a layer without states, a duplicate state name and an unknown state or operator throw at compile time.

**Transitions.** Every `update` checks a layer's transitions in order against its newest state and takes the first that passes every test it names (one per layer and update):

| Test | Passes when |
| --- | --- |
| `from` | It is `'*'` or the newest state. |
| `to` | It is not the newest state, or `restart: true`. |
| `when` | Every condition holds (`<`, `<=`, `>`, `>=`, `==`, `!=` on a parameter). |
| `trigger` | `graph.trigger(name)` was called since the last `update`. The transition consumes it; triggers nobody took are cleared when `update` ends. |
| `after` | The newest state's phase has reached this many passes. |

The new state fades in from weight 0 over `seconds`, also when it interrupts another fade. When the layer already holds `maxBlend` states, the one with the smallest share is dropped (a step as large as that share).

**Phase.** A state keeps a time (seconds since entered, times `rate`) and a phase (passes) shared by its sources, so loops of different lengths stay in step. Per update the phase grows by `dt × rate` times the weighted sum of `1 / duration` of its sources. With `by`, the two sources whose `speed` ranges enclose the parameter share the weight, each term is scaled by the parameter over the source's ideal speed, and sources without a range get none. A state loops unless every source has `loop: false`.

**Reads and direct control.** `state(layer?)`, `phase(layer?)`, `time(layer?)`, `weightOf(state, layer?)`, `getParam(name)`; unknown names throw. `setState(state, layer?, time = 0)` makes one state the only active one, with no fade and no events. `reset()` returns to the start values.

## Events from marks

<!-- check: wrap -->
```ts
import type { MotionGraph } from 'wallhammer-web/motion';
declare const graph: MotionGraph;
declare function flash(): void;

graph.drainEvents((kind, name, state, layer) => {
  if (kind === 'mark' && name === 'apex' && layer === 'main') flash();
});
```

`update` queues events layer by layer: for a transition `'enter'` of the new state and `'leave'` of the old one, then the marks the newest state's phase crossed, in either direction, once per crossing however large `dt` is. Only the heaviest source that has marks reports them.

The queue holds `maxEvents`. An event that does not fit increments `droppedEvents` and ends that state's marks for the update, so the counter is a lower bound. Drain every frame.

## Saved state

Every stateful piece has `saveState(out?, offset?)`, `loadState(bytes, offset?)` and `stateBytes`. Too few bytes or a foreign format throw. Load into an object built from the same description.

| Object | `stateBytes` | Not saved |
| --- | --- | --- |
| `MotionGraph` | 8 × (2 + parameters + layers × (1 + 6 × `maxBlend`)) | Queued events (loading clears them), `droppedEvents`, `input` |
| `WeightFade` | 48 (`WEIGHT_FADE_STATE_BYTES`) | |
| `TwoBoneReach` | 176 (`TWO_BONE_REACH_STATE_BYTES`) | The chain |
| `ChainAim` | 96 (`CHAIN_AIM_STATE_BYTES`) | The chain |
| `ChainLag` | 8 × (9 × bones + 9) | The chain, the options |
| `SeatTransition` | 88 (`SEAT_TRANSITION_STATE_BYTES`) | The phase options |
| `StepCycle` | 8 × (13 + 19 × legs) | Patterns, `homes`, tuning fields |

## Reaching and the ground

`reachTwoBone(skeleton, pose, root, world, { upper, lower, end, bend? }, target, weight = 1, pole = null)` turns two bones so that the `end` joint lies on `target`, as far as the chain's length allows, and returns the distance left. `bend` (default `[1, 0, 0]`, in the lower bone's frame) is the axis a straight chain bends about; the middle joint turns toward `pole`.

`fitToGround(skeleton, pose, root, world, chains, options)` moves each chain's end by `heightAt(x, z) − planeY`, held within the limits, and reaches it there. It handles the first 64 chains.

| `GroundFitOptions` | Default | Meaning |
| --- | --- | --- |
| `heightAt(x, z)`, `planeY` | required | Ground height at a point; the height the unchanged pose stands on. |
| `maxLift`, `maxDrop` | 0.5, 0.5 | Largest raise and drop of an end, m. |
| `lower` | none | A bone lowered by the deepest drop, so legs reach down without stretching. |
| `weight` | 1 | Blend with the unchanged pose, 0–1. |
| `poles` | none | Three numbers per chain: points the middle joints turn toward. |
| `align` | 0 | Share 0–1 of the ground's tilt the end bone takes, so a sole lies on a slope. |
| `alignStepM`, `maxAlignRad` | 0.1, 0.6 | Half the spacing of the heights the tilt is read from, m; the largest tilt, rad. |

## Reaching, aiming and holding over time

The stateful forms keep a target you set every frame and a weight eased by a `WeightFade` (`to(goal, seconds)` from the value now, smoothstep; `set(value)`; `update(dt)`; `value`, `goal`, `done`).

- **`TwoBoneReach(chain, { soft?, pole? })`**: `setTarget(x, y, z)`, `on(seconds)` / `off(seconds)`, `update(dt)`, `apply(skeleton, pose, root, world)` (returns the distance left, kept in `left`). A target farther than `soft` (default 0.92) of the chain's length is pulled in, so the chain straightens without a pop; 1 turns this off. `useEndRotation` with `endRotation` (a quaternion in the solve frame) turns the end bone; `setTargetSocket(world, socket)` sets both from a socket of a solved body.
- **`aimChain(skeleton, pose, root, world, chain, target, weight = 1)`** turns a short chain toward a point, by a yaw about the root's up and a pitch, and returns the angle left (at weight 0, the whole angle). A target beyond `maxYawRad` fades the turn out to none straight behind, so a point passing behind never flips the chain. `ChainAim(chain)` keeps a target and an eased weight as `TwoBoneReach` does.
- **`socketTransform(world, { bone, local }, out)`** is the bone's matrix times `local`, 12 numbers. `SocketBlend` moves a held thing between two sockets: `to(0 or 1, seconds)`, `update(dt)`, `write(worldA, a, worldB, b, out)`.

| `AimChain` | Default | Meaning |
| --- | --- | --- |
| `bones`, `shares` | required | Bones that turn, nearest the root first (at most 16; the last one aims), and the share of the turn each takes. A missing share is 0. |
| `forward`, `eye` | `[0, 0, 1]`, `[0, 0, 0]` | In the last bone's frame: the axis that should point at the target and the point the aim is measured from. |
| `maxYawRad`, `maxUpRad`, `maxDownRad` | required | Largest turn to either side, and pitch up and down, rad. |

<!-- check: wrap -->
```ts
import { ChainAim, TwoBoneReach } from 'wallhammer-web/motion';
import type { AimChain, Pose, Skeleton, TwoBoneChain } from 'wallhammer-web/motion';
declare const skeleton: Skeleton;
declare const pose: Pose;
declare const root: Float64Array;
declare const world: Float64Array;
declare const arm: TwoBoneChain;
declare const gaze: AimChain;

const reach = new TwoBoneReach(arm, { soft: 0.94 });
const look = new ChainAim(gaze);
reach.on(0.8);
look.on(0.5);

function postSteps(dt: number, x: number, y: number, z: number): void {
  look.update(dt);
  look.setTarget(x, y, z);
  look.apply(skeleton, pose, root, world); // first: the arm hangs on the trunk
  reach.update(dt);
  reach.setTarget(x, y, z);
  reach.apply(skeleton, pose, root, world);
}
```

## A chain that lags behind

`ChainLag(skeleton, chain, options?)` is secondary motion for a short chain (a tail, a strap): it is left behind when what it hangs on moves, swings, and settles back on its posed shape. For example `new ChainLag(skeleton, { bones: tail, end: [0, -0.14, 0], stiffness: 90, damping: 7, gravity: 0.25, maxAngleRad: 1 })`.

| Field | Default | Meaning |
| --- | --- | --- |
| `bones`, `end` | required | Bones from the one hung on the skeleton outward, each the child of the one before (else it throws), and the free end of the last bone in its own frame, m. |
| `stiffness`, `damping` | required | Pull back to the posed shape, 1/s² (about the square of the swing's angular frequency), and loss of speed against the joint, 1/s. |
| `gravity` | required | Share 0–1 of gravity felt, along the root's −y. |
| `maxAngleRad` | required | Largest angle of a bone from its posed direction, rad. |
| option `stepHz` | 60 | Fixed steps per second; must be positive. |
| option `maxSteps` | 8 | Most steps one `apply` runs. |
| option `gravityMs2` | 9.81 | Gravity, m/s². |
| option `resetSpeedMs` | 30 | Joint speed, m/s, above which the chain is put back on the posed shape. |

`apply(dt, skeleton, pose, root, world, motion = root)` returns the largest angle from the posed shape (per bone in `angles`). Call it after the steps that move what the chain hangs on.

- The first call, and the first after `reset()`, put the chain on the posed shape at rest.
- Later calls add `dt` to an accumulator and run every whole step due; a call that runs no step still draws the chain carried along with its joint.
- More steps due than `maxSteps`, a joint that moved farther than `resetSpeedMs × max(time since the last step, 1 / stepHz)`, or a negative `dt` put the chain back on the posed shape.
- `motion` is the same root in a frame that does not move with the figure. Pass it where the solve frame jumps (a new chart on a sphere).

## An upper body over a gait

An act of the arms over a gait is a masked `override` layer above the gait's layer: `mask: boneMask(skeleton, ['armR'])`, a state with no source (it passes the gait through) and a state per act, entered by a trigger `from: '*'` and left with `after`.

## A body carried by another

`SocketSeat({ tilt? })` gives the root of a body carried at a socket of another. `on(seconds)` / `off(seconds)` ease its weight, `update(dt)` advances it, and `write(freeRoot, carrierWorld, socket, out)` writes `freeRoot` at weight 0, the socket's transform at weight 1 and a blend between. `tilt` (0–1, default 1) is the share of the socket's tilt the root takes; at 0 it stays upright.

Order in a frame: the whole carrier first; then `write`; then the carried body's graph and `solvePose` on that root; then its reaches. A hand held on the carrier is a `TwoBoneReach` with `useEndRotation = true` and `setTargetSocket(carrierWorld, socket)` every frame. Solve both bodies in the same frame (on a sphere, the same chart).

**Getting off: move the free root first.** While the weight falls, the carried root and everything blended by the same weight (the camera's point) move toward `freeRoot`. Put the body's walker where it will stand when getting off **starts**. The whole recipe: [Cookbook](cookbook.md#a-body-carried-by-another).

## Getting on and off: a seat timeline

`SeatTransition({ attach, release, tilt? })` is the timeline of getting onto a seat and off it: `free` → `approach` → `attach` → `held` → `release` → `free`. It owns a `SocketSeat` (`seat`) and sets its weight. It does not move a walker: `attachFromWalker(transition, walker, approachSeconds)` and `releaseToWalker(transition, walker, x, y, z, yaw)` of `wallhammer-web/world` do; the second teleports the walker at once and returns `false` unless the body was held. Where the body may stand: [Free places to stand](walking.md#free-places-to-stand).

| `SeatTransitionPhase` | Default | Meaning |
| --- | --- | --- |
| `seconds` | required | Length of the phase; negative throws. |
| `weightFrom`, `weightSeconds` | 0, the rest of the phase | When the seat's weight starts to move (0 → 1 on, 1 → 0 off) and for how long, eased. |
| `rise` | 0 | Share 0–1 of the way from the ground to the seat's height the free root rises by. |
| `riseFrom`, `riseTo` | 0, the end of the weight's move | When the rise moves. End it before the weight's move so the root goes up first and across after, not through the carrier. |

- **Start.** `attach(x, y, z, yaw, approachSeconds)` begins getting on from where the body stands (`false` unless free); `release()` begins getting off (`false` unless held); `attachNow()` and `releaseNow()` jump. Then `advance(dt)` every step or frame.
- **Where it is.** `phase`, `moving`, `gettingOn`, `gettingOff`, `elapsed`. `became(phase)` compares the phases before and after the last advance; phases a long advance skipped are not reported.
- **Cues** are seconds from the start of getting on (the approach included) or off. `crossed(t)` fires once, in the advance that crossed `t`; `passed(t, a?)` holds from `t` on, only while getting on or off. Count from `approachSeconds`, `attachSeconds` or `releaseSeconds`.
- **Drawing.** `place(stand, seatY, out, a?)` writes the free place (x, y, z, yaw): the walk to `stand` (the place beside the carrier now), then `stand` raised toward `seatY`. `headingRoot(x, y, z, yaw, scale, out)` makes the root of a +z-facing skeleton from it (yaw 0 faces −z). `write(freeRoot, carrierWorld, socket, out, a?)` is `SocketSeat.write` at the timeline's weight.
- **Shares.** `weight(a?)`, `rise(a?)`, `progress(a?)` (0 free to 1 held, eased over the whole way: for a camera).

Reads take `a` (default 1), the share of the way through the last advance, for a timeline advanced in fixed steps. Once the phase is `held` or `free`, weight and progress are final for every `a`.

<!-- check: wrap -->
```ts
import { SeatTransition, headingRoot } from 'wallhammer-web/motion';
import type { Socket } from 'wallhammer-web/motion';
declare const carrierWorld: Float64Array;
declare const seatSocket: Socket;
declare const standBeside: Float64Array; // x, ground y, z, yaw
declare const seatY: number;
declare function triggerClimb(): void;

const seat = new SeatTransition({
  tilt: 0.5,
  attach: { seconds: 1.1, weightSeconds: 0.8, rise: 0.85, riseTo: 0.5 },
  release: { seconds: 1, weightFrom: 0.1, weightSeconds: 0.8, rise: 0.85, riseFrom: 0.35, riseTo: 0.9 },
});
const place = new Float64Array(4);
const free = new Float64Array(12);
const root = new Float64Array(12);

seat.attach(0, 0, 0, 0, 0.6); // from where the body stands, with a walk of 0.6 s

function frame(dt: number): Float64Array {
  seat.advance(dt);
  if (seat.gettingOn && seat.crossed(seat.approachSeconds)) triggerClimb();
  seat.place(standBeside, seatY, place);
  headingRoot(place[0]!, place[1]!, place[2]!, place[3]!, 1, free);
  return seat.write(free, carrierWorld, seatSocket, root);
}
```

Worked examples: `examples/movement/src/ride.ts` (a seat on a steed's trunk) and `examples/movement/src/car.ts` (a seat in a car).

## Steps of several legs

`StepCycle(desc)` says where the end of every leg should be, for a `TwoBoneReach` per leg. One pass of the cycle gives every leg one turn to step, and the pass advances by the distance travelled over the blended stride. A planted **target** does not move until its leg lifts; the solved foot can still miss it when the reach is soft, partly weighted or out of range.

| Field | Default | Meaning |
| --- | --- | --- |
| `homes` | required | Per leg `[x, y, z]` in the root's frame, where its end rests; only x and z are used. |
| `patterns` | required | One or more patterns, blended by speed. |
| `tolerance` | 0.04 | An end this close (m, horizontal) to where it would land is not lifted. |
| `minRate` | 1 | Fewest passes a second while any end has to move. |
| `endHeight` | 0 | Height of a planted end's joint above the ground, m; a number or one per leg. |
| `reach` | 1.5 × the longest half stance (duty × stride / 2) + `tolerance` | Farthest a planted end should be left from its home, m. The cycle hastens, up to 3 × its rate, to keep it. |
| `teleport` | 4 | A root that moved farther than this (m, horizontal) between updates resets the cycle. |
| pattern `speed`, `stride` | required | The speed the pattern belongs to, m/s; metres travelled in one pass (positive). |
| pattern `offsets` | required | Per leg the phase 0–1 at which its end is put down. |
| pattern `duty`, `lift` | required | Share of the pass an end is down (held in 0.02–0.98) and the height of the swing's arc, m; each a number or one per leg. |

`update(dt, root, vx, vz, turn, heightAt)` takes the root now (3 × 4), the velocity over the ground (m/s) and the turn rate about +y (rad/s); a turn counts as speed. Update it before anything that reads its targets or its `phase`. The first call resets.

- A leg lifts only at its turn in the pass, when its end is farther than `tolerance` from where it would land and the lift leaves as many ends down as the blended pattern keeps. Several legs may swing together.
- A standing body runs the cycle at `minRate` while any end has to move, then stands still (`rate` 0).
- Hastening is eased; a change of the input speed or a start from rest changes the rate at once.
- There is no fixed step: an end lands where it would at the moment within the frame its phase came round.
- A horizontal move beyond `teleport`, a negative `dt`, input that is not finite, or an update of more than 8 passes resets the cycle: every end down at its home, as `reset(root, heightAt)` does.
- When the chart of a sphere changes, `rebase(m)` carries the kept points by the rigid transform `m` from the old chart to the new one.

Outputs per leg: `targets` (x, y, z in the solve frame), `planted` (1 or 0), `swing` (0–1), `landed` (1 in the update the end was put down), `downs` (a count). For the body: `phase`, `rate`, and `supportHeight`, `pitch`, `roll` from a plane through the ground under all ends (fewer than three ends, or ends in a line, give the mean height and no tilt). `homes`, `tolerance`, `minRate`, `reach` and `teleport` may be changed between updates.

<!-- check: wrap -->
```ts
import { StepCycle } from 'wallhammer-web/motion';
import type { TwoBoneReach } from 'wallhammer-web/motion';
declare const root: Float64Array;
declare const reaches: TwoBoneReach[]; // one per leg
declare const heightAt: (x: number, z: number) => number;

const steps = new StepCycle({
  homes: [[-0.25, 0, 0.6], [0.25, 0, 0.6], [-0.25, 0, -0.6], [0.25, 0, -0.6]],
  patterns: [
    { speed: 0.8, stride: 0.9, offsets: [0, 0.5, 0.75, 0.25], duty: 0.75, lift: 0.08 },
    { speed: 2.5, stride: 1.6, offsets: [0, 0.5, 0.5, 0], duty: 0.5, lift: 0.12 },
  ],
  reach: 0.5,
});

function stepLegs(dt: number, vx: number, vz: number, turn: number, onStep: (leg: number) => void): void {
  steps.update(dt, root, vx, vz, turn, heightAt);
  const t = steps.targets;
  reaches.forEach((reach, i) => {
    reach.setTarget(t[i * 3]!, t[i * 3 + 1]!, t[i * 3 + 2]!);
    if (steps.landed[i] === 1) onStep(i);
  });
}
```

A worked four-legged body: `examples/shared/src/figures/steed.ts` with `quad-gait.ts`.

## Curved worlds

On a sphere a figure is solved in a chart of the surface (`SurfaceChart` of `wallhammer-web/base`), where +y is up and the ground is a height function. The motion steps run unchanged: make the root with `headingRoot` from the chart place and heading, and give `fitToGround` the chart's heights. Across the chart, lengths stretch slightly with the distance from the anchor (about 10⁻⁴ at 48 m on a 2 km sphere).

To draw, multiply every bone by `chart.frameAt(x, y, z, frame, origin)` at the feet, the feet subtracted from the bone's translation first: see `examples/planet/src/walk-scene.ts` and [Walking](walking.md).

## Writing to instances

`BoneInstances` (in `wallhammer-web/render`) holds, per rigid part of a figure, a bone, an instance set, a record and an optional fixed matrix of the part in the bone's frame: `new BoneInstances([{ bone: 0, set, record: 0 }, …])`. `write(world, first = 0)` writes world · part of bone `first + bone` into the first 12 floats of every record and marks the sets dirty, so one array may hold the bones of many figures. A record outside its set throws. `hide()` collapses every part.

Instance sets: [Rendering](rendering.md). Rigs posed in the vertex shader ([Rigs](rigs.md)) are a separate path with no skeleton on the CPU.

## Pitfalls and checks

- **Order.** Aim before the reaches that hang on the aimed bones; lag after what the chain hangs on.
- **Events.** Drain before `saveState`; a loaded graph has an empty queue.

`pnpm check:motion` runs the module on made-up bone chains without a browser ([Tools](tools.md)); its frame-rate comparisons bound those scenarios only.
