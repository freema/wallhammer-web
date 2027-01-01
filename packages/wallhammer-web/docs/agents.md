# Wallhammer Web for agents

Read this page before writing code on `wallhammer-web`. It maps goals to entries, pages and examples. The documentation ships in the package: in a project it is at `node_modules/wallhammer-web/docs/` and describes the installed version (the repository's `main` may be ahead). Read the [Cookbook](cookbook.md) recipe for your goal next, then the page it links. Never write engine calls from memory: open the page or the type declaration.

## What the engine is

A 3D engine for the browser on plain WebGL2, in strict TypeScript. It loads no images and no model files: generators make every mesh and texture from their input and a seed. One unit is one metre, y is up. It includes a deterministic fixed-step simulation, world streaming, walking and destruction. Content (a place, a game) is yours.

## Rules for code built on it

- **No images, no 3D or graphics library.** Meshes come from `gen-mesh`, the content modules or your own generators; textures from `gen-tex` or a bake (`renderer.bake`).
- **Randomness only from named hash streams.** `streamSeed(worldSeed, 'stones')`, `hashInts`, `rand`, `randRange` of `gen-core`, keyed by integers from the input (a grid cell, an object id), never by a loop counter over output. Never `Math.random`, `Date.now` or `performance.now` in anything that decides content or simulation.
- **Generators are pure.** Input and seed in, plain data out (`MeshData`, `InstanceData`, `CellContent`). No GPU, no DOM, no shared mutable state, no clock. The same generator, inputs and seed give the same data. The renderer uploads (`renderer.createMesh`, `createInstances`).
- **Streamed cells are relative to their origin.** Positions inside a `CellContent` are metres from `shape.origin(cell)`; world positions stay doubles on the CPU. A streamed world shifts the render origin (`world.origin`, `toRender`, `toWorld`): hand the GPU differences, never raw world coordinates far from 0.
- **Neighbouring cells agree on their border.** Compute heights and colours from world coordinates, never from the cell's own index; give objects ids from a hash of (seed, rule, anchor).
- **Simulation only through ticks.** State that decides the outcome lives in the `Simulation` (systems, states, commands); the image reads it in `engine.onExtract((alpha) => { … })`.
- **Your data stays in your project.** Footprints, timetables, UI texts and game rules are fed into the engine as plain arrays. Do not patch `node_modules/wallhammer-web`.
- **Ask for frames.** The loop runs while the simulation, an environment clock (the animation clock runs by default) or an `engine.animateWhile(fn)` condition is active. Otherwise call `engine.invalidate()` after you change something, also when an `animateWhile` condition turns true.

## I want …

Entries are `wallhammer-web/<entry>`.

| Goal | Import from | Read | Example |
| --- | --- | --- | --- |
| A first scene | `wallhammer-web`, `render`, `runtime` | [Getting started](getting-started.md#the-smallest-scene) | `minimal-3d` |
| A world that loads only around the player | `gen-core`, `world`, `runtime` | [Cookbook](cookbook.md#a-world-that-loads-only-around-the-player), [Streaming](streaming.md) | `endless` |
| Terrain with hills | `gen-core`, `gen-mesh` | [Cookbook](cookbook.md#terrain-with-hills), [Generators](generators.md) | `minimal-3d`, `endless` |
| Houses from footprints | `gen-arch` | [Cookbook](cookbook.md#houses-from-footprints) | `destruction` |
| Time of day, weather, seasons | `env`, `runtime`, `gen-ground` | [Cookbook](cookbook.md#time-of-day-weather-and-seasons), [Environment](environment.md) | `planet`, `destruction` |
| A walking figure, follow camera | `world`, `camera`, `platform` | [Cookbook](cookbook.md#a-walking-figure-with-a-follow-camera), [Walking](walking.md) | `movement` |
| A walker that slows uphill | `world` | [Cookbook](cookbook.md#a-walker-that-slows-uphill) | `movement` |
| A body on wheels (also on moving decks, tilted in the air, replayed bit for bit) | `world`, `camera` | [Cookbook](cookbook.md#a-body-on-wheels), [Wheeled body](wheeled.md) | `movement` |
| A body that crawls and glides | `world`, `camera` | [Cookbook](cookbook.md#a-body-that-crawls-and-glides), [Flying body](flying.md) | `movement` |
| A sphere that rolls and bounces, replayed bit for bit | `world` | [Rolling body](rolling.md) | `rolling` |
| A figure carried by another, getting on and off | `motion`, `world` | [Cookbook](cookbook.md#a-body-carried-by-another), [Motion](motion.md) | `movement` |
| Several legs that step | `motion` | [Cookbook](cookbook.md#legs-that-step), [Motion](motion.md) | `movement` |
| One follow camera for a figure, its mount and its car | `camera`, `motion` | [Cookbook](cookbook.md#a-follow-camera-for-a-carried-or-driven-body) | `movement` |
| Walking on a planet | `world`, `camera`, `base` | [Walking](walking.md), [Cameras](cameras.md) | `planet` |
| Solids of streamed cells that block the walker | `base`, `world`, `runtime` | [Walking](walking.md) | `planet` |
| Things you can kick or break | `sim/destruction`, `gen-arch`, `core` | [Cookbook](cookbook.md#things-you-can-kick-or-break), [Destruction](destruction.md) | `destruction` |
| Vehicles and people on schedules | `sim`, `render` | [Cookbook](cookbook.md#vehicles-and-people-on-schedules), [Simulation](simulation.md) | `outpost`, `rivers` |
| Streamed props without popping | `runtime`, `core` | [Cookbook](cookbook.md#things-that-appear-without-a-jump), [Streaming](streaming.md) | `endless` |
| Costly data shared by worker cells; cells kept between visits | `platform`, `runtime`, `world` | [Cookbook](cookbook.md#plans-shared-across-workers-and-kept-between-visits) | `endless` |
| Your own place data | your project | [Cookbook](cookbook.md#your-own-place-data) | `destruction` |
| Glow round lights and signs (bloom) | `render`, `runtime`, `gen-arch` | [Cookbook](cookbook.md#glow-for-lights-and-signs), [Rendering](rendering.md) | `fantasy-village` |
| Illustrated surfaces and ink outlines | `render` | [Stepped lighting](rendering.md#stepped-lighting), [Ink outlines](rendering.md#ink-outlines) | `bellhaven`, `map/#lit=toon` |
| A map or a board for fingers: pinch, taps, labels over places | `camera`, `platform`, `render` | [Cookbook](cookbook.md#a-map-on-a-phone), [Cameras](cameras.md#steppedorthorig) | `map` |
| A 3D scene as pixel art: few whole pixels, a short palette, a dither | `render`, `core`, `platform` | [Cookbook](cookbook.md#a-3d-scene-as-pixel-art), [Rendering](rendering.md#a-pass-that-shows-the-picture) | `pixel-look` |
| Find what is slow | `tools` | [Cookbook](cookbook.md#performance-and-budgets), [Tools](tools.md#frame-profile) | `fantasy-village` |
| Drive a page from a script or an agent | `tools`, `runtime` | [Automation](automation.md) | the example pages |
| Debug a generated world with marks | `runtime`, `marks-store` | [Cookbook](cookbook.md#debugging-with-marks), [Marks](marks.md) | `endless`, `movement` |
| Skeletons, poses, reaching, aiming | `motion` | [Motion](motion.md) | `outpost`, `planet` |
| Animated figures and vehicles as rigs | `render` | [Rigs](rigs.md) | `minimal-3d` |
| A planet, orbits, a system of bodies | `world`, `env`, `core` | [Planet](planet.md), [Frames](frames.md) | `planet`, `system` |
| Plans over a sphere (drainage, routes, sites) | `gen-plan` | [Generators](generators.md) | `rivers`, `system` |
| A material or a layer of your own | `base`, `render` | [Rendering](rendering.md), [Recipes](recipes.md) | any |
| A build that bundles workers handed over by URL | `vite` | [Reference](reference.md) | — |

The examples are in the repository (<https://github.com/freema/wallhammer-web/tree/main/examples>), not in the npm package, and run live at `https://freema.github.io/wallhammer-web/<name>/`. Their `src/main.ts` is the wiring to copy from.

## Entries

- **Not in the root entry** (import each from its own entry): `motion`, `gen-arch`, `gen-ground`, `gen-vegetation`, `gen-plan`, `render`, `sim`, `sim/destruction`, `runtime`, and the Node-only `marks-store` and `vite` (for `vite.config.ts` and the command line, never a page).
- **Layers.** A module imports only lower layers; the content modules have an allowlist of their own. WebGL is only in `gpu`, the DOM only in `platform`. The table and the rules: [Architecture](architecture.md).
- **For a program:** [`entries.json`](entries.json) lists every entry with its layer, its `side` (`pure`: no DOM, no WebGL, runs in plain Node and workers; `render`; `node`: Node only), the modules it loads and its purpose. A layer check of your own can read it.
- **Names:** [Reference](reference.md) groups every export by entry and links the page that explains it. Signatures are in the type declarations.

## Debugging

- **Marks.** Fly or walk to what looks wrong, press N, click, type a note. A mark stores the click, the note and the view, and a point and a picture when there are any. Set-up: `marksStore()` from `wallhammer-web/marks-store` in `vite.config.ts` and `installEngineMarking(engine, { pick })` from `wallhammer-web/runtime` in the page. Then `npx wallhammer-marks list --open` and `npx wallhammer-marks set m0001 --status seen --by agent`. Agents never set `accepted` or `reopened`. All of it: [Marks](marks.md).
- **A page for scripts.** `exposeScriptApi(engine, options)` (`tools`) installs `window.__wh` by default (`name` renames it, `install: false` leaves it off). Call `__wh.help()` first: it lists the members this page has. View members need a supported rig or `applyView`, `setWeather` needs `weathers` ([Automation](automation.md)).
- **What is slow.** `profileFrame(renderer, view)` and `formatProfile` (`tools`) per layer and pass; `renderer.lastStats`; `world.stats()` of a streamed world; `device.memory()` ([Tools](tools.md#frame-profile)).
- **What the data says.** `DataViewLayers` (`tools`) draws ground classes and lines. `collisionLines(world)` returns the solids of a collision world as a line mesh to upload and draw ([Walking](walking.md)).
- **Without a browser.** Generators, `sim`, `world`, `env`, `camera` and the geometry checks of `tools` run in plain Node; `createHeadlessEngine` steps the simulation and the clocks ([Headless](headless.md)).
- **Shaders.** TypeScript checks do not compile GLSL, and the engine checks a program only on its first use. `engine.checkShaders()` (`__wh.shaders()`) returns the first compile or link fault of every live program, with the log and, for compile faults, the source lines; it returns nothing while the context is lost ([The shader check](automation.md#the-shader-check)). The repository's `tools/shot/shader-check.mjs` checks pages from outside ([Tools](tools.md#shader-check)).

## Read next

- [Cookbook](cookbook.md): recipes by goal, each with checked code, the example to open and the pitfalls.
- [Concepts](concepts.md): plain data, determinism, the palette, the Frame block, layers, the frame order, units.
- [Getting started](getting-started.md): the smallest scene.
- [Recipes](recipes.md): extending the engine itself (a layer, a material, a slot, a generator).
