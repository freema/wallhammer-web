# World streaming

Streaming loads and unloads cells of a quadtree around the viewer. It is split by layer:

| Part | Entry | GPU? |
| --- | --- | --- |
| Cell ids, `FlatWorld`, `CellContent` | `wallhammer-web/gen-core` | no |
| `StreamingManager`, providers, the WHC1 file format | `wallhammer-web/world` | no |
| `StreamedWorld` (a `Layer`), `WorkerCellProvider`, `serveCellGenerator`, `viewTickets` | `wallhammer-web/runtime` | yes |

The working example is `examples/endless`. Its generator and the golden recipes named on this page ("streaming seams" and the others, except "streaming GPU ceiling") live there too.

## Cells

A `CellId` is `{ face, level, x, y }`. The flat world uses `FACE_FLAT` (7). A root cell at level 0 is `FLAT_ROOT_EDGE_M` (65,536 m) wide; each level halves the edge. `LEVEL` names three levels (`region` 4, `district` 6, `cell` 8). `FlatWorld` implements `WorldShape`: `edgeM(level)`, `origin(cell)` and so on.

The manager asks the shape every question of place, so it works on any shape, not only on a plane:

| `WorldShape` member | The manager uses it for |
| --- | --- |
| `cellsNear(p, reachM, level)` | The coarsest cells near a ticket (a superset is fine). |
| `distanceM(cell, p)` | The distance along the surface from under a ticket to a cell; the ticket's altitude is combined with it. |
| `center(cell)`, `upAt(p)` | Which cells lie ahead of a ticket's direction, measured across "up" at the ticket. |
| `children(cell)`, `parent(cell)`, `edgeM(level)` | The quadtree. |
| `hashKey` | The identity of the shape. `shapeHash(shape)` turns it into a 32-bit number for cell files. |

`StreamingConfig.face` is optional: without it every face the shape reports near a ticket is streamed.

A cell's content is plain data:

```ts
import type { CellContent } from 'wallhammer-web/gen-core';

const empty = (c: CellContent['cell']): CellContent => ({
  cell: c,
  domainVersion: 1, // bump when the generator's output changes on purpose
  bounds: { min: [0, 0, 0], max: [1, 1, 1] }, // relative to the cell origin
  meshes: [], // { material: name, mesh: MeshData } relative to the cell origin
  instances: [], // { archetype: name, data: InstanceData, ids: Uint32Array of [high, low] pairs }
  // Optional, both off by default (a cell that states either is written in cell format 2):
  // shapeHash: shapeHash(shape) - the shape the cell was built for
  // error: 0.4 - metres between this cell's surface and the one its children would show
});
```

Positions inside a cell are relative to the cell origin. That keeps float precision at 10,000 km from the origin.

## Generators and providers

A `CellGenerator` is `(seed, cell) => CellContent`. It must be pure. A generator that also takes edits is an `EditableCellGenerator` (see [Edits and refresh](#edits-and-refresh)). Neighbouring cells must agree on their shared border; the golden test of the examples checks this for the example generator ("streaming seams").

A `CellProvider` delivers content: `{ name, blocking, request(cell, signal) }`.

| Provider | Entry | Source |
| --- | --- | --- |
| `GeneratorCellProvider(seed, gen, edits?)` | `world` | Runs the generator on the main thread (`blocking: true`). `generateNow` and `bytes` serve tools. |
| `WorkerCellProvider(url, seed, size?, edits?)` | `runtime` | Runs the generator in workers. The worker script calls `serveCellGenerator(gen)`. |
| `FileCellProvider(baseUrl, fetch, { shapeHash? })` | `world` | Reads `<base>/<face>/<level>/<x>/<y>.whc` (`cellFilePath`). Pass `fetchBytes` from `platform` in the browser. |

The pool's size (`WorkerPool(url, size?)`, `WorkerCellProvider`'s third argument) is by default the machine's threads
less one, for the page, and at most 4: `max(1, min(4, hardwareThreads() − 1))`. More workers are not always faster. A
generator that memoises per worker (a table, a plan or a cache of neighbouring results kept in the worker's own memory)
warms that cache once in every worker: with more workers each one sees fewer cells of a region and builds more of the
same data again, and the pool takes more memory. Measure the size for the generator in hand (the provider's
`generateMsAvg`, the time to a settled cover, `WorkerPool.threads`) rather than raising it; data that every worker
needs can be built once instead (`WorkerPool.broadcast` below, or [Shared values across workers](#shared-values-across-workers)).

Workers that need the same data before they generate cells (a plan of the whole sphere, say) get it with `WorkerPool.broadcast(message)`: one structured copy goes to every worker, to a busy one right after its running job and in any case before the jobs still queued, and the promise resolves when every worker has answered. A cell job sent after the broadcast resolved therefore finds the data in whichever worker takes it. Broadcast replies do not count in `timing`.

`encodeCell` and `decodeCell` convert content to and from the WHC1 binary format. A file provider and a generator provider must give the same bytes; the golden test of the examples checks it, and `examples/endless/scripts/verify.ts` checks baked files. The header and the layouts are written little endian; the payloads (vertex bytes, indices, instance floats, ids) are copied as they lie in memory, so the format requires a little-endian host (as every browser and Node platform in common use is): a file written on a big-endian host would differ.

The format has three versions. A cell that states neither `shapeHash` nor `error` is written in format 1 (`CELL_FORMAT_VERSION`), with the same bytes as before. A cell that states one of them is written in format 2 (`CELL_FORMAT_VERSION_SHAPED`), which adds the two fields after the cell id. A cell with a mesh that declares its grid (below) is written in format 3 (`CELL_FORMAT_VERSION_GRID`). `decodeCell` reads all three.

**Declared grids (format 3).** The index list of a regular grid of quads (with or without its skirt) follows from a few numbers. A `CellMesh` may say so in `gridTopology` (`GridTopology`: `quads`, `skirt`, and two optional bit masks, one bit per quad in row order: `diagonals`, set where a quad is cut a–d instead of b–c, and `keep`, clear where a quad and the skirt segment beside it are left out). `encodeCell` checks that the mesh's indices are exactly the declared ones (it throws on a stale declaration, naming the first index that differs), and then writes the grid word and the masks in place of the index list; `decodeCell` makes the very same indices again, of the same width (16-bit up to 65,535 vertices). A cell without declarations keeps format 1 or 2 and its bytes. The masks count in `cellContentBytes`. `spherePatchMesh` declares its grid with `declareGridTopology: true` (`SpherePatch.gridTopology`); `filterGridQuads(mesh, topology, keep)` drops quads of a declared mesh (sharing its vertices) and returns the mesh with its new declaration. `gridTopologyIndices`, `gridTopologyMismatch` and `canonicalGridTopology` are the rule itself. The reader of format 3 checks every length against the bytes present and the draw count of an explicit mesh against its indices (or, without indices, its vertices), checks each attribute of a layout (size 1 to 4, a known type, only the flags it defines, a zero reserved byte), rejects unknown flags, reserved bits, non-zero padding and trailing bytes, and caps the indices it makes (`CELL_GRID_MAX_INDICES`, 2²⁴; lower with `decodeCell(bytes, { maxGridIndices })`). It does not check the values of explicit indices against the vertex count. Formats 1 and 2 are read as before, without these checks.

<!-- check: wrap -->
```ts
import { filterGridQuads, spherePatchMesh } from 'wallhammer-web/gen-core';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { decodeCell, encodeCell } from 'wallhammer-web/world';
declare const cell: CellId;
declare function heightAt(x: number, y: number, z: number): number;

const patch = spherePatchMesh({ radiusM: 100_000, face: cell.face, level: cell.level, x: cell.x, y: cell.y, quads: 32, heightAt, skirtDepth: 2, declareGridTopology: true });
// Leave out the quads of one corner: the indices change, the declaration says how.
const cut = filterGridQuads(patch.mesh, patch.gridTopology!, (i, j) => i >= 8 || j >= 8);
const content: CellContent = { cell, domainVersion: 1, bounds: patch.bounds, meshes: [{ material: 'terrain', mesh: cut.mesh, gridTopology: cut.gridTopology }], instances: [] };
const bytes = encodeCell(content); // format 3: no index list on the wire
const back = decodeCell(bytes, { maxGridIndices: 1 << 20 }); // the same indices, restored
```

For a cell of 32 × 32 quads with a skirt the index list is 6,912 16-bit numbers; declared, it costs the grid word (and 128 bytes per mask), 13,824 bytes less with one fixed diagonal, 13,696 with the diagonals of `split: 'shorter'`.

The shape hash keeps cells of different shapes apart (another radius, another root edge):

- `cellFilePath(cell, shapeHash)` puts the hash in front of the path: `s<8 hex digits>/<face>/<level>/<x>/<y>.whc`.
- `FileCellProvider` with the `shapeHash` option reads from that folder and rejects a file that states another shape.
- `StreamedWorld` refuses a cell whose `shapeHash` differs from its own shape (`stats().shapeMismatches`).

## The manager

`StreamingManager(config)` decides which cells are wanted. It does no I/O itself. Each frame:

1. `update(tickets)` returns `StreamingActions`: `requests`, `cancels`, `uploads`, `releases`, `evictions`.
2. The caller runs them and reports back: `complete(req, cpuBytes, errorM?)` or `fail(req)` for a request, `resident(cell, gpuBytes)` after an upload.
3. `state(cell)`, `drawn()`, `wanted()`, `settled`, `stale` and `counters` describe the state.

A `Ticket` is a point of interest: `{ id, kind, center, altitude?, base, dir?, pixelsPerRadian?, preload? }`. `dir` is `[x, z]` on a flat world or a world direction `[x, y, z]`. `viewTickets(eye, altitude, forward, velocity)` makes the usual set on a flat world: the camera plus a predicted point ahead. `viewerTickets({ eye, altitude, forward, velocity?, pixelsPerRadian? })` does the same with world directions, for any shape.

`DEFAULT_STREAMING` (without `shape` and `face`): `rootLevel` 4, `leafLevel` 8, `rootRange` 2, `splitLevel` 1, `prefetch` 0.5, `hysteresis` 0.75, `maxInFlight` 8, `memoryBudgetBytes` 128 MB. `screenError` is not set.

The memory budget (`memoryBudgetBytes`) counts the CPU and GPU bytes of the cells together; a cell on the GPU keeps its CPU data, so it counts twice. Over the budget the manager forgets cells nobody wants first, then cells kept only by hysteresis, then cells fetched ahead of need; wanted cells are never forgotten. A cell fetched only ahead of need (`prefetch`, or a preload ticket) is requested only while it fits the budget beside what wanted and prefetched cells hold and what the jobs in flight will bring (estimated as the mean CPU bytes of loaded cells of its level). Cells left out for want of room do not count as `queued` and keep `prefetched` false. Without this rule a plan whose wanted cells fill the budget had its prefetched cells forgotten in the step they arrived and asked for again in the next, for as long as the view stood, and the streaming never came to rest.

### Steps that change nothing

A step plans only when something it reads changed (`StreamingConfig.replan`, default `'changed'`). It skips the plan, and returns no work, when all of these hold: the last step that planned changed nothing (no record made or dropped, no change of want or level, no action); the tickets equal those of that step, compared by value; no call since changed a cell (`complete`, `fail`, `resident`, `swapped`, `refresh`, `clearFailures`, `dropResident`, `invalidate`); `gpuReserveBytes` is the same; no retry falls due; and `eligible` is either unset or its owner calls `invalidate()` when one of its answers may change (`manager.eligibleSignals = true`; `StreamedWorld` does). What a skipped step would have decided is what the last step decided, so its results, the request log and every counter are those of a step that plans. `counters()` and `refreshes()` are kept until a cell changes.

- Set `manager.preferRootChildren` to a callback returning the keys of wanted first-level children
  to request first during a covered transition. Its arguments are the split keys and the wanted map.
  Return null for normal order. Missing cover, refreshes, eligibility, upload order and slot limits
  retain their precedence. Call `manager.invalidate()` when external conditions affecting the hint change.
- `manager.invalidate()`: the next step plans. Call it after a change of the config, or of what `eligible` answers.
- `manager.planPasses()`: `{ planned, skipped }` since the manager was made.
- `replan: 'always'` plans every step, as before; for comparisons.
- `ticketMoveM` (opt-in, default 0): tickets whose centres and altitudes moved at most this many metres from those of the last plan count as unchanged. The plan then lags the viewer by up to that distance and the requests differ from those of a manager without it; `viewer` and the blend between levels follow the newest tickets all the same.

`StreamedWorld` also keeps its list of drawn cells, the scene's bounds and its shadow work while the manager's drawn set, the uploads and the render origin stay, so a standing view costs a comparison of tickets per frame.

## Selection by screen-space error

Off by default. Without it a cell is split while a ticket is within `splitLevel` cell edges. With `screenError` in the config the split distance follows from the screen instead:

| `ScreenErrorConfig` | Meaning |
| --- | --- |
| `maxErrorPx` | The largest error left on the screen, in pixels. |
| `errorPerEdge` | Error of a cell as a share of its edge. For a grid of n quads per edge use `1 / (8 · n)`. |
| `minErrorPerEdge?` | A measured error never counts as less than this share of the edge. Default 0. |
| `pixelsPerRadian` | For tickets that do not state their own. `pixelsPerRadian(viewportHeightPx, fovYRad)` computes it. |
| `maxCells?` | Budget of cells wanted on the GPU at once. |

A cell is split while a ticket is within `errorPerEdge × pixelsPerRadian ÷ maxErrorPx` edges (`manager.splitDistance(ticket)`). `prefetch` and `hysteresis` keep their share of that distance. Four more rules apply:

- **Loaded parents only.** The manager never asks for a cell whose parent is not loaded. Until a cell is loaded nothing could stand in for its children, and its error is not known. After `complete` the manager reports `stale`: run another `update` (`StreamedWorld` does).
- **Measured error.** A cell that reports `CellContent.error` smaller than `errorPerEdge × edge` is split later; with error 0 and no `minErrorPerEdge`, never. A generator whose cells carry content the error does not measure (instances that appear at finer levels) should report the full error for those cells. With blending between levels the same holds for every cell whose shape differs from its children's: the blend ends where a cell with the full error is split, so a cell split later is replaced by children already in their own shape, a step of up to `maxErrorPx` on the screen.
- **Budget of cells.** When the plan wants more than `maxCells`, the split distance shrinks in steps of 2^¼ until the plan fits, and grows back when the finer plan would use at most 85 % of the budget. `counters().detail` is the share in use. A GPU ceiling holds the plan the same way ([A ceiling of GPU memory](#a-ceiling-of-gpu-memory)), and so does the memory budget: the wanted cells (their CPU data and as much again on the GPU) with the cells fetched ahead of them (their CPU data) must fit `memoryBudgetBytes`. A loaded cell counts its own bytes, a cell not yet loaded the mean of loaded cells of its level.
- **Ahead first.** Jobs for cells in front of a ticket's direction start before the others, then the nearest. `maxInFlight` is the budget of jobs.
- **Preloading tickets.** A ticket with `preload: true` fetches the cells it would split and keeps them ready on the CPU, but does not change what is drawn; the cells go to the screen once another ticket wants them. Default off. Use it for the predicted point ahead of the viewer when levels blend: `tickets.map((t) => (t.kind === 'predict' ? { ...t, preload: true } : t))`.

```ts
import { FACE_FLAT, FlatWorld } from 'wallhammer-web/gen-core';
import { DEFAULT_STREAMING, StreamingManager, pixelsPerRadian } from 'wallhammer-web/world';
import type { StreamingConfig } from 'wallhammer-web/world';
import { viewerTickets } from 'wallhammer-web/runtime';

const fovY = (50 * Math.PI) / 180;
const config: StreamingConfig = {
  ...DEFAULT_STREAMING,
  shape: new FlatWorld(),
  face: FACE_FLAT,
  prefetch: 0.2,
  hysteresis: 0.3,
  screenError: {
    maxErrorPx: 2,
    errorPerEdge: 1 / (8 * 32), // cells of 32 quads per edge
    pixelsPerRadian: pixelsPerRadian(1080, fovY),
    maxCells: 800,
  },
};
const manager = new StreamingManager(config);
// Every frame: the viewer with the size of its own screen.
const tickets = viewerTickets({ eye: [0, 300, 0], altitude: 300, forward: [0, 0, -1], pixelsPerRadian: pixelsPerRadian(1440, fovY) });
const actions = manager.update(tickets);
```

## Registering a procedural shape

Use `engine.world.register` for a shared, synchronous pair of meshes. Keep using a hand-authored
`StreamArchetype` for other level counts or explicit distance chains. The registry belongs to one
engine, including a headless engine. A second registration with the same id throws.

```ts
import type { MeshData } from 'wallhammer-web/base';
import type { Engine, StreamedWorldOptions } from 'wallhammer-web/runtime';
import { pixelsPerRadian } from 'wallhammer-web/core';

declare const engine: Engine;
declare function generateOak(seed: number, detail: 0 | 1): MeshData;

engine.world.register({
  id: 'oak-tree',
  generate: (seed, detail) => generateOak(seed, detail),
  bounds: { radius: 8, height: 24 },
  preserveSilhouette: true,
  importance: 0.8,
});
const tree = engine.world.archetype('oak-tree', { seed: 7, material: 'prop', detailPixels: 32 });
const instanceOptions: Pick<StreamedWorldOptions, 'archetypes' | 'instanceProjection'> = {
  archetypes: { tree },
  instanceProjection: () => pixelsPerRadian(engine.canvas.height, 50 * Math.PI / 180),
};
```

Spread `instanceOptions` into the existing `new StreamedWorld({ ... })` options. Here the camera has a
50 degree vertical field of view. Supply the live angle if it changes. The stream needs a material
called `prop` that reads both mesh layouts and the provider's instance records. The cell provider
still chooses positions, transforms, stable IDs, collision data and cell bounds. Its batches use the
key `tree`. The recipe id `oak-tree` is local to the registry, so existing cell files need no edits.

- **Seed and variants.** Call `archetype` once per shared shape. It calls the generator twice with the
  same application seed, first for fine (0), then coarse (1). Both must return nonempty meshes.
  Each call generates both meshes again. Reuse the result across frames. To vary the geometry,
  bind another seed to a different batch key.
- **Size and importance.** Register a stable envelope in metres covering both variants after scaling.
  The registry snapshots the larger of diameter and height and multiplies it by `importance` (default 1).
  This weights projected size only. It has no effect on job priority or residency. At 1,000 pixels per
  radian the example's split is 24 × 0.8 × 1,000 / 32 = 600 m. The existing stream scales that distance
  with projection and selects by cell, so this is an estimate for a batch. Registration does not expand
  cell bounds or measure the mesh. Without a projection callback the reference distances stay fixed.
- **Silhouette.** With `preserveSilhouette: true`, the last level has no distance cutoff while its
  cell is resident and its batch is drawn. The generator supplies the outline. Culling and eviction
  still apply. Combining this option with a finite cutoff throws.
  Otherwise provide a finite `maxDistance` in metres beyond the reference split. For independently
  arriving groups use the readiness check in [Projected instance levels](#projected-instance-levels).

Try `/endless/#seed=7&x=10000000&dist=110&fade=1&oak=1` in the examples server. Switch **Oak detail**
between Auto, LOD 0 and LOD 1. The seed and camera stay fixed while the submitted levels change.

## Projected instance levels

In Endless, **Tree detail** opens in Auto. Select LOD 0 or LOD 1 to inspect one tree mesh across
the same view. The readout lists the levels submitted in the colour pass. A view can contain both.

Existing archetypes can keep their authored distances. To adapt the interior splits to the camera,
set `referencePixelsPerRadian` on each participating archetype to the projection those distances were
designed for. Supply `instanceProjection` on the world as a function returning the current
`pixelsPerRadian(viewportHeightPx, fovYRad)`. Use the same pixel units at both ends. At twice the
projection scale an interior split reaches twice as far, up to half the gap between the last split
and the visibility limit. The last mesh keeps its original reach. Colour, fade bands and shadows use
the same ranges. A change of projection refreshes the ranges even at a fixed eye.

Call `world.setInstanceLod(name, index)` to inspect a zero-based level, then pass `null` to resume
Auto. An archetype's optional `onDrawLevel` reports each submitted colour batch. Keep this callback
small, since it runs in the draw loop.

For an independently generated group, keep one `AdaptiveLod` from `wallhammer-web/core` per identity.
Pass the group's radius, distance, viewport height, vertical field of view in radians and readiness
of the complete replacement to `update`. Schedule missing work when `wantsDetail` is true. Draw the
resident parent until `update` returns true and keep it available for eviction or reversal. The cell
quadtree uses the same `selectLodCover` rule, including the fallback to complete children while a
parent is missing.

For a fixed group of mesh layers use `new MeshLodGroup(proxy, children, lod)` from `wallhammer-web/render`.
Add the layers to the renderer, keep the proxy resident and give every child the same visible passes as
the proxy. The group takes over the child pass masks. Only the proxy keeps its shadow pass. In
`renderer.beforeFrame`, call `group.update(radiusM, distanceM, view.height, fovYRad)` even when the
camera is still. It switches all visible passes together once every child has a mesh and its programs
have completed. A pending program may still fail its link check on first use. Set an evicted child's
mesh to null before updating. The application owns upload scheduling and disposal. Use `lod.wantsDetail`
to schedule work, `group.readyCount` for progress and `group.pendingPrograms` for the number of uploaded
children still waiting on programs. Request another frame when work completes. The island towers in
`examples/minimal-3d/src/towers.ts` exercise a held child, reversal and eviction.

## Blending between levels

Off by default. Without it a level-of-detail change is a visible jump and only the skirt hides the cracks. The blend has three parts:

1. **The generator** builds the cell with `cellMorphMesh` (module `gen-mesh`) instead of `cellSurfaceMesh`. Every vertex then also carries the distance to the surface of the cell one level coarser, and that surface's normal and colour (`CELL_MORPH_LAYOUT`). The coarser surface is not sampled again: it is the cell's own grid thinned by two. The result also gives `error` for `CellContent.error` and a skirt deep enough for its border.
2. **The material** pastes `CELL_MORPH_GLSL` into its vertex shaders (colour and shadow) and moves each vertex by `cellMorph(p)`: 0 is the cell's own shape, 1 the coarser one.
3. **`StreamedWorld`** gets `morph: true`. It then sets `u_morphEye`, `u_morphUp` (per frame) and `u_cellMorph` (per cell) from `manager.morphRange(level)`, and redraws shadows when the viewer has moved far enough to change the blend.

`morphRange(level)` returns `{ startM, endM }` for the viewer (`manager.viewer()`, the ticket with the lowest base). A cell is in its own shape nearer than `startM` and in its parent's shape from `endM`, which is exactly where the parent stops being split. So a cell that has just replaced its parent looks like the parent, and a cell next to a coarser one meets it without a crack. This holds for a parent that is split at the full split distance. A parent that reported a smaller `error` is split nearer, where its children have already left its shape; report the full error (`errorPerEdge × edge`) for cells that must not show that step, as the endless example does for every cell with land.

The blend is measured from the viewer alone. A second ticket that splits cells away from the viewer (the predicted point of `viewTickets`) puts cells on the screen in their parent's plain shape, next to cells that already blend into theirs: a step, which the skirt covers, and a jump when the split happens. Mark such a ticket `preload: true`.

The blend is exact while the split distance is at least 2.02 cell edges. Below that (a small `splitLevel`, or the budget of cells holding the detail down) the blend is squeezed into the last 15 % of the way and small steps remain; the skirt covers them.

```ts
import { FlatWorld, shapeHash, valueNoise2 } from 'wallhammer-web/gen-core';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { CELL_MORPH_GLSL, cellMorphMesh } from 'wallhammer-web/gen-mesh';

const shape = new FlatWorld();

export function generate(seed: number, cell: CellId): CellContent {
  const size = shape.edgeM(cell.level);
  const o = shape.origin(cell);
  const s = cellMorphMesh({ originX: o[0], originZ: o[2], size, quads: 32, heightAt: (x, z) => 40 * valueNoise2(x, z, 300, seed), skirtDepth: 0.5 });
  return {
    cell,
    domainVersion: 1,
    bounds: { min: [0, s.minY, 0], max: [size, s.maxY, size] },
    meshes: [{ material: 'terrain', mesh: s.mesh }],
    instances: [],
    shapeHash: shapeHash(shape),
    error: s.error,
  };
}

// Vertex shader of the material named 'terrain' (attribute locations: CELL_MORPH_ATTRIBS).
export const TERRAIN_VS = `#include <header>
uniform vec3 u_cellOffset;
${CELL_MORPH_GLSL}
in vec3 a_pos;
in vec4 a_normal;
in vec4 a_color;
in float a_coarseShift;
in vec4 a_coarseNormal;
in vec4 a_coarseColor;
out vec3 v_world;
out vec3 v_normal;
out vec4 v_color;
void main() {
  vec3 p = a_pos + u_cellOffset;
  float m = cellMorph(p);
  p += u_morphUp * (a_coarseShift * m);
  v_world = p;
  v_normal = mix(a_normal.xyz, a_coarseNormal.xyz, m);
  v_color = mix(a_color, a_coarseColor, m);
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;
```

`colorAt` of a blended cell must give a vertex the same colour at every level (from the position and height, not from the normal of that level). Instances can follow the surface the same way: give each instance the shift of its base point as one more instance attribute and add `u_morphUp * (shift * cellMorph(base))`; the endless example does (`PROP_MORPH_LAYOUT`). An instance that the coarser level does not hold can grow with the same factor instead of appearing at once: the example gives it a size of 0 on the coarser level and scales by `mix(1.0, size, cellMorph(base))`.

`HeightField.coarseSurface(cols, rows, values, n)` is the building block: the surface a grid thinned to every n-th vertex would draw, evaluated at every vertex of the full grid.

The endless example switches both options on with `#lod=smooth`. The golden test of the examples checks the seams between levels ("streaming seams between levels") and the cover ("streaming coverage by screen-space error").

## `StreamedWorld`

`StreamedWorld` runs the manager, uploads cells within a time budget and draws them. It is a `Layer`.

<!-- check: wrap -->
```ts
import { FACE_FLAT, FlatWorld } from 'wallhammer-web/gen-core';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import type { Material, Renderer } from 'wallhammer-web/render';
import { DEFAULT_STREAMING, GeneratorCellProvider } from 'wallhammer-web/world';
import { StreamedWorld, viewTickets } from 'wallhammer-web/runtime';
declare const renderer: Renderer;
declare const terrain: Material;
declare function generateCell(seed: number, cell: CellId): CellContent;

const world = new StreamedWorld({
  renderer,
  config: { ...DEFAULT_STREAMING, shape: new FlatWorld(), face: FACE_FLAT },
  provider: new GeneratorCellProvider(7, generateCell),
  materials: { terrain }, // names used by CellContent.meshes and archetypes
  onActivity: () => {
    // request another frame here (engine.invalidate())
  },
  // morph: true - blend between levels, see "Blending between levels"
});
renderer.add(world);

// Every frame, before rendering: where the viewer is, in world metres (double precision).
const eye: [number, number, number] = [0, 300, 0];
world.setFocus([eye[0], 0, eye[2]]);
world.setEye(eye);
world.setTickets(viewTickets(eye, 300, [0, -1]));
```

Render space is shifted: the render origin snaps to a grid (`originGridM`, default 1,024 m) near the focus. Convert with `toRender` and `toWorld`. Shaders of streamed materials read `u_cellOffset` (cell origin minus render origin, vec3) and may read `u_cellLevel`.

**Origin on all axes.** By default the origin follows the focus on x and z only and its height stays 0. That is exact enough near height 0, but a 32-bit float 400 km up has steps of 3 cm, and the image shakes. `originAxes: 'all'` makes the origin follow the height of the focus too:

<!-- check: wrap -->
```ts
import type { FreeRig } from 'wallhammer-web/camera';
import type { StreamedWorld } from 'wallhammer-web/runtime';
declare const world: StreamedWorld; // created with originAxes: 'all'
declare const rig: FreeRig;

// Every frame: the focus is the eye itself, height included; the rig then works relative to the same origin.
world.setFocus(rig.position);
rig.origin = [world.origin[0], world.origin[1], world.origin[2]];
```

Cell origins and the eye stay doubles on the CPU; only their difference to the origin reaches the GPU. With `'all'`, `world.origin[1]` is no longer 0: heights handed to anything that works in render space (a view target, the fog layer, the cloud height of the sky) need it subtracted. Layers of your own do the same as the streamed world: keep the position in doubles and hand the GPU `toRenderSpace(position, world.origin)` (module `base`); `snapRenderOrigin` is the grid rule itself, for a renderer without a streamed world (set `renderer.worldOrigin` to the same origin, so shadow texels stay fixed to the world).

Budgets: `uploadMsPerFrame` (default 3), `blockingMsPerFrame` for blocking providers (default 6). `stats()` reports counts and timings.

Archetypes: the meshes of an archetype's levels of detail are uploaded once, the first time a cell uses it, and shared by every cell; a cell uploads only its instance data (and a vertex array per level). They stay until `dispose`. A cell's GPU bytes (`counters().gpuBytes`, `resident`) are therefore its meshes and its instance data; the archetype meshes are counted by `Device.memory()`, so with a GPU ceiling they are part of what everything but the cells holds.

**Placements of one registered mesh.** An archetype's mesh may be any local mesh, and the instance layout is the application's: a cell can place one registered mesh many times with a full affine transform per placement. Give the batch the 16 floats of the instance-set record (`INSTANCE_SET_LAYOUT` of `render`: the 3 × 4 matrix column by column, then four free numbers; declare the same layout in a data module of your own when a worker generator must not import `render`), the translation relative to the cell origin, and read it in both passes with `INSTANCE_SET_GLSL`: `instancePoint(a_pos) + u_cellOffset`, `instanceNormal(a_normal)` (the inverse transpose, mirrored placements kept pointing out). Grow the cell's bounds by all eight transformed corners of the mesh's box. A mirrored transform reverses the winding: draw both faces (`state: { color: { cull: 'none' }, shadow: { cull: 'none' } }`) or keep mirrored placements in an archetype with a winding of their own; avoid singular transforms. Give a changed mesh a new archetype name (`marker-v2`): the cells name what they draw, and the mesh must be registered before a cell that names it is drawn. The ids of a batch are logical ids, kept across levels; which cell draws is still decided by the cover. Per placement a cell carries 64 bytes of row and 8 of id; the mesh is uploaded once. A mesh that a cell must fetch by a hash of its own is not covered by this. The endless example shows it with `#affine=1` (`examples/endless/src/placements.ts`).

**Draw order of the materials.** In every pass the world draws material after material, each over all its cells.
By default the materials go by name. `materialOrder` (by material name, lower first, a material not named takes 0,
equal values by name) puts an additive or transparent material after the opaque ones without renaming it;
`materialDrawOrder(names, order)` of `runtime` is the same rule as a pure function. The world reads the order's
entries once when it is made and keeps a frozen copy of what it checked, so changing the object afterwards (or a
getter that answers differently) changes nothing. Each material draws with its own
`state` on top of the pass's base state (`passDrawState` of `render`), so the order never lets one material inherit
what another changed (culling, depth writes, blending, polygon offset).

<!-- check: wrap -->
```ts
import type { Material } from 'wallhammer-web/render';
import type { StreamedWorldOptions } from 'wallhammer-web/runtime';
declare const base: StreamedWorldOptions;
declare const glow: Material; // additive, writes no depth

const options: StreamedWorldOptions = { ...base, materials: { ...base.materials, glow }, materialOrder: { glow: 10 } };
```

**Following the resident cells.** `onResident(cell, meshes, content)` and `onReleased(cell)` in the options see every
cell that reaches or leaves the GPU (a refreshed cell arrives again with its new content; `reupload` releases all and
they arrive again). More than one part of a page can follow them: `world.listen({ resident?, released? })` adds a
listener and returns the function that removes it, and `world.forEachResident((cell, content) => …)` visits the cells
resident now (not those uploaded ahead, which are not announced until they are drawn), so a listener added late catches
up.

### Solids of resident cells

`streamSolids(world, index, { level })` (in `runtime`) keeps a `SolidIndex` (in `world`) in step with the resident
cells of one level: those resident now at once, later ones as they arrive, and a released cell's solids leave. One
level, because a streamed world holds a place at several levels at once (a parent stays resident under its children):
choose the coarsest level whose cells hold every instance that should be solid near the viewer; its cells are resident
wherever it or a finer level is drawn. The returned function ends the link. What the index answers and how a
`SolidFeed` puts the solids into a walker's collision world is in [Solids of streamed
cells](walking.md#solids-of-streamed-cells).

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

### Preloading along a coming path

When the viewer's path is known ahead (a scripted camera, a flight on rails), the cells it will need can be loaded before it gets there. `preloadTickets(poses, prefix?)` turns coming poses (`PreloadPose`: `eye`, `altitude`, optional `forward` and `pixelsPerRadian`) into one `preload` ticket per pose, kind `'travel'`, base 0 (the rings of the viewer itself), with stable ids `preload-000`, `preload-001`, …. Hand them to `setTickets` together with the viewer's own tickets.

- **What is drawn does not change.** With selection by screen-space error a preload ticket fetches the cells it would split and keeps them on the CPU (MESHED); they are uploaded, within `uploadMsPerFrame`, once a ticket without `preload` (the viewer, arrived) wants them on the screen. The coarsest cells near a preload ticket are wanted as for any ticket, so they are drawn where they come into view. With `splitLevel` selection a preload ticket counts as any ticket: its cells are drawn and `settled` waits for them.
- **Asking whether everything is there.** `settled` covers only what is drawn. `world.preloaded` (`settled` and `StreamingManager.prefetched`) is true when, besides, every cell fetched ahead of need is loaded: the cells the preload tickets alone ask for and the children the viewer will split next. It is false while a loaded cell may still make the plan want more (`stale`), so wait for it over several frames. A cell the memory budget forgot keeps it false: give `memoryBudgetBytes` room for the poses you preload.
- **A cut to a preloaded place.** Two options make a jump of the viewer to a preloaded place (a cut of a film, a teleport) show it complete in its first frame, without a change to the place in view meanwhile. Both are off by default.
  - `StreamedWorld` option `uploadAhead: true` uploads the cells fetched ahead of need too (the cells of preload tickets and the children the viewer will split next), in what the wanted uploads leave of `uploadMsPerFrame`. They wait on the GPU without being drawn; in the step a ticket wants them the manager is told they are there (`StreamingManager.residentAll`) and they are drawn. By default their GPU bytes stay outside `memoryBudgetBytes` and the GPU ceiling until then. A cell no longer asked for is released. `StreamingManager.ahead()` lists CPU-ready candidates.
  - To limit speculative GPU copies, set `uploadAhead: true, uploadAheadBudgetBytes: 16 * 1024 * 1024` on `StreamedWorld`. This caps them at 16 MiB and uses only the remaining room under a configured GPU ceiling. Zero leaves the data on the CPU. The device ceiling includes other device users. With only `config.gpuBudgetBytes`, the manager's reserve and resident cells count against available space. The live view takes priority even if its coarsest cover alone exceeds the ceiling.
  - `stats().aheadGpuBytes` includes vertex, index and instance buffers, plus each shared archetype first uploaded speculatively once. Its first live use transfers it to the ordinary archetype cache. Previously resident cells retained by the manager stay on its budget. `world.preloaded` waits for uploads that fit. Check `stats().aheadDeferred` for CPU-ready cells skipped for lack of room before assuming an immediate cut. These cells do not request more frames by themselves. A later step can upload them when space returns.
  - `StreamingConfig.preloadBudgetBytes` gives the cells that only preload tickets ask for room of their own (bytes of CPU data). Without it they share `memoryBudgetBytes` with the plan: they count in the fit that lowers the detail, and they are fetched only while room is left. With it the place in view keeps its detail whatever is preloaded, and a second place of up to that size is held ready beside it. After the jump the old place is no longer wanted and gives way first.
- **How many poses.** Each pose costs a walk of the quadtree per step; a handful (one every second or two of the path, a few seconds ahead, and the first pose after a cut) is enough. The poses come from your path, for example `FreePath.ahead` in `wallhammer-web/camera`.

<!-- check: wrap -->
```ts
import { newFreePose } from 'wallhammer-web/camera';
import type { FreePath } from 'wallhammer-web/camera';
import type { StreamedWorld } from 'wallhammer-web/runtime';
import { preloadTickets, viewerTickets } from 'wallhammer-web/runtime';
import { pixelsPerRadian } from 'wallhammer-web/world';
declare const world: StreamedWorld;
declare const path: FreePath;
declare const heightAbove: (p: readonly [number, number, number]) => number;
declare const seconds: number;

const px = pixelsPerRadian(1080, (50 * Math.PI) / 180);
const now = path.sample(seconds, newFreePose()); // reuse one pose every frame
const ahead = path.ahead(seconds + 1, 6, 1.5).map((p) => ({ eye: p.eye, altitude: heightAbove(p.eye), forward: p.forward, pixelsPerRadian: px }));
world.setTickets([...viewerTickets({ eye: now.eye, altitude: heightAbove(now.eye), forward: now.forward, pixelsPerRadian: px }), ...preloadTickets(ahead)]);

// Before a recording starts (or a shot is played): wait until the frames have loaded everything.
const ready = (): boolean => world.preloaded;
```

### Things that appear without a jump

Without help, three things change from one frame to the next: an archetype switches form where a cell's distance passes
a `maxDistance` and vanishes past the last one; a cell that joins the drawn cover shows all of its content at once; a
parent and the children that replace it swap in one frame. The option `fade` (off by default) blends all three by a
screen-door dither (`dither-fade.ts` of `core`, see [A dither for streamed content](rendering.md#a-dither-for-streamed-content)),
for the materials that opt in:

- **Bands at form changes and at the end of reach.** A band of `bandM` metres, or `bandShare` of the distance (default
  0.1), lies at every `maxDistance`. A form change is centred on its distance; the last form's end lies before it, so
  nothing is drawn beyond `maxDistance`. Bands are narrowed where neighbouring distances leave no room. The share is
  measured per copy from one point (its base) in the vertex shader, so every pixel of a copy follows the same share,
  and the two forms that meet use the same ramp from opposite sides: each pixel shows exactly one of them, without a
  hole and without double density. A batch whose box meets a band draws every form whose span it meets (two draws in
  a band, one elsewhere); a material that takes no band keeps the old choice of one form per cell.
- **Cells that come in and go out.** A cell that joins the drawn list comes in over `durationMs` (default 400); one
  that leaves goes out over the same time. A parent and its children change in the same step and share one transition
  (the same moving threshold, opposite ends of the pattern), so they cross over with complementary pixels, also when
  the swap starts while another is under way: a cell that turns back (comes back while going out, or leaves while
  coming in) keeps exactly the pixels it shows and gives them up, or gains the rest, from there; a cell that comes in
  where a related cell goes out takes over that cell's transition. One threshold cannot split a place three ways:
  where a cell comes in while both its parent and its own children still go out, no pixel is left empty but some are
  drawn by two levels until the older fade ends. The whole step reads one time (`fadeNow`). Preloaded and
  uploaded-ahead cells fade when they are first drawn, not when they reach the GPU.
- **Released cells stay for their going-out.** A cell the manager releases while drawn is kept on the GPU until its fade
  ends, within `maxLeavingBytes` (default 64 MiB; over it the cells that left first are deleted at once, before new
  content is put on the GPU in the same step). Their bytes
  are counted by `Device.memory()` like any other. Cells going out draw only the materials that take the fade: a ground
  that does not take it is swapped as before (with `morph` it already blends by geometry).
- **Frames.** While anything fades, `onActivity` is called on every step; once the last fade has ended it is not.
  `world.fading` tells whether a fade runs, `finishFades()` ends them all at once (for a cut, or a test; with kept
  shadow maps it draws again the places of the cells going out). The scene bounds hold the cells going out, also when
  nothing else is drawn. The clock of the fades is `fadeNow` (default: `now`, the clock of the budgets): a page that
  holds it for a picture stops the fades while the budgets keep their own time.
- **Shadows.** `shadow: 'dither'` draws the same pattern into the shadow map, measured from an eye snapped to a fine
  world grid; the filter softens it into a partial shadow, stable where the map's texels are fixed to the world (kept
  maps, `ShadowOptions.reuse`, or an area mode). `'step'` keeps each copy's shadow whole: it switches half way through a
  fade and at the middle of its band, for a single map that is refitted to the view every frame (where a dithered
  shadow would crawl). `'auto'` (default) picks `'dither'` with kept maps or an area mode, otherwise `'step'`. With kept
  maps a fading cell's box is drawn again on each step of its fade, and a cell in a band when the snapped eye moves.

A material opts in by its programs: one that declares `u_whFade` takes the timed fade, one that also declares
`u_whFadeBand` and `u_whFadeEye` takes the bands. Programs that declare neither are drawn exactly as without the option.

<!-- check: wrap -->
```ts
import { DITHER_BAND_DEPTH_FS, DITHER_BAND_FS_GLSL, DITHER_BAND_VS_GLSL } from 'wallhammer-web/core';
import type { MaterialDesc } from 'wallhammer-web/base';
import type { StreamedWorldOptions } from 'wallhammer-web/runtime';
import { StreamedWorld } from 'wallhammer-web/runtime';
declare const options: StreamedWorldOptions;
declare const propDesc: MaterialDesc; // colour pass: `void main() {` once; shadow pass: a vertex shader of its own
declare const propDepthVs: string;
declare const renderer: StreamedWorldOptions['renderer'];

// Every copy measures its band from its base point (render space); the fragment shaders discard what is left out.
const vs = (src: string): string => src.replace('void main() {', `${DITHER_BAND_VS_GLSL}\nvoid main() {\n  ditherBandAt(i_base.xyz + u_cellOffset);`);
const fs = (src: string): string => src.replace('void main() {', `${DITHER_BAND_FS_GLSL}\nvoid main() {\n  ditherFadeBand();`);
const color = propDesc.passes.color!;
if (typeof color === 'string') throw new Error('the colour pass needs its own program');
const fadingProp: MaterialDesc = { ...propDesc, name: 'prop-fade', passes: { color: { vs: vs(color.vs), fs: fs(color.fs) }, shadow: { vs: vs(propDepthVs), fs: DITHER_BAND_DEPTH_FS } } };

const world = new StreamedWorld({
  ...options,
  materials: { ...options.materials, prop: renderer.material(fadingProp) },
  fade: { bandShare: 0.1, durationMs: 400 },
});
const quiet = (): boolean => world.settled && !world.fading;
```

**A second program for what fades.** With the option, a material whose program takes the fade draws every cell
through the dither, also the cells that are whole, and a program that discards fragments loses early depth rejection.
`fadingMaterials` (by material name, like `textures` and `materialOrder`) names a second material that draws only what
fades in the frame: the cells coming in or going out and the archetype batches whose box meets a band. The material of
that name then draws everything else and needs no dither at all; the pixels are the same as with one program that takes
the fade. The shadow pass makes the same choice, and a batch draws its form by the bands (from the pass's eye) in both
programs when the fading one takes the band, so the two never pick different forms. The second material gets the
uniforms and textures of the name and must have the same attribute locations (the meshes are made for the first; the
world throws otherwise); a pass it has no program for is drawn by the first alone, as without the entry. Without
`fadingMaterials` every draw is as before (`tools/streaming`, `fade-on-identical`). `stats().fade.fadingDraws` counts
the colour pass's draws by the second materials (only with the option).

```ts
import type { MaterialDesc } from 'wallhammer-web/base';
import type { StreamedWorldOptions } from 'wallhammer-web/runtime';
import { StreamedWorld } from 'wallhammer-web/runtime';
declare const options: StreamedWorldOptions;
declare const renderer: StreamedWorldOptions['renderer'];
declare const propDesc: MaterialDesc;
declare const fadingProp: MaterialDesc; // as above

const split = new StreamedWorld({
  ...options,
  materials: { ...options.materials, prop: renderer.material(propDesc) }, // no dither: drawn whole
  fadingMaterials: { prop: renderer.material(fadingProp) }, // only the cells and batches that fade
  fade: { bandShare: 0.1, durationMs: 400 },
});
```

`stats().fade` (only with the option) counts the cells coming in and going out, the bytes kept for going out, the
batches in a band and the draws they add, the draws of cells going out, and the shadow mode in use. What it costs and
what still changes at once:

- A band adds one draw per batch inside it; elsewhere the draw count is that of the world without the option. The
  dither discards fragments, which turns off early depth rejection for the programs that take it (only those).
- Without kept maps, a single map that is refitted every frame is drawn every frame anyway; with the area modes and
  no kept maps the whole map is drawn again on every snapped-eye step while a cell lies in a band.
- A ground (or any mesh) of a cell that does not take the fade still swaps at once. A form whose shading differs much
  from its neighbour shows the dither as a fine pattern during the band; a wider band spreads it over more distance.
- With `durationMs` 0 the cells join and leave at once and only the bands remain; with `bandM` 0 every copy switches
  on its own at the distance (still per copy, not per cell).

The endless example shows it with `#fade=1` (`band=`, `bandm=`, `fadems=`; `lodscale=0.1` brings the form distances of
its props near the eye), and the second program with `#fade=1&fadeprog=split`.

## A sphere world

`SphereWorld` (module `world`) is a second `WorldShape`: a sphere of a radius you choose, made of a cube whose six faces are each a quadtree. Nothing uses it unless you create it; a flat world is not touched.

- **Cells.** `face` of a cell id is the face of the cube: 0 +x, 1 −x, 2 +y, 3 −y, 4 +z, 5 −z. Level 0 is a whole face, a quarter of the way round along its middle (`edgeM(0)`); every level halves it. The grid of a face is spaced evenly in angle (`cubeWarp`), so cells of one level differ in area by a factor of 1.41 at most.
- **Neighbours.** `neighbours(cell)` crosses the edges of the cube. A cell has eight neighbours, seven at a corner of the cube; a whole face has four.
- **Points.** Positions are metres from the sphere's centre, in doubles. `cellAt`, `distanceM` (along the surface, 0 inside the cell) and `cellsNear` look only at the direction of a point, so its height does not matter. `center(cell)` is the middle of the cell on the base sphere and is also the cell origin; cell data are relative to it with the world's axes.
- **Up.** `upAt(p)` points away from the centre. `noiseDomain(p)` is the point of the base sphere under `p`: sample `valueNoise3` / `fractalNoise3` there and the content has no seam and no pole.
- **Shape hash.** `hashKey` holds the radius and the centre, so cell files of another sphere are refused.

**Cells of a sphere.** `spherePatchMesh` (module `gen-core`) builds the surface of one cell: a grid of `quads × quads` on the face, every vertex at the base radius plus `heightAt(x, y, z)` of its point of the base sphere. Heights and colours must be functions of that point alone. Then neighbours agree on their shared border, across the edges of the cube as well, and the mesh carries the shape of the cell one level coarser (`a_coarseShift` along the vertex's own up, `a_coarseNormal`, `a_coarseColor`) and a skirt, like the cell morph mesh of the flat world. `spherePatchRadius` tells where a direction meets the triangles of a level (or of the level above it): stand instances there, with the difference as their own shift. How each quad is cut into its two triangles is `split` (see below).

<!-- check: wrap -->
```ts
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { fractalNoise3, shapeHash, spherePatchMesh } from 'wallhammer-web/gen-core';
import { SphereWorld } from 'wallhammer-web/world';

const shape = new SphereWorld(100_000); // radius in metres; an optional second argument is the centre
const QUADS = 32;

function generateCell(seed: number, cell: CellId): CellContent {
  const patch = spherePatchMesh({
    radiusM: shape.radiusM,
    face: cell.face,
    level: cell.level,
    x: cell.x,
    y: cell.y,
    quads: QUADS,
    // A function of the point on the base sphere; never negative here, so the surface never dips under the sphere.
    heightAt: (x, y, z) => 3000 * fractalNoise3(x, y, z, { cellM: 20_000, octaves: 5 }, seed),
    skirtDepth: shape.edgeM(cell.level) * 0.004,
  });
  return { cell, domainVersion: 1, bounds: patch.bounds, meshes: [{ material: 'terrain', mesh: patch.mesh }], instances: [], shapeHash: shapeHash(shape), error: patch.error };
}
```

**Streaming it.** The manager needs no `face` (all six are streamed) and `rootRange: Infinity`, so every face is always wanted and the far side stays covered by its coarsest cells. Use selection by screen-space error: the error of a cell includes the bulge of the sphere, so a view from far away settles on a few coarse cells by itself.

<!-- check: wrap -->
```ts
import { definePalette } from 'wallhammer-web';
import type { MaterialDesc } from 'wallhammer-web/base';
import { FreeRig } from 'wallhammer-web/camera';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { bindFreeInput } from 'wallhammer-web/platform';
import { StreamedWorld, createEngine, viewerTickets } from 'wallhammer-web/runtime';
import { DEFAULT_STREAMING, GeneratorCellProvider, SphereWorld, pixelsPerRadian } from 'wallhammer-web/world';
declare const canvas: HTMLCanvasElement;
declare const TERRAIN: MaterialDesc; // a material that uses SPHERE_PATCH_GLSL, see below
declare function generateCell(seed: number, cell: CellId): CellContent;
declare function heightAt(x: number, y: number, z: number): number; // the generator's height function

const shape = new SphereWorld(100_000);
const QUADS = 32;
const ROOT_LEVEL = 0;
const MIN_HEIGHT_M = 0; // the lowest height the generator gives

// The camera: up from the shape, height above the surface from the generator's own function.
const start = shape.atHeight([1, 0.6, 0.3], 180_000); // 180 km above the surface, on the line from the centre through a point
const rig = new FreeRig(
  { fovYDeg: 50, minClearance: 2, maxSpeed: 40_000 },
  {
    shape,
    heightAbove: (p) => {
      const b = shape.noiseDomain(p);
      return shape.altitude(p) - heightAt(b[0], b[1], b[2]);
    },
  },
  { position: [start[0], start[1], start[2]], pitchDeg: 89 },
);
const engine = createEngine({
  canvas,
  view: rig,
  palette: definePalette({ sky: '#05070c' }),
  background: [0.02, 0.027, 0.047],
  // A depth mode that reaches from a metre to the far side, and up that points away from the centre.
  renderer: { depth: 'reversed', radialUp: shape.radial },
  environment: { mode: 'day', hour: 13 },
});
const world = new StreamedWorld({
  renderer: engine.renderer,
  config: {
    ...DEFAULT_STREAMING,
    shape, // no `face`
    rootLevel: ROOT_LEVEL,
    leafLevel: 11,
    rootRange: Infinity,
    prefetch: 0.2,
    hysteresis: 0.3,
    screenError: { errorPerEdge: 1 / (8 * QUADS), minErrorPerEdge: 1 / (32 * QUADS), maxErrorPx: 2, maxCells: 900, pixelsPerRadian: 1158 },
  },
  provider: new GeneratorCellProvider(7, generateCell),
  originAxes: 'all', // the render origin follows the camera on three axes
  morph: true, // blend between levels
  // Cells behind the sphere's own horizon are not drawn. The hiding sphere must lie under everything drawn.
  horizon: { center: shape.centerM, radiusM: shape.radiusM + MIN_HEIGHT_M - 2 * shape.facetDropM(ROOT_LEVEL, QUADS) },
  materials: { terrain: engine.renderer.material(TERRAIN) },
  onActivity: () => engine.invalidate(),
});
engine.add(world);

const input = bindFreeInput(engine.canvas, rig, { onChange: () => engine.invalidate() });
engine.renderer.beforeFrame.unshift(() => {
  input.step();
  const eye: [number, number, number] = [rig.position[0], rig.position[1], rig.position[2]];
  world.setFocus(eye);
  rig.origin = [world.origin[0], world.origin[1], world.origin[2]];
  world.setEye(eye);
  world.setTickets(viewerTickets({ eye, altitude: rig.clearance, forward: rig.axes().forward, velocity: rig.velocity, pixelsPerRadian: pixelsPerRadian(engine.canvas.clientHeight, (50 * Math.PI) / 180) }));
});
```

**Shaders.** A renderer made with `radialUp` defines `WH_LOCAL_UP` and gives every shader `localUp(p)`, `localHeight(p)` and `localFrame(p)` (see [Local up](rendering.md#local-up)). The vertex shader of the surface pastes `SPHERE_PATCH_GLSL` after `#include <header>` and blends with the distance measured along the sphere:

<!-- check: skip -->
```ts
// vertex shader
vec3 p = a_pos + u_cellOffset;
float m = spherePatchMorph(p);                       // 0 own shape, 1 the parent's
p += localUp(p) * (a_coarseShift * m);
v_normal = mix(a_normal.xyz, a_coarseNormal.xyz, m); // world axes
// an upright instance: its axes are the local frame of its base point
vec3 world = base + localFrame(base) * (a_pos * scale);
// fragment shader: the sky light of the place
vec3 lit = albedo * lightOnAt(v_world, n, sunVisibility(v_world, n, 1.2), 1.0);
```

**Octahedral normals.** `spherePatchMesh` with `normalEncoding: 'oct16'` (opt-in; the default `'xyz16'` gives the plain bytes) stores each of the two normals of a vertex (its own and the parent's) as an octahedral code of two signed 16-bit numbers and the kind (surface or skirt) in a byte of its own: 4 bytes a vertex fewer (`SPHERE_PATCH_OCT_LAYOUT`, 36 bytes; with cover, extra or both 44, 44 and 52), positions, the shift toward the parent, colours, cover and extra bytes bit for bit those of the plain layout. The worst angular error is under 0.004°. Materials take the attribute locations from `SPHERE_PATCH_OCT_ATTRIBS` (and its `_COVER_`, `_EXTRA_`, `_COVER_EXTRA_` forms); a shader decodes each code with `SPHERE_PATCH_OCT_GLSL` (`spherePatchOctDecode`) before it blends the two, and `sphereGroundVs({ normals: 'oct16' })` (module `env`) does that for the ground. `octEncode16` and `octDecode16` are the same arithmetic on the CPU.

**Horizon culling.** `StreamedWorldOptions.horizon` (off by default) names the centre and the radius of a sphere that hides what lies behind it. A cell is skipped in the view pass when even its highest point, at its nearest distance, is below the horizon of that sphere as seen from the eye: `horizonHidden(eye, radius, nearest, farthest radius)`. The test is on the safe side: it never hides what a straight line of sight reaches. The radius must lie under everything that is drawn: under the lowest height of the content and under the flat triangles of the coarsest cells, which dip inside the sphere between their vertices by up to `facetDropM(level, quads)`. `stats().horizonCulled` counts the cells skipped in the last frame. The shadow pass is not culled by the horizon.

The page `sphere.html` of the endless example is a sphere of radius 100 km built this way (`examples/endless/src/sphere-world.ts`, `sphere-shaders.ts`, `sphere-main.ts`). The golden test of the examples checks the shape ("world sphere shape"), the seams ("gen-core sphere patch seams"), the cells, the horizon test and the cover of all six faces on a descent from 300 km to 30 m. The example `examples/planet` adds the atmosphere and a scripted flight from the surface to orbit and back ([The planet example](planet.md)).

Limits of the sphere shape:

- Positions inside a cell are 32-bit floats relative to the middle of the cell. A whole face of a 100 km sphere has steps of 8 mm; a face of a sphere of 6,400 km has steps of half a metre, which is fine from the distance such a cell is drawn at. Leaf cells are exact to micrometres.
- Blending assumes one viewer, as on the flat world. The skirt covers what remains.
- The shadow map, its modes `'snapped'` and `'cascades'` and the light horizon assume a flat ground along y. On a sphere use the default mode with a `shadowDistanceM` of a few kilometres; far from the +y side of the sphere the fit of the light is looser.
- The environment has one sun direction for the whole world and computes it for a site with up along +y. Sky light and direct light fade where the local up turns away from the sun, but dawn colours do not follow the place. The `sky` include and the sky layer assume up along +y. The atmosphere (off by default) lifts these for a sphere: a sky from the ground to orbit, light computed per place, and `Environment.observer` for the sun by the eye's place; see [The atmosphere](rendering.md#the-atmosphere).

## Content beyond its levels

Objects (instances) exist only in the finest levels of cells. Farther away the surface itself has to look the way they did, or an area covered with them changes colour and loses its outline where they stop. The engine gives the generic parts and does not know what the objects are:

- **A baked cover per vertex.** `SpherePatchOptions.coverAt(x, y, z, height)` (off by default) returns RGBA bytes for a surface point: rgb what the content standing there looks like from afar, a the share of the surface it hides (its density). The content function decides both; use the same rule that places the objects, as an expected value, and a function of the point alone so every level agrees. The mesh then has `SPHERE_PATCH_COVER_LAYOUT`: the plain attributes plus `a_cover` and `a_coarseCover` (the cover on the level one coarser, for the blend), at the locations of `SPHERE_PATCH_COVER_ATTRIBS`. Without `coverAt` the bytes of a patch are what they were.
- **The fade.** `coverFade(objectLevel, cellLevel, morph)` (core, also as `COVER_FADE_GLSL`) is the share of the far look for a cell: 0 in cells finer than `objectLevel` (the coarsest level whose cells hold the objects), 1 in coarser ones, and the cell's own blend factor on `objectLevel` itself. So the change is spread over the band in which that level blends into its parent (needs `morph: true`; `u_cellLevel` is set per cell by `StreamedWorld`), and it meets both neighbouring levels without a step.
- **The objects leave one by one.** `coverKeep(fade, order)` is the size of one object at that share, for a number `order` in 0–1 fixed per object (a hash, or any attribute spread evenly): about `1 − fade` of the objects remain, each shrinking over a tenth of the band. Use it in the colour and in the shadow program.

<!-- check: wrap -->
```ts
import { spherePatchMesh } from 'wallhammer-web/gen-core';
import type { SpherePatchOptions } from 'wallhammer-web/gen-core';

declare const patch: SpherePatchOptions; // the cell, heightAt, colorAt, skirtDepth
declare const density: (x: number, y: number, z: number, height: number) => number; // 0–1, the rule of the content

const { mesh } = spherePatchMesh({
  ...patch,
  // rgb: the mean colour of the objects; a: the share of the surface they hide.
  coverAt: (x, y, z, h) => [52, 84, 40, Math.round(255 * density(x, y, z, h))],
});
// mesh.layout is SPHERE_PATCH_COVER_LAYOUT; the material lists SPHERE_PATCH_COVER_ATTRIBS.
```

<!-- check: skip -->
```ts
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

`u_coverLevel` is the content's own uniform (set it through `StreamedWorld.uniforms`). Return the colour of the objects from `coverAt` also where the share is 0, so the colour does not darken toward the border of a covered area. The sphere page of the endless example does all of this with `#cover=1` (`surfaceCover` in `sphere-world.ts`, the cover materials in `sphere-shaders.ts`). Limits: the cover is a property of the sphere patch only (the flat `cellMorphMesh` has no such attribute), one cover per vertex stands for all content of the cell, and its share does not follow the angle of view.

- **Four more bytes per vertex.** `SpherePatchOptions.extraAt(x, y, z, height)` (off by default) returns four bytes the content gives a meaning, for example the skyline code of `horizonCodeAt` ([The plan of a sphere](generators.md#gen-plan-the-plan-of-a-sphere)) so the surface shader knows where a far light is hidden. The mesh then has `SPHERE_PATCH_EXTRA_LAYOUT` (or `SPHERE_PATCH_COVER_EXTRA_LAYOUT` with `coverAt` too): `a_extra` and `a_coarseExtra` (thinned to the level one coarser like the colour, for the blend) after the other attributes, at the locations of `SPHERE_PATCH_EXTRA_ATTRIBS` or `SPHERE_PATCH_COVER_EXTRA_ATTRIBS`. Blend them in the vertex shader with the same factor as the height. Make the bytes a function of the point alone, so a vertex on the border of two cells and of two levels gets the same bytes from both. Without `extraAt` the bytes of a patch are what they were. The ground's vertex shaders of `env` read the channel with `extra` and hand it on as `v_extra`, with an optional hook that moves the vertex in the colour and the shadow pass alike ([The ground of a sphere from patch cells](rendering.md#the-ground-of-a-sphere-from-patch-cells)).
- **A category in the extra bytes.** The coarse copy is a blend, so a byte that holds an id would show a mix of two ids at the coarser level. `coarseExtra: 'nearest'` gives a vertex off the parent's vertices the four bytes of one end of the parent's edge (or diagonal) it lies on instead: the end nearer in space, on a tie the larger value (the bytes read as one number, the first byte highest). The rule reads only the two ends, so neighbours agree. Only the coarse copy changes; between vertices the rasteriser still interpolates (declare the varying `flat`, or round it in the fragment shader, where an id must stay whole).
- **The diagonal of each quad.** `split: 'shorter'` cuts every quad along the diagonal whose two ends differ less in height instead of always along the one from (i + 1, j) to (i, j + 1) (`'fixed'`, the default), so the edge of a steep wall is no longer a saw. The rule is the pure `spherePatchSplitsAD(split, ra, rb, rc, rd)` on the corners' distances from the centre, which carry the same bits in every cell; the parent's surface the patch blends into is cut by the same rule. Pass the same `split` to `spherePatchRadius` (objects on the drawn ground) and to `sphereStripSurface` (strips on it). A diagonal never lies on a cell's border, so seams and skirts do not change.
- **Weights over a quad.** `quadWeights(ad, u, v, out?)` gives the weights of a quad's corners a (i, j), b (i + 1, j), c (i, j + 1), d (i + 1, j + 1) at a point (u from a to b, v from a to c, 0–1 in grid coordinates) on the triangle of the mesh that holds it; `ad` is `spherePatchSplitsAD` of the corners. `quadValue(ad, u, v, a, b, c, d)` interpolates four corner values with them (heights, a channel). A reader that interpolates the drawn ground itself (a walker's ground, a strip, a check of the mesh) then cuts the quad as it is drawn, with the same arithmetic (written out in the function's comment). It interpolates in grid coordinates; `spherePatchRadius` meets the flat triangle along a line from the centre, which is a different number between the vertices.

```ts
import { quadValue, quadWeights, spherePatchSplitsAD } from 'wallhammer-web/gen-core';

declare const R: number; // radius of the base sphere
declare const h: readonly [number, number, number, number]; // heights of the corners a, b, c, d of a quad
const ad = spherePatchSplitsAD('shorter', R + h[0], R + h[1], R + h[2], R + h[3]);
const heightThere = quadValue(ad, 0.3, 0.6, h[0], h[1], h[2], h[3]);
const w = quadWeights(ad, 0.3, 0.6, new Float64Array(4)); // the same weights, for other channels
```

<!-- check: wrap -->
```ts
import { spherePatchMesh, spherePatchRadius } from 'wallhammer-web/gen-core';
import type { SpherePatchOptions } from 'wallhammer-web/gen-core';

declare const patch: SpherePatchOptions; // the cell, heightAt, colorAt, skirtDepth
declare const kindAt: (x: number, y: number, z: number) => number; // a category id of the content, 0–255
declare const dir: [number, number, number]; // a direction into the cell

const options: SpherePatchOptions = { ...patch, split: 'shorter', extraAt: (x, y, z) => [kindAt(x, y, z), 0, 0, 0], coarseExtra: 'nearest' };
const { mesh } = spherePatchMesh(options);
// mesh.layout is SPHERE_PATCH_EXTRA_LAYOUT; the material lists SPHERE_PATCH_EXTRA_ATTRIBS.
const r = spherePatchRadius(options, dir, 1); // on the triangles drawn with the same split
console.log(mesh.count, r);
```

Narrow, long content (a strip along a broken line) is a second mesh of the cells it passes, at every level, rather than colour in the surface: at a vertex spacing of metres a baked colour blurs and vanishes from afar. The cell generator cuts and fills its ground with `stripCarve`, adds the mesh of `stripMesh` under its own material name, and merges its bounds into the cell's; a cell that `stripTouches` rejects stays as it was apart from its domain version. The strip blends between levels with the surface's blend factor and its vertex shader keeps it a least number of pixels wide, so it stays a thin unbroken line on far levels with no second kind of geometry. Nothing in the runtime changes: a cell already carries several meshes by material name. See [Strips along a surface](generators.md#strips-along-a-surface).

## Packed meshes

A cell's meshes can be stored compactly: positions as 16-bit steps from the cell's corner instead of three floats, and loose triangles as indexed ones. `packMesh` (module `gen-mesh`) does both for any mesh whose layout has `a_pos` as three floats; everything else in a vertex is copied byte for byte.

- Horizontally a cell edge has 16,384 steps (`PACK_STEPS_PER_EDGE`), so a level 8 cell of the flat world (256 m) resolves 1.6 cm and a position may lie up to one edge outside the cell on either side.
- Vertically the step and the height of step 0 are the same for the whole world (`stepY`, `heightOrigin`); with 1/64 m the range is 512 m either side of the origin.
- A mesh without indices is indexed: equal packed vertices are stored once, in the order of their first use. With `spans` (ascending vertex boundaries) vertices are merged only inside a span. Each span is then one run of vertices, and the same span packed alone gives exactly the bytes it has inside the whole mesh, so one object can be overwritten in a cell's vertex buffer without touching the rest.
- A mesh with indices keeps its vertices and their order. Indices are 16-bit when there are at most 65,536 vertices.

`packedMaterial(desc)` returns the material for such meshes. Every vertex shader of `desc` must contain the line `in vec3 a_pos;`. It is replaced by the packed attribute and a function that unpacks it, and `a_pos` becomes that function's value, so the rest of the shader is unchanged. A `'depth'` pass becomes a depth program that unpacks too. The unpacking reads `u_pack` (`packUniform`) and the per-cell `u_cellLevel` and `u_cellOffset` that `StreamedWorld` sets. A shader that declares `u_cellOffset` itself is taken to add it itself: its `a_pos` then stays relative to the cell.

<!-- check: wrap -->
```ts
import type { MaterialDesc, MeshData } from 'wallhammer-web/base';
import { FlatWorld } from 'wallhammer-web/gen-core';
import type { CellId } from 'wallhammer-web/gen-core';
import { packFrame, packMesh, packUniform, packedMaterial } from 'wallhammer-web/gen-mesh';

declare const shape: FlatWorld;
declare const cell: CellId;
declare const mesh: MeshData; // positions in world metres, `a_pos` as three floats
declare const desc: MaterialDesc; // its vertex shader has the line `in vec3 a_pos;`
const STEP_Y = 1 / 64;
const HEIGHT_ORIGIN = 300;

// In the generator: positions become steps from the cell's corner.
const packed = packMesh(mesh, packFrame(shape.edgeM(cell.level), shape.origin(cell), HEIGHT_ORIGIN, STEP_Y));
// On the page: the same material reading the packed position, and the uniform it needs.
const material = packedMaterial(desc);
const uniforms = { u_pack: packUniform(shape.rootEdgeM, STEP_Y, HEIGHT_ORIGIN) };
```

`packed.clamped` counts positions that lay outside the 16-bit range and were moved to its border; it should be 0.

### A surface within a tolerance

`bisectSurface` (module `gen-mesh`) turns a square grid of heights into a packed mesh with as few triangles as an error tolerance allows. The square is two right triangles, and a triangle is cut in two at the middle of its long edge while the grid differs from it by more than `toleranceM` anywhere inside. Flat ground ends up as a few large triangles; broken ground keeps the full grid. A cell of each level samples the ground at its own spacing, so the levels are the densities of the surface.

- `heights` holds `(quads + 3)²` samples with one extra sample all round, used for normals only, so cells that share an edge agree on the normals there.
- Neighbouring cells may be cut differently along their shared edge. Every outer edge gets a skirt `skirtM` deep that hides the gap.
- `cuts` marks sides (low x, high x, low z, high z) as a cut through the ground, for the border of a world that ends: the strip then reaches down to the given height and carries the cut kind.
- `clip` cuts the square off at a rectangle, for a cell that the world only partly covers.

<!-- check: wrap -->
```ts
import { bisectSurface } from 'wallhammer-web/gen-mesh';

declare const heightAt: (x: number, z: number) => number;
const quads = 64;
const edgeM = 512;
const wide = quads + 3;
const heights = new Float32Array(wide * wide);
for (let j = 0; j < wide; j++) {
  for (let i = 0; i < wide; i++) heights[j * wide + i] = heightAt(((i - 1) * edgeM) / quads, ((j - 1) * edgeM) / quads);
}
const surface = bisectSurface(heights, { quads, edgeM, toleranceM: 0.5, stepY: 1 / 64, heightOrigin: 300, skirtM: 8 });
// surface.mesh has the layout BISECT_SURFACE_LAYOUT; surface.triangles of surface.gridTriangles were kept.
```

The mesh is drawn by any material of a height field mesh passed through `packedMaterial` (the attributes are the packed position and the normal with a kind).

## A cache in the browser's storage

`CachedCellProvider` (module `world`) stands in front of another provider and stores finished cells as bytes of the cell format. A cell asked for a second time, in this visit or a later one, is decoded from the store instead of being built. The store is a port (`CellStore`: `get` and `put`); in a browser it is `openByteStore` of `platform`, which keeps byte arrays in IndexedDB.

For mutable worlds pass the same `CellEdits` callback to the worker provider and as the fourth argument of `new CachedCellProvider(workers, store, version, edits)`. A nonempty edit bypasses the base cache, including when it appears during a read. Removing the edit makes the original entry usable again. Call `world.refresh(changedCells)` when editing to invalidate work already in flight and replace resident meshes. Keep blocking generators outside this asynchronous wrapper so their work stays inside the frame budget.

The third argument is a version: a text that names everything the cells depend on (a fingerprint of the data, the generator's version, the world seed). It is the prefix of every key, so cells made from other data are never read, and `keepOnly(prefix)` deletes what older versions left behind.

<!-- check: wrap -->
```ts
import { openByteStore } from 'wallhammer-web/platform';
import { CachedCellProvider } from 'wallhammer-web/world';
import type { CellProvider, CellStore } from 'wallhammer-web/world';

declare const inner: CellProvider;
// The store opens in the background; until then (and where the browser has no storage) cells are simply built.
const opened = openByteStore('my-world-cells');
const store: CellStore = {
  get: async (key) => (await opened)?.get(key) ?? null,
  put: async (key, bytes) => {
    await (await opened)?.put(key, bytes);
  },
};
const provider = new CachedCellProvider(inner, store, 'data-2026-11.generator-3');
void opened.then((s) => s?.keepOnly(provider.prefix));
```

`provider.stats` counts hits, misses, broken entries and bytes. Writes are not awaited, and nothing in the store can reject: a full or missing store only means that a cell is built again.

### Kept stores

`platform` has a second kind of byte store, the kept store (`KeptStore`, a `ByteStore` with more): `openFileStore`
keeps its entries as files in the origin private file system, `openMemoryStore` in memory (Node, tests). Both take the
same options:

- `name`: the store; `version`: a text naming everything that changes the bytes. A store opened with another version
  does not read the old one's entries. The file store keeps each version in a folder of its own under
  `wallhammer-kept/<name>/` and removes the folder of another version when it opens, unless a page still has that
  version open (Web Locks tell; without them no other version is removed).
- `maxBytes` (default 256 MiB): a cap on the stored bytes; the least recently used entries are removed first to make
  room, also when a store is opened with a smaller cap than before. An entry larger than the cap is not written
  (`failedWrites`). Writes, removals and evictions of one opened store run one at a time, so writes at once stay within
  the cap. The cap is per opened store: two pages with the same store each count only what they know, so together they
  may pass it until the next open. An entry the backend could not remove (or not read, for the moment) stays counted.
- `gzip`: entries are compressed with `CompressionStream` where it exists (`store.gzip` says whether it is on).

Every entry carries a header with its key, its length and a checksum (of the key and the stored bytes; the magic, the
flags and the reserved header bytes are checked by value: an unknown flag or a reserved byte that is not zero is a
miss). An entry that is cut short, has a flipped byte or belongs to another key is a miss (`stats.corrupt`), and a write
over it repairs it. Nothing a kept
store does rejects: no file system, a private window, a full quota or a file held by another tab is a miss or a dropped
write. `stats` counts entries, bytes, hits, misses, broken entries, writes, failed writes, removals for the cap, and the
bytes read and written.

<!-- check: wrap -->
```ts
import { openFileStore } from 'wallhammer-web/platform';
import { CachedCellProvider } from 'wallhammer-web/world';
import type { CellProvider, CellStore } from 'wallhammer-web/world';

declare const inner: CellProvider;
// Everything that changes the bytes of a cell goes into the version: the generator, its domain version, the seed.
const version = 'my-world/generator-3/domain-1/seed-7';
const opened = openFileStore({ name: 'my-world-cells', version, maxBytes: 512 * 1024 * 1024, gzip: true });
const store: CellStore = {
  get: async (key) => (await opened)?.get(key) ?? null,
  put: async (key, bytes) => void (await (await opened)?.put(key, bytes)),
};
const provider = new CachedCellProvider(inner, store, version);
// provider.stats: hits, misses, writes, bytes; (await opened)?.stats: entries, bytes, corrupt, evicted …
```

Points to keep in mind:

- **A speed-up only.** The store may be empty at any visit; the page must make everything it needs without it. Safari
  removes storage written by script (OPFS and IndexedDB) after seven days without a visit to the site.
- **Key by everything that changes the bytes.** A version that misses a setting gives cells of the old setting back.
- **Two tabs.** In a worker the file store reads and writes through synchronous access handles, which are exclusive:
  while one tab writes a file, the other's read of it is a miss and its write is dropped. A file read while it is being
  written fails its length or checksum, so it is a miss as well. Two tabs opened with different versions each keep
  their own folder; the older one is removed by the first open after the last tab of it closed.
- **Where.** On the page the file store uses the asynchronous file calls where the browser has them (`createWritable`;
  a write that fails after the stream was opened is aborted, and the entry before it stays). Where the browser gives
  no file system, `openFileStore` resolves to `null`. Where it can read but not write (no `createWritable` on the page
  and no worker), the store opens, reads what is there, and every write is dropped (`failedWrites`).

## Failed cell jobs

A cell job that fails (the provider rejects, a worker throws, the bytes do not decode) is retried, but not at once:

- **Back-off.** After the first failure a cell waits 1 s before its next attempt, then 2, 4, 8, 16 and 30 s at most
  (`retry: { firstMs, maxMs }` in the options of `StreamedWorld`). The wait is kept by cell, also while the manager
  forgets the cell between two requests, and it is measured on the wall clock (`now`). A cell that waits is not
  requested and takes no place among `maxInFlight`: other cells go first, and the world asks for a frame
  (`onActivity`) when the first wait ends, not every frame meanwhile. The wait is cleared for a cell by
  `refresh(cells)`, for every cell by `retryFailed()` (also from inside `onCellError`), and when the cell's content
  arrives.
- **Late results.** A job the world cancelled (the view moved on, `refresh`) that resolves or rejects later changes
  nothing: it is counted as `stale`. A rejection is taken for a cancellation only when the job's own signal was
  aborted; an `AbortError` of a live job is a failure like any other.
- **Reporting.** `onCellError(cell, error, attempt)` hears every failed attempt (1, 2, 3, …) with the provider's
  error, after the failure is recorded; a listener that throws is written to the console and changes nothing else.
  Without it the first failure of each cell is written once to the console; later attempts are not.
- **Errors from workers.** A job that throws in a worker rejects on the page with the worker's message, and its
  `stack` is the worker's stack (marked as coming from a worker).
- **Numbers.** `stats()` has `failed` (failed attempts, as before), `failingCells` (distinct cells failing now),
  `failures` (up to 8: key, cell, attempts, last message, wait left), `retriesWaiting` (failing cells waiting for
  their next attempt) and `stalled`.
- **`settled` and `stalled`.** `settled` keeps its meaning: every wanted cell is drawn. A wanted cell that keeps
  failing keeps it false, so a script that waits for `settled` waits for it. `stalled` is true when the world is not
  settled only because of failing cells that are wanted now: nothing else is in flight, queued, held for upload or
  waiting for the plan. A failing cell the view left (or no tickets at all) does not make it stalled.
  A script can wait for `settled || stalled` and then read `failures`.

<!-- check: wrap -->
```ts
import type { CellProvider, StreamingConfig } from 'wallhammer-web/world';
import type { Material, Renderer } from 'wallhammer-web/render';
import { StreamedWorld } from 'wallhammer-web/runtime';
declare const renderer: Renderer;
declare const terrain: Material;
declare const config: StreamingConfig;
declare const provider: CellProvider;

const world = new StreamedWorld({
  renderer,
  config,
  provider,
  materials: { terrain },
  onCellError: (cell, error, attempt) => {
    if (attempt === 1) console.error(`cell ${cell.level}/${cell.x}/${cell.y}:`, error.message, error.stack);
  },
  retry: { firstMs: 500, maxMs: 10_000 },
});
const s = world.stats();
if (s.stalled) console.log(s.failingCells, s.failures.map((f) => `${f.key} ×${f.attempts}: ${f.message}`));
```

The generation time of cells (`generateMsAvg`) comes from the results: `CellResult.ms` is the time where the cell was
made, and `WorkerCellProvider` sets it to the worker's own time for the job (`WorkerJob.ms`, without any wait for shared
values). A provider that does not report it is timed on the page for a blocking provider only; one cell gives one sample
either way, and `stats().generateSamples` says how many there are (cells read back from a store are none).
`recordGeneration(ms)` is left for time the results do not report.

`CachedCellProvider` is not blocking: on a miss it calls the inner provider from its own promise. Put it over a
provider that works off the page (workers, files); over a blocking one the generation would run outside the frame
budget and without timing.

## Shared values across workers

Cells generated in workers often need the same costly data: a plan of a whole region, a table built from the seed.
Without help every worker builds it for itself, once per worker. A keyed share (`KeyedShare` in `platform`, glued to
cells by `shareCellKeys` in `runtime`) builds each value once per page and hands a copy to every worker that needs it:

1. A job declares its keys before it runs: `keys(seed, cell)`, a pure function.
2. Each key is built once: by a `build(key)` callback on the page, or in a builder worker (`builderUrl`, a script that
   calls `serveShareBuilder(build)`; `builders` of them, default 1).
3. Before the job is posted, the share posts the value (a structured copy) to that worker, or the worker is told it
   will come; the worker adopts it and only then runs the job. Each worker receives a key once.
4. A worker that waits longer than `waitMs` (default 20 s), or hears that the builder failed, builds the value itself.
   Each key of a job waits its own share's `waitMs`.

The contract: **the builder is a pure function of the key**, the same function in the builder and in the cell workers.
The value a worker adopts then equals the one it would build, so a cell's bytes are the same with the share, without
it, after a timeout or after a builder that threw. The worker script names the builder with `provideShared` and reads
values with `sharedValue(key)`, which returns the adopted copy or builds it (once per thread).

<!-- check: wrap -->
```ts
// cell-worker.ts: the same pure builder as the share's.
import { provideShared, sharedValue } from 'wallhammer-web/platform';
import { serveCellGenerator } from 'wallhammer-web/runtime';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
declare function buildRegionPlan(key: string): Float32Array;
declare function planKey(seed: number, cell: CellId): string;
declare function cellFromPlan(seed: number, cell: CellId, plan: Float32Array): CellContent;

provideShared(buildRegionPlan);
serveCellGenerator((seed, cell) => cellFromPlan(seed, cell, sharedValue<Float32Array>(planKey(seed, cell))));
```

<!-- check: wrap -->
```ts
// The page.
import { KeyedShare } from 'wallhammer-web/platform';
import { WorkerCellProvider, shareCellKeys } from 'wallhammer-web/runtime';
import type { CellId } from 'wallhammer-web/gen-core';
declare function planKey(seed: number, cell: CellId): string;

const provider = new WorkerCellProvider(new URL('./cell-worker.ts', import.meta.url), 7);
const share = new KeyedShare({ builderUrl: new URL('./plan-builder-worker.ts', import.meta.url) });
const stop = shareCellKeys(provider, share, (seed, cell) => (cell.level >= 6 ? [planKey(seed, cell)] : []));
share.want([planKey(7, { face: 0, level: 6, x: 0, y: 0 })]); // ahead of need
// share.stats(): per key built / from the store / copies / failed; per worker thread what it built itself (selfBuilt).
```

- **Any pool.** `share.serve(pool, needs)` serves any `WorkerPool`, with `needs(message)` naming the keys of a job;
  `shareCellKeys` is that for `WorkerCellProvider`. It uses `WorkerPool.attachShare`; `WorkerPool.broadcast` is
  unchanged and still sends one message to every worker.
- **Numbers.** `pool.threads` gives, per worker thread, its jobs and their time, the values it built itself and the
  time spent waiting for shared ones. In the endless example (`plans=shared` against `plans=own`), 256 cells of four
  regions on six workers in Node: the share built the four plans once, the workers alone built 24 (four regions in each
  worker).
- **Memory.** A worker keeps every value it adopted or built until `share.forget(key)`, which tells every worker that
  got the key (also one that built it itself) to drop it, between its jobs, and ends a wait for it. `share.keys()`
  lists the keys the share holds; a page that travels forgets the ones far away. `share.stats({ entries: false })`
  gives the totals without the per-key list.
- **One key, one value.** A worker thread has one table of values for every share of its pool, so two shares on one
  pool must not name the same key: a job that two shares name the same key for is rejected. Values go to workers as
  structured copies, so they must survive structured cloning (no functions, no class instances that need their
  prototype).
- **Workers that fail.** A worker whose script does not load, or that reports an error outside a job, is retired: its
  job rejects, it gets no more jobs, and the pool runs on with the others (`pool.alive`). When every worker is retired,
  jobs reject at once. A job that cannot be posted (a share's hook throws, the message cannot be copied) rejects, and
  the worker takes the next job.
- **Between visits.** With `store` (a `ByteStore` such as a kept store) and `codec` (bytes ↔ value), a value is read
  from the store before it is built and written after; `stats().fromStore` counts them. The same rules as for any kept
  store apply: key the store's version by everything that changes the values; it is a speed-up only.

## Edits and refresh

Content that changes after it was generated (damage, say) is kept outside the cells and handed to the generator as edits: opaque text per cell, whose form the content decides. The cell is then a pure function of (seed, cell, edits), so it comes back the same after it left, and a reload with the same edits gives the same bytes.

- An `EditableCellGenerator` is `(seed, cell, edits?) => CellContent`. With no edits or `''` it must give the same bytes as the call without them. A plain `CellGenerator` takes no edits; the two are separate types so a generator whose own optional third argument means something else stays a plain one.
- `GeneratorCellProvider(seed, gen, edits)` and `WorkerCellProvider(url, seed, size, edits)` take a `CellEdits` source, `(cell) => string`, read when a request starts. A non-empty text goes to the generator as its third argument; with `''` the call is exactly `gen(seed, cell)`. `serveCellGenerator` in the worker passes it on.
- `StreamingManager.refresh(cells)` marks cells whose content is out of date and returns how many tracked cells it touched. A job in flight is cancelled (its late result is stale) and requested again. A MESHED cell is forgotten (listed in the next step's `evictions`). A RESIDENT cell stays drawn with its old content; the next step requests it ahead of every other candidate, and when its new content arrives `complete` leaves it RESIDENT. The execution part then swaps the GPU data and calls `swapped(cell, gpuBytes)`, so the cell never leaves the picture. A refreshing cell that stops being wanted is simply forgotten.
- `refreshes()` gives the cells still waiting for new content (`pending`) and all cells refresh touched (`total`). `settled` waits for the pending ones.
- `StreamedWorld.refresh(cells)` does all of it on the GPU side: swap, `onResident` with the new content, shadows drawn again. `busy` stays true while a refresh is pending.

Without a call to `refresh` the manager takes exactly the decisions it took before; the golden test of the engine ("streaming refresh") checks that and the cases above. `FileCellProvider` and `CachedCellProvider` know nothing of edits: a cache keeps the cells as first built, so keep edited cells out of it (or put the edits in its version).

<!-- check: wrap -->
```ts
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import type { StreamedWorld } from 'wallhammer-web/runtime';
import { GeneratorCellProvider } from 'wallhammer-web/world';

declare function generate(seed: number, cell: CellId, edits?: string): CellContent;
declare function editsOf(cell: CellId): string; // e.g. CellStates.text(cell) of sim/destruction
declare const world: StreamedWorld; // streams from `provider`
declare const changed: CellId[]; // the cells that draw what changed
const provider = new GeneratorCellProvider(7, generate, editsOf);
world.refresh(changed);
const { pending, total } = world.manager.refreshes();
```

## A ceiling of GPU memory

`memoryBudgetBytes` bounds what the streamed cells hold on the CPU and the GPU together, and forgets cells that are no longer wanted. A ceiling of GPU memory is a second, separate limit that also counts what is not a cell. It is off by default.

- `StreamedWorldOptions.gpuCeilingBytes` switches it on. Before every step the layer reads `Device.memory().total`, subtracts the cells' own bytes and gives the rest to the manager as `gpuReserveBytes`, so the ceiling holds for everything the page has on the GPU.
- Over the ceiling the manager takes cells off the GPU: first cells kept only by hysteresis, the one wanted longest ago first; then wanted cells from the least urgent. Their CPU data stays, so they come back without a new job.
- Cells kept only by hysteresis also leave when the waiting uploads would not fit beside them, so a cell nobody wants never holds a wanted one back.
- An upload that would not fit waits, and its parent stays drawn in its place.
- Cells of the coarsest level are exempt both ways: the cover of last resort is never dropped, so the ceiling cannot make a hole. Their size is the floor of what the ceiling can reach.
- With selection by screen-space error the plan itself is kept within the room: while the cells it wants would hold more than the ceiling leaves them, the detail is lowered in every direction, by the same steps as for `maxCells` (`counters().detail`), and it comes back once the finer plan fits within 85 %. A loaded cell counts its own bytes, a cell not yet loaded the mean of its level. So wanted cells leave the GPU only in a sudden squeeze, and a turn of the view finds the same detail on every side. Without this the plan would keep wanting cells the ceiling cannot hold, and those least urgent (behind the viewer) would stay drawn by coarse ancestors.
- The ceiling counts everything on the GPU, so targets that grow with the screen (a device pixel ratio of 2 holds about four times the pixels) take room from the cells: set it for the largest screen you expect, or the detail drops there.

<!-- check: wrap -->
```ts
import type { StreamedWorld } from 'wallhammer-web/runtime';

declare const world: StreamedWorld; // created with gpuCeilingBytes: 512 * 1024 * 1024
const { released, deferred } = world.manager.gpuPressure();
const held = world.renderer.device.memory().total;
```

The manager alone takes the same limit as `StreamingConfig.gpuBudgetBytes`. The golden test of the engine ("streaming GPU ceiling") pans for 18 km under a ceiling and checks the bytes after every step.

`StreamedWorld` also takes textures and uniforms per material name (`textures`, `materialUniforms`; both stay reachable as fields and can be changed at any time) and reports cells that reach or leave the GPU (`onResident`, `onReleased`), for code that writes into a cell's buffers. Materials of one streamed layer are drawn in the order of their names without the draw state being reset between them, so give every material of a layer that mixes states its full state.

## Baking cells to files

The endless example can bake cells and verify them. Both run inside the `dev` container:

```sh
docker compose exec -T dev sh -c 'cd /app/examples/endless && pnpm bake'
docker compose exec -T dev sh -c 'cd /app/examples/endless && pnpm verify'
```

`bake` writes into `examples/endless/public/cells/`. Open the example with `#src=files` to read them.

## Known weaknesses

From the project's status notes:

- Clouds, fog and sky shift slightly when the render origin is rebased. With `originAxes: 'all'` this also happens on a change of height, and the environment still takes its heights (fog layer, cloud deck) in render space.
- Without `morph`, level-of-detail changes are visible as jumps. With it, the surface and instances that carry a shift blend; instances still appear at once at the level that first holds them unless their material scales them by the blend (see [Blending between levels](#blending-between-levels)).
- When the budget of cells changes the detail, all blend ranges change by one step (16 %) in the same frame.
- The blend is measured from one viewer. Cells split only because of another ticket (a predicted point far ahead) meet their coarser neighbours with a small step that the skirt covers.
- Cells a preload ticket fetched wait on the CPU until the viewer arrives; then they are uploaded within `uploadMsPerFrame` and, until they are, their parent stands in for them for a frame or a few. There is no way to upload a cell ahead without drawing it.
- The render origin of `StreamedWorld` follows the focus in x and z only, unless it is created with `originAxes: 'all'`.
- Two world shapes exist: the flat one and `SphereWorld` (see [A sphere world](#a-sphere-world) for its limits).
- `streamSolids` follows one level; instances that exist only in coarser cells near the viewer (because the finer ones
  have not arrived) are not solid until a cell of that level is resident there.
