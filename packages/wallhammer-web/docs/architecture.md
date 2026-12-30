# Architecture

The engine is one npm package, `wallhammer-web`, in `packages/wallhammer-web`. Each module is a folder under `src/` with an `index.ts` and its own entry `wallhammer-web/<module>`; subfolders belong to their module. `sim/destruction` is a folder of `sim` with an entry of its own.

## Layers

A module imports only modules of a **lower** layer, never one of its own layer. The content modules follow an allowlist of their own ([Content modules](#content-modules)). The source of truth is `LAYERS` in `tools/layers/check.ts`; [`entries.json`](entries.json) has the same list for a program, with what each entry loads and whether it is pure. [Reference](reference.md) lists every export.

| Layer | Module | Contents |
| --- | --- | --- |
| 0 | `base` | Vector and matrix math, the `View` contract, the plain-data contracts (`MeshData`, `MaterialDesc`, `BakeDesc`, `EnvSlot`, …), reproducible trigonometry, nested 64-bit frames (`FrameSet`), the record of a mark. |
| 1 | `platform` | The only module with the DOM and the Worker API: canvas size, input, the frame loop, page parameters, workers and values shared across them, byte stores, context loss, the marks panel. |
| 2 | `core` | `Clock`, `FixedSteps`, the palette, orbits as functions of time (`BodySystem`), `AdaptiveLod`, contact marks, and small arithmetic with GLSL twins (fades, the medium below a level, the display grade). |
| 2 | `gen-core` | Hash randomness in named streams, noise, polygon geometry, spatial fields (`HeightField`, …), cell ids and world shapes (`FlatWorld`, the cube sphere), strips, scatter near the viewer, waves, small containers. |
| 2 | `motion` | Skeletons and poses as data, the motion graph, reaches, aimed chains, steps of several legs. |
| 3 | `gen-mesh` | Mesh generators and the mesh builder. |
| 3 | `gen-tex` | Texture generators, value tables, the light horizon, noise volumes on the CPU. |
| 3 | `gen-arch` | Content module: structures from recipes, destructible descriptions, damaged meshes, interiors, rubble and their materials. |
| 3 | `gen-ground` | Content module: the ground bake from surface classes, markings, their materials, the season and snow slots. |
| 3 | `gen-vegetation` | Content module: vegetation placement and meshes, their material, the sway slot. |
| 3 | `gen-plan` | Coarse plans over a sphere or a plane: node grids, drainage, lines, least-cost ways, sites, plots. Not a content module; imports only `base` and `gen-core`. |
| 4 | `gpu` | The only module with WebGL2: `Device`, programs, buffers, textures, meshes, bakes, targets, GPU memory accounting. |
| 5 | `render` | `Renderer`, passes, shadows, the layers, point lights, noise volumes on the GPU, bloom, the palette pass, shader includes, the ready lit materials. |
| 5 | `camera` | The rigs (`SteppedOrthoRig`, `PerspectiveOrbitRig`, `FreeRig`, `FollowRig`, `ChartFollowView`) and keyframed paths. |
| 5 | `env` | `Environment` (clocks, sun, light, weather, wind, clouds), `assembleFrameBlock`, and the sky, atmosphere, cloud and precipitation models on the CPU and in GLSL. |
| 5 | `world` | Picking, the collision world and the bodies over it (`Walker`, `ChartWalker`, `WheeledBody`, `FlyingBody`, `RollingBody`), solids of loaded cells, streaming without the GPU (`StreamingManager`, cell providers, the WHC1 format). |
| 5 | `sim` | Deterministic fixed-step simulation that runs in plain Node; `sim/destruction`. |
| 6 | `runtime` | `createEngine`, `createHeadlessEngine`, the environment link, the sky, atmosphere, cloud and precipitation layers, `StreamedWorld`, marks for the engine's rigs (`installEngineMarking`). |
| 7 | `tools` | Developer aids: the data view, the frame profile, collision wireframes, checks of built geometry, the script interface of a page. |
| 8 | `marks-store` | Node only: the dev-server store of the marks (`marksStore`) and the command-line tool `wallhammer-marks`. Imports only `base` and Node's built-ins. |
| 8 | `vite` | Node only: plugins for a project's `vite.config.ts` (`workerUrls`, `newFiles`). Imports only Node's built-ins. |

**The root entry** `wallhammer-web` re-exports `base`, `platform`, `core`, `gen-core`, `gen-mesh`, `gen-tex`, `gpu`, `camera`, `env`, `world` and `tools`. Import `motion`, `render`, `sim`, `runtime`, `gen-arch`, `gen-ground`, `gen-vegetation`, `gen-plan`, `marks-store` and `vite` from their own entries.

**The Node-only modules** `marks-store` and `vite` are type-checked and built in a program of their own, with Node's types and without the DOM (`tsconfig.node.json`); the rest of the package is built without Node's types. Only they may import Node's built-ins. No engine module imports them, and an example imports them only in its `vite.config.ts`.

## Content modules

`gen-arch`, `gen-ground` and `gen-vegetation` are the only engine modules that may name what they generate.

- Of the engine they import only `base`, `core`, `gen-core`, `gen-mesh` and `gen-tex` (`CONTENT_MAY_IMPORT`; the last two are their own layer). `earcut` is the package's one runtime dependency; the check does not police npm imports.
- They do not import each other, an app or the root entry.
- No other engine module imports them, and the root entry does not re-export them.
- Apps may import them, and so may the examples outside `ENGINE_ONLY_EXAMPLES` (`minimal-3d`, `map`, `endless`, `planet`, `fantasy-village`, `movement`, `outpost`, `pixel-look`, `rivers`, `rolling`, and `examples/shared`). `destruction` and `system` use them. `neon-city` uses none but is not in the enforced set.

The season and snow slots belong to `gen-ground`; the vegetation and structure shaders read them too. An app that draws vegetation registers those two slots together with the sway slot of `gen-vegetation`.

### Subfolder order in `gen-arch`

`structure` <- `interior` <- `damage` <- module root. A file imports only its own subfolder and the ones before it; type imports and re-exports count. The files directly in the module folder (`build.ts`, `index.ts`) rank last and may import every subfolder. The check reads the order from `SUBFOLDER_ORDER`; a new subfolder must be given a place there.

## The engine stays abstract

Outside the content modules the engine must not name a use case. The check flags the exact words of `USE_CASE_WORDS` (`tools/layers/check.ts`: `city`, `building`, `tree`, `road`, `river`, `tower`, `creature` and others, with the plurals the list spells out) in file names, exported identifiers and comments. `window` and `windows` pass in `platform`, where it is the browser global.

Describe an engine feature in neutral terms ("instances", "surface classes", "transient pieces"); the project or a content module gives it meaning.

## What `pnpm check:layers` enforces

`tools/layers/check.ts` walks `packages/wallhammer-web/src`, `examples/*` and, where present, `apps/*`; not `tools/`. Every finding is an error (exit code 1). `--list` also prints every module with its layer.

| Rule | Finding |
| --- | --- |
| `upward` | An engine module imports a higher layer or the root entry. |
| `same-layer` | An engine module other than a content module imports another module of its own layer. |
| `stray-file` | An engine source file sits outside a module folder (only `src/index.ts` may). |
| `unknown-module` | A folder under `src/` is not in `LAYERS`, or an import points to one. |
| `engine-imports-content` | A non-content engine module or the root entry imports a content module, or the engine imports an app. |
| `content-imports-app`, `content-imports-content`, `content-imports-engine` | A content module imports an app, another content module, or an engine module outside its allowlist. |
| `subfolder-order` | In `gen-arch`, a file imports a later subfolder or a root file, or sits in a subfolder the order does not list. |
| `example-imports` | An example imports an app or another example, or an engine-only example imports a content module. An example may import the engine, its own files and `examples/shared`; its `vite.config.ts` may also import from `tools/` by relative path. `examples/shared` imports only the engine without its content modules. |
| `webgl` | WebGL types or calls outside `gpu` (engine and examples). |
| `dom`, `worker` | Browser DOM or the Worker API outside `platform` (engine only; examples own a page). |
| `use-case-word` | A use-case word in a non-content engine module. |
| `sim-headless` | `sim` imports an engine module other than `base`, `core`, `gen-core`. |
| `sim-nondeterministic` | `sim` uses `Math.random`, `Date`, `performance.now` or a transcendental `Math` function (`sin`, `cos`, `atan2`, `exp`, `log`, `pow`, `hypot`, `cbrt` and relatives). |
| `inexact-arithmetic` | A file of `EXACT_ARITHMETIC_FILES` (`base/trig.ts`, `core/fixed-steps.ts`, `world/body.ts`, `world/collide.ts`, `world/rolling.ts`) uses `**`, the clock or a `Math` function that is not exact, or is missing. |
| `node-only` | An engine module outside `NODE_ONLY_MODULES` (`marks-store`, `vite`) imports a Node built-in (`node:*` or a listed bare name); or a Node-only module is imported by another engine module, the root entry, or an example file other than `vite.config.ts`. |

`pnpm check:layers:test` runs the check against a valid and a known-bad fixture in `tools/layers/fixtures`.

### Conventions the check does not enforce

- **No `Math.random` and no wall clock in generators.** Only `sim` is checked. The golden hashes catch a generator that breaks this only if a recipe covers it.
- **Generators never touch the GPU.** Enforced indirectly: generators are below `gpu`.
- **Imports of npm packages.** Unknown bare specifiers are skipped.
- **Apps.** The check reads app files only to find engine code that imports an app; no rule applies to an app's own imports or its use of WebGL and the DOM.

## Workspace layout

```text
packages/wallhammer-web/   the engine: src/<module>/index.ts, docs/
examples/<name>/           example pages; examples/shared/ is code several of them use
tools/                     the checks, the example server, pictures and measurements (see Tools)
```

The checks and their commands are in [Tools](tools.md).
