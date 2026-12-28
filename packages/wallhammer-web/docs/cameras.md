# Cameras and views

The renderer reads only the `View` contract from `wallhammer-web/base`. A rig in `wallhammer-web/camera` produces a view. Input binding is in `wallhammer-web/platform`.

Every rig is made as `new XRig(setup, options?)`: `setup` holds its fixed numbers (partial, over `DEFAULT_*`), `options` the rest, among them `state` (what `setState` takes). A name ending in `Deg` is degrees, `Rad` radians, `M` metres, `S` seconds. State objects use degrees. Full member lists: [Reference](reference.md#wallhammer-webcamera-layer-5).

## The `View` contract

| Member | Meaning |
| --- | --- |
| `width`, `height`, `dpr` | Drawing surface in physical pixels; physical pixels per CSS pixel. |
| `heading` | Rotation around the vertical axis in radians. 0 looks toward −z. |
| `metresPerPixel` | World size of one screen pixel at the view centre. |
| `pixelGrowth`, `refDepth` | How pixel size grows with depth; both 0 for an orthographic view. Shaders read them through `metresPerPixelAt` and `detailVisibleAt` of the shader header. |
| `axes(out?)` | Unit screen right, screen up and view direction. |
| `viewProj(sceneCenter, depthHalfRange, out?)` | World to clip matrix with standard depth. In the reversed and logarithmic depth modes the renderer builds a perspective matrix itself from the other members. |
| `cornerRays(out?)` | Rays through the four image corners; the shadow map is fitted with them. |
| `cullVolume()` | A box (orthographic) or a frustum (perspective), for culling. |
| `key()` | A cache key for work that depends on the view; part of the shadow key. |

A rig may ignore `out`: use the returned value. The built-in rigs round the numbers in `key()` and leave some setup values out (the orbit rig's field of view).

A custom rig implements this contract; for `createEngine` its `width`, `height` and `dpr` must be writable (`EngineView`).

## Sizing

A rig starts at 1 × 1 pixels: size it before fitting, picking or projecting. `createEngine` keeps the canvas and the current view sized (`observeCanvasSize`). Without it, call `syncCanvasSize(canvas, view)` before rendering.

Pixel units: `screenRay(px, py)` and `project(p)` use physical pixels from the top-left corner; `turnPixels`, `orbitPixels` and `panPixels` take physical pixels; `turnPerPx` and the input options are per CSS pixel.

## `SteppedOrthoRig`

An orthographic view with four rotations in 90° steps and a table of fixed zoom levels. It can also stand at any scale between and beyond them, and it owns the camera's motion ([below](#motion-of-the-stepped-rig)).

| `CameraSetup` | Meaning |
| --- | --- |
| `yawDeg` | Yaw at rotation 0. `rotation` r adds r × 90°. |
| `pitchDegByZoom` | Elevation above the horizon per zoom level. |
| `pxPerMeterByZoom` | CSS pixels per metre per zoom level. Both tables must have the same length, or the constructor throws. |

<!-- check: wrap -->
```ts
import { SteppedOrthoRig } from 'wallhammer-web/camera';
import { syncCanvasSize } from 'wallhammer-web/platform';
declare const canvas: HTMLCanvasElement;

const view = new SteppedOrthoRig({ yawDeg: 22.5, pitchDegByZoom: [30, 35, 40], pxPerMeterByZoom: [1, 2, 4] });
syncCanvasSize(canvas, view); // before fitting or picking
view.bounds = { minX: 0, maxX: 800, minZ: 0, maxZ: 600 };
view.setState({ rotation: 1, zoom: view.fitZoom(800, 600, 40), center: { x: 400, z: 300 } }); // yaw 112.5°
const ray = view.screenRay(100, 100); // for picking
```

Fields: `rotation` (0–3), `zoom`, `centerX`, `centerZ`, `refHeight` (the plane the centre moves on), `bounds`. `setState(partial)` takes a `ViewState` (`rotation`, `zoom`, `center`; rounded and kept in range); `fitZoom(sizeX, sizeZ, heightSpan)` picks a zoom level.

`bounds` defaults to 0…1 on both axes and clamps the centre: set it first, or panning seems broken.

`key()` names the rotation, the level, the centre and the size. A gliding turn, a scale off the table, tables replaced with `setSetup`, `refHeight` and a pixel ratio other than 1 add the angles, the scale and the height, so shadows and culling follow. A rig derived from this one need not override it.

### Picking from this view

`screenRay(px, py)` starts in the plane through the view's centre (at `refHeight`), across the viewing direction. In the lower half of the picture that plane lies below `refHeight`, and under high ground it lies inside the ground. A search that walks forward from the origin, such as `heightPick`, then starts under the terrain and finds nothing. Start it further back with the third argument, `screenRay(px, py, backM)`:

<!-- check: wrap -->
```ts
import type { SteppedOrthoRig } from 'wallhammer-web/camera';
import { heightPick } from 'wallhammer-web/runtime';
declare const view: SteppedOrthoRig;
declare const heightAt: (x: number, z: number) => number;

const pick = heightPick(heightAt, { topM: 60 });
// Half the height of the picture in metres and the highest ground above refHeight, both along the ray, are enough.
const backM = (view.height / 2 / view.scale + 60) / Math.sin(view.pitchRad);
const ray = view.screenRay(400, 700, backM);
console.log(pick(ray, view.pixelGrowth)?.world);
console.log(view.groundAt(400, 700)); // flat ground at refHeight needs no search
```

`raycastHeightField` searches the whole line on both sides of the origin and needs no `backM`. The rays of the perspective rigs start at the eye.

### Motion of the stepped rig

| Member | Does |
| --- | --- |
| `zoomAt(factor, px?, py?)` | Zooms to any scale in `zoomRange`; the ground under the point (physical pixels) stays there. `zoom` then names the nearest level, `pxPerMeter` the scale, and the elevation lies between the levels'. |
| `setZoom(level, px?, py?)` | Back to a level of the table, around a point when given. |
| `turnBy(steps, { seconds?, about? })` | Quarter turns in a glide (0.35 s). The world point `about` keeps its place on the screen; default the middle of the free part, at the height of what `lookAt`, `flyTo` or `follow` put there (after a pan at `refHeight`; over high ground pass the place a pick finds). `setRotation` turns at once around the view centre. |
| `cover` | `{ left, top, right, bottom }`, CSS pixels at the edges that panels hide. `freeCenter()` is the middle of the rest. With a cover, `bounds` limit the ground in that middle instead of the view centre. |
| `lookAt(p, { pxPerMeter? })` | Puts a world point there at once, at a scale when given. |
| `flyTo(p, { pxPerMeter?, rate? })` | Glides there, and to a scale. |
| `follow(() => p, { pxPerMeter?, rate? })` | Keeps a moving point there, trailing by speed ÷ `rate` metres; the scale glides on the way. |
| `fitPoints(points, { marginPx?, marginM? })` | The nearest view that shows all the points in the free part: `{ at, pxPerMeter }` for `lookAt` and `flyTo`, within `zoomRange`. |
| `lookedAt` | What was last put in the middle, until the view is moved by hand (a pan, a zoom around another point, `setState`); then null. When a panel opens over it, set `cover` and fly there again. |
| `fling(vx, vy)` | Runs out after a flick. |
| `advance(seconds)` | Moves whatever is under way; returns whether the view changed. Nothing moves without it. |
| `moving`, `following`, `hold()` | Whether something is under way; ends a flight, following and a run-out. |

`panPixels`, `lookAt` and `setState` end a flight, following and a run-out; `zoomAt` ends them too, except following, which goes on around the free middle. Options of the constructor: `state`, `zoomRange` (CSS pixels per metre, default the ends of the table). `state()` holds `pxPerMeter` when the scale is off the table.

<!-- check: wrap -->
```ts
import type { SteppedOrthoRig } from 'wallhammer-web/camera';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const view: SteppedOrthoRig;

engine.onInput(() => void view.advance(engine.frameSeconds));
engine.animateWhile(() => view.moving);
view.cover = { left: 0, top: 60, right: 0, bottom: 220 }; // a bar above, a sheet below
view.flyTo([120, 4, 80], { pxPerMeter: 12 });
// Or two places at once, with 30 px to spare:
const both = view.fitPoints([[120, 4, 80], [300, 9, 140]], { marginPx: 30 });
view.flyTo(both.at, both);
engine.invalidate(); // wakes a resting loop
```

While the angle or the scale changes, the shadow map is fitted again every frame. Where that is too much for a device, use jumps (`setRotation`, `setZoom`).

### `bindCameraInput`

`bindCameraInput(canvas, view, { onChange?, onHome? })` binds drag pan, wheel and `+`/`−` zoom, `Q`/`E` rotation, arrow keys and `0` (calls `onHome`). It returns the function that unbinds. `onChange` is there to ask for a frame; an app that draws all the time leaves it out. An app with keys of its own passes `keyTarget: null`. The rest is asked for one by one:

| Option | Default | Meaning |
| --- | --- | --- |
| `twoFingers` | false | Two fingers pan and pinch; the ground between them stays there. Sets `touch-action: none` on the canvas. |
| `zoom` | `'step'` | `'step'`: a level around the view centre. `'step-at-pointer'`: a level around the pointer. `'smooth'`: any scale around the pointer (needs `view.zoomAt`), and a trackpad's pinch. Without `'smooth'` a pinch steps the level. |
| `zoomFactor` | 1.2 | `'smooth'`: factor per 100 wheel units and per key press. |
| `onTap(at)` | none | A short press that stayed in place; `at` has `px`, `py` (physical, for `screenRay`) and `x`, `y` (CSS). |
| `tapMs`, `tapSlopPx` | 300; 10 for a finger, 4 for a mouse or a pen | Limits of a tap. With `onTap` or `tool` a drag pans only beyond the slop. |
| `tool` | none | Shares the pointer, see below. |
| `fling` | false | The view runs out after a flick (needs `view.fling`). |
| `turn` | `'jump'` | `'glide'`: `Q`/`E` call `view.turnBy`. |

A `tool` (`PointerTool`) is offered every press of one finger, a pen or the primary button. `start` returns true to take it: `move` and `end(at, tap)` follow, and `onTap` is not called for it. Two fingers and the other mouse buttons are always the camera's; when a second finger comes down on a press of the tool, it gets `cancel` and takes back what it began. The `gesture` handed to `start` and `move` can change hands later: `claim()` takes a press from the camera (after a long press), `release()` gives one to it.

<!-- check: wrap -->
```ts
import type { SteppedOrthoRig } from 'wallhammer-web/camera';
import { bindCameraInput } from 'wallhammer-web/platform';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const view: SteppedOrthoRig;
declare const pen: { on: boolean; begin(x: number, z: number): void; to(x: number, z: number): void; keep(): void; drop(): void };
declare function select(x: number, z: number): void;

const stop = bindCameraInput(engine.canvas, view, {
  twoFingers: true, zoom: 'smooth', fling: true, turn: 'glide',
  onChange: () => engine.invalidate(),
  onTap: (at) => { const p = view.groundAt(at.px, at.py); select(p[0], p[2]); },
  tool: {
    start: (at) => {
      if (!pen.on) return false; // the camera's
      const p = view.groundAt(at.px, at.py);
      pen.begin(p[0], p[2]);
      return true;
    },
    move: (at) => { const p = view.groundAt(at.px, at.py); pen.to(p[0], p[2]); },
    end: () => pen.keep(),
    cancel: () => pen.drop(), // a second finger: it was a pinch
  },
});
addEventListener('pagehide', stop);
```

## `PerspectiveOrbitRig`

A perspective view that orbits a target.

| `OrbitSetup` | Default | Meaning |
| --- | --- | --- |
| `fovYDeg` | 45 | Vertical field of view. |
| `minPitchDeg`, `maxPitchDeg` | 5, 85 | Pitch above the horizon. |
| `minDistanceM`, `maxDistanceM` | 2, 500 | Distance to the target. |
| `turnPerPx` | 0.006 | Radians per CSS pixel of drag. |
| `groundAt`, `minEyeHeightM` | none, 1 | See below. |

`setState({ yawDeg: 200 })` keeps the parts left out and clamps pitch and distance; `orbitPixels(dx, dy)` and `zoomBy(factor)` act as a drag and the wheel do.

Fields: `target`, `yawRad`, `pitchRad` (positive looks down), `distance`. `state()` returns an `OrbitState` in degrees.

`createEngine({ canvas, view, palette, orbitControls: true })` calls `bindOrbitInput` for you (drag orbits, the wheel zooms; options `wheelFactor` 1.15, `draggingClass` `'dragging'`). It throws when the view has no `orbitPixels`.

### Keeping the eye above the ground

With `groundAt(x, z)` in the setup, the rig keeps the eye at least `minEyeHeightM` above that height: after `setState`, `orbitPixels` and `zoomBy` it raises the pitch, never over `maxPitchDeg`; yaw, distance and target stay. On ground that rises and falls along the eye's arc the result clears the ground but need not be the lowest such pitch.

`keepAboveGround()` does the same on demand, after you change `target` directly or apply a path, and returns whether the pitch changed.

### Orbit paths

`OrbitPath(keys, { loop?, duration? })` moves an orbit rig along keys: orbit states (`target`, `yawDeg`, `pitchDeg`, `distance`) at times `t` in seconds. Key times must increase and there must be at least one key, or the constructor throws.

- Every channel is a smooth curve through the keys (Catmull-Rom): values may overshoot a little between keys.
- The yaw takes the shorter way round between neighbouring keys; a turn of more than 180° needs a key in between.
- An **open** path (default) starts and ends at rest; times outside its keys are clamped.
- A **looping** path closes from the last key to the first. Its `duration` must be longer than the span of the keys (else it throws); the default is that span plus the mean key spacing. Time wraps.

`sample(t, out)` writes into a state you own, `apply(rig, t)` into a rig; neither allocates.

`writeOrbitState(rig, state)` (which `apply` uses) clamps pitch and distance but does **not** run the ground correction: call `rig.keepAboveGround()` afterwards. `blendOrbitState(a, b, x, out)` lies between two states; `out` may be `a` or `b`. To ease into a path, capture `view.state()` first and blend from it.

<!-- check: wrap -->
```ts
import { OrbitPath } from 'wallhammer-web/camera';
import type { PerspectiveOrbitRig } from 'wallhammer-web/camera';
declare const view: PerspectiveOrbitRig;
declare const seconds: number;

const path = new OrbitPath(
  [
    { t: 0, target: [0, 5, 0], yawDeg: 20, pitchDeg: 30, distance: 60 },
    { t: 6, target: [10, 4, -8], yawDeg: -30, pitchDeg: 12, distance: 20 },
  ],
  { loop: true, duration: 10 },
);
path.apply(view, seconds); // every frame
```

## `FreeRig`

A perspective view that moves freely: a position, a heading in the local horizon and a pitch.

- **Position in double precision.** `position` is in world metres. Everything drawn is relative to `origin`: keep it near the eye and equal to the origin your layers draw with (for a `StreamedWorld`, `world.origin`).
- **Up comes from the world shape.** Pass a `WorldShape` as `shape`; without it up is +y. Yaw 0 looks toward the world −z laid into the local horizon; positive turns left.
- **Height above the surface is your callback.** `heightAbove(p)` returns the height of a world position along the local up. Clearance, speed scaling and the near plane act only on a finite result.

| `FreeSetup` | Default | Meaning |
| --- | --- | --- |
| `fovYDeg`, `maxPitchDeg` | 50, 89 | Vertical field of view; pitch limit on both sides of the horizon. |
| `turnPerPx` | 0.004 | Radians per CSS pixel. |
| `minClearanceM` | 2 | Height kept above the surface. Needs `heightAbove`. |
| `followSurface` | `false` | `true` holds the height above the surface while moving. Needs `heightAbove`; may be switched at any time. |
| `speedPerHeight` | 1 | Cruise speed per metre of height, 1/s. |
| `minSpeedMps`, `maxSpeedMps` | 5, 5000 | Limits of `height × speedPerHeight`. Without a finite height the base speed is `minSpeedMps`. |
| `boost` | 6 | Speed factor while the boost is held. |
| `inertiaS` | 0.12 | Time constant with which the velocity follows the input; 0 is immediate. |
| `levelMove` | `false` | `true` moves forward along the horizon, not along the view direction. |
| `depthRatio`, `nearPerHeight`, `minNearM` | 2000, 0.25, 0.1 | The near plane starts at far / `depthRatio`, is held to `nearPerHeight` of the height, and is at least `minNearM` and at most half the far distance; a scene that starts farther away moves it out. |

The cruise speed (`speed`) is the base speed times `speedScale`, which `scaleSpeed(factor)` (the wheel) keeps within 1/64 … 64.

Fields: `position`, `origin`, `yawRad`, `pitchRad` (positive looks down), `rollRad` (positive banks right), `speedScale`, `velocity`, `clearance` (NaN without a callback). `setState(partial)` takes a `FreeState` (`position`, `yawDeg`, `pitchDeg`); a new position drops the velocity and applies the clearance. `move(forward, right, up, dt, boost?)` takes inputs −1…1 and returns whether the rig still moves. `eye(out?)` is a rig method, not part of `View`.

<!-- check: wrap -->
```ts
import { FreeRig } from 'wallhammer-web/camera';
import { FlatWorld } from 'wallhammer-web/gen-core';
import { bindFreeInput } from 'wallhammer-web/platform';
import type { Renderer } from 'wallhammer-web/render';
declare const canvas: HTMLCanvasElement;
declare const renderer: Renderer;
declare const world: { origin: readonly [number, number, number] }; // whatever owns the render origin
declare function groundAt(x: number, z: number): number;
declare function invalidate(): void;

const heightAbove = (p: readonly [number, number, number]): number => p[1] - groundAt(p[0], p[2]);
const view = new FreeRig({ minClearanceM: 2 }, { shape: new FlatWorld(), heightAbove, state: { position: [0, 30, 0], yawDeg: 30 } });
const input = bindFreeInput(canvas, view, { onChange: invalidate });
const stop = renderer.onBeforeFrame(() => {
  input.step();
  view.origin = [world.origin[0], world.origin[1], world.origin[2]];
});
```

`bindFreeInput(canvas, view, options)` binds `W` `A` `S` `D` and the arrows (move), `E` / `Space` and `Q` / `C` (up, down), `Shift` (boost), a drag (turn) and the wheel (speed). Call `step(dtS?)` of the returned `FreeInput` once per frame before rendering; it returns whether the view still moves. Without an argument it uses the real time since the previous call: 0 on the first call after a rest, at most `maxStepS`. `createEngine` has no switch for it: leave `orbitControls` off and bind it yourself.

Options: `onChange` (required; request a frame), `keys` (single entries over `DEFAULT_FREE_KEYS`), `wheelFactor` (1.15 per 100 wheel units), `pointerLock` (`false`; a press locks the pointer and its movement turns the view), `grab` (`false`; a drag pulls the image instead of turning toward the pointer), `draggingClass` (`'dragging'`), `maxStepS` (0.1).

Pitfalls:

- `origin` must match the origin the layers draw with in the same frame. `onBeforeFrame` hooks run in the order they were added; `{ early: true }` puts a hook before all hooks added so far, so use it only when the origin is moved outside the hook list.
- Write `position` directly only together with `keepClear()`.
- A low eye over a far scene pulls the near plane in and spends depth precision far away.
- `followSurface` follows every bump of the callback; high above a rough surface leave it off or give a smoothed height.

### Free paths

`FreePath(keys, { up?, fovYDeg?, endsAtRest? })` moves a free view along keys in double precision. Time counts from the first key and is clamped to `0 … duration`; there is no looping.

A `FreeKey` has `t` (seconds; must increase, a `cut` key may repeat the time before it), `eye` (world metres) and an aim: `look` (a world point) or `yawDeg` and `pitchDeg` (default 0). Optional: `rollDeg` (0), `fovYDeg` (default 50), `ease` and `cut`.

- **Up** (`up`) is an up source (a `WorldShape`), a function of the world position or one vector; default +y. Give the rig the same up.
- **Aim.** A segment between two look keys keeps the look point centred. Any other segment turns by heading and pitch, the shorter way round.
- **Interpolation.** `ease` on a key shapes the segment **from that key to the next**: `'smooth'` (default; continuous velocity inside a group), `'linear'` (constant rate, a corner at its keys), `'ease-in'`, `'ease-out'`, `'ease-in-out'` (rest at the start, the end or both).
- **Cuts.** A key with `cut: true` starts a new group; nothing is interpolated across it. `cuts` lists the groups' start times.
- **Ends.** With `endsAtRest` (default `true`) every group starts and ends at rest, except through a `'linear'` segment.

`sample(t, out)` writes a `FreePose` (from `newFreePose()`). `apply(rig, t)` writes it into a `FreeRig`: position (velocity dropped, the rig's clearance applied), direction (pitch clamped to `maxPitchDeg`), `rollRad` and `setup.fovYDeg`.

`ahead(t, horizonS, stepS)` returns poses every `stepS` seconds (positive) from `t` to `horizonS` later, then the first pose of every group that starts in that span; the list is not always in time order. Use it for [preloading along a coming path](streaming.md#preloading-along-a-coming-path).

<!-- check: wrap -->
```ts
import { FreePath, FreeRig } from 'wallhammer-web/camera';
import type { SphereWorld } from 'wallhammer-web/world';
declare const shape: SphereWorld; // radius 100 km, centre at the origin
declare const seconds: number;

const path = new FreePath(
  [
    { t: 0, eye: [0, 100_400, 0], yawDeg: 0, pitchDeg: 20, ease: 'ease-out' }, // comes to rest at the next key
    { t: 6, eye: [300, 100_150, -400], yawDeg: 35, pitchDeg: 8 },
    { t: 6, eye: [2000, 100_030, 1500], look: [2050, 100_000, 1450], cut: true, fovYDeg: 45 },
  ],
  { up: shape, endsAtRest: false },
);
const rig = new FreeRig({}, { shape }); // no `heightAbove`: the path alone decides the height
path.apply(rig, seconds); // every frame, before rendering
```

Pitfall: the heading's reference is the world −z laid into the horizon, which turns quickly where up runs along z (on a sphere, the poles of the z axis). Aim by look points there.

## `FollowRig`

A perspective view that follows a moving point. A pivot sits `pivotHeightM` above the point and trails it; a boom runs from the pivot back to the eye, turned by `yawDeg` (0 looks toward −z, positive turns left) and `pitchDeg` (positive looks down). `distance` is the wanted boom length; 0 is first person. Up is +y: on a sphere wrap it in a `ChartFollowView`. It has no render origin, so stay within a few kilometres of the world origin.

| `FollowSetup` | Default | Meaning |
| --- | --- | --- |
| `fovYDeg` | 60 | Vertical field of view. |
| `nearM`, `farM` | 0.1, 2000 | The scene's depth range can move near out and far in; far is at least twice near, even beyond `farM`. |
| `minDistanceM`, `maxDistanceM` | 1, 12 | Limits of `zoomBy`. `distance = 0` may be set directly. |
| `minPitchDeg`, `maxPitchDeg` | −40, 80 | Negative looks up from below the pivot. |
| `pivotHeightM` | 1.5 | Pivot above the followed point. |
| `followLagS` | 0.15 | Seconds in which the pivot closes 95 % of the gap; 0 follows rigidly. The same at every frame rate. |
| `boomReturnS` | 0.3 | Seconds in which a cut boom regains 95 % of its length; 0 at once. |
| `turnPerPx` | 0.004 | Radians per CSS pixel. |
| `minFocusM` | 2 | Smallest distance in front of the eye that counts as the view centre. |
| `headingLagS`, `headingPauseS` | 1, 1 | Seconds in which the yaw closes 95 % of the gap to a followed heading; seconds the follow waits after the user turned the view. |
| `snapToPivotM` | 0.5 | With `minDistanceM` 0: zooming in below this snaps to 0, zooming out of 0 starts here; also the shortest boom `extraBoomM` keeps. |

- **Each frame**, after the body moved: `follow(x, y, z)` with its render position, then `update(dt)` with the frame's real seconds. The first `follow` places the pivot at once; after a jump call `snap()`.
- **Clearance.** Option `clearance` is a `BoomClearance`. `world.boomClearance(radiusM)` of a `CollisionWorld` casts a sphere along the boom; pick a radius a little over the near plane's corner distance (0.25 m for a near plane of 0.1 m). The boom is cut at once and grows back over `boomReturnS`. Without the callback, or on a result that is not finite, the boom passes through solids.
- **Input to movement.** `forward(out)` is the unit ground direction the view looks along; `walkIntentFromView(rig, input, intent)` of `wallhammer-web/world` uses it.
- **Framing of your own.** `extraBoomM` is added to `distance` and `extraPivotM` to `pivotHeightM`; `zoomBy` scales `distance` alone. `boom` is the length drawn.
- **A heading to follow.** `followHeading(yawDeg)` gives a heading the yaw eases toward, the short way round, until changed; `null` stops it. After `turnPixels` it waits `headingPauseS`.
- **State.** `setState` with a full `FollowState` (`target`, `pivot`, `yawDeg`, `pitchDeg`, `distance`, `boom`) restores that view without smoothing or clearance; without `boom` it asks the clearance. The followed heading, the pause and the extras are not in the state.
- **First person.** Set `rig.distance = 0`. The rig does not know the body's shape: hide the model yourself. `followLagS` still applies; 0 gives a rigid head.

<!-- check: wrap -->
```ts
import { FollowRig } from 'wallhammer-web/camera';
import { bindWalkInput } from 'wallhammer-web/platform';
import type { WalkInputState } from 'wallhammer-web/platform';
import type { Engine } from 'wallhammer-web/runtime';
import { newWalkIntent, walkIntentFromView } from 'wallhammer-web/world';
import type { CollisionWorld, Walker } from 'wallhammer-web/world';
declare const engine: Engine; // made without orbitControls
declare const world: CollisionWorld;
declare const walker: Walker;

const rig = new FollowRig({ minDistanceM: 0, maxDistanceM: 10 }, { clearance: world.boomClearance(0.25) });
engine.setView(rig); // the engine draws through this rig
const input = bindWalkInput(engine.canvas, rig, { onChange: () => engine.invalidate() });

const state: WalkInputState = { forward: 0, right: 0, run: false, jump: false };
const intent = newWalkIntent();
const at = [0, 0, 0];
let active = false;
let lastKey = '';

engine.onInput(() => {
  input.read(state); // the turns already went to the rig
  walkIntentFromView(rig, state, intent);
  walker.advance(engine.frameSeconds, intent);
});
engine.onExtract(() => {
  walker.renderPosition(at);
  rig.follow(at[0]!, at[1]!, at[2]!);
  rig.update(engine.frameSeconds);
  // Keep frames coming while the body moves and while the view still settles.
  const key = rig.key();
  active = state.forward !== 0 || state.right !== 0 || !walker.grounded || key !== lastKey;
  lastKey = key;
});
engine.animateWhile(() => active || input.gamepadConnected);
```

### On a sphere: `ChartFollowView`

`new ChartFollowView(rig, chart)` shows a `FollowRig` that runs in the flat coordinates of a `SurfaceChart` (the chart of a `ChartWalker`, see [Walking](walking.md)) in world space; pass it to `engine.setView`. The local vertical is the sphere's up at the pivot. It has a render origin like `FreeRig`'s (`origin`).

Each frame, in this order: step the walker; `view.setChart(walker.chart)`; `rig.follow` with `walker.renderChartPosition`; `rig.update`; set `view.origin`. On a new chart `setChart` carries the view over so the picture does not move, but it does not turn a heading given to `followHeading`: give it again in the new chart. Use `walker.boomClearance(radiusM)` as the clearance.

`worldEye(out?)` is in world metres, `eye(out?)` in the renderer's space. The body's matrix relative to the origin is `walker.renderFrame(m, undefined, view.origin)`.

Limits: the boom is straight while the ground curves away under it by about boom² / (2 × radius): 2.5 cm for 10 m on a sphere of 2 km, 0.4 m for 40 m. The clearance sees only the chart's collision world.

### Walk controls

`bindWalkInput(canvas, view, options?)` drives anything with `dpr`, `turnPixels` and `zoomBy` (`WalkView`), `FollowRig` among them. It returns a `WalkInput`.

Keys (`DEFAULT_WALK_KEYS`): `W` `A` `S` `D` and the arrows move, `Shift` runs, `Space` jumps (once per press). A drag turns; the wheel changes the boom length. Gamepad (standard layout): left stick moves, right stick turns, `A` jumps, left-stick press or `RT` runs.

Options: `onChange` (request a frame), `keys` (single entries), `wheelFactor` (1.15), `pointerLock` (`false`; a press locks the pointer until Escape), `draggingClass` (`'dragging'`), `gamepad` (`true`), `deadZone` (0.15, radial, both sticks), `stickTurnPx` (600 CSS pixels of turn per second at full deflection), `maxStepS` (0.1).

Call `read(state, dtS?)` once per frame: it writes `forward` and `right` (−1…1, in the view's frame), `run` and `jump` into your `WalkInputState`. The right stick turns the view by the real time since the previous call (0 on the first, at most `maxStepS`) or by `dtS`. A gamepad sends no events for its sticks: while `gamepadConnected`, keep frames coming (`Engine.animateWhile`).

**Hand-over.** `input.enabled = false` hands the view to someone else: held keys are released, a drag ends, a locked pointer is let go, and `read` returns no movement. `Engine.setView(view)` switches the engine's view; `orbitControls` act only while their own view is current. Copy what should carry over yourself, for example `rig.yawDeg = orbit.state().yawDeg`.

Touch: a touch drag turns the view like a mouse drag; there is no on-screen stick to walk with.
