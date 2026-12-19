# Concepts

Six ideas explain most of the engine.

## 1. Generators return plain data

A generator is a pure function: input plus seed gives data. It never touches the GPU. The data contracts live in `wallhammer-web/base`:

| Type | Shape |
| --- | --- |
| `VertexLayout` | `{ stride, attribs: readonly VertexAttrib[] }`, `stride` in bytes. An attribute has `name`, `size` (1–4), `type` (`f32`, `i8`, `u8`, `i16`, `u16`, `i32`, `u32`), `offset` in bytes, and optional `normalized` and `integer`. |
| `MeshData` | `{ layout, vertices, indices, count, primitive? }`. `indices` may be `null`. |
| `InstanceData` | `{ layout, data: Float32Array }`. One record per instance. |
| `TextureData` | `{ width, height, format, data: Uint8Array, filter?, anisotropy? }`. Formats: `r8`, `r8ui`, `rg8`, `rgba8`. |
| `MaterialDesc` | `{ name, attribs, passes, state? }`. GLSL per pass, or `'depth'` for the shared shadow programs. |
| `BakeDesc` | A fragment shader with input textures, uniforms and targets that the GPU runs once into textures. |

Hand the data to the renderer: `renderer.createMesh`, `createInstances`, `createTexture`, `bake`. Buffer updates and lower-level uploads are on `Device`.

Pure output can be hashed; the golden test does that ([Tools](tools.md#golden-hashes)).

## 2. Determinism

Randomness comes from hashes, not from a generator state.

```ts
import { hashInts, rand, randRange, streamSeed, unit } from 'wallhammer-web/gen-core';

const s = streamSeed('world-7', 'stones'); // a named stream of a world seed
const a = rand(s, 12, 4); // [0, 1) for the keys (12, 4), always the same
const b = randRange(2, 5, s, 12, 4, 1); // [2, 5)
const c = unit(hashInts(s, 99)); // the same thing by hand
```

- Keys are integers taken from the input (a grid cell, a recipe index, an object id), never a loop counter over output, so the result does not depend on generation order. `hashInts` truncates a key to a 32-bit integer; `hashFloat` hashes a fractional number.
- The simulation runs on integer millimetres and integer ticks and avoids transcendental `Math` functions. The same seed, initial state, systems in the same order and tick-stamped commands give the same state hash at the same tick ([Simulation](simulation.md)).
- Where an angle must agree between machines, use the reproducible functions of `base` (`detSinCosTurns` and relatives) instead of `Math.sin` ([Bodies on rails and nested frames](frames.md)).
- Only `sim` is checked for `Math.random` and clocks; in generators it is a convention ([Architecture](architecture.md#conventions-the-check-does-not-enforce)).

## 3. The palette

The project names its colours. The engine turns them into a uniform table of `PALETTE_CAPACITY` (96) rows.

```ts
import { definePalette } from 'wallhammer-web/core';

const palette = definePalette({ ground: '#4d4335', sky: '#6795b1' });
palette.index('sky'); // 1: the row a shader reads as u_palette[1]
palette.color('sky'); // [r, g, b] in 0..1
palette.data(); // Float32Array of 96 vec4 rows for the renderer
```

`definePalette` throws on a colour that is not `#rrggbb` and on more than 96 rows. Rows follow `Object.keys` order (integer-like names first). The engine reads one row name: `sky`, the default `background` of `createEngine`, which throws when neither is given. Content modules take row indices or RGB values.

## 4. The Frame block and environment slots

Programs that include `<header>` get two uniform blocks, `Frame` and `Palette`. The renderer fills the view, projection and shadow members of `Frame`; the environment link fills the rest: light colours, time, wind, clouds, weather, fog. Projects and content modules add members through **environment slots** (`EnvSlot`): parameters, a pure `compute` from the generic `FrameEnvironment`, and a mapping of its values to vec4 lanes. The block layout is fixed when the engine is created. See [The environment](environment.md) and [Rendering](rendering.md#environment-slots).

## 5. Layers and passes

The renderer draws its list of layers in list order. A layer implements `draw(ctx)`; `ctx.pass` is `shadow`, `color`, `data` or `overlay`. A frame draws the shadow passes it needs (none, one or several), then `color` (or `data` in the data view), then `overlay`.

`engine.add(layer, { stage?, before? })` places a layer:

| Stage | Holds |
| --- | --- |
| `'sky'` | The sky or the atmosphere, backdrops. |
| `'world'` (default) | The scene; water and other surfaces below the clouds. |
| `'clouds'` | The volumetric clouds, then what blends in front of them. |
| (precipitation) | The engine's own rain and snow layer. |
| `'overlay'` | What lies on the lens or the screen. |

`before` draws the layer just before another layer of the renderer, in that layer's stage; a `stage` that differs from it throws. Adding a layer again moves it. See [Rendering](rendering.md).

## 6. The frame order

`createEngine` builds, in this order: simulation, environment, canvas and device, Frame block from the slots, renderer, environment link, frame loop, canvas sizing, input. `engine.start()` starts the loop.

One frame:

1. Input hooks (`engine.onInput(fn)`). They queue commands.
2. Whole fixed ticks of the simulation.
3. Environment clocks.
4. Extraction hooks (`engine.onExtract((alpha) => { … })`). They write interpolated transforms into layer data.
5. Render: the frame hooks (`renderer.onBeforeFrame(fn, { early? })`; an `early` hook runs before the hooks added so far), then the passes.

Facts to rely on:

- **When it draws.** The loop draws every frame while the simulation or an environment clock runs, or while a condition of `engine.animateWhile(fn)` holds. The animation clock runs by default (`environment.animate: false` stops it); the day clock starts paused. Otherwise the loop draws on input, resize and `engine.invalidate()`; call `invalidate` once when an `animateWhile` condition turns true.
- **Time.** A loop frame advances by the real time since the last one, at most `maxStepS` (0.1 s by default; 0 s on the first frame after a rest). `engine.step(s)` runs one whole frame of `s` seconds by hand, without that cap. `engine.setTime(s)` and `engine.setTimeOfDay(h)` pause a clock and set it.
- **Removers.** `onInput`, `onExtract`, `system`, `animateWhile` and `renderer.onBeforeFrame` return a `Disposer` that removes what they added (a second call does nothing). Add and remove systems outside a tick, each under its own name.
- **Disposal.** `engine.dispose()` stops the loop, takes every layer out of the renderer and releases what the engine made itself (its own layers and bloom). Layers and resources you added are yours to dispose, and so is the device (`engine.device.dispose()`).
- **Sides.** The simulation never reads what the image side owns. Read simulation state for drawing in extraction hooks.
- **Bodies of their own rate** (a `Walker`, a `WheeledBody`) take their steps through `FixedSteps(stepSeconds, maxSteps = 15)` of `wallhammer-web/core`: frame seconds add up, the whole steps due run, the rest carries over and `alpha` is the share of the way to the next step. Beyond `maxSteps` in one call the outstanding time is dropped. Use one for a fixed-rate system of your own: `fixed.advance(dt, step)`.

## Vectors

The vector functions of `wallhammer-web/base` read the first three numbers of any `ArrayLike<number>` (a `Vec3`, a read-only tuple, a `Float64Array`) and change no input.

- `add`, `sub` (`a − b`), `scale`, `cross`, `normalize` (a zero vector stays zero) return a new `Vec3`; `crossInto` writes `out`.
- `dot`, `length`, `lengthSq`, `distance`, `distanceSq` return a number; the `Sq` forms take no root.

<!-- check: wrap -->
```ts
import { distanceSq, normalize, sub } from 'wallhammer-web/base';

const home = [12, 0, -4] as const;
const feet = new Float64Array([10.5, 0.2, -1]);
const near = distanceSq(feet, home) < 3 * 3;
const toHome = normalize(sub(home, feet)); // a new Vec3
```

## 3 × 4 matrices

A `Mat34` of `wallhammer-web/base` is an affine transform on the CPU: 12 numbers column by column, the three columns of the linear part and then the translation, the layout of the first 12 floats of an instance record (`writeInstance`). The functions take an optional `out` (last, except in `mat34FromQuat`) and return it; without `out` they return a new `Float64Array` (a `[x, y, z]` for points). `out` may be one of the inputs. Angles are radians, rotations right-handed, quaternions `[x, y, z, w]`.

| Function | Result |
| --- | --- |
| `mat34Identity(out?)`, `mat34Copy(m, out?)` | Identity; a copy. |
| `mat34Translation(x, y, z, out?)`, `mat34Scaling(sx, sy, sz, out?)` | Translation; scale. |
| `mat34RotationX/Y/Z(rad, out?)`, `mat34RotationAxis(ax, ay, az, rad, out?)` | Rotation about an axis (normalised; a zero axis gives the identity). |
| `mat34FromQuat(q, out?, tx?, ty?, tz?)` | Rotation of a unit quaternion, with an optional translation. |
| `mat34Multiply(a, b, out?)` | `a · b`: `b` applied first. |
| `mat34Determinant(m)`, `mat34Invert(m, out?)` | Determinant of the linear part (a number); the inverse, or `null` when singular (`out` untouched). |
| `mat34Point`, `mat34Direction`, `mat34Normal` `(m, x, y, z, out?)` | A point (with translation); a direction (without); a normal (cofactor matrix, normalised, sign kept for mirrors, as `instanceNormal` in GLSL). |

<!-- check: wrap -->
```ts
import { mat34Invert, mat34Multiply, mat34Point, mat34RotationY, mat34Translation } from 'wallhammer-web/base';

const world = mat34Multiply(mat34Translation(10, 0, 5), mat34RotationY(Math.PI / 4));
const p = mat34Point(world, 1, 0, 0);
const back = mat34Invert(world); // null when singular
const scratch = new Float32Array(12);
mat34Multiply(world, mat34RotationY(0.1, scratch), scratch); // no allocation: one buffer throughout
```

## Units and axes

- One unit is one metre. y is up.
- Inside the simulation, lengths are integer millimetres.
- In destructible descriptions, lengths are integer centimetres.
- A unit suffix names the unit of a number:

| Suffix | Unit | Example |
| --- | --- | --- |
| `M` | metres | `sizeM`, `gustLengthM` |
| `S` | seconds | `followLagS`, `maxStepS` |
| `Ms` | milliseconds | `timeoutMs`, `durationMs` |
| `Mps` | metres per second | `WindConfig.speedMps`, `perchSpeedMps` |
| `Deg` | degrees | `yawDeg`, `fovYDeg` (camera setups and states) |
| `Rad` | radians | `PerspectiveOrbitRig.yawRad`, `fovYRad` (projection math) |
| `Px` | pixels | `viewportHeightPx`, `mapSizePx`; `turnPerPx` is radians per CSS pixel |
| `Hz` | per second | `stepHz` |
| `Mps2` | metres per second squared | `accelerationMps2`, `beatThrustMps2` |
| `PerS`, `RadPerS` | a change per second, radians per second | `wetPerS`, `attitudePerS`, `turnSpeedRadPerS`, `steerRadPerS` |

  Options and setups carry the unit in the name wherever it is a time, a rate, a speed, an acceleration, an angle, a
  pixel count or a length: the sizes of the bodies (`radiusM`, `heightM`, `halfWidthM`, `maxStepUpM`, `ceilingM`,
  `departHeightM`, `gradeProbeM`) and the camera rigs' lengths carry `M`. A name without a suffix is one of these:

  - a ratio, a share, a factor or a count (`airControl`, `glideRatio`, `grip`, `maxStepsPerAdvance`);
  - a coordinate in a body's own frame, in metres (`WheelSpec.x`, `y`, `z`, `hullY`, `mountY`, `frontZ`, `rearZ`, the
    spheres of `FlyingBodySetup.hull`), and a positional parameter of a query (`groundBelow(x, y, z, maxStepUp)`);
  - a mass in kilograms, a force in newtons (`driveForce`, `brakeForce`, `drag`), a spring's `stiffness` and `damping`
    and `gravity` in m/s²: the doc comment of each gives its unit;
  - live state, which is always radians, metres and metres per second: `yaw`, `pitch`, `bank`, `heading`, `position`,
    `velocity`, `speed`, a rig's `distance` and `target`. State objects and saved formats (`state()` of a rig in
    degrees with `yawDeg` and `pitchDeg`, marks records, saved body states) keep their field names;
  - `WheeledBodySetup.sleepSpeed`, one threshold for m/s and rad/s at once.
