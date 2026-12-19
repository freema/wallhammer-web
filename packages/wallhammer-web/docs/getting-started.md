# Getting started

## Run or install

To use the engine in a project, install the package and import its entries from code built by a bundler such as Vite:

```sh
npm install wallhammer-web
```

To run the examples of the repository, start the `dev` container from the repository root and open http://localhost:5281 (`/` lists the examples, `/<name>/` opens `examples/<name>`; `EXAMPLES_PORT` changes the host port):

```sh
docker compose up -d
docker compose exec -T dev pnpm typecheck   # any workspace command runs like this
```

## The smallest scene

The page needs one `<canvas>` with a CSS size. `createEngine` builds the device, the renderer, the environment, the Frame block and the frame loop; you add layers and start it. Lengths are metres, y is up.

```ts
import { HEIGHT_FIELD_LAYOUT, HeightField, PerspectiveOrbitRig, definePalette, heightFieldMesh, streamSeed, valueNoise2 } from 'wallhammer-web';
import { MeshLayer, litMaterial } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';

// Data: a grid of n × n heights, one every STEP_M metres from (0, 0).
const SIZE_M = 128;
const STEP_M = 2;
const n = SIZE_M / STEP_M + 1;
const seed = streamSeed('demo', 'ground');
const field = HeightField.sample({ stepM: STEP_M, cols: n, rows: n, heightAt: (x, z) => 12 * valueNoise2(x, z, 40, seed) });

// A material: one colour (linear RGB), lit by the sun and the sky.
const GROUND = litMaterial({ name: 'ground', layout: HEIGHT_FIELD_LAYOUT, albedo: [0.45, 0.47, 0.3] });

const engine = createEngine({
  canvas: document.querySelector<HTMLCanvasElement>('canvas')!,
  view: new PerspectiveOrbitRig(
    { fovYDeg: 45, minDistanceM: 20, maxDistanceM: 400 },
    { state: { target: [SIZE_M / 2, 0, SIZE_M / 2], yawDeg: 30, pitchDeg: 30, distance: 180 } },
  ),
  palette: definePalette({ sky: '#8fb2c9' }), // the row `sky` is the background in full daylight
  environment: { mode: 'day', hour: 15 },
  bounds: { min: [0, field.minY - 4, 0], max: [SIZE_M, field.maxY, SIZE_M] },
  orbitControls: true,
});

// Upload through the renderer, add a layer, start the loop.
const material = engine.renderer.material(GROUND);
engine.add(new MeshLayer({ material, mesh: engine.renderer.createMesh(heightFieldMesh(field, field.minY - 4), material) }));
engine.start();
```

You see a green-grey noise hill, 128 m across and up to 12 m high, lit and shadowed by an afternoon sun, from 180 m away. Drag orbits, the wheel zooms.

Pitfalls:

- **Only the background shows.** The scene has no bounds. Give `bounds` (or set `renderer.bounds` later); the shadow map is fitted to them. The renderer warns once in the console when layers exist and bounds were never set. A streamed world sets them itself.
- **The material and the mesh must share a layout.** `litMaterial` takes its attribute locations from `HEIGHT_FIELD_LAYOUT`, the layout `heightFieldMesh` returns.
- **The scene redraws every frame** because the animation clock runs by default. With `environment: { mode: 'day', hour: 15, animate: false }` an idle scene sleeps and redraws on input and resize; call `engine.invalidate()` after you change something yourself.
- **`engine.view` is typed as any rig.** For rig members through `engine.view`, write `createEngine<PerspectiveOrbitRig>({ … })` or keep the rig in a variable.
- **No haze or fog yet.** `litMaterial` supports both; this scene has clear weather and no sky (`sky: true` adds it). A colour by slope is `slopeShadedMaterial` ([Lit materials](rendering.md#lit-materials)).

## Where to look next

- [Concepts](concepts.md): data, determinism, the palette, the frame order, units.
- [Cookbook](cookbook.md): recipes by goal, each with code, the example to open and the pitfalls.
- [Wallhammer Web for agents](agents.md): the rules for code built on the engine and which entry serves which goal.
- [Reference](reference.md): every export, by entry.
- `examples/minimal-3d/src/main.ts`: the same pattern with instancing, an environment slot, the sky and the simulation.
