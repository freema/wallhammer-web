# The planet example

`examples/planet` joins the engine's large-scale options in one scene: a flight from the surface of a small planet up to where the whole sphere is in view, and back. Read [World streaming](streaming.md) first; this page says how the parts are joined.

## Run

```sh
docker compose up -d
```

Open <http://127.0.0.1:5281/planet/> (the port comes from `EXAMPLES_PORT`).

| Key | Action |
| --- | --- |
| `F`, `Escape` | Start the flight, or stop it where it is. |
| `W` `A` `S` `D`, `E` `Q`, `Shift`, drag, wheel | The free camera: fly along the view, up and down, faster, look around, change the speed. |
| `1`, `2` | Jump to the top of the flight, and back to the surface. |
| `[`, `]` | Move the hour by half an hour. |
| `L` | Tint every cell by its quadtree level. |
| `B` | Mean time of a frame over 30 renders of the current view, graphics work finished. |
| `R` | Switch the air between its tables and the reference quality (needs the atmosphere). |
| `C`, `K` | Hide and show the clouds; the deck of `#deck=1`. |
| `M`, `G` | Play the movie; walk on the ground under the camera. |
| `H` | Hide the panel. The line at the bottom stays: height, speed, patches visible / in the drawing cover, frame time, GPU memory. |

### URL hash

| Key | Default | Unit | Meaning |
| --- | --- | --- | --- |
| `seed` | 2611 | – | Seed of the terrain; without `lat`, `lon` the start place is found from it. |
| `lat`, `lon`, `alt` | from the seed, 3 | °, °, m | Place and height above the top of land or water (negative under water). |
| `yaw`, `pitch` | –, 3 | ° | A positive pitch looks down. |
| `hour` | morning at the start | h, universal time | The day clock. |
| `fly`, `flyS`, `top` | 0, 50, about 260 km | –, s, m | Start the flight after loading; seconds of the climb; height of the top. |
| `atm`, `air` | 1, 30000 | –, m | `0`: no atmosphere, `ref`: reference quality; thickness of the shell. |
| `depth` | `reversed` | – | Or `logarithmic`. |
| `horizon`, `strip` | 1, 1 | – | `0` switches the horizon culling or the strips off. |
| `px`, `cells`, `gpu` | 2, 900, 560 | px, cells, MiB | Tolerated error, cell budget, GPU ceiling (`0`: none). |
| `clouds`, `vol`, `cover`, `deck` | 1, 1, –, – | –, –, 0–1, `1` or `fog` | No clouds; the shell without the volume; one cover everywhere; a local region. |
| `view`, `movie`, `walk` | – | – | A named preset; `1` plays the movie; `1` starts walking. |

The example's README lists the generator and debugging keys.

## What the scene is made of

| Part | Engine | In the example |
| --- | --- | --- |
| Shape | `SphereWorld`, radius 100 km, six quadtrees of levels 0 to 11 ([A sphere world](streaming.md#a-sphere-world)) | `SHAPE` in `world.ts` |
| Terrain | `spherePatchMesh`, `fractalNoise3` of `wallhammer-web/gen-core` | `groundHeight`, `surfaceColor`, `generatePlanetCell`; seven biomes from latitude, height and moisture |
| Levels without a jump | `morph: true` and `SPHERE_PATCH_GLSL` ([Blending between levels](streaming.md#blending-between-levels)) | the vertex shaders in `shaders.ts` |
| Objects | `coverFade`, `coverKeep` ([Content beyond its levels](streaming.md#content-beyond-its-levels)) | plants and rocks from level 10; levels 7 to 9 keep the tallest trees; coarser cells show a canopy |
| Air | `atmosphereFor(radius, height)` ([The atmosphere](rendering.md#the-atmosphere)) | a shell 30 km thick; materials take the air at their vertices |
| Sun | `env.observer` with `sphereSunDirection`, day mode, site at UTC+0 | set every frame for the place under the camera |
| Clouds | `cloudFieldSlot`, `cloudVolume`, `cloudShadows`, `precipitation`, `CloudShellLayer` ([Clouds](environment.md#clouds)) | a cover by place in `weather.ts` |
| Sea | `LiquidSurface` and its layers ([A liquid below the level of a sphere](rendering.md#a-liquid-below-the-level-of-a-sphere)) | see [The sea](#the-sea) |
| Up | `radialUp` ([Local up](rendering.md#local-up)) | `SHAPE.radial` |
| Camera | `FreeRig` with `bindFreeInput` ([Cameras and views](cameras.md)) | cruise speed 5–40,000 m/s; the wheel multiplies it by 1/64 to 64, `Shift` by 6 |
| Precision | `originAxes: 'all'` and depth `reversed` or `logarithmic` ([Depth modes](rendering.md#depth-modes)) | `#depth=` |
| Memory | `gpuCeilingBytes` ([A ceiling of GPU memory](streaming.md#a-ceiling-of-gpu-memory)), `horizon` | 560 MiB; the horizon radius is `HORIZON_RADIUS_M`, the sphere's radius less twice the facet drop of the coarsest patch |

Every frame, before the streaming step, the page hands the camera to the world in this order:

<!-- check: wrap -->
```ts
import type { FreeRig } from 'wallhammer-web/camera';
import { sphereSunDirection } from 'wallhammer-web/env';
import { streamingProjectionScale } from 'wallhammer-web/world';
import type { SphereWorld } from 'wallhammer-web/world';
import { viewerTickets } from 'wallhammer-web/runtime';
import type { Engine, StreamedWorld } from 'wallhammer-web/runtime';

declare const engine: Engine;
declare const rig: FreeRig;
declare const world: StreamedWorld;
declare const shape: SphereWorld;
declare const input: { step(): void }; // from bindFreeInput

engine.renderer.onBeforeFrame(() => {
  input.step();
  const [x, y, z] = rig.position;
  const eye: [number, number, number] = [x, y, z];
  engine.env.observer = { up: shape.directionOf(eye), sunDir: sphereSunDirection(172, engine.env.day.time) };
  world.setFocus(eye);
  rig.origin = [world.origin[0], world.origin[1], world.origin[2]];
  world.setEye(eye);
  const pixelsPerRadian = streamingProjectionScale({ viewportHeightPx: engine.canvas.clientHeight, fovYRad: (50 * Math.PI) / 180, minSplitEdges: 8, maxErrorPx: 2, errorPerEdge: 1 });
  world.setTickets(viewerTickets({ eye, altitude: rig.clearance, forward: rig.axes().forward, velocity: rig.velocity, pixelsPerRadian }));
}, { early: true });
```

`src/main.ts` holds the rest: engine options, materials (`terrain`, `water`, `object`, `tree`, `strip`), five archetypes and the worker provider. A cell that names a material or archetype the world does not have throws.

### The strips

`strips.ts` lays one strip 50 km long over an edge of the cube and forks it at its far end into lines of 6 and 4 km ([Strips along a surface](generators.md#strips-along-a-surface)).

- **Route.** `planetStrips(seed)` takes the first of up to 64 candidates with at least 80 % of its samples above 2 m and none above 1800 m; else candidate 0.
- **Grade.** The smoothed ground, within ±6 m of the ground and at least 4 m above the sea.
- **Cells.** `generatePlanetStripCell` cuts and fills with `stripCarve`, keeps objects off the shoulders and appends a mesh of material `strip`. Domain version 7 with the strips, 6 without (`#strip=0`).

### The weather

The cloud field (`weather.ts`) is a profile by latitude with drifting noise patches about 32 km across. `#cover=` replaces both with one value; a region of `#deck=` still overrides it locally.

`planetWeatherAt` derives the weather under the eye from the field's cover: precipitation rises from 0 at cover 0.6 to 0.9 at cover 0.9, as snow where the example's temperature is below 0.22. The page then fades it with the eye's height and writes `env.weather`:

| Part | Fades out over |
| --- | --- |
| Cover and fog | 4–8 km |
| Falling rain or snow | 1.5–2 km |
| Wet ground and fresh snow | 20–30 km |

The volumetric clouds stand 1.5–4 km above the sea. A `CloudShellLayer` is the volume's `shell` ([The cloud shell](environment.md#the-cloud-shell)). With the volume, `rainShare` thins the rain by the cloud column over the eye; with `#vol=0` the rain follows the weather alone. The materials multiply `sunVisibility` by `u_cloudFieldLight.y`, because `atmosphereLight` does not carry the frame's dimming.

### The sea

The sea fills everything below the base sphere; its floor is the terrain. Every cell whose ground goes under 0 carries a second mesh at height 0 with material `water`, drawn after the others with blending.

- **Uniform.** All materials read `u_liquid`: `x` the eye's height above the moving surface (m), `y` above the mean level, the other components the radius of the near surface and the scale of the wave heights.
- **Surface.** Eight wave trains from the page's wind ([A moving surface of waves](rendering.md#a-moving-surface-of-waves)). `SeaSurfaceLayer` displaces a disc of 500 m radius round the eye's foot; the displacement fades as the eye rises from 60 to 120 m, and the layer is off above. Beyond the disc the cells' water is flat and takes the waves' normal per pixel.
- **Under water.** `SeaBackdrop` stands at `liquidClearDistance(SEA_LOOK)`, about 85 m (1 % of the light left), in place of the sky. `SeaShaftsLayer` adds light shafts and `SeaLensLayer` the waterline across the lens.
- **Limits.** The camera goes down to 2 m over the floor. No rain falls while the eye is under water.

`findSeaPlaces(seed)` searches a shallow place (5–10 m deep) and a deep one (70–120 m); either can be missing for a seed. `window.__wh.presets()` lists the sea views (`sea-above`, `sea-crossing`, `underwater`, `underwater-up`, `underwater-deep`) only when their place was found; `#view=` with an unlisted name changes nothing.

### The movie

`M` or `#movie=1` plays seven shots, 89 s, looping (`movie.ts`). Every shot is data (`MOVIE_SHOTS`), placed from the seed by `planMovie`; the pose is a pure function of the time into the shot. To capture frame by frame:

<!-- check: skip -->
```ts
const f = await window.__wh.movieFrame(12.5, 32); // seconds into the movie, extra frames to render
if (!f.settled) throw new Error('streaming did not settle');
```

It holds the movie at `t`, tries to settle the streaming, renders `warm` (default 32) more frames and returns `{ shot, u, dark, settled }`.

## The flight

`flightPose(plan, radiusM, t)` in `flight.ts` is a pure function of the seconds since the start: the same on every run, the way down mirroring the way up.

- **Timing.** 50 s up, 6 s at the top, 50 s down; the view turns 50°.
- **Height.** Exponential in the eased progress, from 3 m to about 260 km. The progress has no speed and no acceleration at either end.
- **Top.** 1.25 × `wholeSphereHeight(radius, air, fov)`; `#top=` overrides it.
- **View.** Starts 3° under the horizon and ends straight down.
- **From another place.** A flight started by hand uses the camera's clearance (at least 2.5 m, at most a quarter of the top) and pitch as its start.

The page sets the camera with `rig.setState` and writes `rig.velocity`. A stalled frame moves the flight by at most 0.1 s.

## The budget

The example is built for a frame under 8 ms and 600 MiB of tracked GPU memory at 1920×1080.

- **Cells.** At most 900 wanted cells (`maxCells`); with fewer the tolerance grows evenly. A patch is 32 × 32 quads.
- **Memory.** Over the ceiling the least needed cells leave; the root cells stay and can exceed it.
- **Shadows.** One 4096² map for the nearest 4 km; 60 m while walking.

`window.__wh.flightReport()` returns the report of the last flight, or `null` before one:

| Field | Meaning |
| --- | --- |
| mean and worst interval | Time between frames. |
| `refreshMs` | The display interval, estimated as the tenth percentile of the frame gaps. |
| `framesMissed` | Gaps above about 1.5 × `refreshMs`. |
| `cpuOverBudget` | Frames whose main-thread part alone was above 8 ms. |
| `landingFrameMs` | Mean of 30 renders at the landing, graphics work finished. |

Compare the time between frames with `refreshMs`, not with the budget: it cannot fall under the display interval. To measure along the flight from a script: `setFlight(seconds)` holds the flight at that time (an active flight keeps its plan; otherwise it starts where the camera stands), `await settled()` resolves to `true` only when the streaming settled, and `measureFrame()` returns the milliseconds.

## Checks

```sh
docker compose exec -T dev sh -c 'cd /app/examples/planet && pnpm verify'
```

`scripts/verify.ts` runs without a browser: the generator, the pose function, the flight through the `StreamingManager` (cover, parent before child, cell budget, estimated GPU memory) and every movie shot at 60 Hz. The examples' golden test holds six planet recipes: cells, flight, strips, weather, sea places and movie ([Tools](tools.md)). Neither sees the picture: shaders, air and frame time need a browser with a GPU.
