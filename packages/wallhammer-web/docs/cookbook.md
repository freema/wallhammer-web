# Cookbook

Recipes for building a game or a world **with** the engine: the goal, minimal code (its imports name the modules), the example to open and the pitfalls. Each links the reference page instead of repeating it. [Recipes](recipes.md) is the other book: extending the engine itself (a layer, a material, a slot). Start at [Wallhammer Web for agents](agents.md) for the rules and the module map.

The TypeScript samples are type-checked against the package. A sample that starts with `declare` lines is a fragment: it assumes those parts of your application exist. The examples named here are in the repository (<https://github.com/freema/wallhammer-web/tree/main/examples>); the Pages build puts each at `https://freema.github.io/wallhammer-web/<name>/`.

## A world that loads only around the player

**Goal.** A large or endless world cut into quadtree cells: cells near the viewer are generated in workers, uploaded within a time budget and drawn; far ones are coarse; cells nobody needs are dropped.

The generator is a module of its own that the worker and the page both import. It is pure: (seed, cell) → content.

```ts
import { FACE_FLAT, FlatWorld, hashInts, valueNoise2 } from 'wallhammer-web/gen-core';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { cellSurfaceMesh } from 'wallhammer-web/gen-mesh';

export const SHAPE = new FlatWorld();
export const FACE = FACE_FLAT;

/** Height at a world point (doubles). A function of the point alone, so neighbouring cells agree on their border. */
export function heightAt(seed: number, x: number, z: number): number {
  return 60 * valueNoise2(x, z, 900, hashInts(seed, 1)) + 8 * valueNoise2(x, z, 70, hashInts(seed, 2));
}

export function generateCell(seed: number, cell: CellId): CellContent {
  const size = SHAPE.edgeM(cell.level);
  const o = SHAPE.origin(cell);
  const s = cellSurfaceMesh({ originX: o[0], originZ: o[2], size, quads: 32, heightAt: (x, z) => heightAt(seed, x, z), skirtDepth: Math.max(2, size * 0.04) });
  return {
    cell,
    domainVersion: 1, // raise when the output changes on purpose
    bounds: { min: [0, s.minY, 0], max: [size, s.maxY, size] }, // relative to the cell origin; minY includes the skirt
    meshes: [{ material: 'terrain', mesh: s.mesh }],
    instances: [],
  };
}
```

The worker script (`cell-worker.ts`) imports that generator and serves it:

<!-- check: wrap -->
```ts
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { serveCellGenerator } from 'wallhammer-web/runtime';
declare function generateCell(seed: number, cell: CellId): CellContent; // import { generateCell } from './generator.ts'

serveCellGenerator(generateCell);
```

The page makes a provider (workers, or the main thread where workers are missing) and the streamed layer, and tells it every frame where the viewer is.

<!-- check: wrap -->
```ts
import type { PerspectiveOrbitRig } from 'wallhammer-web/camera';
import type { CellContent, CellId, FlatWorld } from 'wallhammer-web/gen-core';
import { workersAvailable } from 'wallhammer-web/platform';
import type { Material } from 'wallhammer-web/render';
import { StreamedWorld, WorkerCellProvider, viewTickets } from 'wallhammer-web/runtime';
import type { Engine } from 'wallhammer-web/runtime';
import { DEFAULT_STREAMING, GeneratorCellProvider } from 'wallhammer-web/world';
declare const engine: Engine<PerspectiveOrbitRig>;
declare const SHAPE: FlatWorld;
declare const FACE: number;
declare function generateCell(seed: number, cell: CellId): CellContent;
declare function heightAt(seed: number, x: number, z: number): number;
declare const terrain: Material; // your material for CELL_SURFACE_LAYOUT; its programs add u_cellOffset
declare const cellWorkerUrl: string; // in Vite: import cellWorkerUrl from './cell-worker.ts?worker&url';

const seed = 7;
const provider = workersAvailable() ? new WorkerCellProvider(cellWorkerUrl, seed) : new GeneratorCellProvider(seed, generateCell);
const world = new StreamedWorld({
  renderer: engine.renderer,
  config: { ...DEFAULT_STREAMING, shape: SHAPE, face: FACE, rootLevel: 4, leafLevel: 9, memoryBudgetBytes: 256 * 1024 * 1024 },
  provider,
  materials: { terrain }, // the names in CellContent.meshes
  onActivity: () => engine.invalidate(),
});
engine.add(world);

// The player in world metres (doubles). Before every frame: the focus, the camera in render space, the tickets.
const player: [number, number, number] = [0, 0, 0];
const view = engine.view;
engine.renderer.onBeforeFrame(() => {
  world.setFocus([player[0], 0, player[2]]);
  view.target = [player[0] - world.origin[0], heightAt(seed, player[0], player[2]) + 2, player[2] - world.origin[2]];
  const eye = world.toWorld(view.eye());
  const f = view.axes().forward;
  world.setEye(eye);
  world.setTickets(viewTickets(eye, eye[1] - heightAt(seed, eye[0], eye[2]), [f[0], f[2]]));
}, { early: true });
```

**Example.** `endless` (`src/terrain.ts` the generator, `src/cell-worker.ts`, `src/main.ts` the wiring; `#cam=free` for the free camera). On a sphere: `planet`, and [A sphere world](streaming.md#a-sphere-world).

**Pitfalls.**

- A worker handed to the engine as `new URL('./cell-worker.ts', import.meta.url)` works in the dev server, and a Vite build silently ships a worker that never starts: Vite bundles a worker only inside `new Worker(…)`. Put `workerUrls()` of `wallhammer-web/vite` into `plugins` of `vite.config.ts` and set `worker: { format: 'es' }` ([Workers in a Vite build](streaming.md#workers-in-a-vite-build)), or import the URL with `?worker&url`.
- Use the cell address only for the origin, the sampling density and the choice of level. Content comes from world coordinates and stable anchors: heights and colours from the point, object ids from `hashInts(seed, rule, anchor)`. Otherwise borders show seams and levels pop.
- Raise `domainVersion` when the output changes on purpose. It is stored with the cell but rejects nothing by itself: also change the version of the cache or kept store and bake files again ([A cache in the browser's storage](streaming.md#a-cache-in-the-browsers-storage)).
- `memoryBudgetBytes` counts CPU and GPU bytes of the streamed cells. `gpuCeilingBytes` is an optional target for the whole device's GPU memory, held by evicting streamed cells and delaying uploads; it cannot stop other allocations ([A ceiling of GPU memory](streaming.md#a-ceiling-of-gpu-memory)).
- Anything else you draw next to streamed cells must also subtract `world.origin` (`world.toRender(p)`).
- Without `morph` and screen-space selection, level changes jump ([Blending between levels](streaming.md#blending-between-levels)).
- The engine has no ready material for `cellSurfaceMesh`: copy the terrain material of `endless` (`src/shaders.ts`) and keep `u_cellOffset` in its vertex programs.
- On a sphere, steep walls of patch cells show a saw where every quad is cut the same way. `split: 'shorter'` in the patch options cuts each quad along the diagonal whose ends differ less in height ([A sphere world](streaming.md#a-sphere-world)). A category of your own per vertex travels in the patch's extra channel ([The ground of a sphere from patch cells](rendering.md#the-ground-of-a-sphere-from-patch-cells)).
- Instances of streamed cells (trees, rocks) are not solid by themselves: [Solids of streamed cells](walking.md#solids-of-streamed-cells).

## Terrain with hills

**Goal.** Ground that rises and falls, drawn and walkable, with one height function behind both.

```ts
import { HeightField, hashInts, streamSeed, valueNoise2 } from 'wallhammer-web/gen-core';
import { heightFieldMesh } from 'wallhammer-web/gen-mesh';
import { CollisionWorld } from 'wallhammer-web/world';

const seed = streamSeed('my-world', 'ground');
/** Broad hills plus small bumps; metres. */
const hills = (x: number, z: number): number => 30 * valueNoise2(x, z, 400, seed) + 4 * valueNoise2(x, z, 45, hashInts(seed, 1));

// 129 × 129 heights every 2 m: a square of 256 m from (0, 0).
const field = HeightField.sample({ stepM: 2, cols: 129, rows: 129, heightAt: hills });
const mesh = heightFieldMesh(field, field.minY - 4); // MeshData with a skirt down to minY − 4
// The walker stands on the triangles that are drawn, not on the smooth function between them.
const collision = new CollisionWorld({ heightAt: (x, z) => field.heightAt(x, z), baseMinY: field.minY, baseMaxY: field.maxY });
```

Draw `mesh` with a `MeshLayer` and the material of [Getting started](getting-started.md#the-smallest-scene); give the field's extent as the scene bounds (`createEngine({ bounds })` or `renderer.bounds`).

**Example.** `minimal-3d` (an island), `endless` (`src/terrain.ts`: continents, ridges, hills and colours by climate).

**Pitfalls.**

- Outside the field `field.heightAt` returns the height of the nearest edge, so the collision world has ground where nothing is drawn. Add solids at the border, or another height function, if the walker can leave the mesh.
- `valueNoise2(x, z, cellM, seed)` returns 0–1; sum a few octaves with their own seeds (`hashInts(seed, k)`).
- For a large area do not grow one `HeightField`: stream it ([previous recipe](#a-world-that-loads-only-around-the-player)).
- Ground colour by surface class (grass, path, field) is `gen-ground` (`groundBake` from a class raster); colour by height or slope is a line in your fragment shader or in `cellSurfaceMesh`'s `colorAt`.
- A view near the ground needs the eye kept above it: `PerspectiveOrbitRig` takes a ground function ([Keeping the eye above the ground](cameras.md#keeping-the-eye-above-the-ground)); `FreeRig` has `minClearanceM`.

## Houses from footprints

**Goal.** Houses with walls, windows, doors, roofs, cornices and chimneys from outlines on the ground.

The outline is your data in local metres, counter-clockwise (a positive `ringSignedArea`; reverse the points otherwise). A small function turns it into a `BuildingSpec`; colours are palette rows.

<!-- check: wrap -->
```ts
import { definePalette } from 'wallhammer-web/core';
import { buildBuildingMesh, structureMaterial, structureUniforms } from 'wallhammer-web/gen-arch';
import type { ArchDims, BuildingSpec, RoofKind } from 'wallhammer-web/gen-arch';
import { orientedBox } from 'wallhammer-web/gen-core';
import { MeshLayer } from 'wallhammer-web/render';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine; // created with slots: [snowSlot(), windowLightSlot()] and this palette
declare function groundAt(x: number, z: number): number;

/** One house of the project's own data: an outline (x, z pairs), eave and ridge heights above the ground, a roof. */
interface Footprint { id: number; outline: number[]; eaveM: number; ridgeM: number; roof: RoofKind }

const palette = definePalette({ wall: '#a3937a', roof: '#804c3d', trim: '#cbc5ba', unit: '#77736d', glass: '#22272c', glassLit: '#56646e', plinth: '#5b554d' });
const row = (name: 'wall' | 'roof' | 'trim' | 'unit' | 'glass' | 'glassLit' | 'plinth'): number => palette.index(name);
const DIMS: ArchDims = {
  minWallHeight: 2.6, wallBelowGround: 0.6, floorHeightMin: 2.7, floorHeightMax: 4.6, parapetThickness: 0.35,
  roofSlopeMin: 0.32, roofSlopeMax: 1.2, roofUnitMinRoofArea: 60, roofUnitAreaPerUnit: 40, roofUnitMaxCount: 3,
  roofUnitMinSize: 1.2, roofUnitMaxSize: 3, roofUnitMinHeight: 0.8, roofUnitMaxHeight: 2, plinthHeight: 0.5,
  wallBaseShadeHeight: 1.2, parapetHeight: 0.6,
};

function toSpec(f: Footprint): BuildingSpec {
  const r = Float32Array.from(f.outline);
  // Nearly level ground: the lowest outline point stands for both. On a slope sample the footprint and give its
  // lowest height as groundMin and its median as groundRef.
  const ground = Math.min(...f.outline.map((v, i) => (i % 2 ? Infinity : groundAt(v, f.outline[i + 1]!))));
  return {
    id: f.id, hash: Math.imul(f.id, 2654435761) >>> 0, rings: [r], box: orientedBox(r),
    groundMin: ground, groundRef: ground, eaveY: ground + f.eaveM, ridgeY: ground + f.ridgeM,
    roof: f.roof, ridgeAcross: false, levelsHint: Math.max(1, Math.round(f.eaveM / 3.1)), floorHeightNominal: 3.1,
    bayWidth: 3, windowStyle: 1, parapetHeight: 0.6,
    wallColor: row('wall'), roofColor: row('roof'), trimColor: row('trim'), roofUnitColor: row('unit'),
  };
}

const footprints: Footprint[] = [{ id: 1, outline: [0, 0, 12, 0, 12, 9, 0, 9], eaveM: 6.4, ridgeM: 10.4, roof: 'hip' }];
const specs = footprints.map(toSpec);
const built = buildBuildingMesh(specs, [], groundAt, DIMS);
const material = engine.renderer.material(structureMaterial(DIMS));
const uniforms = structureUniforms({ glass: row('glass'), glassLit: row('glassLit'), plinth: row('plinth') });
engine.add(new MeshLayer({ material, mesh: engine.renderer.createMesh(built.mesh, material), uniforms }));
console.log(built.stats.buildings, built.stats.roofFallbacks);
```

A full façade (ground floor, entrances, balconies, cornice, chimneys) is the optional `facade` recipe of a spec; finishes are codes on the spec drawn by `structureMaterial(dims, { finishes: true })`. See [gen-arch](generators.md#content-module-gen-arch), [Compositions](generators.md#compositions) and [Finishes and frames](generators.md#finishes-and-frames).

**Example.** `destruction` (`src/scene.ts`: five structures with different roofs and façade recipes).

**Pitfalls.**

- The structure shader includes `<snow>`: register `snowSlot()` (of `gen-ground`) in `createEngine({ slots })`. Add `windowLightSlot()` for windows lit at night; without it they stay dark. The block layout is fixed when the engine is created.
- Ids and `hash` come from your data (a stable id), never from the array order, or every house changes when one is added.
- A large or ragged footprint with a `field` roof can grow to very many triangles. `dims.fieldRoofMaxTriangles` (no limit by default; 1000 is a value to start from) stops the refinement; the final count can pass it.
- For far houses use the massing mesh and stamped footprints ([Distant levels of structures](generators.md#distant-levels-of-structures)).
- Walls should also block the walker: `collision.addPrism(spec.rings[0]!, spec.groundMin, spec.ridgeY)`.

## Time of day, weather and seasons

**Goal.** The sun on its path for a place and a date, a running day, clouds, rain or snow, wet or snowy ground, the foliage of the season.

The sample configures the environment only: add your layers, set the scene bounds and call `engine.start()`.

<!-- check: wrap -->
```ts
import { PerspectiveOrbitRig, definePalette } from 'wallhammer-web';
import { dayOfYear, weatherGround, weatherPreset } from 'wallhammer-web/env';
import { seasonSlot, snowSlot } from 'wallhammer-web/gen-ground';
import { createEngine } from 'wallhammer-web/runtime';
declare const canvas: HTMLCanvasElement;

const engine = createEngine({
  canvas,
  view: new PerspectiveOrbitRig(),
  palette: definePalette({ sky: '#8fb2c9' }), // the row `sky` is the background
  // hoursPerSecond: 0.1 is six minutes of the day per real second; 1 / 600 is six minutes per real minute.
  environment: { mode: 'day', hour: 16, hoursPerSecond: 0.1, site: { latitudeDeg: 50, longitudeDeg: 14, dayOfYear: 120, utcOffsetHours: 2 } },
  slots: [seasonSlot(), snowSlot()],
  sky: true,
  precipitation: true,
});
const { env } = engine;
env.day.play(); // the day clock starts paused
env.setDate(dayOfYear(11, 20)); // the sun's path and the foliage move together
env.setWeather({ ...weatherPreset('snow'), snowCover: 0 }); // snowfall on bare ground: the cover comes below
env.wind = { fromDeg: 230, speedMps: 5 };

// Let the ground follow the sky: snow lies, rain wets and washes snow away, dry ground dries, and with a positive
// thawPerS snow also melts in dry weather. Stepped by the animation clock, before the frame's values are packed.
let last = env.time.time;
engine.onExtract(() => {
  const dt = env.time.time - last;
  last = env.time.time;
  if (dt > 0) env.weather = weatherGround(env.weather, Math.min(dt, 1), { thawPerS: 1 / 600 });
});
```

**Example.** `destruction` (`#w=rain`, `#w=snow`, space runs the day), `planet` (atmosphere, volumetric clouds, rain under them), `minimal-3d` (`ground=follow`).

**Pitfalls.**

- Your materials must call the lighting functions (`sunVisibility`, `lightOn`, `applyFog`, `snowOn`, or `atmosphereLight` and `atmosphereApply` with the atmosphere), or the weather changes nothing on them ([Shaders](environment.md#shaders)).
- Wetness and snow cover do not follow precipitation by themselves: `weatherGround` or your own rule does it. With the default `thawPerS` of 0 snow stays until rain washes it away.
- The weather is five strengths 0–1 and `precipitationKind` (`'rain'` or `'snow'`) that you set. There are no fronts; a change over time is your own function of a clock ([Weather](environment.md#weather)).
- A running day keeps frames coming and moves the light, so shadow maps are drawn again often; the renderer reuses a map only while the view, the light and the shadow key hold.
- Trees of `gen-vegetation` need `seasonSlot()` and `snowSlot()` to compile; `swaySlot()` adds the sway in wind.
- The season table is one climate by day of year (no hemisphere); give `seasonSlot` its own `PhenologyConfig`.

## A walking figure with a follow camera

**Goal.** A body walks, runs and jumps over ground and around solids; a camera follows it without passing through walls; keys, mouse and gamepad drive it.

<!-- check: wrap -->
```ts
import { FollowRig } from 'wallhammer-web/camera';
import { bindWalkInput } from 'wallhammer-web/platform';
import type { WalkInputState } from 'wallhammer-web/platform';
import type { Engine } from 'wallhammer-web/runtime';
import { CollisionWorld, Walker, newWalkIntent, walkIntentFromView } from 'wallhammer-web/world';
declare function groundAt(x: number, z: number): number; // the same function the ground mesh is built from
declare const houses: { outline: number[]; minY: number; maxY: number }[];
declare function makeEngine(view: FollowRig): Engine<FollowRig>; // createEngine({ view, … }) without orbitControls

const world = new CollisionWorld({ heightAt: groundAt });
for (const h of houses) world.addPrism(h.outline, h.minY, h.maxY);
const walker = new Walker(world, { runSpeedMps: 5 });
walker.setDown(0, 0); // on the highest ground at x 0, z 0 (a roof counts)

const rig = new FollowRig({ pivotHeightM: 1.5, minDistanceM: 0, maxDistanceM: 10 }, { clearance: world.boomClearance(0.25) });
const engine = makeEngine(rig);
const input = bindWalkInput(engine.canvas, rig, { onChange: () => engine.invalidate() });

const state: WalkInputState = { forward: 0, right: 0, run: false, jump: false };
const intent = newWalkIntent();
const at = [0, 0, 0];
let moving = false;
let settling = false;
let lastKey = '';
engine.onInput(() => {
  input.read(state);
  walkIntentFromView(rig, state, intent); // forward along the view's heading, right along screen right
  walker.advance(engine.frameSeconds, intent);
  const v = walker.velocity; // still braking or sliding after the keys are released
  moving = state.forward !== 0 || state.right !== 0 || !walker.grounded || Math.abs(v[0]!) + Math.abs(v[2]!) > 0.01;
});
engine.onExtract(() => {
  walker.renderPosition(at);
  rig.follow(at[0]!, at[1]!, at[2]!);
  rig.update(engine.frameSeconds);
  const key = rig.key();
  settling = key !== lastKey; // the camera still eases
  lastKey = key;
  // draw the figure at `at`, turned by walker.renderYaw(); its stride from walker.renderTravelled()
});
engine.animateWhile(() => moving || settling || input.gamepadConnected);
```

**Example.** `movement` (a test course with steps, slopes, pillars and a figure), `outpost` (a walker steered along a route inside the simulation).

**Pitfalls.**

- The walker moves in fixed steps (60 Hz by default): always draw `renderPosition`, never `position`.
- Keep frames coming while anything still moves: input, a body in the air, a remaining velocity, and a camera that still settles (its `key()` changes until it rests).
- For a body with weight set `decelerationMps2`, `runAccelerationMps2` and `turnSpeedAtRunRadPerS` (all off by default) and switch sets with `walker.retune` ([Momentum](walking.md#momentum)).
- `FollowRig` is for flat worlds and has no render origin: keep the walking area near the world origin ([`FollowRig`](cameras.md#followrig)). On a planet use `ChartWalker` and `ChartFollowView` ([Walking on a sphere](walking.md#walking-on-a-sphere), [`ChartFollowView`](cameras.md#on-a-sphere-chartfollowview); the `planet` example, key `G`).
- Solids are upright prisms, cylinders and boxes; a mesh becomes one through `addMeshSolid` ([Solids from a mesh](walking.md#solids-from-a-mesh)). Draw them with `collisionLines` to check ([Seeing the solids](walking.md#seeing-the-solids)). Trees and rocks of streamed cells: [Solids of streamed cells](walking.md#solids-of-streamed-cells).
- The engine has no figure of its own: build it with `motion` or as a rig ([Motion](motion.md), [Rigs](rigs.md)). Feet on a slope, a hand that reaches, a head that looks: [Reaching, aiming and holding over time](motion.md#reaching-aiming-and-holding-over-time). A tail that swings behind: [A chain that lags behind](motion.md#a-chain-that-lags-behind).
- A close view wants short, sharp shadows, a view over land long ones: `renderer.setShadows({ softnessM, distanceM })` changes them while running. Change them on entering a mode, never every frame: each call draws the map again ([Shadows](rendering.md#shadows)).
- With a simulation, put the walker in it (`walker.simState(name, sim)`, stepped in a system) so replays and saves hold ([Saving and restoring](walking.md#saving-and-restoring)).

## A walker that slows uphill

**Goal.** A body that walks slower up a slope or stairs, a little faster down a gentle slope and carefully down a steep one.

Set the four slope options in the walker's setup, or later with `retune`: `new Walker(world, { walkSpeedMps: 1.4, runSpeedMps: 4.6, uphillSpeedLoss: 0.85, downhillSpeedGain: 0.5, downhillSpeedLoss: 1.8, slopeSpeedFloor: 0.35 })` walks 31 % slower up 20°, is fastest down 8° and never drops below 35 % of the flat speed. The formulas: [Slopes and speed](walking.md#slopes-and-speed).

**Example.** `movement` (the default profile of `examples/shared/src/figures/profiles.ts`; the steed of `src/ride.ts` has its own; the course has a 20° ramp and stairs).

**Pitfalls.**

- All three rates are 0 by default: the walker keeps its flat speed and never probes the grade. The numbers are the game's.
- Only the wanted speed is scaled, so `accelerationMps2` and `decelerationMps2` ease the change, and nothing changes in the air.
- A slope steeper than `maxSlopeDeg` is slid down, not slowed; `slopeSpeedFloor` keeps a body from stalling on a slope it may stand on.
- The probe runs only while a rate is on, the body stands on ground and the intent is not zero. It then makes eight `groundBelow` queries a step over `gradeProbeM` (1 m), each limited to a rise of `maxStepUpM`: stairs read as their mean slope, a wall as no slope ([Slopes and speed](walking.md#slopes-and-speed)).

## A body on wheels

**Goal.** A cart or a car driven over the collision world the walker uses, in fixed steps and drawn smoothly between them; parked bodies that block walkers; bodies that push each other apart.

1. Make the body and put it down: `new WheeledBody(world, { mass: 1100, wheels: fourWheels({ drive: 'all' }) })`, `car.setDown(x, z, yaw)` (yaw in radians, 0 faces −z). A sample: [Wheeled body](wheeled.md).
2. In `engine.onInput`, fill one `newWheeledIntent()`: `throttle` −1…1 (backward brakes, then reverses), `steer` −1…1, `handbrake`; then `car.advance(engine.frameSeconds, intent)` and `car.syncObstacle()` (its box in the world, which walkers meet).
3. In `engine.onExtract`, write `car.renderMatrix(m, car.alpha)` into the hull's instance record and `car.wheelMatrix(i, wheelM, car.alpha)` into one record per wheel `i`. The hull mesh is modelled round the centre of mass, −z forward; a wheel round its centre, the axle along x.
4. Keep frames coming with `engine.animateWhile(() => !car.asleep)`.

Several bodies that meet go into a group, which steps them together and then pushes touching pairs apart: `new WheeledGroup(bodies)`, then `group.advance(dt, intents)` with one intent per body (a handbrake intent for parked ones); it returns the steps taken. Draw with `group.alpha`; a grouped body's own `alpha` returns the same value.

The numbers of the body and what each wheel reports: [Wheeled body](wheeled.md). Which way yaw, steer and the axes turn: [Frames, signs and units](wheeled.md#frames-signs-and-units). Loads, pulls and torques (tilting in the air): [Loads and forces](wheeled.md#loads-and-forces). Lifts, sliding decks and walls that push: [Moving solids](wheeled.md#moving-solids). In the air, a hard landing, a wall, on the roof: [What the last step met](wheeled.md#what-the-last-step-met). A server that replays an input log: [Saving and restoring](wheeled.md#saving-and-restoring). The camera: [A follow camera for a carried or driven body](#a-follow-camera-for-a-carried-or-driven-body).

**Example.** `movement` (two compact cars in a `WheeledGroup`: `src/car.ts` the stepping, getting in and out and the tyre marks, `src/car-view.ts` the drawing; E at the driver's door, `#drive=0` starts in a car).

**Pitfalls.**

- A grouped body's own `advance` throws: advance the group. What happens at the rate of the steps goes in the hooks, `group.advance(dt, intents, { afterStep })`.
- Change the intent only between steps (in `onInput`, before `advance`), or the same keys at another frame rate give another path.
- A walker meets a body only through its obstacle box: call `syncObstacle()` after the steps for every body that may have moved. A body outside a group passes through other bodies unless you call `collideWheeledBodies(a, b)` after both took the same step.
- A sleeping body is not woken by a solid moved into its hull: call `wake()`. `setUpright()` stands an overturned body on its wheels where it is.
- A box you move carries the body only when you also state its velocity (`setSolidVelocity`) before the step, and set it back to 0 when the box stops.
- `groundedWheels === 0` is also true on the roof: `airborne` is the test for "in the air".
- Positive `yaw` turns left and positive `steer` turns right.
- Flat worlds only ([Limits](wheeled.md#limits)).
- Getting in and out is a seat timeline ([A body carried by another](#a-body-carried-by-another)) with the seat an upright transform at the body's heading. The door, the mesh, lamps, sound and tyre marks from `wheels[i].slip` are the game's.

## A body that crawls and glides

**Goal.** A glider or a flying animal that crawls on the ground, leaps off, glides, banks into turns, beats to climb, flares and touches down, in fixed steps and drawn smoothly between them.

1. Make the body: `new FlyingBody(world, { hull, groundHull, groundSpeedMps, trimSpeedMps, glideRatio, stallSpeedMps, … })` and `body.setDown(x, z, yaw)`; the setup and a sample are in [Flying body](flying.md).
2. In `engine.onInput`, fill one `newFlyingIntent()`: `forward` (the crawl, on the ground), `pitch` (in the air; + is nose up), `turn` (the heading on the ground, the bank in the air), `beat`, `brake` (a flare in the air) and `takeOff` on the press of a key; then `body.advance(engine.frameSeconds, intent)` and set `intent.takeOff = false`.
3. In `engine.onExtract`, write `body.renderMatrix(m, body.alpha)` into an instance record ([Vehicles and people on schedules](#vehicles-and-people-on-schedules)).

**Example.** `movement` (the glider: `src/glide.ts`; E behind its left wing, `#glide=1` starts on it).

**Pitfalls.**

- The body is a point mass: the bank turns the lift (and so the path), and pitch and bank turn the hull. Pose the wings from `renderPitch`, `renderBank` and `renderBeatPhase`, not from the velocity.
- The hull is tested in at most 24 substeps per fixed step: check fast flight against thin solids at your `stepHz`.
- `takeOff` is an edge the body keeps until its next step and never clears: clear it after `advance`, or a held key leaps again at every touch-down.
- A glide without beats loses height and can settle near the trim speed. Measure what your numbers give (the sink rate, a turn's radius, the leap) in a headless script of fixed steps, as `pnpm check:walk` does.
- Flat worlds only, and two flying bodies pass through each other ([Limits](flying.md#limits)).
- Riding it is a seat timeline ([next recipe](#a-body-carried-by-another)); let the rider off only while it is grounded and slower than a speed you choose.

## A body carried by another

**Goal.** A figure that gets on a steed or into a seat on any moving body, rides with its hands on the grips, and gets off again on a free side, all eased.

The carrier is solved first, all of it. The carried root then comes from the carrier's bones, blended with the figure's free root by the seat's weight; then the reaches. `SeatTransition` is the timeline (approach, getting on, held, getting off): [A body carried by another](motion.md#a-body-carried-by-another), [Getting on and off: a seat timeline](motion.md#getting-on-and-off-a-seat-timeline).

| Timing field (per phase `attach`, `release`) | Unit | Default |
| --- | --- | --- |
| `seconds` | s | required |
| `weightFrom`, `weightSeconds` | s | 0; the rest of the phase |
| `rise` | share 0–1 of the height from the free place to the seat | 0 |
| `riseFrom`, `riseTo` | s | 0; the end of the weight's move |

Per frame, in this order (the sample is in [Getting on and off: a seat timeline](motion.md#getting-on-and-off-a-seat-timeline), the whole in `examples/movement/src/ride.ts`):

1. **Make the timeline**: `new SeatTransition({ tilt, attach: { seconds, weightSeconds, rise, riseTo }, release: { seconds, weightFrom, weightSeconds, rise, riseFrom, riseTo } })`.
2. **Get on**: `attachFromWalker(seat, walker, approachSeconds)`.
3. **Each frame**: `seat.advance(dt)`; fire cues with `seat.crossed(t)`; build the free root at the figure's walker with `seat.place(stand, seatY, place)` and `headingRoot(…)`, where `stand` is x, ground y, z, yaw and `seatY` the seat's **absolute** y in the same frame; evaluate the figure's pose; `seat.write(free, carrierWorld, seatSocket, root)` blends the root by the seat's weight; `solvePose`; then the reaches (`TwoBoneReach.setTargetSocket(carrierWorld, grip)`, `apply`).
4. **Get off**: only while `seat.phase === 'held'`. Offer places beside the carrier to `world.firstStandSpot` ([Free places to stand](walking.md#free-places-to-stand)); the left of a body facing `yaw` is (−cos yaw, sin yaw). Then `releaseToWalker(seat, walker, x, y, z, yaw)`.

**Example.** `movement`: `src/ride.ts` (`RIDE_SEAT`: E beside the steed; hands on the grips, feet in the stirrups by leg reaches of their own, a riding graph blended over the figure's own; `#ride=1` starts in the saddle) and `src/car.ts` (`CAR_SEAT`: the seat an upright transform at the car's heading used as a one-bone carrier, the doors at times of the timeline).

**Pitfalls.**

- **Put the figure's walker where it will stand at the start of getting off, not at the end.** Its free root and everything that follows the walker (the camera's point, a shadow) blend from the seat toward that root while the seat's weight falls. `releaseToWalker` does both at once; it returns false unless the seat is held, so start the dismount's motion and release the hands only after it succeeds.
- A free root that goes straight from the ground to the seat passes through the carrier: give the timeline a `rise` and place it against the weight's move with `riseFrom`, `riseTo`, `weightFrom` and `weightSeconds`. The spans may overlap, as above.
- `crossed(t)` is true on the one advance that passes `t` (a trigger, a sound). `passed(t)` is true after `t` only while the transition moves; keep a lasting state yourself. Guard both with `gettingOn` or `gettingOff`: each phase counts its seconds from 0.
- The sample attaches the root and the hands. Feet in stirrups are one more reach per leg, its weight driven by the same timeline.
- The carried figure's walker is parked while it rides and is not a solid the carrier's walker meets; the input steers the carrier's walker.
- Solve both bodies in the same frame (on a sphere in the same chart), the carrier first.
- `tilt` 1 carries the root rigidly (it rocks with every step of the carrier); less keeps the trunk upright while the reaches still follow.

## Legs that step

**Goal.** A body with four (or six, or two) legs whose ends are put down on the ground and stay there until lifted, with patterns that change with speed.

Per frame, in this order (a sample: [Steps of several legs](motion.md#steps-of-several-legs); the whole in `examples/shared/src/figures/quad-gait.ts`):

1. Build the root matrix from the walker's drawn pose (`renderPosition`, `renderYaw`), and the turn rate from the change of that yaw.
2. `cycle.update(dt, root, vx, vz, turnRate, groundAt)` with the walker's velocity.
3. Update and evaluate the body's graph, raise the trunk's offset by `cycle.supportHeight − root y`, and apply `cycle.pitch` and `cycle.roll` (the tilt of the ground under the ends) to the trunk's rotation; `solvePose`.
4. Per leg: `reach.setTarget(…)` from `cycle.targets` (three numbers per leg), `reach.update(dt)`, `reach.apply(…)`.

The patterns and the outputs (`planted`, `swing`, `landed`): [Add a way of stepping](recipes.md#add-a-way-of-stepping).

**Example.** `movement` (the steed: `examples/shared/src/figures/steed.ts` its patterns and sockets, `quad-gait.ts` the cycle, the trunk and the graph; ride it with E).

**Pitfalls.**

- Give the cycle the drawn root and the walker's velocity every frame, before the reaches. The cycle has no fixed step of its own.
- Keep frames coming as in [A walking figure with a follow camera](#a-walking-figure-with-a-follow-camera): while there is input, velocity or a camera that still settles.
- The turn rate counts as speed: a body turning on the spot steps too.
- A root that moves farther than `teleport` (4 m) in x, z within a frame resets the cycle. After placing the body yourself, or moving it straight up or down, call `cycle.reset(root, groundAt)`.
- `reach` is the farthest, in metres, a planted end may be left from its home before the cycle speeds up to lift it (default 1.5 × the longest half stance of the patterns plus `tolerance`). Set it from the legs' length.
- On a sphere the cycle runs in the chart; when the chart changes call `cycle.rebase(m)`.

## Prints, tyre marks and dust

**Goal.** Feet, hooves and wheels leave marks that fade, deeper on soft ground, and kick up dust where the ground is loose; the same steps give the same marks.

<!-- check: wrap -->
```ts
import { ContactTrail } from 'wallhammer-web/core';
import type { MaterialDesc } from 'wallhammer-web/base';
import { ContactTrailLayer } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
import type { CollisionWorld } from 'wallhammer-web/world';
declare const renderer: Renderer;
declare const world: CollisionWorld; // made with `baseTagAt: (x, z) => isSand(x, z) ? SAND : GRASS`
declare const traceDesc: MaterialDesc; // contactTrailMaterial({ shade: your trailShade per kind, includes: [...] })
declare let gameTime: number; // the game's clock, advanced by its own steps
const SAND = 201;
const PRINT = 0, DEEP_PRINT = 1;

const trail = new ContactTrail(2048);
const prints = new ContactTrailLayer(renderer, trail, { material: renderer.material(traceDesc) });
renderer.add(prints); // after the ground, before what stands on it

/** A foot put down at (x, y, z) heading `yaw` (from the gait's landing event). */
function footDown(x: number, y: number, z: number, yaw: number): void {
  // The top under y + 0.3 m, or one up to 0.4 m above that: within 0.7 m over the contact. The print lies flat (normal +y).
  const sand = world.groundTagBelow(x, y + 0.3, z, 0.4) === SAND;
  trail.layRaw(x, world.groundBelow(x, y + 0.3, z, 0.4), z, 0, 1, 0, yaw, 0.13, 0.3, sand ? DEEP_PRINT : PRINT, gameTime, sand ? 20 : 10);
}

prints.time = gameTime; // every frame, before rendering
```

Ruts and skid marks are `ContactStreaks` over the same trail, touched per wheel after every fixed step with `WheelState.contact`, `normal` and `surfaceTag`. Dust is `ParticleLayer.fire` with a `seed` and the layer's `burstTime`. See [Contact trail](rendering.md#contact-trail), [Particles](rendering.md#particles) and [Surface tags](walking.md#surface-tags).

**Example.** `movement` (`src/traces.ts`: boot and hoof prints, dust; `src/car.ts`: skid marks and ruts). Presets `trace-trot`, `trace-gallop`, `trace-car`, `trace-handbrake`.

**Pitfalls.**

- Give the layers a clock that the game's own steps advance (`time`, `burstTime`), not the frame time: a paused game freezes marks and dust at their age.
- Seed a burst from the step and the source (`hashInt(step, source)`), never from `Math.random`.
- Read the tag where the contact is; a print on a solid's top uses the solid's tag. For an exact contact use its height and a small tolerance of your own.
- The ring is fixed: a busy scene replaces its oldest marks. Size it from marks per second times their life.
- The marks are flat quads at the contact; on a strongly curved surface keep them small.

## A follow camera for a carried or driven body

**Goal.** One `FollowRig` that follows the figure on foot and the body that carries it, moving between them without a jump: a longer boom and a higher pivot for the bigger body, and behind a car while it drives.

<!-- check: wrap -->
```ts
import { FollowRig } from 'wallhammer-web/camera';
import type { SocketSeat } from 'wallhammer-web/motion';
import type { Walker } from 'wallhammer-web/world';
declare const walker: Walker; // the figure's own
declare const carrierWalker: Walker; // the steed's
declare const seat: SocketSeat; // the figure's seat on the steed

const rig = new FollowRig({ minDistanceM: 0, maxDistanceM: 14, headingLagS: 1.2, headingPauseS: 1.2 });
const at = new Float64Array(3);
const mount = new Float64Array(3);

function followCamera(dt: number): void {
  // The point: the figure, blended to the steed by the seat's weight.
  walker.renderPosition(at);
  carrierWalker.renderPosition(mount);
  const w = seat.weight;
  rig.follow(at[0]! + (mount[0]! - at[0]!) * w, at[1]! + (mount[1]! - at[1]!) * w, at[2]! + (mount[2]! - at[2]!) * w);
  rig.extraBoomM = 2.3 * w; // the game's framing, apart from the player's own zoom
  rig.extraPivotM = 1.15 * w;
  rig.update(dt);
}
```

For a car, blend the point to `car.renderMatrix(m, alpha)` (elements 9–11) by the weight of getting in, and give `rig.followHeading(headingDeg)` the car's drawn heading in degrees while it drives, `null` otherwise. The yaw then closes 95 % of the gap in `headingLagS` seconds and waits `headingPauseS` seconds after the player turns the view. `car.restHeight` is the height of the centre of mass at rest on level ground: subtracting it gives about the ground level under the car; query the ground where the real height matters.

**Example.** `movement` (`followDriven` and `swingBehind` in `src/main.ts`).

**Pitfalls.**

- The figure's walker must already stand where the figure will get off when that starts ([A body carried by another](#a-body-carried-by-another)), or the camera swings back to where it got on.
- Use the same weights that move the figure, so the camera arrives as the figure does.
- Draw-time positions only: the walkers' `renderPosition`, the car's `renderMatrix` at its group's alpha.
- Put the game's framing into `extraBoomM` and `extraPivotM`, never into `distance`: `distance` is the player's own zoom, and a saved view (`state()`) keeps it.
- Follow the heading with a lag, never set `yawDeg` to it: the easing keeps a spin from turning the picture as fast as the body ([A follow camera](wheeled.md#a-follow-camera)). A game that freezes its scene passes `null`.

## Things you can kick or break

**Goal.** Structures that crack, breach and collapse part by part where they are hit, with rubble and falling pieces; small things that fly off when kicked.

1. **Describe and compile.** `buildBuildingMesh(specs, [], groundAt, DIMS, { describe: true }).structures` gives the descriptions of the houses of [Houses from footprints](#houses-from-footprints); `compileStructure(d)` (of `sim/destruction`) compiles each once. Draw with `structureMaterial(DIMS, { damage: true })`.
2. **Find the hit.** `raycastParts(descs, ray.origin, ray.dir, skip)` returns the point under a screen ray; `skip(structureId, partId)` leaves out what is no longer there (a ruined structure, a part that is gone).
3. **Apply it.** `destructionEvent({ position, radius, energy, seed, tick })` in metres, with a seed from your own tick so the same hits give the same ruin; `applyEventToAll(compiled, states, ev)` returns `{ states, changes }`.
4. **Rebuild.** When `changes` is not empty: delete the old meshes, build `buildBuildingMesh(specs, [], groundAt, DIMS, { states }).mesh` again, the rubble with `buildRubbleMesh(rubbleFootprints(…), rubbleColours(specs), groundAt)`, and call `renderer.invalidateShadows()` and `engine.invalidate()`.
5. **Keep the state as text.** `encodeStates(states.values())` goes into a link or a save; `decodeStates(text)` returns `{ states, errors }`.

The code of each step: [Destruction](destruction.md).

A kicked small thing (a crate, a stone) is a `BallisticTrack` of `core`: a start time, a position, a velocity, a spin and a landing height. `trackPose(track, now)` gives its pose at any clock time, so pausing or scrubbing shows the same flight; write it into an `InstanceSet` record each frame ([Draw moving copies with instance sets](recipes.md#draw-moving-copies-with-instance-sets)). Falling parts of a collapse use the same tracks through `fallPieces` and `TransientLayer`.

**Example.** `destruction` (click to blast, `[` `]` radius, `-` `=` energy, `Z` undo).

**Pitfalls.**

- Damage is in a structure's state; the mesh is made again from (recipe, seed, state). Never edit the mesh.
- Descriptions are integer centimetres; `destructionEvent` converts from metres.
- With a simulation, make every hit a command and the states simulation state; then replay and seeking work ([Feeding events from the simulation](destruction.md#feeding-events-from-the-simulation)).
- In a streamed world keep the states by home cell (`CellStates`) and refresh the cells that draw them ([State in streamed cells](destruction.md#state-in-streamed-cells)).
- A `BallisticTrack` follows a set flight, lands and crumbles away. It does not bounce, roll or hit walls.

## Vehicles and people on schedules

**Goal.** A bus on a loop that dwells at its stops; people who walk to places at given times, stay, ride and walk on; all deterministic, the same at any frame rate and seekable.

<!-- check: wrap -->
```ts
import { mat34RotationY } from 'wallhammer-web/base';
import type { InstanceSet } from 'wallhammer-web/render';
import { writeInstance } from 'wallhammer-web/render';
import type { Engine } from 'wallhammer-web/runtime';
import { Movers, POSE_STRIDE } from 'wallhammer-web/sim';
declare const engine: Engine; // createEngine({ sim: { seed: 'my-world', hz: 20 }, … })
declare const buses: InstanceSet; // instanceSet(busMesh, 8) in an InstanceSetLayer
declare function groundAt(x: number, z: number): number;

const sim = engine.sim;
const movers = new Movers('buses', { hz: sim.hz, collision: 'none', width: 2.5 });
const route = movers.paths.add({ points: [0, 0, 200, 0, 200, 120, 0, 120], loop: true, stops: [{ vertex: 2, dwell: 20 }] });
movers.spawn({ path: route, at: 0, cruise: 9, accel: 1, decel: 1.5 });
movers.spawn({ path: route, at: 320, cruise: 9, accel: 1, decel: 1.5 });
sim.addState(movers);
sim.addSystem('buses', movers.system);

const pose = new Float32Array(16 * POSE_STRIDE);
const m = new Float32Array(12);
engine.onExtract((alpha) => {
  const n = movers.extractPose(alpha, pose); // x, z, direction x, direction z, metres along, speed, turn rate, state
  for (let i = 0; i < n; i++) {
    const o = i * POSE_STRIDE;
    mat34RotationY(Math.atan2(pose[o + 2]!, pose[o + 3]!), m); // the mesh's +z turned to the direction of travel
    m[9] = pose[o]!;
    m[10] = groundAt(pose[o]!, pose[o + 1]!);
    m[11] = pose[o + 1]!;
    writeInstance(buses, i, m, 0.8, 0.2, 0.15); // the last numbers reach the shader as i_extra
  }
  buses.count = n;
  buses.dirty = true;
});
```

People with a day of activities are `Agendas` over a `NavGraph`: [Agendas and states](simulation.md#agendas-and-states) has the small case, [Drive entities with agendas](recipes.md#drive-entities-with-agendas) the ride, and [Draw moving copies with instance sets](recipes.md#draw-moving-copies-with-instance-sets) the material the set needs. Many animated figures are better drawn as rigs ([Rigs](rigs.md)). A scripted camera along keyframes is `FreePath` ([Free paths](cameras.md#free-paths)).

**Example.** `outpost` (`src/life/life.ts`: a rover on a loop with a dwell, an astronaut steered along a route; `src/life/rover.ts` writes the records), `rivers` (walkers on footpaths), `minimal-3d` (`src/life.ts`).

**Pitfalls.**

- Read movement only in `onExtract(alpha)`, interpolated between ticks; the simulation never reads the image.
- Movers advance in whole path units and ticks. What you pass and read is metres (paths, navigation) and seconds (agenda times).
- Register every agenda and its activities before the first tick; systems may spawn movers later. Keep state that decides outcomes in the simulation, or `seek` and snapshots break.
- An `InstanceSetLayer` does not cull; keep sets few (one draw per set and pass). Thousands of still copies belong in a `StandingSetLayer` ([Rendering](rendering.md#copies-that-stand)), or, placed by position and turn over a large area, in `InstancedLayer` or `InstanceCellLayer`.
- A clock that jumps (a time slider) is a rebase and a warm-up, not a fast simulation ([A clock that jumps](simulation.md#a-clock-that-jumps)).

## Your own place data

**Goal.** A real or designed place (footprints of houses, roads, stops, timetables) in your game, with none of it in the engine.

**Modules.** Whatever draws it: `gen-arch` for footprints, `gen-mesh` strips for roads and paths, `gen-ground` for surface classes, `sim` agendas for people, the streaming generator for large areas.

1. **Prepare once, offline.** A script in your project reads the source (a GIS export, your editor) and writes a compact file: local metres from an origin you choose, y up, stable ids from the source, and notes on what was assumed. Your application parses its source formats and projects geographic coordinates; the engine does not.
2. **Keep it in your project** (`data/`, `public/`), loaded with `fetch` at the start, or bundled.
3. **Map it to engine data** with small pure functions: footprint → `BuildingSpec` ([Houses from footprints](#houses-from-footprints)), road centre line → `stripMesh` or `buildGroundMarkings` ([Strips along a surface](generators.md#strips-along-a-surface)), land use → a class raster for `groundBake`, stops and doors → `AgendaPlace`s ([Feed agendas from external data](recipes.md#feed-agendas-from-external-data)).
4. **For a streamed area** give the workers an index from tile to features, so a cell asks only what passes through it. The cell stays a pure function of (seed, cell, data). `serveCellGenerator` treats every message as a cell job, so a worker that takes an index serves its jobs itself: its script calls `serveWorker(handler)` of `platform`, the handler stores a message that carries the index, and answers a cell job (`CellJobMessage`: `seed`, `cell`) with `{ value: bytes.buffer, transfer: [bytes.buffer] }` for `bytes = encodeCell(content)` of `world`. 

On the page, `await provider.pool.broadcast({ kind: 'place-index', index })` before the first cell is asked for: a broadcast reaches every worker before any queued job. A plan that workers can build themselves is better shared by key ([next recipe](#plans-shared-across-workers-and-kept-between-visits)).

**Example.** `destruction` (`src/scene.ts`: outlines and recipes as data, turned into specs). The files of a real place belong to your project.

**Pitfalls.**

- Ids from the source, never from array order: a stable id gives the same house the same random details.
- Project to local metres once, in the preparation script; 32-bit floats far from the origin lose precision.
- Snap points to your own graph in the app and record how far each moved.
- Keep a synthetic fallback for when the file is missing, so the game still runs.
- Licences of map data are your project's concern.

## Plans shared across workers and kept between visits

**Goal.** Cell workers that all need the same costly data (a plan of a whole region) get it from one build instead of one per worker, and read it back on the next visit.

1. **Make the plan a pure function of a key** (`region/<seed>/<x>/<y>`), used in three places: the builder worker, the cell workers (as their fallback) and the cell generator, which reads it with `sharedValue(key)`.
2. **Name the keys of a cell**: `(seed, cell) => [planKey(seed, cell)]`, none for cells that do not need it.
3. **Serve the cell workers from a share**: `shareCellKeys(provider, share, keys)`. Ask for plans ahead of need with `share.want(keys)`.
4. **Keep plans and cells between visits** in kept stores whose version names everything that changes the bytes.

<!-- check: wrap -->
```ts
import { KeyedShare, openFileStore } from 'wallhammer-web/platform';
import type { ShareCodec } from 'wallhammer-web/platform';
import { CachedCellProvider } from 'wallhammer-web/world';
import type { CellStore } from 'wallhammer-web/world';
import { WorkerCellProvider, shareCellKeys } from 'wallhammer-web/runtime';
import type { CellId } from 'wallhammer-web/gen-core';
declare function planKey(seed: number, cell: CellId): string;

const seed = 7;
const version = `my-world/plan-2/cells-5/seed-${seed}`;
const plans = openFileStore({ name: 'my-world-plans', version, maxBytes: 64 * 1024 * 1024 });
const cells = openFileStore({ name: 'my-world-cells', version, gzip: true });
const late = (s: typeof cells): CellStore => ({
  get: async (k) => (await s)?.get(k) ?? null,
  put: async (k, b) => void (await (await s)?.put(k, b)),
});
const floats: ShareCodec = {
  encode: (v) => new Uint8Array((v as Float32Array).slice().buffer),
  decode: (b) => new Float32Array(b.slice().buffer),
};

// Both URLs need `workerUrls()` of `wallhammer-web/vite` in the Vite config, or the build ships workers that never start.
const workers = new WorkerCellProvider(new URL('./cell-worker.ts', import.meta.url), seed);
const share = new KeyedShare({ builderUrl: new URL('./plan-builder-worker.ts', import.meta.url), store: late(plans), codec: floats });
shareCellKeys(workers, share, (s, cell) => (cell.level >= 6 ? [planKey(s, cell)] : []));
const provider = new CachedCellProvider(workers, late(cells), version);
```

The builder worker calls `serveShareBuilder(buildPlan)`; the cell worker calls `provideShared(buildPlan)` and `serveCellGenerator(…)` with a generator that reads `sharedValue(planKey(seed, cell))`. See [Shared values across workers](streaming.md#shared-values-across-workers) and [Kept stores](streaming.md#kept-stores).

**Example.** `endless` with `#plans=shared` or `#plans=own` (built by every worker), and `keep=1`: `src/region-plans.ts`, `src/plans-and-keeping.ts`.

**Pitfalls.**

- The share builds a missing key once and hands it to the workers. A cell job that has waited `waitMs` (20,000 ms by default) builds the value in its own worker, so the builder must be pure: one that reads the time, `Math.random` or the page's state gives that worker other bytes.
- A key holds everything the value depends on (the seed, the region, the plan's own version); the store's version holds everything else.
- Keep stores off in scripted runs (pictures, checks): a picture must show what the generator makes now.
- A store is a speed-up only. The browser may have none (a private window) or may clear it: treat a missing entry as a miss.
- `share.forget(key)` drops the page's copy and tells the workers that got it to drop theirs. A running job keeps what it read, and a kept store keeps its entry.

## Things that appear without a jump

**Goal.** Streamed props that do not pop: no visible switch where an archetype changes form, no cut at the end of its reach, no content that shows at once when its cell arrives.

1. **Give the props' material the band.** Its vertex shader includes `DITHER_BAND_VS_GLSL` (`core`) and calls `ditherBandAt(point)` with the copy's base point in render space; its fragment shader includes `DITHER_BAND_FS_GLSL` and calls `ditherFadeBand()` first. The shadow pass gets the same vertex call and `DITHER_BAND_DEPTH_FS`.
2. **Switch the option on**: `fade: {}` in the `StreamedWorld` options.
3. **Wait for quiet** with `world.idle`, or `engine.settle({ worlds: [world] })` when shader compilation also matters, where a script needs a still picture.

The options, the code and the limits: [Things that appear without a jump](streaming.md#things-that-appear-without-a-jump).

**Example.** `endless` with `#fade=1` (`band=0.2`, `bandm=50`, `fadems=800`), and `lodscale=0.1` to bring the form changes of its props near the eye.

**Pitfalls.**

- The point given to `ditherBandAt` must be the same for every vertex of a copy (its base, not the vertex), or the band cuts across a copy.
- Only programs that declare `u_whFade` fade with their cells; a ground without it still swaps at once.
- `settled` is true while cells still fade in or uploads wait; `idle` covers those.

## Glow for lights and signs

**Goal.** Lamps, lit windows, signs and sparks that glow into the dark round them, without a halo on every bright wall.

1. **Switch bloom on** in the renderer options: `bloom: true`, or some of the settings below. It needs a half-float scene target; where the device has none, `renderer.bloom` is `null` and nothing glows.
2. **Give light off where it should glow.** A material includes `<emission>` and adds `emission(c)` to the colour it writes, after `toDisplay` and the fog. Without bloom the same material adds nothing.
3. **Use what is there.** `structureMaterial(dims, { emission: true })` and `massingMaterial(dims, { emission: true })` make lit windows glow when `windowLightSlot()` is registered and its light is on; additive particles that pile up past white glow without any change.
4. **Tune while running** with `engine.setBloom({ radius: 0.05 })`; `engine.renderer.bloom?.stats()` tells the levels, the bytes and whether the last frame added a glow.

| Setting | Default | Meaning |
| --- | --- | --- |
| `strength` | 0.5 | What the glow adds to the picture, 0–8. |
| `threshold` | 1 | The brightness (the largest colour channel as written) above which a pixel glows. |
| `knee` | 0.5 | Width of the soft start above the threshold; 0 is a hard cut. |
| `radius` | 0.03 | How far the glow reaches, as a share of the view's height. |
| `resolution` | 0.5 | The first level's size as a share of the drawing surface's, 0.125–1. |

The end of a sign's fragment shader, with `#include <emission>` among its includes:

```glsl
vec3 c = applyFog(toDisplay(lightOn(normalize(v_normal), 1.0, 1.0) * vec3(0.3)), v_world);
float on = step(0.5, fract(u_time.x * 0.5)); // blinks
o_color = vec4(c + emission(vec3(2.0, 0.4, 0.9) * on), 1.0);
```

**Example.** `fantasy-village` with `#bloom=1&e=1` (evening): `bs=`, `bt=`, `bk=`, `br=`, `bq=` set the options, `B` switches the glow off and on, `__wh.stats().bloom` shows the levels and the bytes.

**Pitfalls.**

- The glow comes only from values above `threshold`. At the default of 1 a material that clamps its colour adds none by itself; a threshold under 1 makes bright walls and the sky glow too.
- Emission is added after the fog: far lamps stay bright through fog. Scale it by the fog yourself if that matters.
- The include `<emission>` is chosen when the renderer is made. Bloom cannot be switched on later; `strength: 0` switches it off for a while (the target stays).
- GPU timings (`measure`) depend on the device and the browser: compare them with whole frames measured by `tools/bench` on the target machine.
- The page's own UI (the DOM over the canvas) does not glow.

## Sound, presses and tweens

**Goal.** What a game page needs beside the picture: sounds without files, buttons that work with keys and several fingers, values that ease.

1. **Sound.** Make one `SoundDesk` per page. `tone` and `noise` are single sounds; `drone` is a held one whose pitch, level and brightness you set every frame; `steps` calls you a little ahead of every step of a rhythm, with the exact time to hand on as `at`.
2. **Presses.** `bindPresses` turns keys and elements into named actions. An action held by a key and a finger at once is released with the last of them.
3. **Tweens.** Advance a `Tweens` with the frame's seconds and keep frames coming while it is `busy`.

<!-- check: wrap -->
```ts
import { Tweens } from 'wallhammer-web/core';
import { SoundDesk, bindPresses } from 'wallhammer-web/platform';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const button: HTMLElement;
declare function openGate(share: number): void;

const sound = new SoundDesk({ volume: 0.8 });
const motor = sound.drone({ partials: [1, 0.6, 0.35, 0.2], noise: 0.15, drive: 0.4 });
const tweens = new Tweens();
const presses = bindPresses({
  keys: { Space: 'open' },
  zones: [{ element: button, action: 'open' }],
  onPress: () => {
    sound.tone({ freq: 440, slideTo: 880, seconds: 0.15 });
    tweens.add({ seconds: 0.6, ease: 'outBack', update: openGate });
    engine.invalidate();
  },
});
const beat = sound.steps(0.125, (step, at) => {
  if (step % 4 === 0) sound.tone({ freq: 90, slideTo: 40, seconds: 0.18, level: 0.4, at, bus: 'music' });
});
beat.start();
engine.onExtract(() => {
  tweens.advance(engine.frameSeconds);
  motor.set(80, presses.has('open') ? 0.2 : 0, 900);
});
engine.animateWhile(() => tweens.busy || presses.has('open'));
```

**Pitfalls.**

- Browsers keep a page silent until its first press. Calls made before it are dropped, not queued; a drone and a step clock begin with it.
- The desk holds every sound while the page is hidden. For a pause menu set `sound.paused`.
- Give an element of `zones` the style `touch-action: none`, or the browser may take the finger for scrolling.
- `dispose` the desk and the presses with the page's engine.

## A picture in the hand

**Goal.** An application for thumbs: big pads that no hand covers the picture with, a tick under the finger, a screen that stays lit, and a frame rate that holds.

1. **Pads.** `TouchDeck` lays out one pad per action. On an upright screen they are a panel at the bottom and the `picture` element ends above it; on a sideways one they lie in the lower corners. A key can press the same action, and `zones` adds elements such as the picture itself.
2. **Cues.** `pad(action).cue = true` lights a pad up when it is time to press; `disabled` greys it out and turns presses away.
3. **Touch.** Give the deck a `Haptics` for a tick with every press. Call `keepAwake()` while something runs and the function it returns when it is over.
4. **Text over the picture.** Write what changes every frame through `liveText`.
5. **Frame rate.** Take the settings of [For a phone](rendering.md#for-a-phone).

**Example.** `movement` (`src/hands.ts`, `src/sounds.ts`) and `neon-city` (`src/craft-input.ts`, `src/sounds.ts`); `#touch=1` shows their pads on a desktop screen.

<!-- check: wrap -->
```ts
import { PixelBudget } from 'wallhammer-web/core';
import { Haptics, TouchDeck, keepAwake, liveText } from 'wallhammer-web/platform';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const stage: HTMLElement, canvas: HTMLCanvasElement, height: HTMLElement;
declare const lift: { up: boolean; heightM: number; moving: boolean };

const deck = new TouchDeck<'up' | 'stop'>({
  stage, picture: canvas, haptics: new Haptics(),
  pads: [{ action: 'stop', label: 'Stop' }, { action: 'up', label: 'Up', span: 1.6, key: 'Space' }],
  keys: { Space: 'up' },
  onPress: (action) => { lift.up = action === 'up'; },
  onRelease: (action) => { if (action === 'up') lift.up = false; },
});
const showHeight = liveText(height);
const budget = new PixelBudget({ steps: [2, 1.6, 1.3, 1, 0.8], start: 1 });
const letSleep = keepAwake();
engine.onExtract(() => {
  deck.pad('stop').disabled = !lift.moving;
  showHeight(`${lift.heightM.toFixed(1)} m`);
  // Only the moving scene tells how many pixels there is time for.
  if (budget.frame(engine.frameSeconds, lift.moving)) engine.setMaxPixelRatio(budget.ratio);
});
addEventListener('pagehide', () => { letSleep(); deck.dispose(); });
```

The look is set with CSS variables on the stage or above it: `--wh-deck-panel`, `--wh-deck-line`, `--wh-pad-fill`, `--wh-pad-line`, `--wh-pad-ink`, `--wh-pad-held`, `--wh-pad-cue`, `--wh-pad-cue-ink`, `--wh-pad-font`, `--wh-pad-radius`, `--wh-pad-gap`, `--wh-pad-height`, `--wh-pad-height-corner` and `--wh-pad-width`. The deck sets `--wh-deck` on the stage to the panel's height (`0px` in the corners), for whatever stands on it.

**Pitfalls.**

- `deck.visible = false` also stops its presses and lets go of what is held.
- A camera that frames for an upright screen should ask `deck.layout`, not the canvas's proportions: above a panel the canvas of a short phone is wider than high.
- Safari on iOS has no vibration for pages, and elsewhere a page vibrates only after the first press. Show with the picture too what the hand is told.
- A container query cannot style the container itself: set the variables on its children.

## A 3D scene as pixel art

**Goal.** A real 3D scene that looks drawn: large even pixels, hard edges, a short palette with a dither, fast enough for a cheap phone.

1. **Pixels.** `bindPixelSize` with 4 to 6 device pixels per drawn pixel, and `samples: 0` ([Whole drawn pixels](rendering.md#whole-drawn-pixels)).
2. **Colours.** `renderer: { present }` with a `PalettePass` ([A pass that shows the picture](rendering.md#a-pass-that-shows-the-picture)).
3. **Surfaces.** `vertexLitMaterial` with a `light` of its own: the colours reach the palette as you picked them, one even tone per face.
4. **Water and effects.** Hard steps instead of soft ramps and noise; `discard` instead of blending. What is finer than a drawn pixel only flickers.
5. **Frame rate.** A `PixelBudget` over `pixelSizeSteps`.

**Example.** `pixel-look`; its hash turns each part off or on (`palette=0`, `k=6`, `dither=0`).

<!-- check: wrap -->
```ts
import { definePalette } from 'wallhammer-web/core';
import { FollowRig } from 'wallhammer-web/camera';
import { bindPixelSize } from 'wallhammer-web/platform';
import { PalettePass } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';
declare const canvas: HTMLCanvasElement; // in a parent with a size of its own and overflow: hidden

const engine = createEngine({
  canvas,
  view: new FollowRig({ fovYDeg: 38, maxDistanceM: 120 }, { state: { pitchDeg: 52, distance: 90 } }),
  palette: definePalette({ sky: '#6fc0cc' }),
  bounds: { min: [-100, 0, -100], max: [100, 20, 100] },
  renderer: { samples: 0, shadows: { kind: 'off' }, present: (device) => new PalettePass(device, { colors: ['#1f4a78', '#29699a', '#6fc0cc', '#6c9a38', '#e6c880'], dither: 0.4 }) },
});
bindPixelSize(canvas, { pixelSize: 5, onRatio: (ratio) => engine.setMaxPixelRatio(ratio) });
```

**Pitfalls.**

- Edges step from pixel to pixel while a perspective camera moves. Holding the camera on the grid of drawn pixels does not cure it: only one distance fits the grid, and the camera's own motion begins to jerk (`#snap=1` in the example shows it). Large plain faces and few thin things help more.
- The dither stands on the screen and faces slide under it. Large areas should have colours of the palette, so that only seams and gradients are dithered.
- Text and buttons belong to the page above the canvas, at the screen's full resolution.

## A map on a phone

**Goal.** A board or a map seen at a slant, moved with fingers, with thousands of things on it, names over places and panels at the edges.

1. **View.** `SteppedOrthoRig` with `zoomRange`; call `advance` in `onInput` and keep the loop alive while it is `moving` ([Motion of the stepped rig](cameras.md#motion-of-the-stepped-rig)).
2. **Fingers.** `bindCameraInput` with `twoFingers`, `zoom: 'smooth'`, `onTap` and, for drawing, a `tool` ([`bindCameraInput`](cameras.md#bindcamerainput)).
3. **Panels.** Set `view.cover` when one opens, then `flyTo` the place it is about.
4. **Surfaces.** `vertexLitMaterial` for everything low-poly, the ground in pieces (`PieceLayer`), what stands in a `StandingSetLayer`, what moves in an `InstanceSetLayer`.
5. **Names and numbers.** `PinnedLabels` over places, `FloatingTexts` for what was just gained.
6. **Frame rate.** `samples: 0`, `PixelBudget` and the rest of [For a phone](rendering.md#for-a-phone).

**Example.** `map` (`src/main.ts`); open it on a phone or with the touch emulation of the browser's tools.

<!-- check: wrap -->
```ts
import type { Vec3 } from 'wallhammer-web/base';
import type { SteppedOrthoRig } from 'wallhammer-web/camera';
import { FloatingTexts, PinnedLabels, bindCameraInput } from 'wallhammer-web/platform';
import { heightPick } from 'wallhammer-web/runtime';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const view: SteppedOrthoRig; // the engine's view
declare const stage: HTMLElement, panel: HTMLElement;
declare const heightAt: (x: number, z: number) => number;
declare const places: { name: string; at: Vec3; size: number }[];
const TOP_M = 40; // no ground is higher

const labels = new PinnedLabels({ stage, view, pointer: 'pass', max: 20 });
const floats = new FloatingTexts({ stage, view });
for (const p of places) {
  labels.add({
    at: p.at, text: p.name, priority: p.size,
    onPress: () => {
      panel.hidden = false;
      view.cover = { left: 0, top: 0, right: 0, bottom: panel.offsetHeight };
      view.flyTo(p.at);
      engine.invalidate();
    },
  });
}

const pick = heightPick(heightAt, { topM: TOP_M });
bindCameraInput(engine.canvas, view, {
  twoFingers: true, zoom: 'smooth', fling: true, turn: 'glide',
  onChange: () => engine.invalidate(),
  onTap: (at) => {
    if (labels.press(at.x, at.y)) return;
    // The ray starts in the plane through the view's centre: further back it is above every hill.
    const backM = (view.height / 2 / view.scale + TOP_M) / Math.sin(view.pitchRad);
    const hit = pick(view.screenRay(at.px, at.py, backM), view.pixelGrowth);
    if (hit) floats.show(hit.world, `${Math.round(hit.world[1])} m`);
    engine.invalidate();
  },
});

engine.onInput(() => void view.advance(engine.frameSeconds));
engine.animateWhile(() => view.moving || floats.moving);
engine.onExtract(() => {
  labels.update();
  floats.update(engine.frameSeconds);
});
```

The look is set with CSS variables on the stage or above it: `--wh-label-ink`, `--wh-label-fill`, `--wh-label-font`, `--wh-label-padding`, `--wh-label-border`, `--wh-label-radius`, `--wh-float-ink`, `--wh-float-font`, `--wh-float-shadow`; `className` adds a class of your own to one label or text.

**More names on a full map.** A label may have an icon and a short form, stand somewhere else, and stay whole at the edge:

<!-- check: wrap -->
```ts
import type { SteppedOrthoRig } from 'wallhammer-web/camera';
import { FloatingTexts, PinnedLabels } from 'wallhammer-web/platform';
declare const view: SteppedOrthoRig;
declare const stage: HTMLElement;
declare const icon: SVGElement;

const labels = new PinnedLabels({ stage, view, pointer: 'pass', keepApart: 'box', edge: 'slide' });
const town = labels.add({ at: [40, 12, 60], text: 'Alderbridge', compact: 'auto', dodge: [[0, -26], [0, 26]], onPress: () => {} });
// Where neither the whole label nor one of the shifts has room, the class `wh-compact` leaves the icon alone.
town.element.prepend(icon);

const floats = new FloatingTexts({ stage, view });
// Three wagons pay within a quarter second: one text, `+$930`.
for (const pay of [310, 310, 310]) floats.show([40, 4, 60], (sum) => `+$${sum}`, { key: 'train 7', amount: pay });
```

With `edge: 'slide'` the CSS variable `--wh-label-tip` on a label says how far its point lies beside its middle, for a tip drawn with `::after`.

**Pitfalls.**

- The stage is a positioned element exactly as large as the canvas: labels are placed from its corner.
- With `pointer: 'own'` (the default) a label is pressed without any code, but a drag or a pinch that begins on it does not reach the canvas. Over a map take `'pass'` and ask `labels.press` in `onTap`.
- Labels that can be pressed keep 44 px apart (`minTouchPx`), so a full map shows fewer of them. Give what matters a higher `priority`. For a denser map take `keepApart: 'box'`: the areas may then overlap and a press goes to the nearer label.
- A label's size is read once after its text changed. After a change of its style or of what you put into its element call `measure()`.
- An open panel that closes changes `cover` and moves nothing; call `flyTo` or `lookAt` when the place should move with it.
- `view.moving` stays true while the view follows something. Where the thing followed often rests, end it with `hold()`.

## Performance and budgets

**Goal.** Know where the frame time goes and keep memory and work within limits you set.

`formatProfile(profileFrame(engine.renderer, engine.view, { frames: 20 }))` of `wallhammer-web/tools` measures per layer and pass on the GPU at hand (the page blocks meanwhile). Cheap numbers every frame: `engine.renderer.lastStats` (triangles, draw calls, shadow triangles, CPU ms), `world.stats()` (cells drawn, uploads and their ms, generate ms, instances) and `engine.device.memory()` (buffers, textures, targets, total bytes).

| Where | Knob | Kind | What it bounds |
| --- | --- | --- | --- |
| `createEngine` | `maxPixelRatio` | Hard limit | Pixels drawn on a high-density screen. |
| `PixelBudget` | `steps`, `start` | Time budget | Pixels, by the measured frame time. |
| `StreamingConfig` | `memoryBudgetBytes` | Budget | Bytes of streamed cells kept, CPU and GPU. With `releaseUploaded` a cell on the GPU counts once. |
| `StreamingConfig` | `maxInFlight` | Hard limit | Cell jobs at once (default 8). |
| `StreamingConfig` | `screenError.maxCells` | Target | Cells the plan wants on the GPU (default no limit). |
| `StreamedWorld` | `uploadMsPerFrame`, `blockingMsPerFrame` | Time budget | Uploads (3 ms) and main-thread generation (6 ms) per frame. At least one piece of work runs, so one job can overrun. |
| `StreamedWorld` | `gpuCeilingBytes` | Target | GPU memory of the device, held through the streamed cells. |
| `ArchDims` | `fieldRoofMaxTriangles` | Budget | Refinement of a `field` roof; the final count can pass it. |
| `TransientLayer` | `maxPieces` (320) | Advisory | `layer.room(now)` tells how many pieces still fit; choose the pieces of a batch by it. |
| `env.day`, `env.time` | `pause()` | | A still scene draws no frames; a running day draws shadows again. |

**Example.** `fantasy-village` (`__wh.profileText()` in the console), `endless` (the overlay shows `world.stats()`).

**Pitfalls.**

- Numbers from a software renderer (headless Chrome in a container) say nothing about a real GPU: profile in a browser on the machine in question ([Tools](tools.md)).
- A layer cost below the profile's `spreadMs` is noise.
- Each `InstanceSetLayer` set and each `MeshLayer` is a draw call per pass: merge static meshes, use instanced layers for many copies, `StandingSetLayer` for thousands that stand.
- Keep main-thread generation slices short (generators that yield, as `plantTreesSteps`); move cell generation to workers.
- Allocation per frame shows as hitches: reuse `out` arrays (`renderPosition(out)`, `extractPose(alpha, out)`).

## Debugging with marks

**Goal.** Point at what looks wrong in a generated world, keep the exact view and a picture, and let an agent work through the list.

Add `marksStore()` of `wallhammer-web/marks-store` to `plugins` in `vite.config.ts`, and in the page, only in the dev server (`import.meta.env.DEV`), call `installEngineMarking(engine, { pick: heightPick(heightAt) })` of `runtime`.

Press N in the page, click the fault, type a note, Enter. Then from a shell, with the dev server running:

```sh
npx wallhammer-marks list --open                       # the open marks and their pictures
npx wallhammer-marks set m0001 --status working --by agent --text "what I am changing"
npx wallhammer-marks set m0001 --status fixed --by agent --text "what changed" --after after.png
```

The store's folder is `.marks/` in Vite's root unless `marksStore({ dir })` or the environment variable `WH_MARKS_DIR` names another; give the command line the same folder with `--dir`.

**Example.** `endless` (`#cam=free`, a `FreeRig` over a height function), `movement` (a `FollowRig` over a collision world), `fantasy-village` (a `PerspectiveOrbitRig`), `planet` (a host of its own), `system` (`engineMarkHost` with its own pick, key `K`).

**Pitfalls.**

- The pick sees only its surface (a height function, a collision world): a mark on a tree or a cloud stores the ground behind it; the note and the picture say what was meant.
- `fixed` needs an after-picture of the same view (open the mark's link from `list --md`); the developer sets `accepted` or `reopened`, never the agent.
- Add the store's folder to `.gitignore`. The page's view hash holds the camera, hour and animation time; state your page keeps elsewhere (a toggled layer, a seed) belongs in the `hash` option, and a clock of the page's own with `clocks: false` too.
- A view other than a `FreeRig`, `FollowRig` or `PerspectiveOrbitRig` needs a `MarkHost` of its own.

All of it: [Marks](marks.md).
