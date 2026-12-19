# Headless use

Every entry of the package can be imported in plain Node, without a browser or a GPU (the package check does so). What needs a browser fails only when it is used. [`entries.json`](entries.json) gives each entry's `side`: `pure` (no DOM, no WebGL behind it), `render`, or `node`.

Node 22.18 or newer runs the `.ts` sources directly (type stripping).

## What runs in Node

| Module | In Node | Limits |
| --- | --- | --- |
| `base`, `core`, `gen-core`, `motion` | everything | |
| `gen-mesh`, `gen-tex`, `gen-plan`, `gen-arch`, `gen-ground`, `gen-vegetation` | everything | They return data and `BakeDesc`s; running a bake needs the GPU. |
| `env`, `world`, `camera` | everything | Arithmetic only: `Environment`, `assembleFrameBlock`, `StreamingManager`, providers, picking, rigs. |
| `sim`, `sim/destruction` | everything | Of the engine, `sim` imports only `base`, `core`, `gen-core` (layer check). |
| `runtime` | `createHeadlessEngine`, `WorldRegistry` | `createEngine` needs a canvas; `StreamedWorld` and the layers need a renderer. |
| `platform` | `openMemoryStore`, `provideShared`, `sharedValue`, `pageParams`, `KeyedShare` with a `build` callback | `WorkerPool` (and `KeyedShare` with `builderUrl`) needs a global `Worker`; the rest needs the DOM. |
| `tools` | `meshSoundness`, `compareMeshSilhouettes`, `floatingParts`, `meshParts`, `routeClearance`, `collisionLines`, `formatProfile` | `DataViewLayers` and `profileFrame` need a renderer; `exposeScriptApi` needs an engine and a page. |
| `render` | `cullInstances`, `litMaterial` and the other functions that return descriptions | `Renderer` needs a device. |
| `gpu` | import only | A `Device` needs a WebGL2 context. |
| `marks-store`, `vite` | Node only | For a Vite config or the command line, never a page. |

## `createHeadlessEngine`

The engine without canvas and GPU: `step(seconds)` runs the input hooks, the simulation's ticks, the environment clocks and the extraction hooks, and returns the ticks run. It draws nothing and has no loop of its own.

```ts
import { createHeadlessEngine } from 'wallhammer-web/runtime';

const engine = createHeadlessEngine({ sim: { seed: 'test', hz: 20 }, environment: { animate: false } });
for (let i = 0; i < 20; i++) engine.step(0.05); // one tick each
console.log(engine.sim.tick, engine.sim.stateHash());
engine.dispose();
```

- Options: `sim` (`SimulationOptions` or a `Simulation`; `hz` defaults to 20) and `environment` (`EnvironmentConfig` or an `Environment`).
- Members: `sim`, `env`, `archetypes`, `frameSeconds`, `onInput`, `onExtract`, `system`, `animateWhile`, `command`, `step`, `extract`, `setTime`, `setTimeOfDay`, `dispose`. `Engine` has the same members; its `step` also draws.
- `onInput`, `onExtract`, `system` and `animateWhile` return a remover. A removed hook is gone from the next pass over its list.
- One `step` runs at most `sim.maxTicksPerFrame` ticks (default 8) and drops the whole ticks beyond that, so feed long spans in several steps.

## What needs a GPU

- Any image, including bakes (`renderer.bake`).
- Shader compile and link errors: type checks and golden hashes do not compile GLSL. Use the [shader check](tools.md#shader-check).
- Drawing the shadow map, uploading culled instances, the data view. Their arithmetic (shadow fitting, `cullInstances`) runs on the CPU.

To check those, open the page or take a [screenshot](tools.md#screenshots).
