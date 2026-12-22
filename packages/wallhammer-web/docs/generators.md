# Generators

A generator is a pure function: input plus seed gives plain data ([Concepts](concepts.md#1-generators-return-plain-data)). Generators never touch the GPU or the DOM, so they run in Node and in workers.

| Entry | Holds |
| --- | --- |
| `wallhammer-web/gen-core` | Hashes, noise, fields, the cube sphere, strips, instances and groups near the viewer, patch masks, cell ids. |
| `wallhammer-web/gen-mesh` | Mesh generators and the mesh builder. |
| `wallhammer-web/gen-tex` | Texture generators on the CPU. |
| `wallhammer-web/gen-plan` | Coarse plans over a whole sphere. |
| `wallhammer-web/gen-arch`, `gen-ground`, `gen-vegetation` | Content modules: structures, ground, vegetation. |

## `gen-core`: randomness, fields, geometry

**Randomness.** `streamSeed(worldSeed: string, name: string)` derives the numeric seed of a named stream. `hashInts(seed, ...keys)` hashes integer keys; `unit(h)` maps a hash to `[0, 1)`. `rand(seed, ...keys)` and `randRange(lo, hi, seed, ...keys)` combine both, and `pickWeighted(options, r)` picks by weight. `hashString`, `hashInt` and `mix32` are the building blocks. Keys are integers: a fraction is cut off (`k | 0`), so 0.3 and 0.9 hash alike. Quantise a measure first (`Math.floor(x / cellM)`) or hash it whole with `hashFloat(seed, x)`.

**Noise.** Arguments are metres, with the cell size `cellM` in metres.

| Function | Value |
| --- | --- |
| `valueNoise2(x, z, cellM, seed)`, `valueNoise3(x, y, z, cellM, seed)` | Smooth value noise, 0–1. |
| `fractalNoise2(x, z, { cellM, octaves, lacunarity?, gain? }, seed)`, `fractalNoise3(x, y, z, …)` | Octaves summed and normalised. Octave k is `lacunarity` (default 2) times finer and `gain` (default 0.5) times weaker, with the seed `hashInt(seed, k)`. 0–1 for a `gain` that is not negative; a negative `gain` can leave that range, and a weight sum that is not positive returns 0. |

The 3D forms, sampled at the points of a curved surface, have no seam and no pole. All are built from the integer hash, `Math.floor` and arithmetic, so the bits are the same everywhere.

**Noise that matches a shader.** The shader include `<noise>` has its own hash and value noise (`hashU`, `hash2`, `hash3`, `vnoise`, `vnoise3`). Their CPU twins are `shaderHashU(x)`, `shaderHash2U(ix, iy, seed)`, `shaderHash3U(ix, iy, iz, seed)` (the hash words, bit for bit), `shaderHash1`, `shaderHash2`, `shaderHash3` (the word over 2³², in `[0, 1)`) and `shaderValueNoise2(x, y, seed)`, `shaderValueNoise3(x, y, z, seed)` (0–1). Use them to ask on the CPU about a field a shader draws.

- The argument is in lattice cells, as in the shader: for features of `sizeM` metres pass `x / sizeM`.
- Keep every floored lattice coordinate and the one after it within the signed 32-bit range. A seed is taken modulo 2³².
- They are a different field from `valueNoise3`, which uses another hash and takes metres.
- `pnpm check:render` compares the CPU noise with values read from a GPU within 4e-6.

**Fields.** Spatial structures that generators query. Coordinates and distances are metres in the x–z plane.

| Class | Use |
| --- | --- |
| `new HeightField({ stepM, cols, rows, heights, originX?, originZ? })` | A regular height grid: `cols × rows` heights row by row, one every `stepM` from the corner (`originX`, `originZ`, default 0). `HeightField.sample({ …, heightAt })` fills it from a function of world x, z. `heightAt(x, z)` interpolates the two triangles of a cell and clamps a point off the grid to its edge; `contains(x, z)`; `minY`, `maxY`. |
| `HeightField.decimate({ stepM, cols, rows, heights, every, scale?, offset? })` | Keeps every n-th height. |
| `HeightField.coarseSurface(cols, rows, values, n)` | A `Float64Array`: the surface of the grid thinned to every n-th vertex, at every vertex. Needs `n ≥ 1` dividing `cols − 1` and `rows − 1`, or it throws. |
| `new SegmentField(sizeX, sizeZ, bucketM = 8)` | Many segments (`add(ax, az, bx, bz, halfWidth?, owner?)`). `distance(x, z, maxDistanceM, skipOwner = -1)` is the distance to the nearest segment's edge (its half-width subtracted), capped at `maxDistanceM`. |
| `new OutlineField(polygons, sizeX, sizeZ, bucketM = 8)` | `inside(x, z)`, and `distance(x, z, maxDistanceM = 24)`: signed, negative inside. |
| `new Occupancy(sizeX, sizeZ, step = 0.5)` | A grid that marks taken ground, for placement without overlap. |

**Geometry.** `Ring` is a flat `[x, z, x, z, …]` polygon: `ringSignedArea`, `ringsArea`, `pointInRings`, `insetRing`, `distToSegment`, `orientedBox`. `lineRing(points, halfWidth)` is the ring round a polyline.

**A cube blown up to a sphere.** `CUBE_FACE_AXES` (faces 0 +x, 1 −x, 2 +y, 3 −y, 4 +z, 5 −z), `cubeGrid(g, count)` (grid index to −1..1), `cubeWarp` / `cubeUnwarp` (the even-angle spacing), `cubeDirection(face, s, t)` and `cubeDirectionWarped` (the unit direction of a grid point; a point shared by two faces gets the same bits from both), `cubeFaceOf(dir)`, `cubeFaceCoords(face, dir)`, `cubeNeighbour(face, level, x, y, dx, dy)` (null over a corner) and `directionTangents(dir)`.

**Surface of a sphere cell.** `spherePatchMesh({ radiusM, face, level, x, y, quads, heightAt, colorAt?, skirtDepth, … })` builds the mesh of one cell and returns its origin, bounds, height range and error. `face` is 0–5 and `quads` an even number of at least 2; a positive `skirtDepth` adds the skirt. `spherePatchRadius(options, dir, step = 1)` is where a direction meets the triangles of that mesh (`step` 1) or of the level above (`step` 2). Layouts, channels and shaders are in [A sphere world](streaming.md#a-sphere-world).

**Instance cells.** `splitInstanceCells(instances, { stride, bounds, cellM, tiers?, seed? })` sorts an instance stream into square cells of `cellM` metres by base point (x, z); `stride` is in floats and `seed` defaults to 0. Each cell gets a box and its data per tier: tier t keeps record `i` when `hashInt(seed, i) % keep === 0` and multiplies its radius by `widen`. `DEFAULT_INSTANCE_TIERS` keeps all, one in 4 (×1.7) and one in 12 (×2.6). Cells come ordered by row, then column. Feed the result to `InstanceCellLayer` ([Rendering](rendering.md#layers)).

**A queue in a fixed order.** `MinHeap` is a binary min-heap of (key, id) pairs ordered by key, then id, so a search over it gives the same result on every machine. `push(key, id)`, `pop()` (the id; its key in `poppedKey`; throws when empty), `minKey`, `minId`, `size`, `clear()`. Keys must not be NaN. For first-in-first-out among equal keys pass a running counter as the id.

**Cells.** `CellId`, `FlatWorld`, `FACE_FLAT`, `LEVEL`, `cellKey`, `shapeHash` and `CellContent` are in `gen-core` so that generators can produce cells without depending on `world` ([World streaming](streaming.md)).

## `gen-mesh`: meshes

| Export | Output |
| --- | --- |
| `heightFieldMesh(field, baseY)` | Surface plus a vertical skirt down to `baseY`. `HEIGHT_FIELD_LAYOUT`: position as 3 floats, normal as 3 × int16 plus a kind (0 surface, 1 skirt). |
| `lineMesh(paths, heightAt, liftM = 0.3, maxSegmentM = 2)` | Line segments draped over a height function. `LINE_LAYOUT`. |
| `cellSurfaceMesh({ originX, originZ, size, quads, heightAt, colorAt?, skirtDepth })` | One streamed cell's surface relative to its origin, with vertex colours. A positive `skirtDepth` adds a skirt. `CELL_SURFACE_LAYOUT`. |
| `cellMorphMesh(options)` | The same surface (`quads` even, at least 2) that can blend into the cell one level coarser. Returns `{ mesh, minY, maxY, error, skirtDepth }`; an enabled skirt is `max(skirtDepth, 2 × the gap at its border)`. `CELL_MORPH_LAYOUT`, `CELL_MORPH_GLSL`. See [Blending between levels](streaming.md#blending-between-levels). |
| `drapeTiles(field, { rect?, liftM?, tileQuads?, every?, origin? })` | A sheet laid on a height field, lifted by `liftM` (0.15 m), positions only, in tiles of `tileQuads` quads (64) with their boxes. With `every` > 1 it uses every n-th vertex and the highest height around it. `drapeEvery(field, maxVertices, rect?)` estimates an `every` for a vertex budget; check the tiles' real counts when the budget is strict. `DRAPE_LAYOUT`. |
| `prismMesh(shapes, { growM? })` | Upright prisms (walls and lid) over outlines; every vertex carries its prism's table row in `a_ref`. No normals. Returns `{ mesh, min, max }`. `PRISM_LAYOUT`. `triangulateRing(ring)` is its ear clipping. |
| `packMesh(mesh, frame, { spans? })` | The mesh with `a_pos` (three floats required) as 16-bit steps. Returns `{ mesh, spans, clamped }`. See [Packed meshes](streaming.md#packed-meshes). |
| `bisectSurface(heights, options)` | A square height grid as a packed mesh, subdivided by a tolerance. See [A surface within a tolerance](streaming.md#a-surface-within-a-tolerance). |
| `chunkMeshes(meshes, { cellM?, cellKey?, position?, padM? })` | Triangle meshes of one layout cut into spatial chunks: every triangle goes to the cell of its centroid (square cells of `cellM`, 64 m, or `cellKey(x, y, z)`). The position attribute (`position`, default `a_pos`) must be floats of at least three components. Returns `MeshChunk[]` (`{ key, min, max, data, triangles }`); upload each `data` with `renderer.createMesh` before adding it to a `PieceLayer`. |
| `weldMesh(mesh)` | The same triangles with every vertex stored once: vertices equal in all their bytes become one, triangles that lose a corner by it go. A mesh written face by face has three vertices to a triangle and the card computes each. Weld first, then `chunkMeshes`. |
| `PropBox` (type) | A small oriented box prop. |

## Building meshes in your own vertex format

`MeshBuilder<V>` builds triangles in any vertex format. It knows the position, the normal, the transforms and the indices; the rest is a payload `V` per vertex that only your `VertexFormat<V>` reads: `{ layout, stride, write(view, offset, p, n, v, index) }`, where `p` and `n` are already in mesh space.

| Member | What it does |
| --- | --- |
| `new MeshBuilder(format)` | Throws when `format.layout.stride` differs from `format.stride`. |
| `push(m)`, `pop()`, `with(m, fn)` | The transform stack: `m` is a 3 × 4 matrix ([Concepts](concepts.md#3--4-matrices)) that applies before the current transform. `transform` and `mirrored` read the state. |
| `vertex(p, n, v)` | Adds a vertex through the current transform and returns its index. A non-zero normal is normalised. |
| `tri(a, b, c)`, `quad(a, b, c, d)` | Counter-clockwise seen from outside; under a mirroring transform the winding is reversed. |
| `append(other, m?)` | Another builder's vertices and triangles: `m` applies first, then the current transform. |
| `bounds(first?)`, `vertexCount`, `indexCount`, `triangleCount` | Box and counts. |
| `position(i)`, `normal(i)`, `payload(i)`, `setPayload(i, v)`, `edit(fn, first?, end?)` | Read or change vertices; `edit` visits a range and may return a new payload. |
| `positions()`, `normals()`, `indices({ index? })` | New typed arrays, for collision solids or [mesh checks](tools.md#mesh-checks). |
| `positionData`, `normalData`, `indexData`, `setTriangle(t, a, b, c)` | The same numbers without a copy (live, read only), and one triangle rewritten. |
| `vertices()`, `build({ index? })` | The packed bytes and the `MeshData`. `index` is `'auto'` (16-bit up to 65,536 vertices, else 32-bit), `16` or `32`; forcing 16 above that count throws a `RangeError`. |
| `faceNormal(points, out?)` | The normal of a flat polygon given counter-clockwise from its front; zero for a degenerate one. |

```ts
import type { VertexLayout } from 'wallhammer-web/base';
import { MeshBuilder } from 'wallhammer-web/gen-mesh';
import type { VertexFormat } from 'wallhammer-web/gen-mesh';

type Paint = readonly [number, number, number]; // this format's payload: a colour, 0–1

const LAYOUT: VertexLayout = {
  stride: 20,
  attribs: [
    { name: 'a_pos', size: 3, type: 'f32', offset: 0 },
    { name: 'a_normal', size: 4, type: 'i8', normalized: true, offset: 12 },
    { name: 'a_paint', size: 4, type: 'u8', normalized: true, offset: 16 },
  ],
};
const FORMAT: VertexFormat<Paint> = {
  layout: LAYOUT,
  stride: 20,
  write(view, o, p, n, v) {
    for (let k = 0; k < 3; k++) {
      view.setFloat32(o + k * 4, p[k]!, true);
      view.setInt8(o + 12 + k, Math.round(n[k]! * 127));
      view.setUint8(o + 16 + k, Math.round(v[k]! * 255));
    }
  },
};
const b = new MeshBuilder(FORMAT);
const red: Paint = [0.8, 0.2, 0.1];
b.tri(b.vertex([0, 0, 0], [0, 1, 0], red), b.vertex([1, 0, 0], [0, 1, 0], red), b.vertex([0, 0, -1], [0, 1, 0], red));
const mesh = b.build();
```

Data that depends on the finished mesh (baked occlusion, an averaged direction) is filled afterwards: read `positions()` and `normals()`, then write the payloads with `edit` or `setPayload` before `build`.

### Bare shapes

These functions write plain geometry into a `MeshBuilder<V>` at its current transform. For every vertex they call your payload function with a `ShapeVertex`. It is temporary callback data: copy what you keep.

| Field | Meaning |
| --- | --- |
| `p`, `n` | Position and normal in the shape's own frame. |
| `part` | `'side'`, `'start'` / `'end'` for the caps, `'cut'` for the two meridian planes of a partial revolution. |
| `i`, `j` | Grid indices: `i` across (around a revolution, along a section or outline), `j` along. On a cap `i` is the rim corner. |
| `u`, `v` | Shares 0–1 matching `i` and `j`. A plain grid uses index fractions unless it is given `u` and `v` arrays. |
| `face`, `corner` | On flat faces: the face number and the corner in winding order; −1 on smooth surfaces and at a fan's centre. |
| `centre` | True for the centre vertex of a fan. |

| Function | Shape and defaults |
| --- | --- |
| `revolve(b, profile, payload, { segments?, from?, to?, smooth?, capStart?, capEnd?, capFan?, sides?, warp? })` | A surface of revolution about +y from `[radius, y]` points; θ in radians from +z toward +x. 24 segments, the full turn. Radius 0 is an apex. A partial range is open unless `sides` closes it. |
| `sweep(b, path, section, payload, { closed?, loop?, caps?, capFan?, scale?, twist?, up?, smooth?, subdivide?, warp? })` | A section (`[x, y]` across the path) pulled along 3D points with rotation-minimising frames (`pathFrames`). The section is closed by default; a closed clockwise section has its winding reversed. `subdivide` first smooths the path (`smoothPath`); `loop` closes the path. |
| `extrude(b, outline, z0, z1, payload, { capStart?, capEnd?, capFan?, smooth? })` | An outline in the x–y plane pushed along +z, from the lower to the higher of the two depths; both caps by default. `smooth` is a boolean. |
| `polygon(b, points, payload, { fan?, part?, face? })` | A flat simple polygon: a fan when convex, ear clipping when concave, or a fan from a centre vertex with `fan`. |
| `gridSurface(b, cols, rows, at, payload, { smooth?, wrapI?, wrapJ?, flip?, u?, v?, normalAt?, part?, faceBase? })` | Any parametric grid of points stitched into quads; the base of the others. Returns the number of flat faces (0 when smooth). |
| `box(b, min, max, payload)`, `cylinder(b, radius, y0, y1, payload, { radiusTop?, segments?, capStart?, capEnd?, smooth? })` | An extrusion of a rectangle, and a revolution of two points (24 segments, both caps). |

`smooth` picks the normals: `true` (the default: shared vertices), `false` (every cell a flat face) or `'along'` (flat across, smooth along). `warp(p, i, j)` may move every grid point before the normals are taken. Except `gridSurface`, the writers return the index of the first vertex they wrote; `pathFrames` and `smoothPath` return arrays.

```ts
import { MeshBuilder, revolve } from 'wallhammer-web/gen-mesh';
import type { VertexFormat } from 'wallhammer-web/gen-mesh';

declare const FORMAT: VertexFormat<{ shade: number; around: number }>;
const b = new MeshBuilder(FORMAT);
// A vase: darker caps, and the share around kept for a pattern in the shader.
revolve(b, [[1, 0], [1.2, 1], [0.6, 2]], (s) => ({ shade: s.part === 'side' ? 1 : 0.6, around: s.u }), { segments: 32, capStart: true });
const mesh = b.build();
```

`pnpm check:mesh` checks the builder and the shapes without a browser ([Tools](tools.md)).

## Strips along a surface

Narrow, long things that follow a broken line over the ground of a streamed world, on a plane or on a sphere. Three pure parts, used in this order:

1. **The net**: `stripNet(input)` (`gen-core`) takes lines of points on the base surface (`radiusM` 0 is the plane with up +y, else a sphere about the origin), per point a grade (metres above the base surface) and a half-width (metres), a profile and optional nodes at the line ends. A profile has a `section` (pairs across, up: across in half-widths from −1 to 1, points beyond ±1 are a hem hanging from the edge; up in metres), `shoulderM` over which the ground returns to its own height, and `bedM` the ground keeps under the section. It throws on input it cannot use.
2. **The height function**: `stripCarve(net, x, y, z, ownHeightM)` (`gen-core`) is the ground cut and filled to the section minus the bed. It returns `ownHeightM` with the same bits where no line reaches. A `shoulderM` of 0 can leave a step in the ground. `stripTouches(net, x, y, z, radiusM)` says cheaply when a whole cell can skip it; `stripNearest` gives the line that matters most at a point.
3. **The mesh**: `stripMesh(net, surface, cell, options)` (`gen-mesh`) builds the strips of one cell at its level, or null. Segments are cut where they meet the edges of the triangles the cell draws, so the strip folds where the ground folds. Within the section (|a| ≤ 1) a vertex stands at `max(grade + camber × up(a), drawn surface + liftM(level))`, so the body is never under the ground; hems may reach below it. `a_coarseShift` holds the same for the level one coarser.

`flatStripSurface` and `sphereStripSurface` describe the surface the cells draw (`cellMorphMesh` on a `FlatWorld`, `spherePatchMesh` on a sphere). Give them the carved height function, the one the surface mesh uses, and the same `split`.

<!-- check: wrap -->
```ts
import { FlatWorld, flatStripSurface, stripCarve, stripNet, stripTouches, valueNoise2 } from 'wallhammer-web/gen-core';
import { stripMesh } from 'wallhammer-web/gen-mesh';

const shape = new FlatWorld();
const ground = (x: number, z: number): number => 30 * valueNoise2(x, z, 400, 7);
const net = stripNet({
  radiusM: 0,
  profiles: [{ section: [-1.25, -1.2, -1, 0, 0, 0.25, 1, 0, 1.25, -1.2], shoulderM: 14, bedM: 0.3 }],
  lines: [{ points: [0, 0, 0, 600, 0, 400], heights: [10, 12], halfWidths: 8, profile: 0 }],
});
const carved = (x: number, z: number): number => stripCarve(net, x, 0, z, ground(x, z)); // also the cell surface's height
const surface = flatStripSurface({ shape, quads: 32, heightAt: carved });
const cell = shape.cellAt([300, 0, 150], 7);
const o = shape.origin(cell);
const edge = shape.edgeM(cell.level);
if (stripTouches(net, o[0] + edge / 2, 0, o[2] + edge / 2, edge * 0.71)) {
  const strips = stripMesh(net, surface, cell, { coarsestLevel: 4, liftM: (level) => 0.05 + 0.08 * surface.spacingM(level) });
  if (strips) console.log(strips.mesh.count, strips.lengthM); // a second mesh of the cell, under its own material
}
```

The material of the strips includes `<header>` (which has `metresPerPixelAt`), the blend code of the surface and `STRIP_GLSL`, with the attribute locations of `STRIP_ATTRIBS`. `stripWiden` moves the edge vertices outward until the strip is at least `minPx` pixels wide (1.6 here), so a far strip stays an unbroken line:

```glsl
vec3 p = a_pos + u_cellOffset;
p += localUp(p) * (a_coarseShift * spherePatchMorph(p)); // on the plane: u_morphUp and cellMorph(p)
float grow;
p = stripWiden(p, a_side, a_strip, 1.6, grow);
```

Limits: nodes sit at line ends only and are flat at their height; lines do not pass through a corner of the cube and do not close into loops; there is no spatial index (a linear scan with a bounding test per line). Neighbouring cells compute the same border geometry in world space, stored relative to their own origins. The examples `planet` (a forking strip over an edge of the cube) and `endless` (`#strip=1`) use all three parts.

## Instances near the viewer

Small things seen only round the eye are made per square of a fixed fine grid by `nearScatter` (`gen-core`). A square is named by integers, its `key`. The helper hashes the seed, the key, the kind and the candidate's index for the choice of candidates, their jitter, the rolls and the order; with a deterministic `densityAt`, `slopeDegAt` and `fill` a square gives the same bytes in any order and on any thread.

- Per kind, `candidates[k]` is rounded up to g², one jittered candidate in each cell of a g × g grid over the square. `densityAt(kind, u, v)` keeps a share.
- `fill` writes a kept record of 12 floats (`NEAR_FLOATS`): x, y, z in metres relative to the anchor of the set, order | width, height, turn, bend | r, g, b, variant. The helper overwrites the order slot (0–1) after `fill`. `NEAR_LAYOUT` is the matching instance layout (`i_base`, `i_shape`, `i_color`).
- `slope` (optional) leaves out a candidate where the ground is steeper than `maxDeg`: `slopeDegAt(kind, u, v)`, usually `nearSlopeDeg(nearPatch(…))`.
- Within a kind the records are sorted by order, highest first. With the fade (`NearFade`: `reachM`, `band`, `softM`) a record leaves at `nearLeaveM = gain × reach × (1 − band × (1 − order))`, so what can be seen from a distance is a prefix: `nearCount` finds its length. `NEAR_FADE_GLSL` is the same fade for a shader.

On a sphere the squares are those of one level of the cube grid (`NearSquareGrid`): `key(square)`, `centre`, `distanceM(dir, square)` and `near(dir, reachM, out)`, the squares a reach round a direction touches, nearest first, across the cube's edges. `distanceM` is a lower bound: the chord to the square's centre less `halfDiagM`, so give `halfDiagM` at least half the diagonal of the largest square (a square's edge at the middle of a face is `π × radiusM ÷ 2 ÷ 2^level`). With `keepStart: true` the search goes on from a starting square that is out of reach; the result still holds only squares in reach. The ground of a square is the caller's lattice of (sub + 1)² points: `nearLatticeValue` reads a field between the points, `nearPatch` gives the point and outward normal at (u, v), `nearSlopeDeg` its angle to the place's up.

A sphere of radius 150,000 m at level 13 has squares of 28.8 m (half diagonal 20.4 m, so `halfDiagM: 21`). Build each square's lattice inside the loop over `grid.near(dir, reachM, [])`, and subtract the set's anchor from every point in `fill`.

`NearInstanceLayer` of `render` draws such sets ([Instances near the viewer](rendering.md#instances-near-the-viewer)) and `NearDetailStream` of `runtime` streams them round the eye ([Details streamed round the eye](rendering.md#details-streamed-round-the-eye)). See `examples/system/src/details.ts`.

## Patches and gates

Patches over a map (stone fields, clearings) are a `PatchMask`: `{ seed, broad, fine, fineWeight, from, to }`. A broad `fractalNoise3` sets where they lie, a finer one makes their edges ragged, and `patchMaskShare(mask, x, y, z)` is `smoothstep(from, to, (1 − fineWeight) × broad + fineWeight × fine)`. `fineWeight` must be within 0–1 and `to` above `from`, or the mask throws.

`patchMaskReaches(mask, x, y, z, radiusM)` answers for a whole ball from upper bounds of the two noises (`fractalNoise3Range`, `valueNoise3Range`). It never says no where some point of the ball has a share above 0, so a rule may skip every anchor of a cell it says no to and the cells stay the same byte for byte. True does not promise a patch, and the heavier the fine part, the less it rules out. `cubeCellBall(face, level, x, y, radiusM)` is the ball that holds a cube-sphere cell on the base sphere.

The planet example gates its scatter rules this way (`examples/planet/src/world.ts`, `patches=1`).

## Groups round the eye

Things that live in groups near the viewer (a herd, a camp) are made per square of a `NearSquareGrid` by `NearGroups`:

| Option | Meaning |
| --- | --- |
| `grid` | The `NearSquareGrid`. |
| `capacity` | Squares kept in the cache (least recently used out first), empty ones included. Size it for every square a reach touches, or groups are made again on every call. |
| `spreadM` | The farthest a member strays from its home, metres (`habitSpreadM` of every habit). |
| `make(square, key)` | Your pure function: the square's group (`home`, a direction inside the square, and `members`, their habits) or null. |

`near(dir, reachM)` returns every group whose home lies within the reach plus `spreadM`, nearest first; `placeInReach` tests a member's own place. Distances are chords of the base sphere. `made` and `evicted` count the cache's work.

A member's place is a pure function of the time (`habitPlace`): metres along the two axes of the home, and a facing.

| Habit | Place |
| --- | --- |
| `{ kind: 'stand', at, facing, sway? }` | At a point, facing one way. With `sway: { amplitude, periodS, phase? }` (a positive `periodS`) the facing sways. |
| `{ kind: 'loop', path, speedMps, offsetM? }` | Round a closed path. |
| `{ kind: 'file', path, speedMps, behindM, closed? }` | Along a path out and back, or round it with `closed: true`; `behindM` behind the head, where the head was `behindM ÷ speedMps` seconds earlier. |

`nearGroupMember(group, index, timeS, radiusM, heightAt)` returns the member's `SphereGroundPlace` (the point on the ground and `up`, `forward`, `side`); an unknown index throws. `sphereGroundMat34(place, origin)` makes the 12-number instance matrix relative to a render origin, a `Float64Array` unless given an output.

The planet example shows them with `groups=1` (`examples/planet/src/groups.ts`).

## Level sheets of standing water

Water standing in a hollow is a still surface at one height, a piece of the sphere of radius R + level (`gen-core`). The ground is `{ home, radiusM, extentM, quads, heightAt }`: a square `2 × extentM` across round the direction `home`, sampled on `quads + 1` points per side. `quads` must be an even integer of at least 2 and `extentM` positive.

- `levelSheetSpillM(ground)` is the level at which the hollow round `home` spills over the edge of the square.
- `levelSheet({ ...ground, levelM })` floods the grid points under the level that the home's water reaches (4-neighbours; another hollow under the same level stays dry) and keeps every quad with a wet corner. It returns `null` when the home's height is at or above `levelM`. `spills` is true when the water reaches the border.
- Each vertex carries its depth (`LEVEL_SHEET_LAYOUT`: position, normal, `a_depth`, 0 where the ground is above), so a material can fade the edge. The sheet is geometry only; the material is yours.

## `gen-tex`: textures

| Export | Output |
| --- | --- |
| `codeTexture(codes, cols, rows)` | An `r8ui` texture of integer class codes. |
| `colorTable(colors, fallback?)` | A 256-entry colour lookup by code. |
| `boxBlur(src, cols, rows, radius)` | A blurred `Float32Array`. |
| `quantizeValues(values, min, max, out?)` | Numbers as 16-bit words for the value layers. With `max > min`: `min` → 1, `max` → 65,535, outside clamped. Not finite → `NO_VALUE` (0). `wordValue(word, min, max)` turns a word back (NaN for `NO_VALUE`). |
| `wordTexture(words, width, height)` | Words as a two-byte `rg8` texture read with `texelFetch`. `valueTableSize(count)` is the size of a table texture (rows wrap at `VALUE_TABLE_WIDTH`, 1024). |
| `colorRamp(stops, bands?)` | A 256 × 1 `rgba8` ramp; `bands` > 0 gives flat steps. `rampColor(stops, t, bands?)` is one colour. `VALUE_RAMPS`: `viridis`, `heat`, `blues`, `diverging`, `grey`. |
| `new SurfaceRaster(cols, rows, step, base?)`, `lightHorizon(surface, toLight)`, `horizonTexture(horizon, surface)` | The light horizon of a surface, the far term of the renderer's [shadow modes](rendering.md#shadow-modes). The raster holds a height per square cell, from `base(x, z)` and raised by `raisePolygon(rings, top)` and `raiseDisc(x, z, radius, top)`. `lightHorizon` gives per cell the height below which it is hidden from the light (`-Infinity` where nothing hides it). `horizonTexture` packs it as `rg8` with `baseY` and `rangeM`. |
| `new CodeStamp(region, codes, seed)` | Stamps shapes into a rectangle (`CodeRegion`) of a byte raster of class codes (exactly `cols × rows` bytes): `polygon(rings, code, salt)` (even-odd) and `disc(x, z, radius, code, salt)`. A cell's cover is estimated on 4 × 4 samples and a seeded hash is compared with it, so many small shapes keep about their total area, and a raster stamped rectangle by rectangle equals one stamped at once. |

### Noise from a tile

`vnoise` of `<noise>` works out four integer hashes per call, which a phone's graphics card pays for in every pixel. `noiseTileTexture(seed)` holds those hashes for 256 × 256 lattice points and four seeds (`seed` to `seed + 3`, red to alpha), so one lookup gives four smooth fields: channel c of `noiseTile(tile, p)` is `vnoise(p, seed + c)` to one step of 8 bits, for `p` from 0 to 255 cells. Outside that square the tile repeats.

`deviceNoiseTile(device, seed)` (`render`) makes the texture once per device. Bind it in the layer's `bind`, put `NOISE_TILE_GLSL` in front of the shader and declare the sampler `highp`. The sky (`skyTile`) and the soft particles (`noiseTile`) can use it.

## Content module `gen-arch`

Import from `wallhammer-web/gen-arch`. It turns structure recipes into one mesh with walls, roofs, façades, entrances, balconies, cornices and chimneys, and describes the material that draws it.

| Export | Purpose |
| --- | --- |
| `buildBuildingMesh(specs, props, groundAt, dims, options?)` | One `MeshData` (`BUILDING_LAYOUT`) for all specs. Returns `{ mesh, stats, anchored, structures, spans, interiors }`. |
| `BuildingSpec`, `FacadeRecipe`, `EntranceSpec`, `WindowRecipe`, … | The recipe you fill in. Colours are palette rows. |
| `ArchDims` (`ArchMeshDims` and `ArchShadeDims`) | Sizes the generator and the shader take from you. |
| `structureMaterial(dims, options?)`, `structureUniforms(rows)` | The `MaterialDesc` and its uniforms. |
| `BUILDING_VS`, `buildingVs(options?)`, `buildingFs(dims, damage = false, options?)`, `BUILDING_ATTRIBS` | Shader sources and attribute locations, for a material of your own. |
| `buildRubbleMesh`, `rubbleColours` | Rubble from the footprints the destruction model returns. |
| `fallPieces`, `FALL_LAYOUT`, `FALL_ATTRIBS`, `fallingMaterial` | Falling pieces of one event, for `TransientLayer`. |
| `PART_RULE`, `*Key` functions, `describeKey` | Stable part keys of the destructible description. |
| `INTERIOR_DIM`, `ROOM_TYPE`, `cellAt`, `roomAt` | Interior plans. |
| `STRUCTURE_MATERIAL(S)`, `DESTRUCT_DIM` | Destructible materials and description sizes. |
| `windowLightSlot`, `windowShare`, `DEFAULT_WINDOWS` | Environment slot for lit windows at night, in the free lanes `u_time.zw`. |

| `buildBuildingMesh` option | Changes |
| --- | --- |
| `describe` | Also returns destructible descriptions. |
| `states` | Geometry: draws the structures in a damage state. |
| `keepOut` | Structure ids that events never change (marked in the descriptions). |
| `only` | Emits only the structures at these indices of `specs`, and no props. The others still count as neighbours. |
| `interiors` | Also returns the interior plan of every emitted structure, by id. It never changes the mesh. |
| `byParts` | Geometry by parts, also for intact structures. |

| Material flag (all off by default) | Changes |
| --- | --- |
| `damage` | A separate program with the damage look, so intact structures do not pay for it. |
| `framed` | The mesh is drawn in a frame of its own (below). |
| `finishes` | Draws wall finishes, roof covers and shutters. |
| `emission` | Lit windows write emission for [bloom](rendering.md#bloom). |

The colour shader uses `#include <snow>`: register a slot named `snow`, for example `snowSlot()` of `gen-ground`. [Destruction](destruction.md) covers descriptions, damage and falling pieces; [Houses from footprints](cookbook.md#houses-from-footprints) is a worked start.

**Roof kinds** (`BuildingSpec.roof`, type `RoofKind`). A pitched roof aims at the spec's `ridgeY` and takes its eave from `eaveY` within the slope limits of `ArchDims` (`roofSlopeMin`, `roofSlopeMax`, never below `minWallHeight`); raising the eave to the minimum can raise the ridge above `ridgeY`. A roof that cannot be built becomes a flat roof and counts in `stats.roofFallbacks`. The walls close up to the roof.

| Kind | Shape |
| --- | --- |
| `flat` | A flat roof at `eaveY`, with a parapet of `parapetHeight`. |
| `gable` | A ridge along the long axis of `box` (across it with `ridgeAcross`), two faces and gable walls. |
| `hip` | The same ridge, shortened, with sloped faces at the ends. |
| `shed` | One plane rising from the eave on one side of `box` to the ridge on the opposite side, across the short axis (along the long one with `ridgeAcross`); `roofFlip: true` swaps the sides. Needs a run of at least 1 m. Any footprint `gable` takes works. |
| `field` | Irregular footprints: a plane rises from every outline edge. Refined in rounds that halve every edge longer than 1.5 m. `dims.fieldRoofMaxTriangles` (default: no limit) stops the rounds at a triangle budget; the cuts where planes meet come after, so the final count can pass it. |
| `apex`, `dome`, `mansard` | See [Compositions](#compositions). |

### Compositions

A building made of several masses is several ordinary `BuildingSpec`s with the same non-zero `group`. Each part keeps its own footprint, heights, roof and façade recipe, so damage, descriptions, interiors and the massing mesh treat it like any other structure.

- Members of a group ignore each other in the shared-wall test (a wall toward a member keeps its windows). Entrances still avoid a member, unless it is `raised`.
- `BuildingSpec.raised` marks a member that stands on other members: the footprint tests of entrances, steps, balconies and bands of the others ignore it. A part standing on a roof sets `groundMin = groundRef` to the height of its foot.
- `CorniceRecipe.underside` closes a band with a bottom face.

| Kind | Shape |
| --- | --- |
| `apex` | Every outline edge rises to one apex above the box centre. |
| `dome` | The same radial roof with the `ROOF_PROFILE.dome` height profile. |
| `mansard` | A hipped ridge roof with the `ROOF_PROFILE.mansard` profile (steep low, flat high). |

`apex` and `dome` need one convex outline with the box centre at least 1 mm inside every edge, and a rise of at least 0.1 m; otherwise the roof falls back to flat. `BuildingSpec.roofProfile` (a `RoofProfile`: pairs of run share and height share from `[0, 0]` to `[1, 1]`) replaces the profile of `apex`, `dome` and `mansard`, and bends a `gable` or `hip` roof. `WindowRecipe.arch` rounds the head of a window; the entrance kind `arch` is a round-headed opening whose height is `FACADE_DIM.archHeightPerWidth` times its width.

Limits: a part on a roof stands on its own foundation and falls only when your rule says so, not when the roof under it is breached; coplanar walls of two members may flicker.

### Finishes and frames

Finishes are a code in the vertex byte `a_mat.z`, drawn only by the shader variant `finishes: true` (`structureMaterial`, `fallingMaterial`, `buildingFs`); the vertex layout is the same without it.

| Bits of `a_mat.z` | Holds | Values |
| --- | --- | --- |
| 0–1 | Window style | |
| 2–3 | `WALL_FINISH` | `render` (0, plain), `frame` (timber posts about every 1.2 m, rails at the storey lines, some braces), `stone` (courses of 0.3 m, staggered joints), `boards` (upright boards of 0.18 m) |
| 4–5 | `ROOF_COVER` | `courses` (0), `thatch` (soft courses of 0.5 m, a darker ragged eave), `slate` (small dark tiles), `shingle` (wooden shingles) |
| 6 | Shutters (`WindowRecipe.shutters`) | Two leaves in the façade's accent colour, on windows outside balcony columns |

In `a_bits.y`, bit 7 marks an arched window and bits 4–6 hold the door kind (0–4); `a_win.y` is the window's height.

**Frames.** `framed: true` draws a mesh in a frame of its own: the vertex stage multiplies by the uniform `u_frame`, a `mat4` of rotation and translation only (no scale, no shear), set per draw. A structure is built where the generator expects it (y up) and stood on a curved body by its matrix. Lighting, snow and fog follow the local up (`WH_LOCAL_UP`).

A wall along a line is an ordinary structure over `lineRing(points, halfWidth)`; a breached one shows a hollow shell. Interior plans divide every storey the same way.

### Distant levels of structures

| Level | Export | What it gives |
| --- | --- | --- |
| Middle | `buildMassingMesh(specs, dims, { only?, origin? })` | One indexed mesh (`MASSING_LAYOUT`, 28 bytes per vertex) with a prism per structure, from below the ground to a flat top (between eave and ridge for a pitched roof), holes of the footprint kept. Returns `{ mesh, spans, minY, maxY, structures }`. Positions are relative to `origin` (default 0, 0, 0): draw with `u_cellOffset` = origin − render origin. |
| Middle | `massingMaterial(dims, { emission? })` | Light, shadow, fog, wetness and snow as the full material, and the mean colours of what it draws; no finishes. Uniforms `u_rows` (`structureUniforms`), `u_fade`, `u_cellOffset`. |
| Far | `stampFootprints(stamp, specs, codeOf, only?)` | Nothing to draw: the footprints go into a ground class raster through a `CodeStamp`, and the ground bake paints them like any other class. Returns the number stamped. |
| Far | `roofTones(color, albedoScale = 1)` | Three tones of a roof covering for such a class. |

The vertices of a structure are consecutive in the massing mesh (`spans`). Hide one by writing zeros over its span; show it again with the bytes of the same structure built alone with the same origin.

The generator does not choose a level. Which one is drawn, and the cross-fade between two, is `LevelFade` with `withFade`: [Levels of detail with a fade](rendering.md#levels-of-detail-with-a-fade). The massing material already contains the fade. The plain full material casts its shadow with the built-in depth program, which stays whole during a fade; its `framed` and `damage` variants have shadow programs of their own.

### Tall buildings

`buildTowerMesh(specs)` makes a district of tall buildings: one indexed mesh (`TOWER_LAYOUT`, 40 bytes per vertex) from a footprint, a height, a wall colour and a seed each. The seed chooses what the recipe leaves out: `form` (`slab`, `steps`, `cut`, `notched`, `pair`), `facade` (`punched`, `ribbon`, `glass`, `fins`) and `top` (`flat`, `machinery`, `lantern`, `mast`). Below 32 m a building is a plain block. It returns `{ mesh, tops, spans }`; `tops` holds the highest point of each building.

The mesh has no windows. Every wall knows its size in metres, and `FACADE_GLSL` draws the façade from it in your fragment shader: whole bays and storeys, panes set back behind the wall, rooms behind the glass, lights by room and by floor. Patterns are integrated over the pixel and fade to their mean, so a far skyline is calm. Reflections, light and air stay yours.

```glsl
// a_wall and a_code come from the vertex; t is the direction along the wall.
vec3 t = vec3(n.z, 0.0, -n.x);
vec3 toEye = vec3(dot(eye, t), eye.y, dot(eye, n));
Facade f = facade(v_wall.xy, v_wall.zw, v_code, v_color, toEye, share);
```

`share` is the share of rooms with a light on, 0–1. The example `destruction` has such a town on its horizon (`src/skyline.ts`).

## Content module `gen-ground`

Import from `wallhammer-web/gen-ground`: ground and markings. The module holds no colour names and no project sizes. Every export: [Reference](reference.md).

- `groundBake(input, kerb)` returns a `BakeDesc` that bakes ground colour and surface kind from a class raster; `renderer.bake` runs it. `buildOcclusionMask(input)` returns CPU data, an `OcclusionMask` (`data`, `cols`, `rows`).
- `buildGroundMarkings` makes painted strips draped on the terrain; `TERRAIN_MATERIAL`, `MARKING_MATERIAL` and `groundUniforms` draw both.
- `seasonSlot` puts the season in `u_season` (read by the terrain and the vegetation shader; its shadow key is the leaf density to three decimals); `snowSlot` gives the `snow` include ([Seasons and snow](environment.md#seasons-and-snow)).

## Content module `gen-vegetation`

Import from `wallhammer-web/gen-vegetation`: vegetation and its placement. Every export: [Reference](reference.md).

- `plantTrees` places deterministically from a canopy raster and placement rules; `buildTreeBatches`, `packTreeInstances` and `treeBatchUniforms` make instanced vegetation with levels of detail for `InstancedLayer`, drawn by `VEGETATION_MATERIAL` with `vegetationUniforms`.
- `vegetationSieve(foliage)` is a predicate: whether to draw the canopy as a sieve (`foliage < 0.999`).
- `swaySlot` puts the sway in `u_wind.zw`. The vegetation shader reads the season slot and includes `<snow>`: register `seasonSlot` and `snowSlot` (both of `gen-ground`) with it.

## `gen-plan`: the plan of a sphere

Import from `wallhammer-web/gen-plan`. A coarse plan over a whole sphere, made once before any cell is generated, so that a cell can ask what passes through it without knowing its neighbours. Plans are plain data (numbers, records, typed arrays): they can be structured-cloned to workers; a file format is yours to define. The same inputs give the same bits when the input fields and cost callbacks are reproducible (`detSin`, `detCos` of `base` rather than `Math.sin`).

**Grid.** `sphereGrid(radiusM, level)` is one node at the middle of every cell of one level (an integer 0–13) of the cube sphere: `6 × 4^level` nodes, node = `face × n² + y × n + x`.

| Function | Gives |
| --- | --- |
| `gridNeighbours` | Up to eight neighbours across the seams of the faces: seven at a corner of the cube, four at level 0. |
| `gridNodeAt`, `gridDirection` | The node of a direction; the direction of a node. |
| `gridNodeArea` | An estimate of a node's area in m², from its middle. |
| `gridSample` | A field of one value per node, read bilinearly at any direction. |
| `gridWeights(grid, x, y, z, nodes, weights)` | Writes the nodes (`Int32Array`) and weights (`Float64Array`, both of 4) behind that read and returns their count, 3 or 4. |

**Drainage.** `drainGrid(grid, heights, { baseLevel, minPoolNodes, minPoolDepth, supply? })` fills every hollow to its sill by a priority flood from the nodes at or under `baseLevel` (from the lowest node when there is none). It returns per node the filled height, the node it drains to (`to`), an `order` in which every node comes before the one it drains to, the gathered `flow` (`supply` defaults to 1 per node) and the `pool` it lies in. `heights` and `supply` must have `grid.count` entries. `traceChannels(grid, drainage, { minFlow })` cuts the nodes with enough flow into chains; each ends in a base node, a pool or another chain.

**Channel classes.** `channelOrder(channels)` gives the Strahler order of every channel. `channelFlow(channels, flow)` copies the flow to every entry of the chains (`along`) and gives per channel the flow it hands on (`out`). `classifyByThresholds(values, thresholds)` returns a `Uint8Array` of how many of the thresholds each value reaches: at most 255 thresholds, ascending and not NaN; a NaN value is class 0.

**Lines.** A line is a `Float64Array` of unit directions.

| Function | Gives |
| --- | --- |
| `smoothLine(points, rounds)` | The line smoothed, its ends kept. |
| `fallingGrade(heights, minDrop)` | A profile that drops at least `minDrop` per sample; use `minDrop ≥ 0` for one that never rises. |
| `lineLengths(points, radiusM)` | Metres along great arcs up to each point. |
| `lineAt(points, lengths, alongM, out)` | Writes the direction and the unit heading at a distance (clamped to the line; a zero heading where there is no tangent). |
| `limitGrade(lengths, heights, maxGrade)` | The profile changed as little as needed so that no step is steeper than `maxGrade`, both ends kept. |
| `lineTiles({ level, radiusM, start, points, reachM })` | Per tile (a cell of `level`) every line within its reach. `start` holds the first point of each line plus the total; `reachM` is per line. A tile may list a line that does not reach it; it never misses one that does. |
| `tileLinesAt(tiles, x, y, z)`, `tileLinesOfCell` | `{ from, to }` into `tiles.lines` for the tile at a direction or for any cell, or null. |

**Choosing places.**

- `gridSteps(grid, marks, maxSteps)` gives per node the steps over the eight neighbours to the nearest marked node, capped at `maxSteps` (an integer 0–255; one mark per node).
- `gridSlopeAt(grid, heights, unitM, node)` is the greatest height change from a node to a neighbour, up or down, per metre of chord.
- `pickSites(grid, score, { count, spacingM, minScore, taken, accept })` takes nodes from the highest score down (ties: the lower node), skips any nearer than `spacingM` in a straight line to one already picked or `taken`, and asks `accept` only then. It stops at `count` or below `minScore`.
- `plotsAlong(lines, { frontM, depthM, setbackM, gapM, seed, blocked })` walks both sides of each line (x z pairs in a plane, metres) and returns an array of rectangles squared to it; `blocked(x, z)` refuses a plot whose middle or a corner it holds. Each plot carries its middle, the unit vector toward its line, its size and the line.

**Joining places.** A `StepCost` `(a, b) => number` prices the step from a node to its neighbour: finite and above 0, or `Infinity` for a closed step; anything else throws.

- `routeGrid(grid, { from, to, cost, maxNodes, scratch })` returns the nodes of the cheapest chain of steps, both ends included, or null when `to` cannot be reached or `maxNodes` nodes were settled first. It is exact for any cost. `routeScratch(grid)` makes arrays it reuses between calls. Ties go by cost, then source, then node index.
- `routeRegions(grid, { sources, cost, maxNodes })` is one search from many nodes at once: per node the index of the source that reaches it most cheaply (`owner`, −1 none), that `cost` and the node it came from (`prev`, −1 at a source). A source that is not a node of the grid throws.
- `regionLinks(grid, regions, cost)` gives, per pair of sources a < b whose regions touch with a finite step, the cheapest crossing from a's side: `regions.cost[nodeA] + cost(nodeA, nodeB) + regions.cost[nodeB]`.

```ts
import { gridDirection, limitGrade, lineLengths, regionLinks, routeGrid, routeRegions, routeScratch, sphereGrid } from 'wallhammer-web/gen-plan';

const g = sphereGrid(1_000_000, 4); // 1,536 nodes
const h = new Float32Array(g.count).map((_, i) => (i * 53) % 300);
const cost = (a: number, b: number): number => (Math.abs(h[b]! - h[a]!) > 250 ? Infinity : 1 + Math.abs(h[b]! - h[a]!) / 100);
const way = routeGrid(g, { from: 10, to: 900, cost, maxNodes: g.count, scratch: routeScratch(g) });
const regions = routeRegions(g, { sources: [10, 900, 1500], cost, maxNodes: g.count });
const links = regionLinks(g, regions, cost); // links.a[i], links.b[i], links.cost[i]
if (way) {
  const pts = new Float64Array(3 * way.length);
  way.forEach((n, k) => pts.set(gridDirection(g, n), 3 * k));
  const profile = limitGrade(lineLengths(pts, g.radiusM), Array.from(way, (n) => h[n]!), 0.1);
}
```

**Skyline.** `gridHorizon(grid, heights, unitM, x, y, z, options, out)` writes the sine of the skyline's elevation toward each of the four `HORIZON_AXES`, sampled up to `reachM`, with heights under `floorM` counted as `floorM`. A code is one byte per direction: `horizonCode(s)` = `round(255 × sqrt(clamp(s, 0, 1)))`. `horizonField(grid, heights, unitM, options)` computes node codes on first use into a table of `slots` entries (a positive integer, default 65,536); `horizonCodeAt(field, x, y, z, out)` blends the codes of the nodes round a direction, so any caller gets the same four bytes for a point. `horizonLit(code, up, toLight, soft)` turns a code into 0 (hidden) to 1 (lit) for a far light; `HORIZON_GLSL` is the same for a shader. Carry the code to the GPU as the sphere patch's extra channel ([Content beyond its levels](streaming.md#content-beyond-its-levels)).

## Rules for a new generator

1. Output plain data of `base`. No GPU, no DOM.
2. Take a seed and derive randomness with `hashInts` over **input** keys. No `Math.random`, no `Date`, no `performance.now`.
3. Put a generic generator in `gen-mesh` or `gen-tex` (no use-case words) and a content generator in `gen-arch`, `gen-ground` or `gen-vegetation`. Content of one project stays in the app ([Architecture](architecture.md)).
4. Add a golden recipe ([Tools](tools.md#golden-hashes)). [Recipes](recipes.md#add-a-generator) has a worked example.
