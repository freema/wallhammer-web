# Rigs and actors

A rig is an instanced, animated model made of rigid parts. The vertex shader poses every part from the instance record, the animation time (`u_time.x`) and the layer's clock. Nothing is stored between frames, so a jump in time poses correctly at once.

- The description is plain data in `wallhammer-web/base` (`RigDesc`, `RigPart`); `RigLayer` of `wallhammer-web/render` draws it.
- Cost: one body draw and, by default, one contact-shadow draw per kind and level of detail with instances.
- Complete rigs: `examples/minimal-3d/src/rigs.ts` (a cart and a porter) and `examples/system/src/creatures.ts` (bodies on several limbs, a flyer). See [Recipes](recipes.md#add-an-animated-rig) for adding one.

## The description

Local axes: x to the right of travel, y up, z forward, the origin on the ground under the anchor.

| `RigDesc` | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `name`, `parts`, `segments` | – | required | One or two segments; each has `shadow: [halfWidth, halfLength, forwardOffset]` in metres for its contact shadow. |
| `height` | m | required | Height at scale 1, for the size on screen. The cull sphere is centred at half of it. |
| `radius` | m | required | Radius of the cull sphere at scale 1. It must enclose the posed model round that centre. |
| `stride` | m | 0 | Length of one gait cycle (two steps). **Positive: the rig walks. 0: it rolls.** |
| `steerBase` | m | 0 | Distance between the steering and the fixed axle (`spin-steer`). |
| `roll`, `rollLimit` | rad per m/s², rad | 0 | Body roll in curves (rolling rigs) and its limit. |
| `bob` | m | 0 | Suspension bob while rolling. |
| `gait` | – | `'pair'` | `'free'`: see [Free gait and chains](#free-gait-and-chains). |
| `dip` | m | 0 | Free gait: body dip, twice per cycle. |
| `walkSpeedMps` | m/s | `[0.15, 0.9]` | Free gait: the speeds between which the gait fades in, at scale 1. |
| `orient` | – | `'heading'` | `'frame'`: a full frame, exactly one segment. |
| `farPx`, `hidePx` | CSS px | 24, 3 | Projected height below which the far mesh is drawn, and below which nothing is. |

| `RigPart` | Default | Meaning |
| --- | --- | --- |
| `shape` | required | `box` (`size`), `frustum` (`r0`, `r1`, `height`, `sides`), `roller` (`radius`, `width`, `sides`), `rod` (`dir`, `length`, `thickness`). |
| `at` | required | Centre of a box or roller, foot of a frustum, start of a rod; local metres. |
| `pivot` | `at` | The point the part moves about. |
| `motion`, `amount`, `phase`, `axis`, `rate` | `'fixed'`, 0, 0, –, none | See the next table. |
| `segment` | 0 | 1: the trailing segment. |
| `slot`, `tint` | none, `[1, 1, 1]` | Colour: instance colour slot 0–3 times `tint`, or `tint` alone. |
| `finish` | `'matte'` | `glass`, `lamp-front`, `lamp-rear` (lit by `RigLayer.lamps`), `glow` (a lit interior), `tiles` (a 0.5 m grid on upward faces, laid on render-space x and z, so it shifts when the render origin moves). |
| `variant` | none | Bit 0–7; the part is drawn only when the instance sets that bit. |
| `nearOnly` | false | Left out of the far mesh. |

| Motion | `amount` | Behaviour |
| --- | --- | --- |
| `fixed` | – | Moves with the body (bob, roll, sway). |
| `spin`, `spin-steer` | wheel radius, m (positive) | Rolling rigs: turns about x by distance / `amount`. `spin-steer` also steers by `atan(steerBase · turnRate / max(speed, 0.5))`, limited to ±0.6 rad. |
| `limb` | leg length, m (positive) | Walking rigs: swings in the gait; `phase` 0 or 0.5 picks the side. |
| `swing` | rad | Swings in the gait about x, or about `axis` `y` or `z`. |
| `look` | rad | Turns about y while standing, slowly. |
| `wobble` | rad | Small noise about x and y. |
| `bend` | rad per m | A link of a chain. |

Gait, wheel spin and steering follow the distance travelled; idle sway, `look`, `wobble` and a chain's resting wave follow the animation time. At the far level of detail nothing is animated.

## Free gait and chains

- **Free gait** (`gait: 'free'`): every `limb` plants its own end point, for any `phase`. The end point is `amount` under the pivot at rest; with `f = fract(distance / (stride · scale) + seed + phase)` it stays on the ground for `f < 0.5`, then comes forward lifted by at most 0.22 · `amount`. The limb is stretched to it.
- **Chains** (`motion: 'bend'`): the links of one chain share their `pivot`, the root. Every vertex turns about the root, about `axis` (default `y`), by `amount · d · wave` radians: `d` is its rest distance from the root in metres, `wave` a sine of the gait phase lagged by `phase` cycles per metre (a slow sway of 0.4 of it while standing).

Limits:

- Between the two speeds of `walkSpeedMps` the gait is only partly applied, and the stance foot moves slower than the ground.
- Put a limb's pivot `amount` above the ground, or the resting foot is above or below it.
- Touching links of a chain stay joined only when they share `pivot`, `axis`, `amount`, `phase` and `rate`.
- Pair gait: keep `stride ≤ 3.6 · amount` (the swing is clamped there). Free gait: a stride near 2 · `amount` and a small `dip` keep the stretch low.

## Motions on a clock and a full frame

A free gait, a `bend` part, a `rate`, a swing about y or z, or `orient: 'frame'` make a description extended (`rigExtended(desc)`); `RigLayer` draws such kinds with a second program.

**A clock.** `RigPart.rate` (cycles per second, on `spin`, `swing` and `bend` only) runs the part on `RigLayer.time`, which you set every frame in seconds. A clocked part moves at full size whatever the speed. With `cycles = fract(time · rate) + seed`:

| Motion | Angle |
| --- | --- |
| `spin` | One turn about x per cycle; the part's `phase` is not used. |
| `swing` | `amount · sin(2π · (cycles + phase))` about its axis. |
| `bend` | `amount · d · sin(2π · (cycles − phase · d))`. |

- A negative rate runs backward. Mirror a pair with the sign of `amount`.
- `addKind` throws on a rate that is not finite, a rate on another motion, or more than `RIG_MAX_CLOCKS` (4) different rates in one kind.
- `rigClockPhase(time, rate, seed, phase = 0)` gives the same phase (0–1) on the CPU. To fire an event once per cycle, compare `Math.floor(time * rate + seed - 0.25)` with its value of the last frame.

**A full frame.** With `orient: 'frame'` the shader takes a forward and an up direction in render space from floats 6–11 of the record, written by `writeRigFrame` after `writeRigInstance`. They must not be zero or parallel. The slope is not read; roll and bob still apply, so set `turnRate` to 0 when the frame carries the bank. The contact shadow stays under the anchor along `dirX`, `dirZ`; a flyer usually has `shadow: [0, 0, 0]`.

After `writeRigInstance(out, i, r)` call `writeRigFrame(out, i, forward, up)`, then `commit`.

## Drawing instances

`addKind(desc, capacity)` returns the kind's index. A record is `RIG_INSTANCE_FLOATS` (24) floats; `writeRigInstance(out, index, r)` writes one from a `RigInstance`:

| Fields | Unit | Meaning |
| --- | --- | --- |
| `x`, `y`, `z`, `slope`, `dirX`, `dirZ` | m, rise per m, unit vector | Anchor, slope along the heading, heading. |
| `x1`, `y1`, `z1`, `slope1`, `dirX1`, `dirZ1` | as above | The trailing segment. Not read for a rig of one segment. |
| `distance`, `speed`, `turnRate` | m, m/s, rad/s (positive right) | Drive the gait, the wheels and the steering. |
| `seed` | 0–1 | Phase of this instance. |
| `state` | – | Not read by any shader of the engine; kept for the owner and for a material of the game. A rig stands because its speed is 0. |
| `heightScale`, `widthScale`, `variants` | –, –, bits | Size and the variant bits. |
| `colors` | four `packRgb(r, g, b)` | The colour slots. |

<!-- check: wrap -->
```ts
import { packRgb, writeRigInstance } from 'wallhammer-web/base';
import type { RigDesc, RigInstance } from 'wallhammer-web/base';
import { RigLayer } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;

const leg = (x: number, phase: number) => ({ shape: { kind: 'box', size: [0.12, 0.85, 0.14] }, at: [x, 0.42, 0], pivot: [x, 0.85, 0], motion: 'limb', amount: 0.85, phase, slot: 1 }) as const;
const walker: RigDesc = {
  name: 'walker',
  parts: [{ shape: { kind: 'frustum', r0: 0.18, r1: 0.14, height: 0.75, sides: 8 }, at: [0, 0.85, 0], slot: 0 }, leg(-0.1, 0), leg(0.1, 0.5)],
  segments: [{ shadow: [0.3, 0.3, 0] }],
  stride: 1.4, // without it the legs do not swing
  height: 1.6,
  radius: 1.2,
};
const rigs = new RigLayer(renderer);
renderer.add(rigs);
const kind = rigs.addKind(walker, 100);

const r: RigInstance = { x: 0, y: 0, z: 0, slope: 0, dirX: 0, dirZ: 1, x1: 0, y1: 0, z1: 0, slope1: 0, dirX1: 0, dirZ1: 1, distance: 3.2, speed: 1.3, turnRate: 0, seed: 0.4, state: 0, heightScale: 1, widthScale: 1, variants: 0, colors: [packRgb(0.3, 0.35, 0.5), packRgb(0.2, 0.2, 0.25), 0, 0] };
writeRigInstance(rigs.staging(kind), 0, r); // reuse one RigInstance for every record
rigs.commit(kind, 1);
```

- `staging(kind)` + `commit(kind, count)` fill in place; `set(kind, data, count)` copies. Both cap the count at the kind's capacity.
- On each colour pass the layer culls every instance and sorts it into near, far or hidden by `farPx` and `hidePx`; `rigs.counts` holds the result.
- `rigs.lamps` (0 by day to 1 at night, start 0) lights the lamp and glow finishes. `rigs.enabled = false` draws nothing. `clear()` removes every kind and deletes its GPU objects.
- The layer does not keep the joint of a trailing segment: you place both segments.

## A material of the game, shadows into the map

`RigLayer` registers the vertex include `<rig-pose>` (`RIG_POSE_GLSL`, needs `<noise>`). It declares the attributes and the record (`RIG_ATTRIBS`), the uniforms the layer sets (`u_rig`, `u_rig2`; `u_rig3`, `u_rig4`, `u_rigClock` under `WH_RIG_EXT`) and two functions:

- `bool rigPose(out vec3 pos, out vec3 nrm)`: the render-space position and normal of the vertex in its instance's pose. False: the instance lacks the part's variant; collapse the vertex.
- `vec3 rigColor()`: the part's colour times its instance colour slot.

| `RigLayerOptions` | Default | Meaning |
| --- | --- | --- |
| `material` | the engine's | Your `MaterialDesc` for the bodies, attributes `RIG_ATTRIBS`. For extended kinds the layer defines `WH_RIG_EXT` in every vertex source that contains the exact line `#include <header>`; the fragment source is not changed. |
| `castShadow` | false | Draws the posed bodies into the shadow map, every instance at near detail, as a dynamic caster. One more draw per kind. |
| `contactShadows` | true | The soft shadow under every rig. |

With `castShadow`, `shadowDirty()` is true only after `set` or `commit`. A pose that changes only through a clock or the animation time does not mark the layer: call `commit` every frame for moving shadows. Leave the `shadow` pass out of your material to get the engine's posed depth program. A `shadow` pass of your own must call `rigPose` and transform with `u_lightRender`; `shadow: 'depth'` is taken as given and draws the rest pose.

A minimal vertex shader: `#include <header>`, `#include <rig-pose>`, then in `main` `if (!rigPose(pos, nrm)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }` and `gl_Position = u_viewProj * vec4(pos, 1.0);`.

## Pitfalls

- No `stride`: the rig rolls and its limbs never swing.
- `amount` 0 on a `spin`, `spin-steer` or `limb` part divides by zero.
- A `radius` that does not reach the feet from half the height culls the rig at the screen edge.
- `forward` parallel to `up` in a full frame gives no orientation.
