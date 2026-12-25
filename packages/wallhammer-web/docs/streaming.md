# World streaming

Streaming loads and unloads cells of a quadtree around the viewer. It is split by layer:

| Part | Entry | Needs a GPU |
| --- | --- | --- |
| Cell ids, `FlatWorld`, `CellContent` | `wallhammer-web/gen-core` | no |
| `StreamingManager`, providers, the WHC1 cell format, `SphereWorld` | `wallhammer-web/world` | no |
| `WorkerCellProvider`, `serveCellGenerator`, `viewTickets`, `viewerTickets`, `preloadTickets` | `wallhammer-web/runtime` | no |
| `StreamedWorld` (a `Layer`) | `wallhammer-web/runtime` | yes (a `Renderer`) |

The working example is `examples/endless` (flat world, and `sphere.html` for a sphere). Its golden scenarios are in `tools/golden/`; the scenarios of the manager alone are in `tools/golden/engine/`.

<!-- check: wrap -->
```ts
import { FACE_FLAT, FlatWorld } from 'wallhammer-web/gen-core';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import type { Material, Renderer } from 'wallhammer-web/render';
import { GeneratorCellProvider } from 'wallhammer-web/world';
import { StreamedWorld, viewTickets } from 'wallhammer-web/runtime';
declare const renderer: Renderer;
declare const terrain: Material;
declare function generateCell(seed: number, cell: CellId): CellContent;

const world = new StreamedWorld({
  renderer,
  config: { shape: new FlatWorld(), face: FACE_FLAT },
  provider: new GeneratorCellProvider(7, generateCell),
  materials: { terrain }, // the names used by CellContent.meshes and by archetypes
  onActivity: () => {
    // ask for another frame here (engine.invalidate())
  },
});
renderer.add(world);

// Every frame, before rendering: where the viewer is, in world metres (doubles).
const eye: [number, number, number] = [0, 300, 0];
world.setFocus([eye[0], 0, eye[2]]);
world.setEye(eye);
world.setTickets(viewTickets(eye, 300, [0, -1]));
```

## Cells

A `CellId` is `{ face, level, x, y }`. The flat world uses `FACE_FLAT` (7). A root cell at level 0 is `FLAT_ROOT_EDGE_M` (65,536 m) wide and each level halves the edge. `LEVEL` names three levels (`region` 4, `district` 6, `cell` 8).

The manager asks the `WorldShape` every question of place (`cellsNear`, `distanceM`, `center`, `upAt`, `children`, `parent`, `edgeM`), so it works on any shape. `shapeHash(shape)` turns the shape's `hashKey` into a 32-bit number.

A cell's content is plain data. Positions inside a cell are relative to the cell origin, which keeps 32-bit floats exact far from the world origin.

```ts
import type { CellContent } from 'wallhammer-web/gen-core';

const empty = (c: CellContent['cell']): CellContent => ({
  cell: c,
  domainVersion: 1, // bump when the generator's output changes on purpose
  bounds: { min: [0, 0, 0], max: [1, 1, 1] }, // relative to the cell origin, metres
  meshes: [], // { material: name, mesh: MeshData }, relative to the cell origin
  instances: [], // { archetype: name, data: InstanceData, ids: Uint32Array of [high, low] pairs }
  // Optional: shapeHash: shapeHash(shape), the shape the cell was built for
  // Optional: error: 0.4, metres between this cell's surface and the one its children would show
});
```

## Generators and providers

A `CellGenerator` is `(seed, cell) => CellContent`. It must be pure, and neighbouring cells must agree on their shared border. A generator that also takes edits is an `EditableCellGenerator` (see [Edits and refresh](#edits-and-refresh)).

A `CellProvider` delivers content: `{ name, blocking, request(cell, signal) }`. `request` resolves to a `CellResult` (`content`, `bytes` or `null`, `origin`, optional `ms`) and rejects with an error named `AbortError` when the signal fires first.

| Provider | Entry | `blocking` | Source |
| --- | --- | --- | --- |
| `GeneratorCellProvider(seed, gen, edits?)` | `world` | true | Runs the generator on the calling thread, within `blockingMsPerFrame`. `generateNow(cell)` and `bytes(cell)` serve tools. Its results have `bytes: null`. |
| `WorkerCellProvider(url, seed, size?, edits?)` | `runtime` | false | Runs the generator in a pool of module workers. The worker script calls `serveCellGenerator(gen)`. `provider.pool` is the `WorkerPool`. |
| `FileCellProvider(baseUrl, fetch, { shapeHash? })` | `world` | false | Reads `<base>/<face>/<level>/<x>/<y>.whc` (`cellFilePath`). Pass `fetchBytes` of `platform` in the browser. |
| `CachedCellProvider(inner, store, version, edits?)` | `world` | false | Keeps the cells of another provider in a store ([A cache in the browser's storage](#a-cache-in-the-browsers-storage)). |

To write a provider of your own see [Add a streamed cell provider](recipes.md#add-a-streamed-cell-provider).

**Pool size.** The default size of a `WorkerPool` is `max(1, min(4, hardwareThreads() − 1))`. More workers are not always faster: a generator that memoises per worker warms its cache once in every worker. Measure `world.stats().generateMsAvg`, the time to a settled cover and `provider.pool.threads`.

**Broadcast.** `WorkerPool.broadcast(message)` sends a structured copy to every live worker, ahead of the jobs still queued, and resolves when all have answered. `serveCellGenerator` takes every message for a cell job, so cell workers that need common data use a keyed share ([Shared values across workers](#shared-values-across-workers)).

### Cell files

`encodeCell` and `decodeCell` convert content to and from the WHC1 binary format. The payloads are copied as they lie in memory, so the format requires a little-endian host. To compare a file with a generated cell, compare the file provider's `result.bytes` with `generator.bytes(cell)`.

| Format | Constant | Written when |
| --- | --- | --- |
| 3 | `CELL_FORMAT_VERSION_GRID` | Any mesh declares `gridTopology`. |
| 2 | `CELL_FORMAT_VERSION_SHAPED` | Otherwise, when the cell states `shapeHash` or `error`. |
| 1 | `CELL_FORMAT_VERSION` | Otherwise. |

`decodeCell` reads all three and rejects a truncated file in every format.

**Declared grids (format 3).** A `CellMesh` whose indices are those of a regular grid of quads may say so in `gridTopology` (`GridTopology`: `quads`, `skirt`, and two optional bit masks with one bit per quad in row order: `diagonals`, set where a quad is cut a–d instead of b–c, and `keep`, clear where a quad and its skirt segment are left out). The file then holds the grid word and the masks in place of the index list.

- `encodeCell` throws when the declaration does not match the mesh (topology, primitive, vertex bytes, index width or count); when the index lists have the same shape, the error names the first index that differs.
- `decodeCell` makes the same indices again, of the same width. It also checks the declared mesh structure, reserved fields, mask padding and trailing bytes. It does not check explicit indices against the vertex count.
- `decodeCell(bytes, { maxGridIndices })` limits the indices made per declared grid (default `CELL_GRID_MAX_INDICES`, 2²⁴). It is not a limit for the whole cell.
- `spherePatchMesh` declares its grid with `declareGridTopology: true` (`patch.gridTopology`). `filterGridQuads(mesh, topology, keep)` drops quads of a declared mesh and returns `{ mesh, gridTopology }`.

**Shape hash.** It keeps cells of different shapes apart (another radius, another root edge):

- `cellFilePath(cell, shapeHash)` puts the hash in front of the path: `s<8 hex digits>/<face>/<level>/<x>/<y>.whc`.
- `FileCellProvider` with the `shapeHash` option reads from that folder and rejects a file whose hash is missing or different.
- `StreamedWorld` checks the hash only when the content states one, and refuses a cell built for another shape (`stats().shapeMismatches`; the job counts as failed).

### Workers in a Vite build

A worker script is named by its URL, `new URL('./cell-worker.ts', import.meta.url)`, and handed to the engine (`WorkerCellProvider`, `WorkerPool`, `KeyedShare.builderUrl`), which starts a module worker. Vite bundles a worker only when that URL stands directly inside `new Worker(…)`: the dev server works, and the build ships a worker that never starts. The package's build plugin rewrites every such URL to the bundled worker's:

<!-- check: skip -->
```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { workerUrls } from 'wallhammer-web/vite';

export default defineConfig({ plugins: [workerUrls()], worker: { format: 'es' } });
```

- `wallhammer-web/vite` is Node only (a config imports it, never a page) and does not depend on Vite.
- Without the plugin, import each URL yourself: `import cellWorkerUrl from './cell-worker.ts?worker&url'` and pass `new URL(cellWorkerUrl, import.meta.url)`.
- After a build, check that every worker is a file of its own in the output's `assets/`.
- The same entry has `newFiles({ enabled?, dirs?, watch?, intervalMs? })` for a dev server whose file events do not arrive (a folder mounted into a container on macOS).

### Baking cells to files

The endless example bakes cells and verifies them, inside the `dev` container:

```sh
docker compose exec -T dev sh -c 'cd /app/examples/endless && pnpm bake'
docker compose exec -T dev sh -c 'cd /app/examples/endless && pnpm verify'
```

`bake` writes into `examples/endless/public/cells/`. Open the example with `#src=files` to read them.

## The manager

`StreamingManager(options)` decides which cells are wanted. It does no I/O. `StreamedWorld` runs it for you; to run it yourself, each frame:

1. `update(tickets)` returns `StreamingActions`.
2. Run the actions and report back.
3. Read `state(cell)`, `drawn()`, `wanted()`, `settled`, `stale`, `prefetched` and `counters()`.

| Action | Type | What to do | Report back |
| --- | --- | --- | --- |
| `requests` | `CellRequest[]` | Start these jobs. | `complete(req, cpuBytes, errorM?)` or `fail(req)` |
| `cancels` | `CellRequest[]` | Abort these jobs; their results are dropped anyway. | nothing |
| `uploads` | `CellId[]` | Cells that are MESHED and wanted on the GPU, most urgent first. Upload within your budget. | `resident(cell, gpuBytes)` |
| `releases` | `CellId[]` | Delete the GPU data; the cell falls back to MESHED. | nothing |
| `evictions` | `CellId[]` | Forget the cell, CPU data included. | nothing |

A cell is MESHED when its content is loaded on the CPU and RESIDENT when it is also on the GPU. A *wanted* cell is one the plan asks for, including a parent hidden by its children. The *drawn* cover (`drawn()`) is a subset: a split cell is replaced by its children only when all four are RESIDENT. After `complete` the manager reports `stale`: run another `update`.

**Tickets.** A `Ticket` is a point of interest:

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | string | required | Stable name; tickets are processed in the order of their ids. |
| `kind` | `'player' \| 'predict' \| 'camera' \| 'travel' \| 'tool'` | required | A label. |
| `center` | `WorldPos` | required | World metres, doubles. |
| `altitude` | number, m | 0 | Height above the ground, combined with the distance along the surface. |
| `base` | number, levels | required | Added to the ticket level: 0 for the viewer, 1 for a predicted point (tighter rings). |
| `dir` | `[x, z]` or `[x, y, z]` | unset | Cells in front of it are fetched first. Two numbers on a flat world, three for a world direction. |
| `pixelsPerRadian` | number | the config's | Screen-space error only. |
| `preload` | boolean | false | See [Preloading along a coming path](#preloading-along-a-coming-path). |

The *ticket level* of a cell is `base + sqrt(distanceM² + altitude²) / edgeM`; a cell's level is the lowest among the tickets. `viewTickets(eye, altitude, forward, velocity?, lookAheadS?)` makes the usual set on a flat world and `viewerTickets({ eye, altitude, forward, velocity?, lookAheadS?, pixelsPerRadian? })` does the same with world directions for any shape. Both always return a camera ticket (`base` 0, altitude clamped to at least 0); above 0.5 m/s they add a predicted ticket `lookAheadS` (default 2 s) ahead, with `base` 1 and no `preload` flag.

**Configuration.** Only `shape` is required; every other field of `StreamingConfig` left out is that of `DEFAULT_STREAMING`. `manager.config` is the merged copy: change it there after the first step and call `invalidate()`.

| Field | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `shape` | `WorldShape` | required | The world shape. |
| `face` | face number | unset | Only cells of this face are streamed. Unset: every face the shape reports near a ticket. |
| `rootLevel`, `leafLevel` | level | 4, 8 | Coarsest and finest level streamed. |
| `rootRange` | ticket level | 2 | Roots are wanted while their ticket level is at most this. |
| `splitLevel` | ticket level | 1 | A cell is replaced by its children while its ticket level is at most this (without `screenError`). |
| `prefetch` | ticket level | 0.5 | Children of cells within `splitLevel + prefetch` are fetched to the CPU ahead of need. 0: none. |
| `hysteresis` | ticket level | 0.75 | A cell keeps its GPU data while its parent is within `splitLevel + hysteresis`. |
| `maxInFlight` | jobs | 8 | Most requests in flight at once. |
| `memoryBudgetBytes` | bytes | 128 MiB | CPU and GPU bytes the cells may hold together. |
| `preloadBudgetBytes` | bytes | unset | Room of their own for cells only preload tickets ask for. |
| `releaseUploaded` | boolean | false | [Giving up the CPU copy](#giving-up-the-cpu-copy) of a cell's meshes once they are on the GPU. |
| `screenError` | `ScreenErrorConfig` | unset | [Selection by screen-space error](#selection-by-screen-space-error). |
| `gpuBudgetBytes` | bytes | unset | [A ceiling of GPU memory](#a-ceiling-of-gpu-memory). |
| `replan` | `'changed' \| 'always'` | `'changed'` | When a step plans (below). |
| `ticketMoveM` | m | 0 | Tickets that moved at most this far count as unchanged. |

**Order of jobs.** Refreshes come first, then cells whose place has no cover. Within the rest, selection by screen-space error prefers cells in front of a ticket's `dir`, then the lower ticket level. `manager.preferRootChildren` (a callback `(split, wanted) => keys | null`) names wanted first-level children to request first.

### Steps that change nothing

With `replan: 'changed'` a step skips its plan and returns empty actions when nothing changed since the last planned step: the tickets are equal by value, no call changed a cell, `gpuReserveBytes` is the same and no retry falls due.

- `manager.invalidate()` makes the next step plan. Call it after a change of the config or of what `eligible` answers.
- `planPasses()` returns `{ planned, skipped }`. `replan: 'always'` plans every step, for comparisons.
- With `ticketMoveM` the plan lags the viewer by up to that distance; the blend between levels follows the newest tickets all the same.

**Cost of a step that plans.** A moving viewer plans every step. The manager keeps its records in cell order as cells come and go (no copy and sort of every record per step) and finds the jobs in flight, the candidates, the refreshes and the uploads in one pass over them; what a step decides, and in which order, is the same. The rest of a plan is the selection itself (`screenError`: the walk down the quadtree) and the drawn cover.

## Selection by screen-space error

Off by default. With `screenError` in the config the split distance follows from the screen instead of `splitLevel`:

| `ScreenErrorConfig` | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `maxErrorPx` | px | required | The error left on the screen at full detail. A budget that lowers the detail leaves more. |
| `errorPerEdge` | share of the edge | required | Error of a cell. For a grid of n quads per edge use `1 / (8 · n)`. |
| `minErrorPerEdge` | share of the edge | 0 | A measured error never counts as less than this. |
| `pixelsPerRadian` | px/rad | required | For tickets that do not state their own: `pixelsPerRadian(viewportHeightPx, fovYRad)`. |
| `maxCells` | cells | unset | Budget of cells wanted on the GPU at once. |

A cell is split while its ticket level is at most `manager.splitDistance(ticket)` = `errorPerEdge × pixelsPerRadian ÷ maxErrorPx × detail`, in cell edges. `prefetch` and `hysteresis` keep their share of that distance.

- **Loaded parents only.** The manager never asks for a cell whose parent is not loaded.
- **Measured error.** A cell that reports `CellContent.error` smaller than `errorPerEdge × edge` is split nearer in proportion. With error 0 and no `minErrorPerEdge` the threshold is 0, which only a ticket at level 0 reaches. A generator whose cells carry content the error does not measure (instances that appear at finer levels) should report the full error for those cells.
- **Preload tickets.** A ticket with `preload: true` fetches the cells it would split and keeps them on the CPU; they are drawn once another ticket wants them. Its roots are wanted as for any ticket, and it shares the budgets below. Without `screenError` a preload ticket is an ordinary ticket.

A complete configuration is in the sample of [A sphere world](#a-sphere-world).

## Budgets

| Limit | Counts | Over it |
| --- | --- | --- |
| `memoryBudgetBytes` (128 MiB) | CPU data of every tracked cell plus the GPU buffers of resident ones. | Cells nobody wants are forgotten first, then cells kept only by hysteresis, then cells fetched ahead. Wanted cells are never forgotten. |
| `preloadBudgetBytes` (unset) | CPU bytes, kept GPU bytes and the estimates of jobs in flight of cells only preload tickets ask for. | Those cells are not fetched. |
| `screenError.maxCells` (unset) | Cells wanted on the GPU. | The detail is lowered. |
| `gpuBudgetBytes` / `gpuCeilingBytes` (unset) | GPU bytes. | Cells leave the GPU, uploads wait, and with `screenError` the detail is lowered. |

- **Fetching ahead.** A cell fetched only ahead of need (`prefetch`, or a preload ticket) is requested only while it fits beside what wanted and prefetched cells hold and what the jobs in flight will bring. Cells left out do not count as `queued` and keep `prefetched` false.
- **Lowering the detail** (screen-space error only). When the plan does not fit `maxCells`, the memory budget or the GPU room, the split distance shrinks in steps of 2^−¼ (about 16 % each), several in one update if needed, down to 1/16. It comes back one step (about 19 %) when the finer plan would use at most 85 % of each budget. `counters().detail` is the share in use. All blend ranges change with it in the same frame.
- **Roots are exempt.** The wanted roots can exceed every budget, so a budget never makes a hole.
- **Without `preloadBudgetBytes`** preloaded cells share `memoryBudgetBytes` with the plan and count in the fit that lowers the detail. With it they are counted apart, so a second place of up to that size is held ready beside the place in view.

### Giving up the CPU copy

By default a cell on the GPU keeps its CPU data, so it can return to the GPU without a new job, and it counts in `memoryBudgetBytes` twice. With `releaseUploaded: true` in the config, `StreamedWorld` drops the meshes right after the upload. It keeps the instances (copied out of the cell's buffer), which `streamSolids` reads:

- **Budget.** The meshes of a cell on the GPU count once. Where cells are mostly meshes the same budget holds about twice as many, so with `screenError` the detail is lowered later. Cells fetched ahead still wait on the CPU and count as before.
- **Price.** A cell that leaves the GPU is forgotten and requested from the provider again when it is wanted again: after a turn back beyond `hysteresis`, when the GPU ceiling takes it, and after a lost graphics context. A provider that keeps its cells (`CachedCellProvider`) makes that cheap.
- **Listeners.** `onResident` and `listen` still hand over the content at the upload; a listener that keeps the reference keeps the memory. `forEachResident` gives cells whose `meshes` are empty: a follower that reads meshes must be added before the first step.
- **With `contextRecovery`** the device keeps every uploaded array for a lost context. Nothing would be freed, so `StreamedWorld` leaves the option off.

Compare the two in the planet example: `#membudget=48` and `#membudget=48&release=1`.

### A ceiling of GPU memory

`StreamedWorldOptions.gpuCeilingBytes` (off by default) targets everything the device tracks, not only the cells.  The manager alone takes the same limit as `StreamingConfig.gpuBudgetBytes`.

- Over the ceiling, resident cells that are not wanted on the GPU leave first, the one wanted longest ago first; then wanted cells from the least urgent. A released cell keeps its CPU data and comes back without a new job; a refreshing one is forgotten.
- Cells not wanted on the GPU also leave when the waiting uploads would not fit beside them.
- An upload that does not fit waits, and the resident cover stays drawn in its place (normally a coarser ancestor).
- Wanted roots never leave. Their size is the floor of what the ceiling can reach.
- Copies uploaded ahead of need count against the ceiling only with `uploadAheadBudgetBytes`.
- Targets that grow with the screen take room from the cells: set the ceiling for the largest screen you expect.

`world.manager.gpuPressure()` returns `{ released, deferred }`.

## `StreamedWorld`

`StreamedWorld` runs the manager, starts the jobs, uploads cells within a time budget and draws them. It is a `Layer`; the sample at the top of the page shows the calls of a frame.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `renderer`, `config`, `provider`, `materials` | | required | `config` is a `StreamingOptions`; `materials` are by the names cells use. |
| `archetypes` | `Record<string, StreamArchetype>` | none | Shapes drawn many times, by the names instance batches use. |
| `originGridM` | m | 1024 | Grid the render origin snaps to. |
| `originAxes` | `'horizontal' \| 'all'` | `'horizontal'` | Axes on which the origin follows the focus. |
| `uploadMsPerFrame` | ms | 3 | Upload time per frame. |
| `blockingMsPerFrame` | ms | 6 | Generation time per frame for blocking providers. |
| `uploadAhead`, `uploadAheadBudgetBytes` | boolean, bytes | false, unset | [Preloading](#preloading-along-a-coming-path). |
| `onActivity` | `() => void` | none | Streaming work wants another frame. |
| `now` | `() => ms` | `performance.now` | Clock of the budgets and the retry waits. |
| `fadeNow` | `() => ms` | `now` | Clock of the fades only. |
| `morph` | boolean | false | [Blending between levels](#blending-between-levels). |
| `horizon` | `{ center, radiusM }` | unset | Horizon culling on [a sphere](#a-sphere-world). |
| `textures`, `materialUniforms` | by material name | `{}` | Also fields of the world; change them at any time. `world.uniforms` is set for every material. |
| `materialOrder` | `Record<string, number>` | all 0 | Draw order of the materials. |
| `gpuCeilingBytes` | bytes | unset | [A ceiling of GPU memory](#a-ceiling-of-gpu-memory). |
| `onResident`, `onReleased` | callbacks | none | Resident cells (below). |
| `onCellError`, `retry` | | | [Failed cell jobs](#failed-cell-jobs). |
| `fade`, `fadingMaterials` | | unset | [Things that appear without a jump](#things-that-appear-without-a-jump). |

**Time budgets are soft.** One waiting blocking job and one wanted upload start in every frame even when the budget is spent, and a refresh swaps its GPU data when its result is accepted.

**Render origin.** Render space is shifted: the origin snaps to `originGridM` near the focus (`setFocus`). Convert with `toRender` and `toWorld`. Shaders of streamed materials read `u_cellOffset` (vec3, cell origin minus render origin) and may read `u_cellLevel` (float). Cell origins and the eye stay doubles on the CPU.

**What a draw sets.** In every pass the world puts each material's program in use once and sets the uniforms of a cell (`u_cellOffset`, `u_cellLevel`, with `morph` `u_cellMorph`, with `fade` `u_whFade`) once per cell and program, before the cell's first draw with it, not before every mesh and batch; `u_whFadeBand` is set per draw. A program shared by two materials gets them again at the second material's turn. The material names are put in draw order (`materialDrawOrder`) when the world is made, and again when a cell brings a material not met before.

With `originAxes: 'all'` the origin follows the height of the focus too, so the numbers the GPU sees stay small at any height (a 32-bit float 400 km up has steps of 3 cm). `world.origin[1]` may then be non-zero: subtract it from heights handed to anything that works in render space (a view target, the fog layer, the cloud height). Clouds, fog and sky shift slightly when the origin is rebased.

Layers of your own keep positions in doubles and hand the GPU `toRenderSpace(position, world.origin)` (module `base`). A `FreeRig` takes the same origin (`rig.origin`). `snapRenderOrigin` is the grid rule itself, for a renderer without a streamed world (set `renderer.worldOrigin` to the same origin).

**Archetypes.** The meshes of an archetype's levels are uploaded once, the first time a cell uses it, and shared by every cell; a cell uploads only its instance data. They stay cached until `reupload()` or `dispose()`; meshes first uploaded for a copy ahead of need under `uploadAheadBudgetBytes` can be released sooner. The cells' GPU bytes do not include them, but `Device.memory()` does. `lods[i].mesh` may be a getter that builds the mesh on its first read: the world reads an archetype's meshes only when a cell that places it is costed for an upload or uploaded, so an archetype no cell places costs nothing. The getter must return the same data on every read: the meshes are read again while an upload waits, after a lost context and after a dropped upload ahead of need. This holds wherever archetypes are registered, `engine.archetypes` included.

Every material and archetype a cell names must be registered before that cell's first upload, uploads ahead of need included; a missing one throws.

**Placements of one registered mesh.** A cell can place one mesh many times with a full affine transform: give the batch the 16 floats of the instance-set record (`INSTANCE_SET_LAYOUT` of `render`), with the translation relative to the cell origin, and read it with `INSTANCE_SET_GLSL` (`instancePoint(a_pos) + u_cellOffset`, `instanceNormal(a_normal)`). Grow the cell's bounds by the transformed corners of the mesh's box. A mirrored transform reverses the winding: draw both faces or keep mirrored placements in an archetype of their own. See [Draw moving copies with instance sets](recipes.md#draw-moving-copies-with-instance-sets) and `examples/endless/src/placements.ts`.

**Draw order of the materials.** In every pass the world draws material after material, by ascending `materialOrder` (`{ glow: 10 }`; a material not named takes 0) and by name among equal values. Values must be finite numbers (the constructor throws otherwise). Each material draws with its own `state` on top of the pass's base state.

**Following the resident cells.** `onResident(cell, meshes, content)` and `onReleased(cell)` follow the cells the manager holds resident. `world.listen({ resident?, released? })` adds a listener and returns the function that removes it; `world.forEachResident((cell, content) => …)` visits the cells resident now, so a listener added late catches up.

- A refreshed cell arrives again with its new content; `reupload()` releases all and they arrive again.
- A cell uploaded ahead of need is announced when it is promoted to resident, not when it reaches the GPU.
- With `fade`, `released` can come before the GPU data is deleted.

### Solids of resident cells

`streamSolids(world, index, { level })` (in `runtime`) keeps a `SolidIndex` (in `world`) in step with the resident cells of one level: those resident now at once, later ones as they arrive, and a released cell's solids leave. It returns the function that ends the link.

It follows exactly that level, not the drawn cover. Choose the coarsest level whose cells hold every instance that should be solid near the viewer. While a cell of that level is not resident (its finer or coarser relatives are drawn in its place), its instances are not solid. What the index answers and how a `SolidFeed` puts the solids into a collision world is in [Solids of streamed cells](walking.md#solids-of-streamed-cells).

<!-- check: wrap -->
```ts
import type { InstanceSolid } from 'wallhammer-web/base';
import type { StreamedWorld } from 'wallhammer-web/runtime';
import { streamSolids } from 'wallhammer-web/runtime';
import { SolidIndex, SphereWorld } from 'wallhammer-web/world';
declare const world: StreamedWorld;
declare const shape: SphereWorld;
declare const solids: Record<string, InstanceSolid>; // per archetype: where its records keep position, radius, height

const index = new SolidIndex({ solids, shape, center: shape.centerM });
const stop = streamSolids(world, index, { level: 10 });
// later: stop(); index.clear();
```

### Readiness

| Property | True when | What may still be outstanding |
| --- | --- | --- |
| `settled` | Every wanted cell is resident and current, no upload waits and the draw list is complete. | Cells fetched ahead, fades. A wanted cell that keeps failing keeps it false. |
| `preloaded` | `settled`, `manager.prefetched`, and no upload ahead of need that fits is waiting. | Cells counted in `stats().aheadDeferred`. |
| `busy` | A job runs or waits for a slot, a result or an upload waits, the plan is stale or a refresh is pending. | A failing cell waiting for its retry does not count. |
| `fading` | A fade runs. | |
| `idle` | `settled && !busy && !fading`: nothing will change the picture by itself. | |
| `stalled` | Not settled only because of failing cells that are wanted now. | Wait for `settled \|\| stalled`, then read `stats().failures`. |

`preloaded` can be false for several frames while a loaded cell may still make the plan want more. `stats()` adds counts and timings to the manager's `counters()`.

**Upload times.** `stats().uploadMs` and `uploads` are the frame's; `uploadMsAvg` averages one cell's upload; `uploadCellMsLast` is the last cell's and `uploadCellMsMax` the longest since the start (wanted cells, cells uploaded ahead of need and swaps of refreshed cells alike). A frame uploads at least one cell, and a cell is uploaded whole, so one cell much larger than the rest makes a frame over `uploadMsPerFrame`: `uploadCellMsMax` names that cost.

## Registering a procedural shape

`engine.archetypes.register` makes a `StreamArchetype` of two levels from one generator. Write a `StreamArchetype` by hand for other level counts or explicit distances. The registry belongs to one engine, a headless engine included.

```ts
import type { MeshData } from 'wallhammer-web/base';
import type { Engine, StreamedWorldOptions } from 'wallhammer-web/runtime';

declare const engine: Engine;
declare function generateOak(seed: number, detail: 0 | 1): MeshData;

engine.archetypes.register({
  id: 'oak-tree',
  generate: (seed, detail) => generateOak(seed, detail),
  extent: { radiusM: 8, heightM: 24 },
  preserveSilhouette: true,
  importance: 0.8,
});
const tree = engine.archetypes.archetype('oak-tree', { seed: 7, material: 'prop', detailPixels: 32 });
const instanceOptions: Pick<StreamedWorldOptions, 'archetypes'> = { archetypes: { tree } };
```

| `register` field | Type | Default | Meaning and rejected values |
| --- | --- | --- | --- |
| `id` | string | required | Local to the registry. Empty or registered twice throws. |
| `generate(seed, detail)` | `=> MeshData` | required | `detail` 0 is fine, 1 coarse. An empty mesh throws in `archetype`. |
| `extent` | `{ radiusM, heightM }`, m | required | An envelope of both variants after scaling. Positive and finite. |
| `importance` | number | 1 | Multiplies the projected size only. Positive and finite. |
| `preserveSilhouette` | boolean | false | The last level has no distance cutoff. Any `maxDistanceM` beside it throws. |
| `maxDistanceM` | m | required without `preserveSilhouette` | Beyond it nothing is drawn. Positive, finite and beyond the split. |

| `archetype` option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `seed` | number | required | Finite. Handed to `generate`. |
| `material` | string | required | A material of the streamed world that reads both meshes and the instance records. |
| `detailPixels` | px | required | Projected size at the split between the two levels. |
| `referencePixelsPerRadian` | px/rad | 1000 | The projection the split is written at. |
| `onDrawLevel(level)` | callback | none | Reports each level submitted in the colour pass. |

The split distance is `max(2 × radiusM, heightM) × importance × referencePixelsPerRadian ÷ detailPixels`: 24 × 0.8 × 1000 ÷ 32 = 600 m in the sample. It must be positive and inside the visibility limit.

- `archetype` generates both meshes on every call. Call it once per shared shape and reuse the result; to vary the geometry, bind another seed to another batch key.
- The cell provider still chooses positions, transforms, ids, collision data and cell bounds. Its batches use the key of the `archetypes` record (`tree`), not the registry id.
- Registration does not expand cell bounds or measure the mesh.
- With `preserveSilhouette` the last level is drawn while its cell is resident and drawn; culling and eviction still apply.

## Projected instance levels

An archetype with `referencePixelsPerRadian` has its interior distances rescaled to the view of every frame. The world takes the projection from the frame's view (`1 / view.pixelGrowth`); there is nothing to supply, and a resize or a change of the lens is followed.

- All interior `maxDistanceM` values are multiplied by one factor, `live projection ÷ reference`, capped at `(1 + last ÷ lastSplit) / 2`: the last split reaches at most half way from where it is written to the visibility limit, or at most `lastSplitCapM` metres where the archetype gives one. The registry gives one, from the recipe alone (the split at 1000 px/rad), so its `referencePixelsPerRadian` changes no picture. The last distance is never scaled.
- Without `referencePixelsPerRadian`, under an orthographic view and before the first frame, the distances stay as written.
- Selection is by cell, from the cell's distance. Colour, fade bands and shadows use the same ranges.
- `world.instanceRanges(name)` returns the distances in use now, one per level.
- `world.setInstanceLod(name, index)` forces one zero-based level up to the visibility limit; `null` resumes automatic selection. An unknown archetype throws an `Error`, an invalid level a `RangeError`.
- `onDrawLevel` runs in the draw loop: keep it small.

**Groups of your own.** For an independently generated group keep one `AdaptiveLod` of `wallhammer-web/core` per identity and call `update({ radiusM, distanceM, viewportHeightPx, fovYRad, childrenReady })`. A field of view outside (0, π), or a viewport height that is negative or not finite, throws. An orthographic view has no field of view: skip the call for it (`view.pixelGrowth === 0`) and keep the cover drawn. Schedule missing work while `wantsDetail` is true, and draw the resident parent until `update` returns true.

For a fixed group of mesh layers use `new MeshLodGroup(proxy, children, lod)` of `wallhammer-web/render`:

- Add the layers to the renderer and give every child the same visible passes as the proxy. The group takes over the child pass masks; only the proxy keeps its shadow pass.
- In a frame hook (`renderer.onBeforeFrame`) call `group.update({ radiusM, distanceM, viewportHeightPx: view.height, fovYRad })`, also when the camera is still. It switches all visible passes together once every child has a mesh and its programs have completed.
- Set an evicted child's mesh to null before updating. You own upload scheduling and disposal; `group.readyCount` and `group.pendingPrograms` tell the progress.

`examples/minimal-3d/src/towers.ts` exercises a held child, reversal and eviction.

## Blending between levels

Off by default. The blend has three parts:

1. **The generator** builds the cell with `cellMorphMesh` (module `gen-mesh`). Every vertex also carries the distance to the surface of the cell one level coarser, and that surface's normal and colour (`CELL_MORPH_LAYOUT`, locations `CELL_MORPH_ATTRIBS`). The coarser surface is the cell's own grid thinned by two. The result also gives `error` for `CellContent.error`.
2. **The material** pastes `CELL_MORPH_GLSL` into its vertex shaders (colour and shadow) and moves each vertex by `cellMorph(p)`: 0 is the cell's own shape, 1 the coarser one.
3. **`StreamedWorld`** gets `morph: true`. It sets `u_morphEye` (vec4), `u_morphUp` (vec3) and per cell `u_cellMorph` (vec2), and redraws shadows when the viewer has moved far enough to change the blend.

The generator is that of [A world that loads only around the player](cookbook.md#a-world-that-loads-only-around-the-player) with `cellMorphMesh` in place of `cellSurfaceMesh` (the same options), and the content also states `error: s.error` and `shapeHash: shapeHash(shape)`.

```glsl
// vertex shader of 'terrain', after CELL_MORPH_GLSL
vec3 p = a_pos + u_cellOffset;
float m = cellMorph(p);
p += u_morphUp * (a_coarseShift * m);
v_normal = mix(a_normal.xyz, a_coarseNormal.xyz, m);
v_color = mix(a_color, a_coarseColor, m);
```

`manager.morphRange(level)` returns `{ startM, endM }`, measured from the viewer (the ticket with the lowest `base` among those without `preload`), or `null` when there is nothing to blend into. A cell is in its own shape nearer than `startM` and in its parent's from `endM`, where the parent stops being split.

- **Split distance under 2.02 edges.** The blend is squeezed into the last 15 % of the way and small steps remain, which the skirt covers.
- **A parent with a smaller measured error** is split nearer, where its children have already left its shape: a step of up to `maxErrorPx`. Report the full error (`errorPerEdge × edge`) for cells that must not show it.
- **A second ticket** that splits cells away from the viewer puts cells on the screen in their parent's plain shape. Mark the predicted ticket: `tickets.map((t) => (t.kind === 'predict' ? { ...t, preload: true } : t))`.
- **Colours.** `colorAt` must give a vertex the same colour at every level (from the position and height, not from the normal of that level).
- **Instances** follow the surface when each carries the shift of its base point as an instance attribute and adds `u_morphUp * (shift * cellMorph(base))` (`PROP_MORPH_LAYOUT` in the endless example, `#lod=smooth`).

`HeightField.coarseSurface(cols, rows, values, n)` is the building block: the surface a grid thinned to every n-th vertex would draw. `n` must be at least 1 and divide both `cols − 1` and `rows − 1`, or it throws.

## Preloading along a coming path

When the viewer's path is known ahead (a scripted camera), load the cells before it gets there. `preloadTickets(poses, prefix?)` turns coming poses (`PreloadPose`: `eye`, `altitude`, optional `forward` and `pixelsPerRadian`) into one `preload` ticket per pose, kind `'travel'`, `base` 0, with stable ids `preload-000`, `preload-001`, …. Hand them to `setTickets` with the viewer's own tickets and wait for `world.preloaded`.

<!-- check: wrap -->
```ts
import { newFreePose } from 'wallhammer-web/camera';
import type { FreePath } from 'wallhammer-web/camera';
import type { StreamedWorld } from 'wallhammer-web/runtime';
import { preloadTickets, viewerTickets } from 'wallhammer-web/runtime';
declare const world: StreamedWorld;
declare const path: FreePath;
declare const heightAbove: (p: readonly [number, number, number]) => number;

const pose = newFreePose(); // one pose, reused every frame
function frame(seconds: number): void {
  const now = path.sample(seconds, pose);
  const ahead = path.ahead(seconds + 1, 6, 1.5).map((p) => ({ eye: p.eye, altitude: heightAbove(p.eye), forward: p.forward }));
  world.setTickets([...viewerTickets({ eye: now.eye, altitude: heightAbove(now.eye), forward: now.forward }), ...preloadTickets(ahead)]);
}
```

- **Where the cells wait.** With selection by screen-space error, the cells only preload tickets ask for stay MESHED on the CPU and are uploaded, within `uploadMsPerFrame`, once a ticket without `preload` wants them. With `splitLevel` selection a preload ticket counts as any ticket: its cells are drawn and `settled` waits for them.
- **`uploadAhead: true`** also uploads the cells fetched ahead of need, in what the wanted uploads leave of `uploadMsPerFrame`. They wait on the GPU undrawn and are drawn in the step a ticket wants them, so a cut to a preloaded place shows it complete in its first frame. Without a byte budget their GPU bytes stay outside `memoryBudgetBytes` and the GPU ceiling.
- **`uploadAheadBudgetBytes`** (a non-negative safe integer, or a `RangeError`) caps those copies and keeps them within the room a GPU ceiling leaves. `stats().aheadGpuBytes` and `stats().aheadDeferred` exist only with it. Cells counted in `aheadDeferred` did not fit and do not hold `preloaded` back: check it before a cut.
- **Room.** A cell the memory budget forgot keeps `preloaded` false: give `memoryBudgetBytes` room for the poses, or set `preloadBudgetBytes`.
- **How many poses.** Every pose adds ticket comparisons to a plan. A handful is enough: one every second or two of the path, a few seconds ahead, and the first pose after a cut. `FreePath.ahead` of `wallhammer-web/camera` gives them ([Cameras](cameras.md)).

## Things that appear without a jump

The option `fade` blends three jumps (an archetype's change of form at a `maxDistanceM`, a cell that joins the drawn cover, a parent swapped for its children) by a screen-door dither for the materials that opt in. The shader side is in [A dither for streamed content](rendering.md#a-dither-for-streamed-content).

| `fade` option | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `bandM` | m | unset | Width of the band at every `maxDistanceM`. Overrides `bandShare`. 0: every copy switches on its own at the distance (the smallest band that fits). |
| `bandShare` | share of the distance | 0.1 | Width of the band. |
| `durationMs` | ms | 400 | Time a cell takes to come in or go out. 0: cells join and leave at once and only the bands remain. |
| `maxLeavingBytes` | bytes | 64 MiB | GPU bytes of released cells kept drawn while they go out. Over it the cells that left first are deleted at once. |
| `shadow` | `'dither' \| 'step' \| 'auto'` | `'auto'` | The shadow pass (below). |

**Shader contract.** A program takes the timed fade when `u_whFade` is an active uniform, and the bands when `u_whFadeBand` is (it then also reads `u_whFadeEye`); a declaration the compiler removed does not count. Other programs are drawn as without the option. `fadingMaterials` (by material name) names a second material that draws only what fades in the frame; the material of that name then draws everything else and needs no dither. The second material gets the uniforms and textures of the name and must have the same attribute locations (the world throws otherwise). A fragment shader that discards can lose early depth rejection: measure on the target GPU before you split a material in two.

<!-- check: wrap -->
```ts
import { DITHER_BAND_DEPTH_FS, DITHER_BAND_FS_GLSL, DITHER_BAND_VS_GLSL } from 'wallhammer-web/core';
import type { MaterialDesc } from 'wallhammer-web/base';
import type { StreamedWorldOptions } from 'wallhammer-web/runtime';
import { StreamedWorld } from 'wallhammer-web/runtime';
declare const options: StreamedWorldOptions;
declare const propDesc: MaterialDesc; // both vertex shaders have i_base and u_cellOffset
declare const propDepthVs: string;

const MAIN = 'void main() {';
const put = (src: string, glsl: string, call: string): string => {
  if (!src.includes(MAIN)) throw new Error(`shader has no "${MAIN}"`);
  return src.replace(MAIN, `${glsl}\n${MAIN}\n  ${call}`);
};
const vs = (src: string): string => put(src, DITHER_BAND_VS_GLSL, 'ditherBandAt(i_base.xyz + u_cellOffset);');
const color = propDesc.passes.color!;
if (typeof color === 'string') throw new Error('the colour pass needs its own program');
const fadingProp: MaterialDesc = {
  ...propDesc,
  name: 'prop-fade',
  passes: { color: { vs: vs(color.vs), fs: put(color.fs, DITHER_BAND_FS_GLSL, 'ditherFadeBand();') }, shadow: { vs: vs(propDepthVs), fs: DITHER_BAND_DEPTH_FS } },
};
const world = new StreamedWorld({
  ...options,
  fadingMaterials: { prop: options.renderer.material(fadingProp) }, // options.materials.prop draws what is whole
  fade: { bandShare: 0.1, durationMs: 400 },
});
const quiet = (): boolean => world.idle;
```

- **Bands.** A form change is centred on its distance; the last form's end lies before it. Bands are narrowed where neighbouring distances leave no room. The share is measured per copy from its base point, so each pixel shows exactly one of the two forms. A batch draws every form whose span its cell's near and far distance meet, so a band adds draws.
- **Cells.** A parent and its children share one transition with complementary pixels.  Cells going out draw only the materials that take the fade; a mesh that does not take it swaps at once.
- **Frames.** While anything fades, `onActivity` is called on every step. `world.fading` tells whether a fade runs; `finishFades()` ends them all at once.
- **Shadows.** `'dither'` draws the same pattern into the shadow map; it is stable where the map's texels are fixed to the world (kept maps, `ShadowOptions.reuse`, or an area mode). `'step'` switches each shadow whole, half way through a fade and at the middle of a band. `'auto'` picks `'dither'` with kept maps or an area mode, otherwise `'step'`.

`stats().fade` (only with the option) has `incoming`, `outgoing`, `outgoingBytes`, `bandBatches`, `bandDraws`, `outgoingDraws`, `fadingDraws` (only with `fadingMaterials`) and `shadow`. The endless example shows it with `#fade=1` (`band=`, `bandm=`, `fadems=`, `fadeprog=split`).

## A sphere world

`SphereWorld(radiusM, centerM?)` (module `world`) is a second `WorldShape`: a cube whose six faces are each a quadtree, projected onto a sphere.

- **Cells.** `face` is the face of the cube: 0 +x, 1 −x, 2 +y, 3 −y, 4 +z, 5 −z. Level 0 is a whole face. The grid is spaced evenly in angle, so cells of one level differ in area by a factor of up to √2. `neighbours(cell)` crosses the edges of the cube.
- **Points.** Positions are world metres in doubles. `center(cell)` is the middle of the cell on the base sphere and is the cell origin; cell data are relative to it with the world's axes.
- **Up and noise.** `upAt(p)` points away from the centre. `noiseDomain(p)` is the point of the base sphere under `p`, relative to the centre: sample `valueNoise3` / `fractalNoise3` there and the content has no seam and no pole. `altitude(p)` is the height above the base sphere; `atHeight(p, heightM)` is the point that high above it.
- **Shape hash.** `hashKey` holds the radius and the centre.

**Cells of a sphere.** `spherePatchMesh` (module `gen-core`) builds one cell: a grid of `quads × quads`, every vertex at the base radius plus `heightAt(x, y, z)` of its point of the base sphere. Heights and colours must be functions of that point alone; then neighbours agree on their border. The mesh carries the shape of the cell one level coarser (`a_coarseShift`, `a_coarseNormal`, `a_coarseColor`) and a skirt. `spherePatchRadius` tells where a direction meets the triangles of a level: stand instances there.

<!-- check: wrap -->
```ts
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { fractalNoise3, shapeHash, spherePatchMesh } from 'wallhammer-web/gen-core';
import type { Material, Renderer } from 'wallhammer-web/render';
import { StreamedWorld } from 'wallhammer-web/runtime';
import { GeneratorCellProvider, SphereWorld } from 'wallhammer-web/world';
declare const renderer: Renderer; // made with depth: 'reversed', radialUp: shape.radial
declare const terrain: Material; // uses SPHERE_PATCH_GLSL

const shape = new SphereWorld(100_000);
const QUADS = 32;
const heightAt = (x: number, y: number, z: number): number => 3000 * fractalNoise3(x, y, z, { cellM: 20_000, octaves: 5 }, 7); // never negative

function generateCell(seed: number, cell: CellId): CellContent {
  const patch = spherePatchMesh({ radiusM: shape.radiusM, face: cell.face, level: cell.level, x: cell.x, y: cell.y, quads: QUADS, heightAt, skirtDepth: shape.edgeM(cell.level) * 0.004 });
  return { cell, domainVersion: 1, bounds: patch.bounds, meshes: [{ material: 'terrain', mesh: patch.mesh }], instances: [], shapeHash: shapeHash(shape), error: patch.error };
}
const world = new StreamedWorld({
  renderer,
  // No `face`: all six are streamed. rootRange Infinity keeps the far side covered by its coarsest cells.
  config: { shape, rootLevel: 0, leafLevel: 11, rootRange: Infinity, prefetch: 0.2, hysteresis: 0.3, screenError: { errorPerEdge: 1 / (8 * QUADS), minErrorPerEdge: 1 / (32 * QUADS), maxErrorPx: 2, maxCells: 900, pixelsPerRadian: 1158 } },
  provider: new GeneratorCellProvider(7, generateCell),
  originAxes: 'all',
  morph: true,
  horizon: { center: shape.centerM, radiusM: shape.radiusM - 2 * shape.facetDropM(0, QUADS) }, // lowest height 0
  materials: { terrain },
});
```

Use selection by screen-space error: the error of a cell includes the bulge of the sphere, so a far view settles on a few coarse cells. Every frame set the focus, the eye and `viewerTickets` with `altitude` above the terrain. The complete page (camera, engine, input) is `examples/endless/src/sphere-main.ts`; the example `examples/planet` adds the atmosphere ([The planet example](planet.md)).

**Shaders.** A renderer made with `radialUp` gives every shader `localUp(p)`, `localHeight(p)` and `localFrame(p)` ([Local up](rendering.md#local-up)). The vertex shader pastes `SPHERE_PATCH_GLSL` after `#include <header>`:

```glsl
vec3 p = a_pos + u_cellOffset;
float m = spherePatchMorph(p);                       // 0 own shape, 1 the parent's
p += localUp(p) * (a_coarseShift * m);
v_normal = mix(a_normal.xyz, a_coarseNormal.xyz, m); // world axes
// an upright instance: its axes are the local frame of its base point
vec3 world = base + localFrame(base) * (a_pos * scale);
```

**Layouts.** The layout follows from `normalEncoding`, `coverAt` and `extraAt` together. Each optional channel adds 8 bytes per vertex (4 of its own and 4 of the coarser level's copy):

| Channels | `'xyz16'` (default) | Stride | `'oct16'` | Stride |
| --- | --- | --- | --- | --- |
| none | `SPHERE_PATCH_LAYOUT` | 40 | `SPHERE_PATCH_OCT_LAYOUT` | 36 |
| `coverAt` | `SPHERE_PATCH_COVER_LAYOUT` | 48 | `SPHERE_PATCH_OCT_COVER_LAYOUT` | 44 |
| `extraAt` | `SPHERE_PATCH_EXTRA_LAYOUT` | 48 | `SPHERE_PATCH_OCT_EXTRA_LAYOUT` | 44 |
| both | `SPHERE_PATCH_COVER_EXTRA_LAYOUT` | 56 | `SPHERE_PATCH_OCT_COVER_EXTRA_LAYOUT` | 52 |

The attribute locations have the same names with `_ATTRIBS`. With `'oct16'` each normal is an octahedral code of two signed 16-bit numbers; a shader decodes it with `SPHERE_PATCH_OCT_GLSL` (`spherePatchOctDecode`) before it blends the two, and `sphereGroundVs({ normals: 'oct16' })` of `env` does that for the ground. `pnpm check:mesh` accepts an angular error below 0.01° on its sample of directions.

**Horizon culling.** `horizon` names the centre and radius of a sphere that hides what lies behind it. A cell of the current view is skipped when even its highest point is below that sphere's horizon as seen from the eye (`stats().horizonCulled`); the shadow pass and cells going out in a fade are not culled this way. The radius must lie under everything drawn: under the lowest height of the content and under the flat triangles of the coarsest cells, which sag below their vertices by up to `facetDropM(level, quads)`.

Limits of the sphere shape:

- **Precision.** Positions inside a cell are 32-bit floats relative to the middle of the cell, so the step depends on the cell's size and the height: 3,000 m from the cell origin neighbouring floats are about 0.24 mm apart; across a whole face of a 100 km sphere about 8 mm.
- **Blending** assumes one viewer, as on the flat world.
- **Shadows.** The shadow modes `'snapped'` and `'cascades'` and the light horizon assume a flat ground along y. Use the default mode with a bounded `shadows.distanceM` (the endless sphere page uses 4,000 m on its 100 km sphere).
- **Environment.** There is one sun direction for the whole world, computed for a site with up along +y, and the `sky` include and the sky layer assume up along +y. The atmosphere lifts these for a sphere ([The atmosphere](rendering.md#the-atmosphere)).

## Content beyond its levels

When a generator emits instances only in fine cells, the surface farther away has to look the way they did. The engine gives the generic parts:

- **A baked cover per vertex.** `SpherePatchOptions.coverAt(x, y, z, height)` returns RGBA bytes for a surface point: rgb what the content there looks like from afar (also where the share is 0), a the share of the surface it hides. Use the rule that places the objects, as a function of the point alone. The mesh gains `a_cover` and `a_coarseCover`.
- **The fade.** `coverFade(objectLevel, cellLevel, morph)` (`core`, also `COVER_FADE_GLSL`) is the share of the far look for a cell: 0 in cells finer than `objectLevel` (the coarsest level that holds the objects), 1 in coarser ones, and the cell's own blend factor on `objectLevel` itself. It needs `morph: true`.
- **The objects leave one by one.** `coverKeep(fade, order)` is the size of one object at that share, for a number `order` in 0–1 fixed per object. Use it in the colour and in the shadow program.

```glsl
// surface, vertex shader (after SPHERE_PATCH_GLSL and COVER_FADE_GLSL)
float m = spherePatchMorph(p);
v_cover = mix(a_cover, a_coarseCover, m);
v_cover.a *= coverFade(u_coverLevel, u_cellLevel, m);
// surface, fragment shader
albedo = mix(albedo, v_cover.rgb, v_cover.a);
// objects, vertex shader of the colour and the shadow program
float fade = coverFade(u_coverLevel, u_cellLevel, spherePatchMorph(base));
vec3 world = base + axes * (a_pos * scale * coverKeep(fade, order));
```

`u_coverLevel` is the content's own uniform (set it through `StreamedWorld.uniforms`). The cover exists on the sphere patch only, and its share does not follow the angle of view. The endless sphere page shows it with `#cover=1`.

**Extra bytes.** `SpherePatchOptions.extraAt(x, y, z, height)` returns four bytes the content gives a meaning, a function of the point alone, for example the skyline code of `horizonCodeAt` ([The plan of a sphere](generators.md#gen-plan-the-plan-of-a-sphere)). The mesh gains `a_extra` and `a_coarseExtra`: blend them with the same factor as the height. The ground's vertex shaders of `env` hand the channel on as `v_extra` ([The ground of a sphere from patch cells](rendering.md#the-ground-of-a-sphere-from-patch-cells)).

**A category in the extra bytes.** The coarse copy is a blend, so an id would show a mix of two ids. `coarseExtra: 'nearest'` gives a vertex off the parent's vertices the bytes of the nearer end of the parent's edge (or diagonal) it lies on; on a tie the larger value. Between vertices the rasteriser still interpolates: declare the varying `flat` where an id must stay whole.

**The diagonal of each quad.** `split: 'shorter'` cuts every quad along the diagonal whose two ends differ less in height (b–c on a tie) instead of always b–c (`'fixed'`, the default). The rule is the pure `spherePatchSplitsAD(split, ra, rb, rc, rd)` on the corners' distances from the centre. Pass the same `split` to `spherePatchRadius` and to `sphereStripSurface`.

**Weights over a quad.** `quadWeights(ad, u, v, out?)` gives the weights of a quad's corners a (i, j), b (i + 1, j), c (i, j + 1), d (i + 1, j + 1) at a point of the triangle that holds it, and `quadValue(ad, u, v, a, b, c, d)` interpolates four corner values with them, in grid coordinates. `spherePatchRadius` meets the flat triangle along a line from the centre, which is a different number between the vertices.

Narrow, long content (a strip along a broken line) is a second mesh of the cells it passes, at every level, rather than colour in the surface: see [Strips along a surface](generators.md#strips-along-a-surface).

## Packed meshes

`packMesh(mesh, frame, options?)` (module `gen-mesh`) stores positions as signed 16-bit steps from the cell's corner instead of three floats, and loose triangles as indexed ones. It takes any mesh whose layout has `a_pos` as three floats, in world metres; everything else in a vertex is copied byte for byte.

| | Step | Range |
| --- | --- | --- |
| Horizontal | edge ÷ 16,384 (`PACK_STEPS_PER_EDGE`): 1.6 cm for a 256 m cell | −2 edges to just under +2 edges from the cell's corner |
| Vertical | `stepY`, the same for the whole world; step 0 is at `heightOrigin` | with 1/64 m: −512 m to +511.98 m from `heightOrigin` |

- `packFrame(edgeM, origin, heightOrigin, stepY)` makes the frame of a cell; `packUniform(rootEdgeM, stepY, heightOrigin)` the uniform `u_pack`.
- A mesh without indices is indexed: equal packed vertices are stored once, in the order of their first use. With `spans` (ascending vertex boundaries) vertices are merged only inside a span, so each span is one run of vertices that can be overwritten in a cell's vertex buffer alone.
- A mesh with indices keeps its vertices and their order. Indices are 16-bit when there are at most 65,536 vertices.
- `packed.clamped` counts coordinates that lay outside the range and were moved to its border, up to three per vertex. It should be 0.

`packedMaterial(desc)` returns the material for such meshes. Every vertex shader of `desc` must contain the exact text `in vec3 a_pos;` followed by a line break, or it throws; a `'depth'` pass becomes a depth program that unpacks too. The unpacking reads `u_pack` and the per-cell `u_cellLevel` and `u_cellOffset`. A shader that itself declares exactly `uniform vec3 u_cellOffset;` is taken to add the offset itself: its `a_pos` stays relative to the cell.

<!-- check: wrap -->
```ts
import type { MaterialDesc, MeshData } from 'wallhammer-web/base';
import { FlatWorld } from 'wallhammer-web/gen-core';
import type { CellId } from 'wallhammer-web/gen-core';
import { packFrame, packMesh, packUniform, packedMaterial } from 'wallhammer-web/gen-mesh';

declare const shape: FlatWorld;
declare const cell: CellId;
declare const mesh: MeshData; // positions in world metres, `a_pos` as three floats
declare const desc: MaterialDesc; // its vertex shaders have the line `in vec3 a_pos;`
const STEP_Y = 1 / 64;
const HEIGHT_ORIGIN = 300;

// In the generator: positions become steps from the cell's corner.
const packed = packMesh(mesh, packFrame(shape.edgeM(cell.level), shape.origin(cell), HEIGHT_ORIGIN, STEP_Y));
if (packed.clamped > 0) throw new Error('positions outside the packed range');
// On the page: the same material reading the packed position, and the uniform it needs.
const material = packedMaterial(desc);
const uniforms = { u_pack: packUniform(shape.rootEdgeM, STEP_Y, HEIGHT_ORIGIN) };
```

### A surface within a tolerance

`bisectSurface(heights, options)` (module `gen-mesh`) turns a square grid of heights into a packed mesh (`BISECT_SURFACE_LAYOUT`). The square is two right triangles, and a triangle is cut in two at the middle of its long edge while the grid differs from it by more than `toleranceM` inside. The tolerance steers the subdivision before packing; the heights are then rounded to `stepY`, so it is not a bound on the final mesh and not a least triangle count. The result reports `triangles` of `gridTriangles`.

| Option | Unit | Meaning |
| --- | --- | --- |
| `quads` | | Quads along one side: a power of two from 2 to 256. |
| `edgeM` | m | Edge of the square. |
| `toleranceM` | m | Largest height difference that does not split a triangle. 0 drops only grid points that lie exactly on the mesh without them. |
| `stepY`, `heightOrigin` | m | As `packFrame`. |
| `skirtM` | m | Depth of the skirt on every outer edge. 0: no skirt. |
| `cuts?` | m or `null` per side | Low x, high x, low z, high z. A height makes that side a cut through the ground, down to that height (rounded to `stepY`, never above the surface). `null`: an ordinary skirt. |
| `clip?` | m, `[minX, minZ, maxX, maxZ]` | The part of the square that exists, from its corner. Vertices outside move onto its border and triangles left without area are dropped; give grid points outside the height of the border point they move to. |

`heights` is a `Float32Array` of exactly `(quads + 3)²` samples: sample (i, j) lies at `((i − 1) × edgeM ÷ quads, (j − 1) × edgeM ÷ quads)`, with one extra sample all round, used for normals only. Neighbouring cells may be cut differently along their shared edge; the skirt hides the gap. Draw the mesh with a height-field material passed through `packedMaterial`.

## A cache in the browser's storage

`CachedCellProvider(inner, store, version, edits?)` (module `world`) stands in front of another provider and stores finished cells as bytes of the cell format. On a request it awaits the store's read and reuses a valid entry; otherwise it calls the inner provider and hands the result to the store. The store is a port (`CellStore`: `get` and `put`, neither may reject).

- **Version.** A text naming everything the cells depend on (the data, the generator's version, the seed). It is the prefix of every key (`provider.prefix`); `keepOnly(prefix)` of a byte store deletes what other versions left.
- **Edits.** For a world with edits pass the same `CellEdits` callback to the inner provider and as the fourth argument. A cell with a non-empty edit bypasses the store, also when the edit appears during the read; without the edit the stored entry is used again. `FileCellProvider` has no edit source.
- **Not blocking.** The wrapper is scheduled as a non-blocking provider. Put it over a provider that works off the page (workers, files); over a blocking generator the generation would run outside the frame budget and without timing.
- **Counters.** `provider.stats` has `hits`, `misses`, `broken`, `writes`, `bytesRead` and `bytesWritten`. Writes are not awaited: `writes` counts what was handed to the store, which may still fail.
- **A speed-up only.** The store may be empty or unavailable at any visit, and a browser may evict it: the page must be able to make every cell without it.

<!-- check: wrap -->
```ts
import { openByteStore } from 'wallhammer-web/platform';
import { CachedCellProvider } from 'wallhammer-web/world';
import type { CellProvider, CellStore } from 'wallhammer-web/world';

declare const inner: CellProvider;
// Everything that changes the bytes of a cell goes into the version.
const version = 'my-world/generator-3/domain-1/seed-7';
// IndexedDB; resolves to null without storage. For a kept store: openFileStore({ name: 'my-world-cells', version, gzip: true }).
const opened = openByteStore('my-world-cells');
const store: CellStore = {
  get: async (key) => (await opened)?.get(key) ?? null,
  put: async (key, bytes) => void (await (await opened)?.put(key, bytes)),
};
const provider = new CachedCellProvider(inner, store, version);
void opened.then((s) => s?.keepOnly(provider.prefix));
```

Requests wait for the store to open; `openByteStore` gives up after 3 s and resolves to `null`.

### Kept stores

`platform` has a second kind of byte store, the kept store (`KeptStore`, a `ByteStore` with more): `openFileStore` keeps its entries as files in the origin private file system, `openMemoryStore` in memory (Node, tests).

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string | required | The store. |
| `version` | string | required | Names everything that changes the bytes. A store opened with another version does not read the old entries. |
| `maxBytes` | bytes | 256 MiB | Cap on the stored bytes. The least recently used entries are removed first; an entry larger than the cap is not written (`failedWrites`). |
| `gzip` | boolean | false | Compress entries. On only when asked for and both `CompressionStream` and `DecompressionStream` exist (`store.gzip` tells). |
| `shelf` | `MemoryShelf` | a new one | `openMemoryStore` only: pass the same shelf to keep entries across openings. |

- The file store keeps each version in a folder of its own under `wallhammer-kept/<name>/`. On opening it tries to remove the folders of other versions that no page holds open (told by Web Locks; without them none is removed).
- The cap is per opened store: two pages with the same store may pass it together until the next open.
- Every entry carries a header with its key, its length and a checksum. A damaged entry is a miss (`stats.corrupt`), and a write over it repairs it.
- Nothing a kept store does rejects: no file system, a private window, a full quota or a file held by another tab is a miss or a dropped write (`failedWrites`). Where the browser gives no file system, `openFileStore` resolves to `null`.
- `stats` counts entries, bytes, hits, misses, corrupt entries, writes, failed writes, evictions, and the bytes read and written.

## Failed cell jobs

A cell job that fails (the provider rejects, a worker throws, the bytes do not decode, the shape hash differs) is retried, but not at once.

- **Back-off.** The wait is `retry.firstMs` (default 1,000 ms) after the first failure and doubles up to `retry.maxMs` (default 30,000 ms). It is kept by cell and measured on `now`. A cell that waits is not requested and takes no place among `maxInFlight`; the world asks for a frame when a wait ends. `refresh(cells)` clears the wait for its cells, `retryFailed()` for all.
- **Stale, failed, cancelled.** A job the world cancelled or replaced that still resolves is dropped and counted as `stale`. A rejection of such a job is ignored. A rejection counts as a cancellation only when the job's own signal was aborted; an `AbortError` of a live job is a failure (`failed`).
- **Reporting.** `onCellError(cell, error, attempt)` hears every failed attempt (1, 2, 3, …) after the failure is recorded, so it may call `retryFailed()`. Without a listener the first failure of a streak is one console warning.
- **Errors from workers.** A job that throws in a worker rejects on the page with the worker's message and, when the thrown value has one, the worker's stack.
- **Numbers.** `stats()` has `failed` (attempts), `failingCells`, `failures` (up to 8: `key`, `cell`, `attempts`, `message`, `retryInMs`), `retriesWaiting` and `stalled`.

A wait that must end on a failing world checks `const s = world.stats(); s.settled || s.stalled` and then reads `s.failures`.

**Generation time.** `stats().generateMsAvg` averages `CellResult.ms` over `generateSamples` cells. `WorkerCellProvider` sets `ms` to the worker's own time for the job, without any wait for shared values. A blocking provider that reports none is timed on the page. Cells read from a file or a store are not samples. `world.recordGeneration(ms, jobs)` adds time the results do not report.

## Shared values across workers

A keyed share (`KeyedShare` of `platform`, glued to cells by `shareCellKeys` of `runtime`) builds each value once per key and hands a copy to every worker that needs it:

1. A job declares its keys before it runs: `keys(seed, cell)`, a pure function.
2. Each key is built once: by the `build(key)` callback on the page, or in a builder worker (`builderUrl`, a script that calls `serveShareBuilder(build)`; `builders` of them, default 1). With `store` and `codec` it is read from the store first and written after.
3. Before the job is posted, the share posts the value (a structured copy) to that worker, or tells it the value will come. The worker adopts it and only then runs the job. Each worker receives a key once.
4. A worker that waits longer than `waitMs` (default 20,000 ms, per key), or hears that the builder failed, builds the value itself.

**The builder must be a pure function of the key**, the same function in the builder and in the cell workers; then a cell's bytes are the same with the share, without it and after a timeout. The worker names the builder with `provideShared` and reads values with `sharedValue(key)`, which returns the adopted copy or builds it (and throws without either). Use the same rule for the keys on both sides.

The wiring as code: [Plans shared across workers and kept between visits](cookbook.md#plans-shared-across-workers-and-kept-between-visits).

- **Any pool.** `share.serve(pool, needs)` serves any `WorkerPool`, with `needs(message)` naming the keys of a job; `shareCellKeys` is that for `WorkerCellProvider`.
- **Numbers.** `share.stats()` has the totals, per key its state and source, `threads[i].built` per worker thread and `selfBuilt`, their sum.
- **Memory.** A worker keeps every value until `share.forget(key)`, which tells every worker that got the key to drop it; a forgotten key can be built again. `share.keys()` lists the keys held.
- **One key, one value.** A worker thread has one table for every share of its pool: a job that two shares name the same key for is rejected. Values must survive structured cloning.
- **Workers that fail.** A worker whose script does not load, or that reports an error outside a job, is retired: its job rejects and the pool runs on with the others (`pool.alive`).
- **Between visits.** The store's rules are those of any kept store: key its version by everything that changes the values.

## Edits and refresh

Content that changes after it was generated (damage, say) is kept outside the cells and handed to the generator as edits: opaque text per cell. The cell is then a pure function of (seed, cell, edits).

- An `EditableCellGenerator` is `(seed, cell, edits?) => CellContent`. With no edits or `''` it must give the same bytes as the call without them.
- `GeneratorCellProvider(seed, gen, edits)` and `WorkerCellProvider(url, seed, size, edits)` take a `CellEdits` source, `(cell) => string`, read when a request starts. `serveCellGenerator` passes the text on.
- `world.refresh(cells)` marks cells whose content is out of date, swaps the GPU data when the new content arrives, calls `onResident` again and redraws shadows. It returns the number of cells it touched (resident, meshed or in flight).

| State of the cell | What `refresh` does |
| --- | --- |
| A job in flight | Cancelled and requested again. |
| MESHED | Forgotten (in the next step's `evictions`). |
| RESIDENT | Stays drawn with its old content; requested ahead of every other candidate; swapped when the new content arrives (`manager.swapped`). |
| Refreshing, no longer wanted | Forgotten. |

`manager.refreshes()` gives `{ pending, total }`: resident cells still waiting for new content, and all touches so far (a cell refreshed twice counts twice). `settled` waits for the pending ones and `busy` stays true meanwhile.

Hand the edit source to the provider (`new GeneratorCellProvider(7, generate, editsOf)`) and call `world.refresh(changed)` with the cells that draw what changed.
