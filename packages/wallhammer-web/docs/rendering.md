# Rendering

The renderer lives in `wallhammer-web/render`. It draws a list of layers through four passes, owns the shadow map and compiles materials. The GPU is hidden in `wallhammer-web/gpu` (`Device`). [The environment](environment.md) has the light, the sky, the weather and the clouds.

## Passes

`renderer.render(view)` does this, in order:

1. With a lost context it returns `lastStats` and draws nothing.
2. The `onBeforeFrame` hooks run, in the order they were added. `onBeforeFrame(fn, { early: true })` puts `fn` before every hook added so far, so it runs before the environment link computes the frame's light. The call returns the function that removes the hook.
3. Without scene bounds (`renderer.bounds`, `createEngine({ bounds })`, a scene or a streamed world) the frame is cleared to the background and presented. Nothing else runs.
4. The Frame block is uploaded, then every layer's `prepare(device, view)` runs.
5. The passes run, then the frame is presented (bloom, the grade and [a pass of your own](#a-pass-that-shows-the-picture) happen there).

| Pass | When | What |
| --- | --- | --- |
| `shadow` | When the shadow map or a part of it needs drawing ([Shadows](#shadows)). | Depth from the light. Programs read the light matrix as `u_lightRender`. |
| `color` | Every frame with `renderer.mode = 'color'` (default). | The image. |
| `overlay` | After `color`. | Things drawn on top. |
| `data` | In place of `color` and `overlay` with `renderer.mode = 'data'`. | Flat data colours. |

`ctx.pass` tells a layer which pass is running. `Material.program('data')` falls back to the `color` program, but `MeshLayer` and `InstancedLayer` draw only in the passes their material defines: a colour-only material shows in the data view only with `passes: ['color', 'data']`.

## Layers

A layer implements `Layer`:

| Member | Meaning |
| --- | --- |
| `draw(ctx)` | Required. Called once per pass. `ctx.device` draws; `ctx.count(triangles)` records a draw call in the statistics. |
| `name` | Optional; shown in profiles and in warnings. |
| `prepare(device, view)` | Once per frame that draws the scene, after the Frame block is uploaded and before the first pass. The place to fill a target of the layer's own. |
| `cull(volume, purpose, view)` | Selects what the layer draws: `purpose` is `'shadow'` (the light's volume, or the volume over one redrawn part of the map) or `'view'`. Returns the number selected. Called when the renderer selects again, not every frame. |
| `cullStale()` | True asks the renderer to select again this frame (after an add). How much is redrawn depends on the shadow mode and on `shadowCasters`. |
| `shadowCasters`, `shadowDirty()` | `'dynamic'` and a per-frame answer, for casters that move ([Moving casters](#moving-casters)). |
| `dispose()` | Frees the layer's GPU resources. The renderer never calls it. |

**Order.** The main passes draw layers in the order of `renderer.layers` (`renderer.add`, `renderer.addBefore(layer, before)`, `renderer.remove`). In the single-map shadow pass the static casters come before the dynamic ones. The pass's base state is set before each layer and restored after it; `renderer.passDrawState(pass)` returns it.

**Stages.** `engine.add(layer, { stage?, before? })` keeps this order: `'sky'` (the sky or the atmosphere, the cloud shadows), `'world'` (default: opaque layers, water and other surfaces below the clouds), `'clouds'` (the volumetric clouds, then what blends in front of them), the precipitation, `'overlay'`. A layer goes to the end of its stage, or just before `before` and into its stage. Adding a layer again moves it; `engine.remove(layer)` takes it out.

**Ownership.** `Engine.dispose()` removes all layers and disposes the ones the engine made (sky, atmosphere, cloud shadows, cloud volume, precipitation). A layer you added stays yours: remove it from the renderer first, then call its `dispose()`. Programs live as long as the device.

### Ready-made layers

| Layer | Use it for | Culling | Notes |
| --- | --- | --- | --- |
| `MeshLayer` | One mesh, one material. | None. | Uniforms, textures (bound to units 1, 2, … in order) and an optional `bind` hook. Passes default to those the material defines. |
| `PieceLayer` | Many meshes with their own boxes: tiles, chunks. | Each piece by its box (`{ mesh, min, max }`). | One draw per kept piece. `add` and `remove` mark it stale. `drawn`: pieces in the last colour or data pass; `bytes`: their GPU buffers. `order: 'front-to-back'` sorts by depth of the box centre (default `'added'`). `lights`: a point light list per piece. |
| `InstancedLayer` | A few thousand instances. | Each instance as an upright segment (`bounds.position`, `bounds.height`) widened by `bounds.radius`; kept ones are copied to the GPU. | `batches = [{ lods, instances, all, uniforms }]` with meshes from `renderer.createMesh(shape, material, instances)`. The view cull picks one level with `levelOfDetail()`; shadows use level 0. Under radial up pass `upCenter: () => renderer.upCenter()`. |
| `InstanceCellLayer` | Many thousands of instances over a large area. | Each cell of `splitInstanceCells(data, { stride, bounds, cellM })` (`gen-core`) as one box. | `addGroup(lods, cells, layout, uniforms?)`. A cell picks its level and thinning tier by distance (`detail: { lodSteps, tierSteps }`). Shadows use level 0. An orthographic view uses one distance, `orthoDistance(view)`, default `view.metresPerPixel × view.dpr × 1100` metres. |
| `StandingSetLayer` | Thousands of standing copies, each with a matrix of its own. | By chunks of `chunkM` metres. | One draw per set and pass ([Copies that stand](#copies-that-stand)). |
| `InstanceSetLayer`, `ParticleLayer`, `ContactTrailLayer` | Moving meshes, particles, marks. | – | [Point lights, particles and instance sets](#point-lights-particles-and-instance-sets). |
| `TransientLayer` | Pieces on closed-form tracks driven by `u_time.x`, plus dust puffs ([Destruction](destruction.md)). | – | Nothing is integrated per frame. Constructed with `clock: () => animationTimeS` it redraws the shadow map while a batch moves; without a clock, invalidate the shadows yourself. |

<!-- check: wrap -->
```ts
import type { MeshData } from 'wallhammer-web/base';
import { MeshLayer, PieceLayer } from 'wallhammer-web/render';
import type { Material, Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const material: Material;
declare const ground: MeshData;
declare const tiles: { mesh: MeshData; min: [number, number, number]; max: [number, number, number] }[];

// One mesh with a uniform.
renderer.add(new MeshLayer({ material, mesh: renderer.createMesh(ground, material), uniforms: { u_albedo: { vec3: [0.6, 0.6, 0.5] } } }));

// Tiles, each culled by its box. Pieces may arrive later; the next frame culls them in.
const tileLayer = new PieceLayer({ material });
for (const t of tiles) tileLayer.add({ mesh: renderer.createMesh(t.mesh, material), min: t.min, max: t.max });
renderer.add(tileLayer);
```

### Targets of a layer's own

| Factory | Makes | Read as |
| --- | --- | --- |
| `device.colorTarget(width, height, count, format)` | `count` colour textures, `'rgba8'` or `'rgba16f'`. | 2D textures. |
| `device.volumeTarget(width, height, depth, format)` | A 3D texture, `'r8'` or `'rgba8'`; linear filter, wraps in all axes. A layer is one z slice. | `highp sampler3D`, bound with `device.volumeTexture(unit, target)`. |
| `device.cubeTarget(size, format)` | A cube map. A layer is one face: +x, −x, +y, −y, +z, −z. Filtering crosses the faces' edges. | `samplerCube`, bound with `device.cubeTexture(unit, target)`. |

- The factories return `null` when the target is not available: a lost context, a format the card cannot draw into, a size past the device's limits, an incomplete framebuffer. The binding calls return nothing and take `null` to unbind.
- `device.fill(target, program, uniforms?)` draws one triangle over a colour target; `device.fillLayer(target, layer, program, uniforms?)` over one slice or face. Both change the viewport and the draw state: call them in `prepare`, not in `draw`.
- The targets count under `targets` in `device.memory()` and come back empty after a context loss: fill them again. `deleteLayeredTarget` deletes a volume or cube target.

### Updating part of a 2D texture

`device.updateRgba8Region(texture, source, rowPixels, x, y, width, height)` uploads a rectangle of a non-mipmapped RGBA8 texture. Coordinates and sizes are pixels. `source` is the whole image and `rowPixels` its full width, also when only part of a row changed.

- It throws `TypeError` for another kind of texture, a wrong row width or, with `retainUploads`, another array than the texture was made from.
- It throws `RangeError` for sizes that are not positive integers, a rectangle outside the texture or a source that is too short, also during a context loss.
- With `retainUploads` a restore reads the same array, including edits made while the context was lost.

### Texture units

A unit holds a 2D, a 3D and a cube texture side by side. A program must not read two kinds from one unit: give each sampler a unit of its own (`device.fixSampler(name, unit)`).

| Unit | Who | When |
| --- | --- | --- |
| 0 | The shadow map (`TEXTURE_UNITS.shadowMap`). | Held during the main passes. |
| 1–11 | The layer that is drawing (`LAYER_TEXTURE_UNITS`). `MeshLayer` starts at 1. | During its own `prepare` or `draw`. The next layer binds over it. |
| 7–11 | `CloudVolumeLayer`: noise volumes, weather map, scene depth, its own targets. | During its own draws. |
| 11 | The liquid's near surface and shafts: scene depth (`LIQUID_SCENE_UNIT`). | During their own draws. |
| 12 | The cloud shadow texture (`cloudShadow`). | Held from the cloud shadow layer's `prepare` to the end of the frame, with `cloudShadows`. |
| 13 | Nobody (`spare`): the engine's layers select it after their binds, because a texture made or uploaded lands on the selected unit. | Keep it empty. |
| 14 | The atmosphere's tables (`atmosphereTables`). | Held for the colour pass, with `atmosphere`. |
| 15 | The light horizon (`shadowHorizon`). | Held during the main passes in the area shadow modes (a placeholder without a horizon). |
| 16 | The shadow map of the light direction before the last step (`shadowMapPrev`). | Held during the main passes by a renderer made with `shadows.lightFadeS` (outside a fade the shadow map itself). |

- `HELD_TEXTURE_UNITS` lists 0, 12, 14, 15 and 16. Holds are released at the start of every frame; a hold is `Device.holdTexture(unit, texture)`.
- `layerTextureUnit(i)` maps the whole numbers 0–10 to units 1–11 and throws for anything else. Keep a `MeshLayer`'s texture list within the same limit.
- The renderer checks the held units after every layer's `prepare` and `draw`. Where a layer left another 2D texture on one, it binds the held texture back and warns once per layer name and unit (`renderer.heldClashes`). With `heldUnits: 'throw'` (option or property) it throws. Only binds made through the device are followed.
- In `present` the copy to the canvas uses unit 0 for the picture and bloom unit 1 for its levels.

## Value layers

Three layers show numbers over a scene through a colour ramp. You give values, a range and a ramp, and draw the legend yourself.

| Layer | Draws | Options (default) |
| --- | --- | --- |
| `RasterValueLayer` | A grid of values on a sheet over the ground (`drapeTiles`). The cell a fragment shows follows from its world position, so grid and sheet need not match. | `opacity` (0.75), `range` ([0, 1]), `smooth` (true): values blend between cell centres, missing cells take no part and the sheet fades out over valid weights 0.4–0.6. `lookup: { cells, rows }`: a cell names a table row (row + 1, 0 = nothing), with a darkened border between rows. |
| `PointValueLayer` | Discs that face the view, one per point (`points`: x, y, z, radius in metres); one instanced draw. Constructed with `{ points, ramp }`. | `opacity` (0.9), `sizeByValue` (0; at 1 the radius factor is `0.35 + 0.65 × √t`, `t` the ramp position), `minRadiusPx` (2), `radiusScale` (1), `depthTest` (off: over the whole image). |
| `ShapeValueLayer` | Prisms (`addShapes(prismMesh(shapes, { growM }))`, each shape `{ ring, minY, maxY, ref }` with `ref` its table row), blended with depth and a polygon offset. Constructed with `{ rows, ramp }`. | `opacity` (0.9), `neutral` (`null`: rows without a value are not drawn). |

- **Values are 16-bit words** (`quantizeValues(values, min, max)`): 0 means no value (from `NaN`), 1–65535 span `min`–`max` linearly. One `Uint16Array` per time step: a word per grid cell (row by row, row 0 first), per point or per table row.
- **Time steps.** `show(a)` shows one step, `show(a, b, mix)` blends two; where only one has a value it fades in or out. The layer caches two steps by array identity: pass the same arrays again, and make a new array when a step's contents change.
- **Style.** `setStyle({ opacity, range })`; `range` is the part of the value range the ramp spans. `setRamp` replaces a raster layer's ramp.
- **Passes.** `color` and `data`, never `shadow`, without light or haze. Add them after the layers they lie on. `dispose()` frees their meshes and textures.
- **Coordinates** are those the renderer draws in. With a moving `worldOrigin`, give them relative to it and rebuild them when it moves.
- A shader of your own reads the same words with `VALUE_GLSL` (right after `#include <header>`): `valueWord`, `tableCell`, `valueOf`, `blendSteps`, `rampPosition`, `rampCoord`.

<!-- check: wrap -->
```ts
import { HeightField } from 'wallhammer-web/gen-core';
import { drapeEvery, drapeTiles } from 'wallhammer-web/gen-mesh';
import { VALUE_RAMPS, colorRamp, quantizeValues } from 'wallhammer-web/gen-tex';
import { RasterValueLayer } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const field: HeightField;
declare const morning: Float32Array, noon: Float32Array; // a 60 × 40 grid of 25 m cells; NaN = no value

const steps = [quantizeValues(morning, 5, 35), quantizeValues(noon, 5, 35)];
const grid = { x0: 0, z0: 0, cellX: 25, cellZ: 25, cols: 60, rows: 40 };
const raster = new RasterValueLayer(renderer, { grid, ramp: colorRamp(VALUE_RAMPS.heat) });
const rect = { x0: 0, z0: 0, x1: 1500, z1: 1000 };
raster.addTiles(drapeTiles(field, { rect, every: drapeEvery(field, 400_000, rect) }));
raster.show(steps[0]!, steps[1]!, 0.5); // half-way between the two steps
renderer.add(raster);
```

## Materials

A material is data (`MaterialDesc` in `base`), compiled by `renderer.material(desc)`:

| Field | Meaning |
| --- | --- |
| `name` | Programs are named `<name> <pass>`. |
| `attribs` | Fixed attribute locations, shared by the mesh layout and every program of the material. |
| `passes` | GLSL (`{ vs, fs }`) per pass, or `'depth'` for the shared shadow programs (`DEPTH_VS`, `DEPTH_FS`), which only transform `a_pos`. A material with instanced or displaced vertices needs its own shadow program. |
| `state` | Extra draw state per pass (`DrawState`): depth test and function, depth write, face culling, blending, alpha to coverage, polygon offset. |

- Face culling: `cull: 'none' | 'back' | 'front'`; the base state is `'back'`. The boolean `cullBack` is also accepted; `cull` wins when both are given. `'front'` draws only back faces, for an inflated silhouette behind a mesh.
- Uniforms are tagged values (`UniformValue`): `{ int }`, `{ float }`, `{ vec2 }`, `{ vec3 }`, `{ vec4 }`, `{ ivec4 }`, `{ mat4 }`.
- `createEngine({ shareShaderStages: true })` reuses identical vertex or fragment sources across pending links on one context. Programs keep their own uniform locations.
- A compile error names where its line came from. `Engine.checkShaders()` (`Device.checkPrograms()`) returns, per failed program, `spots` (`at` in the expanded source, `include` or `null` for the program's own text, `line` within it) and `lines`, the quoted source with each line's origin, such as `>  57 <lighting>:12: …`.

## Lit materials

`litMaterial(options)` builds the `MaterialDesc` of a surface lit by the environment: the vertex shader passes on world position, normal and vertex colour, the fragment shader calls `shadeSurface` of `<surface>`. `slopeShadedMaterial(options)` is `litMaterial` with a colour by slope.

```ts
import { CELL_SURFACE_LAYOUT, HEIGHT_FIELD_LAYOUT } from 'wallhammer-web';
import { litMaterial, slopeShadedMaterial } from 'wallhammer-web/render';

const painted = litMaterial({ name: 'painted', layout: CELL_SURFACE_LAYOUT }); // the vertex colour
const ground = slopeShadedMaterial({
  name: 'ground',
  layout: HEIGHT_FIELD_LAYOUT,
  flat: [[0.34, 0.42, 0.27], [0.45, 0.5, 0.33]], // meadow
  steep: [[0.5, 0.42, 0.32], [0.58, 0.5, 0.38]], // earth
  after: 'col = mix(col, u_snow.rgb, u_weather.x * smoothstep(0.6, 0.9, n.y));', // snow on what faces up
});
console.log(painted.passes.shadow, ground.name); // 'depth', …
```

| `litMaterial` option | Default | Meaning |
| --- | --- | --- |
| `name` | required | The material's name. |
| `layout` | required | The mesh's `VertexLayout`: `a_pos` (3 components), `a_normal` (3 or 4, any length), optional `a_color` (3 or 4, linear 0–1; `vec4 v_color` in the fragment shader). Locations follow the layout's order. |
| `albedo` | `v_color.rgb`, or grey 0.6 without `a_color` | Surface colour, linear 0–1: an RGB, `'uniform'` (`uniform vec3 u_albedo`), or a GLSL `vec3` expression over `n`, `v_world`, `v_color`, `v_extra`. |
| `declarations` | none | GLSL before `main`. |
| `includes` | none | More includes, before `<surface>`. |
| `instanced` | false | Copies of an instance set: vertices placed by `INSTANCE_SET_GLSL`, the record's free numbers as `vec4 v_extra`; its own shadow program. |
| `castShadows` | true | Draws the shadow pass. The surface receives shadows either way. |
| `shadowOffsetTexels` | 1 | Shadow lookup offset along the normal. |
| `pointLights` | none | `{ wrap }` (0–1): adds `pointLights(v_world, n, wrap)` to the light. |
| `state` | none | Draw state of the colour pass. |

| `slopeShadedMaterial` option | Default | Meaning |
| --- | --- | --- |
| `flat`, `steep` | required | Two RGB colours each, mixed by the noise: where the surface lies flat, and on slopes. |
| `slope` | [0.7, 0.85] | Up component of the unit normal: steep at or below the first, flat at or above the second. |
| `noiseM` | [7, 1.9] | Cell sizes of the two noise scales, metres (weights 0.6 and 0.4); the smaller fades where its cells fall under two pixels. |
| `seeds` | [11, 12] | Whole-number seeds of the two scales. |
| `after` | none | GLSL statements that change `vec3 col`; they read `n`, `v_world`, `patchN` (the noise, 0–1). |

`<surface>` gives a material of its own the same light:

| Function | Returns |
| --- | --- |
| `surfaceLight(albedo, n, worldPos, sun, ao)` | `albedo × u_warmTint.rgb × lightOnAt(worldPos, n, sun, ao)`, linear. A sixth argument `extra` is added to the light (point lights). |
| `surfaceAir(display, worldPos)` | `aerialPerspective(applyFog(display, worldPos), worldPos)`. |
| `shadeSurface(albedo, n, worldPos, sun, ao)` | `surfaceAir(toDisplay(surfaceLight(…)), worldPos)`; also with `extra`. |
| `shadeSurface(albedo, n, worldPos)` | The same with `sun = sunVisibility(worldPos, n, 1.0)` and `ao` 1. |

### Lit at the vertices

`vertexLitMaterial(options)` works the same light out in the vertex shader: colour, tint, sun and sky, display curve, fog and haze, once in the sun and once in the shade. A pixel only mixes the two by the sun that reaches it. It takes the options of `litMaterial`, `light`, `alpha` and `pixel` (below), and `receive`, the shadows on the surface:

| `receive` | Per pixel | Shadows |
| --- | --- | --- |
| `'sharp'` (default) | One shadow lookup and the cloud shadow | A hard edge. |
| `'soft'` | 16 shadow lookups and the cloud shadow | As `litMaterial`. |
| `'vertex'` | Nothing | Looked up once per vertex: as fine as the mesh. A vertex that lies under other ground is dark and darkens its whole triangle (a plane of water under hills), so give such a surface `'sharp'` or `'none'`. |
| `'none'` | Nothing | None on the surface; it still casts with `castShadows`. |

```ts
import { CELL_SURFACE_LAYOUT } from 'wallhammer-web';
import { vertexLitMaterial } from 'wallhammer-web/render';

const board = vertexLitMaterial({ name: 'board', layout: CELL_SURFACE_LAYOUT }); // the vertex colour
const pieces = vertexLitMaterial({ name: 'pieces', layout: CELL_SURFACE_LAYOUT, instanced: true, receive: 'none' });
console.log(board.passes.shadow, pieces.attribs.i_m0); // 'depth', 3
```

- **Take it** for low-poly meshes with a normal per face, on devices short of pixels. A face's light is even anyway, so the picture is nearly that of `litMaterial`.
- **Keep `litMaterial`** where normals bend over large triangles, where `albedo` draws a pattern finer than the mesh (`slopeShadedMaterial`), near point lights, and where meshes have more vertices than the pixels they cover.
- `albedo`, `declarations` and `includes` belong to the vertex shader here: no `dFdx`, no `fwidth`, no `gl_FragCoord`. Fog is even only as far as the mesh is fine: split a plane that reaches to the horizon.

**A light of its own.** With `light` the material leaves the environment out: a sun and a half-sphere of sky that never change, and the colours reach the canvas as `albedo` × light, without tint, display curve, fog or haze. It is for a drawn look, where the shadows are part of the picture (dark patches on the ground) and the colours are picked in an image editor. `receive` is then `'none'`. `alpha` says how solid the surface is (blending is set in `state`), and `pixel` adds what has to be finer than the mesh:

```ts
import { CELL_SURFACE_LAYOUT } from 'wallhammer-web';
import type { FixedLight } from 'wallhammer-web/render';
import { vertexLitMaterial } from 'wallhammer-web/render';

const light: FixedLight = { toSun: [-0.35, 0.74, 0.58], sun: [0.56, 0.5, 0.36], sky: [0.58, 0.62, 0.72], ground: [0.5, 0.52, 0.6] };
const plain: FixedLight = { sun: [0, 0, 0], sky: [1, 1, 1], ground: [1, 1, 1] }; // the colours as they are
const glass = { blend: { src: 'src-alpha', dst: 'one-minus-src-alpha' } } as const;

const houses = vertexLitMaterial({ name: 'houses', layout: CELL_SURFACE_LAYOUT, light });
// With depthFunc 'less' patches at one height darken a place once, however many overlap.
const shade = vertexLitMaterial({ name: 'shade', layout: CELL_SURFACE_LAYOUT, light: plain, albedo: [0.1, 0.13, 0.25], alpha: 0.27, state: { ...glass, depthFunc: 'less' } });
const water = vertexLitMaterial({ name: 'water', layout: CELL_SURFACE_LAYOUT, light, pixel: 'col += 0.1 * step(0.97, sin(v_world.z + u_time.x));' });
console.log(houses.name, shade.state, water.name);
```

A face gets `ground` from below to `sky` from above by how far its normal points up, plus `sun` × the cosine to `toSun`. A channel whose sum is over 1 clips on a bright colour.

### Stepped lighting

`toonMaterial` uses the layout, instance records, albedo expressions and shadow casters of `litMaterial`. It takes the sun direction from the frame and multiplies the surface colour by a tint between shade and full light. **Supply display colours.** For linear vertex colours, use `albedo: 'pow(v_color.rgb, vec3(0.45))'`. This material leaves the environment's display curve, fog, haze and point lights out. The final grade still applies.

```ts
import { CELL_SURFACE_LAYOUT } from 'wallhammer-web';
import { toonMaterial } from 'wallhammer-web/render';

const stone = toonMaterial({
  name: 'stone', layout: CELL_SURFACE_LAYOUT, albedo: [0.86, 0.79, 0.72],
  steps: 3, shadowTint: '#98a6c7', lightTint: '#fff9ed',
  softness: 0.025, strength: 1, receive: 'sharp',
});
```

- `steps` counts the levels from shade to full sun (2–8, default 3). The two tint defaults are shown above. Both take `#rrggbb` or RGB triples in 0–1.
- `softness` sets the minimum half-width of a transition in cosine units (0–0.5). At the default 0 the transition still covers about a pixel. `strength` blends from continuous diffuse lighting at 0 to stepped lighting at 1 (default).
- `receive` chooses a filtered shadow lookup (`'soft'`, default), a single lookup (`'sharp'`) or no lookup (`'none'`). `castShadows` is independent. A `pixel` statement may read `float light` and change `vec3 col`.
- For a custom fragment shader, register `renderer.defineInclude('toon', TOON_GLSL)` once and use `#include <toon>`. Call `toonLight(dot(n, sunDir), visibility, 3, 0.0, strength)` outside divergent branches because it uses derivatives. The result is a light factor. Visibility runs from 0 in shadow to 1 in sunlight.

### Glow in a lit material

Add a glow between the display curve and the air with the parts: `vec3 c = toDisplay(surfaceLight(col, n, v_world, sun, ao)); c += glow; o_color = vec4(surfaceAir(c, v_world), 1.0);`. A material lit by the atmosphere writes its own light ([The atmosphere](#the-atmosphere)).

## Shader includes

A line `#include <name>` is replaced by a registered snippet.

- The include occupies a whole line that ends with a line feed. Names are word characters and hyphens. An unknown name throws when the material is compiled.
- An include brings the includes it needs, written before it where the source has not included them yet; every include appears once per source. `#include <surface>` alone brings `<noise>`, `<lighting>` and `<sky>`.
- Every source starts with `#include <header>` itself.
- Expansion is one pass of text replacement. The resolver adds no guards; some snippets carry their own.

| Include | Registered by | Needs | Provides |
| --- | --- | --- | --- |
| `header` | renderer | | `#version 300 es`, precision, the `Frame` and `Palette` blocks (`u_palette[96]`), `localUp`, `localHeight`, `localFrame`, the pixel size helpers `detailVisible`, `metresPerPixelAt`, `detailVisibleAt`. In the logarithmic depth mode also a fragment shader's depth output. |
| `noise` | renderer | | `hashU`, `hash1/2/3`, `vnoise`, `vnoise3`. |
| `emission` | renderer | | `emission(c)` ([Bloom](#bloom)). |
| `shadow` | `EnvironmentLink` | `noise` | `u_shadowMap`, `cloudLight`, `sunVisibility(worldPos, n, offsetTexels)`, `sunVisibilityBaked(…, baked)` and the sharp variants `sunVisibilitySharp`, `sunVisibilityBakedSharp`: one depth compare per sampled map, without the filter; the blends between areas and into the far term remain. |
| `lighting` | `EnvironmentLink` | `noise` | All of `<shadow>`, plus `lightOn`, `lightOnAt`, `applyFog`, `toDisplay`. |
| `sky` | `EnvironmentLink` or the sky slot | `noise` with the slot | `skyToEye`, `skyColorDir`, `aerialPerspective`; stand-ins without the slot. |
| `atmosphere` | `EnvironmentLink` or the atmosphere slot | | `atmosphereAir`, `atmosphereApply`; with the slot also `atmosphereLight`, `atmosphereSun`, `atmosphereSky` and `WH_ATMOSPHERE`. |
| `surface` | `EnvironmentLink` | `lighting`, `sky` | `shadeSurface`, `surfaceLight`, `surfaceAir`. |
| `point-lights` | `PointLightSet` | | The `PointLights` block and `pointLights(world, normal, wrap)`. |
| `rig-pose` | `RigLayer` | `noise` | `rigPose`, `rigColor` ([Rigs](rigs.md)). |
| a slot's name | `EnvironmentLink` | the slot's `glslNeeds` | The slot's `glsl`. |

[Shaders](environment.md#shaders) describes what the environment's functions return. Register an include of your own before compiling the material that uses it:

```ts
import type { Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;

// `ripple` calls vnoise: a source with `#include <ripple>` gets <noise> before it.
renderer.defineInclude('ripple', 'float ripple(vec2 p) { return vnoise(p * 3.0, 7u); }\n', { needs: ['noise'] });
console.log(renderer.includes.get('ripple')); // the text; `includes` is read only
```

## The Frame block

Members of `Frame`, in order:

1. `u_viewProj`, `u_lightViewProj`, `u_sunDir` (w: used share of the shadow map);
2. the `afterLight` slot members: `u_sunColor`, `u_ambient`, `u_skyFill`, `u_bounce`, `u_warmTint`;
3. `u_view`, `u_camRight` (w: pixel growth), `u_camUp` (w: logarithmic depth scale, else 0), `u_camForward` (w: reference depth);
4. the `afterView` slot members: `u_time`, `u_wind`, `u_gust`, `u_cloud`, `u_cloudEdge`, `u_weather`, `u_fogColor`, `u_snow`, `u_fogShape` and those of your slots ([lanes](environment.md#the-frame-block));
5. in a shadow mode other than `'single'`: `u_shadowArea[n]`, `u_shadowPart[n]`, `u_shadowReach[n]`, `u_shadowFocus`, `u_shadowRight`, `u_shadowUp`, `u_shadowHorizon`, `u_shadowHorizonY`, and in a renderer made with `shadows.lightFadeS` `u_shadowPrevArea[n]`, `u_shadowPrevPart[n]` (the fade's weight is `u_shadowReach[i].w`). The header defines `WH_SHADOW_AREAS` as their number. Materials read them through `sunVisibility`;
6. with `radialUp`: `u_upCenter`, the last member.

`assembleFrameBlock(slots).glsl` is the generated text.

## Environment slots

A slot (`EnvSlot` in `base`) turns the environment's frame into Frame members and an include. [Environment slots](environment.md#environment-slots) has the fields, the catalogue and an example; [Recipes](recipes.md#add-an-environment-slot) a walk-through. What the renderer needs to know:

- The block is fixed when the engine is created: pass every slot to `createEngine({ slots })`. By hand, pass the assembled block as `RendererOptions.frameSlots` and to the `EnvironmentLink`; a link made with another block than the renderer's throws.
- Members sort by `order`, then by name, within their region.
- A slot's `shadowKey(values)` is part of the shadow map's key.
- `engine.link.value(slot)` is the slot's values of the last frame, `undefined` before the first.

## Shadows

In the default mode the renderer keeps the shadow map until one of these changes: the view key, the light direction (compared in steps of 0.0001), `renderer.shadowKeyExtra`, the presence of dynamic casters, a static layer's `cullStale()`, or a call of `renderer.invalidateShadows()`. A frame with a valid map draws no shadow pass.

- `Layer.cull` runs when the renderer selects again: for every layer when the map is drawn whole, for the dynamic layers alone in a frame where one of them is dirty ([Moving casters](#moving-casters)), and with `reuse` for the view alone when the view key changes or a box was named. A layer whose visible set changes for another reason returns true from `cullStale()` or calls `invalidateShadows()`.
- Animation time is not part of the key. A caster that moves declares itself dynamic or invalidates the map.

Options, `renderer: { shadows: { … } }` (`ShadowOptions`):

| Field | Default | Unit | Meaning |
| --- | --- | --- | --- |
| `kind` | none | – | `'off'`, `'blob'`, `'static'` or `'full'` ([Shadow kinds](#shadow-kinds)). Fixed. Without it the other options alone decide, as before. |
| `mode` | `'single'` | – | Layout of the map ([Shadow modes](#shadow-modes)). Fixed at construction. |
| `mapSizePx` | 4096 | texels | Edge of the shadow map texture. Fixed. |
| `softnessM` | 0.9 | m | Penumbra width, limited by the map's resolution. |
| `distanceM` | Infinity | m | Perspective views: how far from the eye shadows reach. |
| `reachM`, `cascades`, `firstReachM` | by mode | m, count, m | The area modes' reach and count. `cascades` is fixed; `reachM` and `firstReachM` are fixed in `'snapped'` and may change in `'cascades'` (`setShadows`: an eye that climbs high over the ground needs areas that reach the ground). |
| `reuse` | false | – | [Keep the map between frames](#kept-shadow-maps-reuse). Fixed. |
| `penumbraTexels` | 4.5 | texels | Texels the penumbra covers at least. Sizes the map in `'single'` and `'snapped'`; no effect in `'cascades'`. |
| `minMapPx` | 512 | texels | Smallest part of the map a fit uses, at most `mapSizePx`. `'single'` only. |
| `polygonOffset` | [2, 4] | factor, units | Depth offset of the shadow pass. |
| `lightStepDeg` | 0 | degrees | The map follows the light in steps of this size ([A light that moves](#a-light-that-moves)). 0 to 10; 0: every change. |
| `lightStepTexels`, `lightStepHeightM` | 0 (kinds `'static'`, `'full'`: 0.35), 10 | texels, m | Area modes: each area follows the light by itself, in steps of this many of its texels. 0 to 8; 0: off. |
| `lightFadeS` | 0 (kinds `'static'`, `'full'`: 0.25) | s | Area modes: an area that takes a new light direction blends from the map of the direction before over this time ([A light that moves](#a-light-that-moves)). 0 to 5; 0: off. Whether it is above 0 is fixed. |

- `renderer.setShadows({ softnessM?, distanceM?, penumbraTexels?, minMapPx?, polygonOffset?, lightStepDeg?, lightStepTexels?, lightStepHeightM?, lightFadeS?, reachM?, firstReachM? })` (the two reaches in the mode `'cascades'` only; every area is then drawn again with texels of another size, so change them in held steps, not every frame) changes the fields that are not fixed and draws the shadows again. `renderer.shadows` reads every setting in effect; hand it back to `setShadows` to restore a look.
- A new value for a fixed field throws an `Error`. An invalid value throws a `RangeError`, in `setShadows` (before the fixed fields are compared) and in the constructor: a length that is not positive, a `mapSizePx` or `minMapPx` that is not a positive integer, a `polygonOffset` that is not two finite numbers, a `mode` that is not one of the three, a `reuse` that is not a boolean, a `lightStepDeg` outside 0 to 10, a `lightFadeS` outside 0 to 5, a number written as a string. A `lightFadeS` above 0 for a renderer made without one throws an `Error`. A `setShadows` that throws changes nothing.
- Change the fit in held steps, never every frame: each call redraws the whole map and moves its texels, so shadow edges swim.

Counters in `FrameStats`: `shadowTriangles` and `shadowDrawCalls` (everything drawn into the map), `dynamicShadowTriangles` and `dynamicShadowDrawCalls` (the dynamic part, in a light fade drawn into both maps), `shadowUpdates` (parts drawn), `shadowTexels` (texels of the fits, rectangles and areas drawn; a dynamic-only redraw reports one update and 0 texels), `shadowFades` (areas in a light fade), `shadowMapPx`.

### Shadow kinds

`shadows.kind` picks one of four kinds of shadow, from none to the most complete. Each holds still on its own, so an application maps them to the machine's strength. `renderer.shadowKind` reads it (null without a kind).

| Kind | What is drawn | Cost | Moving casters |
| --- | --- | --- | --- |
| `'off'` | No shadow map; every surface is lit. | None (a 16 px map is cleared once). | No shadow. |
| `'blob'` | No shadow map. A `BlobShadowLayer` draws a soft dark disc on the ground under each caster it was given. | Two triangles per disc. | A disc. |
| `'static'` | Areas round the view (`'cascades'`, default 2) with the static casters only, kept and following the light in small steps. | The static casters of an area when it steps. | A disc from a `BlobShadowLayer`; layers with `shadowCasters: 'dynamic'` are left out of the map. |
| `'full'` | Areas round the eye (`'cascades'`, default 4): the static casters kept, the dynamic ones drawn over them. | As `'static'`, plus the dynamic casters per area in the frames they move. | Their true shadow. |

- `'static'` and `'full'` take the mode `'cascades'` (or `'snapped'` when `mode` says so; `'single'` throws a `RangeError`), `lightStepTexels: 0.35` and `lightFadeS: 0.25` unless given: each area follows a moving light in small steps and blends from one step to the next ([A light that moves](#a-light-that-moves)). `'off'` and `'blob'` accept no mode but `'single'`.
- The programs of `'off'` and `'blob'` still read the (empty) map: the lookup is not compiled out.

`BlobShadowLayer` (`new BlobShadowLayer(renderer, { capacity?, show?, coverM? })`, `layer.set(blobs)`): each `BlobShadow` is `{ position, normal?, radiusM, strength?, heightM?, moving? }` in render space. The disc fades and widens with `heightM` and is gone at four radii. `show: 'auto'` (default) draws all discs in the kind `'blob'`, the `moving` ones in `'static'` and none otherwise; `'always'` and `'never'` override it.

- **On a slope.** A disc lies across `normal`, the ground's normal at `position` (any length), and across the local up without one. On ground that is not level give the normal: a disc across the up floats on the downhill side and sinks into the uphill one by the radius times the sine of the slope. A disc is flat, so give it the place of the feet, not of the body, and on ground of large facets the normal of the facet under the feet. `blobShadowCorner(blob, up, corner)` is the vertex shader's twin on the CPU (where a corner of the disc's square lies); `BLOB_SHADOW_LIFT_M` (3 cm) is the lift off the ground.
- **Under grass.** Blades that stand over the ground hide a disc that lies on it. With `coverM` the disc takes the depth of a point that much nearer the eye, so whatever stands up to about that high over it is darkened with it. Add the layer after the ground and what grows on it and before the casters themselves, which are then drawn over their discs and stay bright.
- **Order.** After the ground, before anything that blends over it (water).

```ts
import { BlobShadowLayer } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;

const blobs = new BlobShadowLayer(renderer);
renderer.add(blobs);
blobs.set([{ position: [4, 0, 2], radiusM: 0.6, moving: true }, { position: [10, 0, -3], radiusM: 2.5 }]);
```

### A light that moves

A shadow map is drawn for one direction of the light. When `renderer.lightDirection` changes (compared in steps of 0.0001), the map is drawn again, every area and every static caster. A sun that runs through a day changes it in almost every frame.

- **`lightStepDeg`.** With a step, the map is drawn for a held direction and follows the light only when the two are at least the step apart. Between two steps a still scene draws no shadow pass and its shadows do not change at all. The surfaces are still lit from `lightDirection` itself, so a shadow lags its light by less than one step, and at a step every shadow moves at once by up to `height of the caster × step in radians ÷ sin² of the light's elevation` (a 10 m tree under a sun 30° high and a step of 0.1°: 7 cm). Choose the step so that this jump stays under the penumbra (`softnessM`). In the mode `'single'` there is no blend between two steps; in the modes with areas `lightFadeS` blends them. A light that jumps farther than a step is followed in the same frame. `setShadows` starts a new step.
- **`lightStepTexels`** (modes `'snapped'` and `'cascades'`; replaces `lightStepDeg` there). Each area holds its own direction and follows the light when the tip of a shadow cast from `lightStepHeightM` over the ground would have moved by this many of the area's texels (the tip moves by the height times the turn over the squared sine of the light's height; with `radialUp` the up at the eye counts). A fine near area therefore follows often, and it is small; a coarse far area follows seldom. With 0.35 a step is a fraction of the areas' filter, so a shadow glides with its light. The areas no longer step in the same frame. Under a low light the steps get short: at 16° a near area with 13 cm texels follows a sun of 0.125°/s six times a second. Which area answers for a point is decided on the first area's plane; the planes differ by less than a step.
- **`lightFadeS`** (modes `'snapped'` and `'cascades'`). Without it an area that takes a new direction shows all of the change in one frame: every shadow edge in it hops by up to its step, and thin casters far away (a trunk narrower than a far area's texel) land on other texels. With it the area first copies its part of the map into a second map (the map before) and then blends from that one to the newly drawn one, the weight of the map before falling from 1 to 0 in even steps over `lightFadeS` seconds.
  - **A step during a fade waits.** An area in a fade does not follow the light. When the fade ends, the area takes the light's direction of that frame in one step and starts the next fade from what it shows. Under a light that moves all the time a fine area therefore goes from one fade into the next: its shadows move evenly, up to two fades behind the light, and the area is drawn once per fade. Nothing is started anew and nothing is skipped.
  - **Each area by itself.** The fade of one area neither draws nor fades another.
  - **Moving casters.** With layers of dynamic casters, the static casters of the map before are kept too, and in every frame of a fade in which the dynamic casters changed they are drawn over both maps, each with that map's own light. A moving caster so has one shadow in both and leaves no trace of where it was.
  - **What it costs.** Memory: one more depth texture of the map's size (`mapSizePx`², 4 bytes a texel: 64 MB at 4096, 4 MB at 1024), two with dynamic layers; they are made at the first fade. At a step: one copy of the area's part of the map (two with dynamic layers), besides the area's own draw. In a frame of a fade: for the points of an area in a fade a second lookup of the same filter with its own matrix; with dynamic layers that changed, one more copy of the area's part and the dynamic casters drawn once more per area in a fade. Outside a fade the programs make the one lookup of a renderer without it and test one number of the Frame block per area (`u_shadowReach[i].w`). Under a light that moves all the time the finest area is in a fade most of the time, the coarse ones seldom.
  - **Fixed when the renderer is made.** Only a renderer made with `lightFadeS` above 0 has the second lookup in its programs, its members in the Frame block and unit 16 held. `setShadows` changes the length or sets it to 0 (a fade that runs ends at once); a renderer made without it refuses a value above 0.
  - **The clock.** The renderer measures the time between its frames itself. A run that must repeat frame for frame sets `renderer.fadeTimeS` (seconds) before every frame; a clock that goes back passes no time. `renderer.shadowFade` reads the weights per area, `renderer.shadowFading` whether a fade runs; an `Engine` keeps drawing frames while one does.
  - **What ends a fade at once.** `setShadows`, a restored graphics context and the first dynamic layer coming or the last one going (the map before was made with other casters). A redraw of the map for another reason (`invalidateShadows`, a changed depth range) leaves a fade running: the map before keeps its own matrix.
  - **Limits.** A point that the area did not cover before the step (the eye moved more than a quarter of a block during the fade) takes the new map alone. A light that jumps far (a set time of day) is blended as well: its shadows dissolve over one fade instead of moving. The mode `'single'` has no fade.
- **What still moves.** A fade spreads a step over its frames; it does not remove the difference between two maps. A step much wider than the areas' filter (a fast light, or a light low over the horizon, where a step of the light moves a shadow far) shows as two faint edges that cross over, not as one edge that glides.
- **The texel grid turns about the view.** The map's texels lie on a grid on the light's plane. When the light turns, the grid turns about the focus of the view (the eye, or the middle of an orthographic view's footprint), so a shadow edge near the camera moves by the turn times its distance from the focus: millimetres for one change of the direction. The world origin may be anywhere, also a planet's centre 100 km below the scene. With a fixed light the grid is counted from the world origin, as before.
- **The fitted map keeps its size.** In `'single'` with a perspective view, the fitted square keeps its size while the view needs no more than it and at least 70 % of it, so a camera that turns does not change the size of the texels in every frame. A view that needs more takes 10 % spare. `setShadows` fits anew.
- In `'cascades'` the areas depend on the eye's place alone: a camera that turns in place draws nothing.

`tools/render/shadow-steady-cases.ts` (`pnpm check:render shadow-steady`) checks each of these without a GPU (the fade: `shadow-steady-light-fade`). The page `examples/minimal-3d/shadow-steady.html` shows them and `node tools/shot/shadow-flicker.mjs` measures the flicker in its picture.

### Moving casters

A layer whose casters move has `shadowCasters: 'dynamic'` and `shadowDirty()`, which the renderer asks once per frame: true when what the layer casts changed since it was last drawn into the map. Set `shadowCasters` before the layer is added. If it changes later, call `invalidateShadows()`.

In every mode, with at least one dynamic layer:

- A second depth target of the same size keeps the static casters only. It is drawn on a full refit, with `reuse` also in the parts a named change covers, and in the modes `'snapped'` and `'cascades'` wherever an area draws its blocks. The first dynamic layer coming and the last one going draw everything again.
- In a frame where it was drawn, or where a dynamic layer's `shadowDirty()` or `cullStale()` is true, its depth is copied into the sampled map (`Device.copyDepth`) and the dynamic layers are drawn over it. Each dynamic layer's `cull` runs with the light's volume, then the view's; static layers are not culled again.
- A frame where nothing moved draws no shadow pass.

In the modes `'snapped'` and `'cascades'` the dynamic layers are drawn over every area in such a frame (each layer's `cull` runs once per area with that area's volume), so a figure that walks costs its own triangles in each area, not the scene's. Up to 0.12.0 these modes kept no static map and a dirty dynamic layer redrew all areas with every caster.

### Kept shadow maps (`reuse`)

Without `reuse`, `'single'` refits and redraws the static casters in every frame in which the view changes. `shadows: { reuse: true }` keeps the map between frames in every mode and draws only what changed.

- **Named changes.** `renderer.invalidateShadowsIn(min, max)` names a box in render space whose casters changed. The next frame redraws only the part of the map the box covers: in `'single'` whole-texel cells of a grid of up to 32 × 32 (more than 60 % of the cells: the whole map), in the area modes the blocks the box touches. The layers also select for the view again in that frame. Without `reuse` it does what `invalidateShadows()` does.
- **`'single'` keeps a square** of the light's plane fixed to the world: snapped to the world's texel grid and sized in steps to hold the view's footprint with a fifth to spare. It is fitted anew and drawn whole when the padded footprint needs another size step or leaves the square, the scene leaves the depth range, the light direction or `shadowKeyExtra` changes, on `invalidateShadows()` and on a static layer's `cullStale()`. Otherwise a camera that turns or moves draws no shadow pass; only the view's cull runs.
- Texels stay on the world, also when `worldOrigin` moves. Moving casters work as above.
- **Detail chosen by distance** in the shadow pass (levels, tiers) is chosen when its part is drawn and kept with it. A layer whose shadow changes with the eye names the places itself; `StreamedWorld` does ([Streaming](streaming.md)).
- **Cost.** A kept square holds coarser texels than a map fitted to the view, about 1.3 to 1.7 times.

### Shadow modes

`shadows.mode` is fixed when the renderer is created (it changes the program header); `renderer.shadowMode` reads it.

| Mode | The map | For | Options (default) |
| --- | --- | --- | --- |
| `'single'` | One map fitted to the view; with `reuse` a kept square. | Small scenes. | `minMapPx`, `penumbraTexels` |
| `'snapped'` | One map over a square of the light's plane, fixed to the world's texel grid, round the centre of the view's footprint (round the eye when a perspective footprint exceeds the reach). A pan draws only the border it uncovers. | Views from above over a large scene. | `reachM` (2048) |
| `'cascades'` | Two to four maps round the eye (the view's centre for an orthographic view) in the quarters of the one texture, each reaching farther and coarser, blended into each other. | Perspective views that see far. | `cascades` (4), `firstReachM` (48), `reachM` (`distanceM`, else 4000) |

Example: `renderer: { shadows: { mode: 'cascades', cascades: 4, firstReachM: 48, reachM: 3000 } }`.

The two area modes:

- **Areas on a block grid.** Each map holds a square of the light's plane on a grid of blocks counted from the world origin, and follows its focus in whole blocks. A texel never moves against the world.
- **Redraws.** An area is drawn when it steps or changes scale, when the light direction (to 4 decimals), `shadowKeyExtra` or the scene's depth range changes, on `invalidateShadows()`, a layer's `cullStale()`, a dynamic layer's `shadowDirty()`, and with `reuse` where a named box touches it.
- **`'snapped'`**: a step draws only the uncovered strips; a change of the view's scale step draws the map once. A program that samples `u_shadowMap` itself must wrap its coordinates as `whShadowArea` does.
- **`'cascades'`**: reaches grow in equal ratios from `firstReachM` to `reachM`. The lookup takes the finest area that holds the point and blends into the next over the outer 15 % of its reach.
- **Beyond the reach** the lookup returns the far term: `baked` of `sunVisibilityBaked(worldPos, n, offsetTexels, baked)` (what the material knows itself, 1 = lit; `sunVisibility` passes 1) times `cloudLight`, times the light horizon when `renderer.shadowHorizon` is set. The last area blends into it over the outer 25 % of its reach. In `'single'`, `sunVisibilityBaked` returns `baked × cloudLight` outside the map.
- **The light horizon** is a coarse texture over the scene's x–z extent: per texel the height below which a point is hidden from the light (code 0 hides nothing). `lightHorizon` and `horizonTexture` of `gen-tex` make it from a `SurfaceRaster` ([Generators](generators.md)). It belongs to one light direction: make a new one when the light has moved.

`renderer.shadowHorizon = { texture, originX, originZ, sizeX, sizeZ, baseY, rangeM }`, with `texture`, `baseY` and `rangeM` from `horizonTexture(lightHorizon(surface, renderer.lightDirection), surface)`.

Limits of the area modes: `u_lightViewProj` is the projection of the first area only; the areas and the horizon assume that up is +y; `Layer.cull` for the shadow pass gets a box volume per drawn part.

## Depth modes

`RendererOptions.depth` chooses how the main passes store depth. The shadow pass always stores standard 24-bit depth.

| Mode | Depth buffer | Gives | Cost |
| --- | --- | --- | --- |
| `'standard'` (default) | The canvas's own, unless an option needs the offscreen target ([Resolution and antialiasing](#resolution-and-antialiasing)). | Precision by the camera's far : near ratio. `PerspectiveOrbitRig` limits it to 2000; `FollowRig` has `nearM` and `farM` ([Cameras](cameras.md)). | None. |
| `'reversed'` | 32-bit float, 1 at the near plane, 0 at infinity (`EXT_clip_control`). | About the same relative precision at every distance: 1 m and 1,000 km in one view. No far plane. | An offscreen target and one copy per frame. |
| `'logarithmic'` | 32-bit float; the fragment shader writes `log2(1 + clipW) × logScale`, biased and clamped. | The same range. The fallback when `'reversed'` is asked for without `EXT_clip_control`. | The same, and no early depth test. |

- `renderer.depthMode` is the mode in effect after the fallback.
- `depthNearM` (default 0.1 m, option and property) is the near plane of a perspective view in the two float modes; the rig's near and far do not apply there.
- By hand: `new Device(createContext(canvas, mode))`, then `new Renderer(device, { depth: mode, … })`. The context must know the mode: a canvas for the float modes is created without its own depth buffer and antialiasing.

With the engine: `createEngine({ …, renderer: { depth: 'reversed' } })`.

A material needs no change:

- **`DrawState` keeps one meaning in every mode.** `depthFunc: 'less'` passes what is nearer, a positive `polygonOffset` pushes away from the viewer, `device.clear` clears depth to the farthest value.
- **The renderer builds the matrix.** In the float modes a perspective `u_viewProj` comes from `depthViewProj` (`base`); the standard mode uses `View.viewProj` as it is.
- **The float modes draw offscreen.** `device.target(null)` binds the device's target; the renderer copies it to the canvas (`device.present()`).
- **Logarithmic depth is added by `renderer.resolve`** to a fragment shader that starts with `#include <header>`. `u_camUp.w` carries the scale; the header defines `WH_DEPTH_REVERSED` or `WH_DEPTH_LOGARITHMIC`.

Rules for code that goes round the usual path:

- A program built with `device.program` for the main target gets its fragment source through `renderer.resolve(src)`, its shadow or bake sources through `renderer.resolve(src, 'other')`.
- A fragment shader with its own `#version` line is not wrapped: in the logarithmic mode use it only with the depth test off.
- A vertex shader that writes clip coordinates directly must not assume that z = 1 is far. Draw with the depth test off, or put hidden vertices outside the clip volume on x or y.
- Bind the main target only with `device.target(null)`. Read pixels of the frame only after `renderer.render` has returned.
- A full-screen draw that writes its own depth resolves with `'other'` and writes `gl_FragDepth` itself: `0.5 × z / w + 0.5` (standard), `z / w` (reversed), `log2(1 + w) × u_camUp.w` (logarithmic), `w` the clip coordinate.
- `device.sceneDepth()` copies the depth drawn so far where the device draws offscreen; it is `null` on a canvas target and during a context loss. To read the previous frame's depth in `prepare`, save that frame's `renderer.projection` yourself.

## Local up

By default up is +y. `RendererOptions.radialUp` makes up point away from one point, for a world on a sphere:

<!-- check: wrap -->
```ts
import type { Device } from 'wallhammer-web/gpu';
import { Renderer } from 'wallhammer-web/render';
import type { RendererOptions } from 'wallhammer-web/render';
import { SphereWorld } from 'wallhammer-web/world';
declare const device: Device;
declare const options: RendererOptions;

const shape = new SphereWorld(100_000);
// `shape.radial` is { center, radiusM }: the centre in world metres (doubles) and the radius of the base surface.
const renderer = new Renderer(device, { ...options, radialUp: shape.radial });
renderer.upCenter(); // the centre relative to the render origin, or null when up is +y
```

Every program header then defines `WH_LOCAL_UP`, and the Frame block ends with `vec4 u_upCenter` (xyz the centre in render space, w the radius). Three functions exist in every shader, with or without the option:

| Function | Up is +y | With `radialUp` |
| --- | --- | --- |
| `localUp(p)` | `vec3(0, 1, 0)` | Unit vector from the centre to `p`. |
| `localHeight(p)` | `p.y` | Distance from the centre minus the radius. |
| `localFrame(p)` | Identity. | The world's axes turned by the shortest rotation that takes +y to up; the middle column is up. |

Write shaders with these and they work on both kinds of world: an upright object is `base + localFrame(base) * (a_pos * scale)`. On the CPU the same frame is `upFrame(radialUpAt(center, p))` (`base`); `toFramePlane(frame, dir)` gives a direction as the (x, z) pair of that frame and `radialHeight` the height.

What follows the option:

| Part | Behaviour |
| --- | --- |
| `lighting` include | `lightOn(n, sun, ao)` uses the up of the point last given to `sunVisibility`, `sunVisibilityBaked` or `cloudLight`; `lightOnAt(worldPos, n, sun, ao)` names the point. On the night side the direct sun falls to 0 and the ambient, sky and bounce light to 6 %. `applyFog` takes the fog layer as heights above the base surface. |
| Rigs | `RigLayer` stands a rig along the up of its position and turns its heading in the local horizon. A full-frame rig brings its own orientation. Both are culled by the local up. |
| Instances | `InstancedLayerOptions.upCenter` (`() => renderer.upCenter()`); `cullInstances` takes the centre as its sixth argument. The streamed world culls by cell boxes. |
| `gen-ground`, `gen-vegetation` | `snowOn` settles snow by the local up; plants stand along the up of their base. |
| Precipitation | Falls along the up at the eye ([Rain and snow](environment.md#rain-and-snow)). |
| The sun | One light direction per frame. In day mode set `env.observer` for the eye's place ([A world on a sphere](environment.md#a-world-on-a-sphere)). |

Not adapted: the shadow modes `'snapped'` and `'cascades'` and the light horizon, the `sky` include and the sky layer, `InstanceCellLayer`, `PieceLayer`, `TransientLayer`, the value layers, the shaders of `gen-arch` without `framed` (a framed mesh takes its up from `u_frame`: [Finishes and frames](generators.md#finishes-and-frames)), and the rig finish `'tiles'`.

`localFrame` has no shortest rotation opposite +y: where up is within a quarter of a degree of −y (a disc of 450 m radius on a sphere of 100 km) the frame is the world turned half a turn about x, and headings jump at the rim of that disc.

## A medium below a level

A clear medium that fills everything below a level (water, haze in a basin) dims what is seen through it and adds its own light. `core` holds the arithmetic as TypeScript functions and, with the same names, in `MEDIUM_GLSL` (any stage, needs nothing before it). Heights are relative to the level: `localHeight(p)` minus the level on a sphere, `p.y` minus the level on a flat world.

| Function | Gives |
| --- | --- |
| `mediumPath(fromHeight, toHeight, lengthM)` | The part of a straight segment below the level, metres. |
| `mediumThrough(extinction, lengthM)` | The share of light per channel that crosses the length: `exp(−extinction × d)`. Extinction is per metre. |
| `mediumApply(color, inscatter, extinction, lengthM)` (GLSL only) | A colour seen through the medium: dimmed, with the medium's light added by the share lost. |
| `mediumClearDistance(extinction, share)` (TypeScript only) | Metres at which every channel is at or below `share` (clamped to 1e-9…1). `Infinity` when a channel's extinction is not positive. |
| `mediumFresnel(cosI, eta)` | The share the boundary reflects (Schlick), with total reflection from the denser side (`eta` > 1). |

A fragment applies `mediumApply` over `mediumPath(eyeHeight, fragmentHeight, distance)`. From inside, a layer can stand a backdrop at `mediumClearDistance(extinction, 0.01)` in place of the sky.

## A moving surface of waves

`gen-core` holds a field of waves for a liquid's surface: a sum of up to eight trochoidal (Gerstner) trains. It is a pure function of the trains, a point of a plane and the time. You map your points to the plane (a flat world's x and z, a chart of a sphere) and the displacement back.

| `waveTrains` option | Default | Meaning |
| --- | --- | --- |
| `windSpeedMps` | required | Wind speed, m/s. Sets the peak wavelength of a fully developed sea. |
| `towardX`, `towardZ` | required | Direction the wind blows toward, on the plane. |
| `seed` | required | Seed of the directions and phases. |
| `count` | 8 | Number of trains, 1 to `WAVE_TRAINS_MAX`. |
| `spreadRad` | 0.7 | Largest angle of a train off the wind. |
| `heightScale` | 1 | Factor on all heights. |
| `sharpness` | 0.6 | Crests: 0 sines, 1 cusps. |
| `shortest` | 1 / 8 | Short-wavelength limit as a share of the peak's. |

| TypeScript | GLSL (`WAVES_GLSL`) | Gives |
| --- | --- | --- |
| `waveDisplace(trains, x, z, timeS, sampleM = 0)` | `waveDisplace(xz, sampleM)` | Displacement of a point: toward the crests and up. |
| `waveNormal(trains, x, z, timeS, sampleM = 0)` → `{ normal, jacobian }` | `waveNormal(xz, sampleM, jacobian)` (an `out`) | Normal of the displaced surface. The Jacobian falls below 1 where the surface is squeezed into a crest: the place for foam. |
| `waveHeight(trains, x, z, timeS, sampleM = 0)` | `waveHeight(xz, sampleM)` | Height of the surface over a point, for the CPU to tell above from below. |
| `waveFade(lengthM, sampleM)` | – | Share of a train kept where one sample is `sampleM` across: all up to a quarter of its length, none from half. |
| `waveUnresolved(trains, sampleM)` | – | Slope variance of what has faded, to widen a glint. |
| `waveUniforms(trains, timeS, originX, originZ, out?)` | – | The uniforms of `WAVES_GLSL`: `u_waveTrain0`–`7`, `u_wavePhase0`, `u_wavePhase1`. |

In GLSL the point is relative to the origin given to `waveUniforms`, and the time is in the phases (computed in doubles), so the shader works with small numbers anywhere on the plane. A vertex shader moves a dense mesh with `waveDisplace`, its spacing as `sampleM`; a fragment shader takes `waveNormal` at the pixel's footprint.

```ts
import { WAVES_GLSL, waveHeight, waveNormal, waveTrains, waveUniforms } from 'wallhammer-web/gen-core';

const trains = waveTrains({ windSpeedMps: 6, towardX: 1, towardZ: 0.3, seed: 7 });
const surfaceM = waveHeight(trains, 40, -12, 12.5);
const { normal, jacobian } = waveNormal(trains, 40, -12, 12.5); // foam where jacobian falls under about 0.8
const uniforms = waveUniforms(trains, 12.5, 40, -12); // the shader's points are relative to (40, -12)
console.log(surfaceM, normal, jacobian, Object.keys(uniforms).length, WAVES_GLSL.length);
```

## A liquid below the level of a sphere

The two pieces above make a liquid on a radial world: `env` holds its CPU side and GLSL, `runtime` the layers that draw it round the eye. You keep the look and the materials of the far surface and of what lies under it.

| Part | What |
| --- | --- |
| `LiquidSurface` (`env`) | The waves of a wind on a chart of the sphere (the face of a cube under the eye). `uniforms(seed, eye, origin, timeS)` returns `{ common, water }`, rewritten in place every call. `state` holds `aboveSurfaceM`, `aboveLevelM`, `nearM`. `surfaceHeight(seed, p, timeS, eyeHeightM = 0)`: metres above the level; pass the eye's height above the level to match the picture's wave fade. `setLoop(seconds, clockS)` fits every train to a looping clock. |
| `liquidGlsl(look)` | The look (`LiquidLook`: `extinction`, `body`, `lightLoss`, `farShallow`, `farDeep`, optional optics for an eye below and caustics) as GLSL with shared functions (`liquidLightAt`, `liquidSurfaceLight`, `liquidInscatter`, `liquidDisplay`, …). Needs `<noise>`, `<lighting>`, `<atmosphere>` and `MEDIUM_GLSL` before it. `liquidRipplesGlsl()` adds fine ripples, `liquidShaftsGlsl()` light shafts from below. |
| `LiquidNearLayer` | A grid of rings round the eye's foot, moved by `waveDisplace`, drawn with your material. The material needs a `state.color`. |
| `LiquidBackdropLayer` | The liquid's own light at `surface.clearM` ahead while the eye is below. |
| `LiquidShaftsLayer`, `LiquidLensLayer` | Light shafts along every view ray from below; the line where the surface crosses the lens. |

The constructors do not add the layers. Add the backdrop before the world, the near surface after it (below the clouds), then the shafts and the lens. Each layer draws only while `surface.state` says it is needed. Hand them the frame's uniforms every frame:

<!-- check: wrap -->
```ts
import type { MaterialDesc, Vec3 } from 'wallhammer-web/base';
import { LiquidSurface } from 'wallhammer-web/env';
import type { LiquidLook } from 'wallhammer-web/env';
import type { Layer, Renderer } from 'wallhammer-web/render';
import { LiquidBackdropLayer, LiquidLensLayer, LiquidNearLayer, LiquidShaftsLayer } from 'wallhammer-web/runtime';
declare const renderer: Renderer, world: Layer, look: LiquidLook;
declare const NEAR_MATERIAL: MaterialDesc; // its shaders include MEDIUM_GLSL, liquidGlsl(look), WAVES_GLSL, liquidRipplesGlsl()
declare const seed: number, eye: Vec3, origin: Vec3, timeS: number;

const surface = new LiquidSurface({ radiusM: 100_000, wind: { speedMps: 6, fromDeg: 240 }, look });
const backdrop = new LiquidBackdropLayer(renderer, surface);
const near = new LiquidNearLayer(renderer, surface, NEAR_MATERIAL);
const shafts = new LiquidShaftsLayer(renderer, surface);
const lens = new LiquidLensLayer(renderer, surface);
for (const layer of [backdrop, world, near, shafts, lens]) renderer.add(layer);

// Every frame, with the eye and the render origin from the sphere's centre:
const { common, water } = surface.uniforms(seed, eye, origin, timeS);
near.uniforms = water;
lens.uniforms = water;
backdrop.uniforms = common;
shafts.uniforms = common;
```

[The sea](planet.md#the-sea) of the planet example is a complete liquid (`examples/planet/src/sea.ts`).

## The ground of a sphere from patch cells

`env` holds the shader parts of a ground streamed as sphere patch cells (`SPHERE_PATCH_ATTRIBS`, `SPHERE_PATCH_COVER_ATTRIBS`), with a cover of objects that lifts the surface where it stands for them from afar. The fragment shader stays with you.

| Part | What |
| --- | --- |
| `sphereGroundVs(options)` | Vertex shader of the colour pass. |
| `sphereGroundDepthVs(options)` | Vertex shader of the shadow pass: the surface lifted as the colour pass lifts it. Use it with `DEPTH_ONLY_FS`. |
| `thinRank`, `thinFrom` | The share of the far look by level (`sphereCoverThinGlsl`; for the objects' shaders: `coverShareAt`, `thinKeep`). |
| `lift` | GLSL defining four hooks: `coverLift`, `coverLiftShare`, `coverElevation`, `coverShade`. |

Varyings for your fragment shader: `v_world`, `v_normal`, `v_color` (alpha 0.5 or more under the level), `v_cover`, `v_lift` (x the full lift before `coverLiftShare`, y the sine of the view's angle above the ground, z the share of the far look, w the ground's height before the lift), `v_air`, `v_airThrough`.

| Option | Adds |
| --- | --- |
| `waterline: true` | `v_landMark`, and with `SPHERE_GROUND_WATERLINE_GLSL` the functions `groundUnder(p, blendM)` (share under the level by the fragment's own height, over ± `blendM`, at least a pixel) and `groundLandAlpha()`. Without it a test of the interpolated alpha makes teeth along triangles that cross the level. |
| `extra` (`SphereGroundExtra`) | The colour pass reads the four bytes a patch made with `extraAt` carries (`a_extra`, `a_coarseExtra`; bind `SPHERE_PATCH_COVER_EXTRA_ATTRIBS`, or `SPHERE_PATCH_EXTRA_ATTRIBS` without `coverAt`) and hands them on as `v_extra` (0–1 per byte). `extra.vertex` defines `vec3 groundVertex(vec3 p, vec4 extra)`, which returns the point to draw; it runs before the cover's lift. Pass the same `extra` to both vertex shaders: the shadow pass reads the channel only with a hook. Objects stood on the ground with `spherePatchRadius` do not know the hook. |
| `normals: 'oct16'` | The colour pass reads a patch made with `normalEncoding: 'oct16'` (`a_octNormal`, `a_octCoarseNormal`, `a_kind`; bind the matching `SPHERE_PATCH_OCT_…_ATTRIBS`). The shadow pass reads no normals. |

<!-- check: wrap -->
```ts
import type { MaterialDesc } from 'wallhammer-web/base';
import { DEPTH_ONLY_FS, sphereGroundDepthVs, sphereGroundVs } from 'wallhammer-web/env';
import { SPHERE_PATCH_COVER_EXTRA_ATTRIBS } from 'wallhammer-web/gen-core';
declare const LIFT_GLSL: string; // defines coverLift, coverLiftShare, coverElevation, coverShade
declare const MY_FS: string; // your fragment shader, which declares `in vec4 v_extra`

const ground = {
  thinRank: [0.12, 0.25, 0.5, 1],
  thinFrom: [0.75, 0.6, 0.55, 0.5],
  lift: LIFT_GLSL,
  // The second byte is a flag, 0 or 255: flagged ground sinks half a metre in both passes.
  extra: { vertex: 'vec3 groundVertex(vec3 p, vec4 extra) { return p - localUp(p) * (0.5 * step(0.5, extra.g)); }' },
};
const desc: MaterialDesc = {
  name: 'my-ground',
  attribs: SPHERE_PATCH_COVER_EXTRA_ATTRIBS,
  passes: { color: { vs: sphereGroundVs(ground), fs: MY_FS }, shadow: { vs: sphereGroundDepthVs(ground), fs: DEPTH_ONLY_FS } },
};
console.log(desc.name);
```

## Levels of detail with a fade

`LevelFade` (`core`) picks a level from one number, such as screen pixels per metre, and moves a continuous `position` to it.

| Option | Default | Meaning |
| --- | --- | --- |
| `below` | required | Thresholds in descending order (otherwise it throws). Level 0 is the finest; there are `below.length + 1` levels. |
| `hysteresis` | 0.15 | Dead band as a share of a threshold `t`: coarser below `t × (1 − h)`, finer above `t × (1 + h)`. With `below: [0.5]` the switch points are 0.425 and 0.575. |
| `seconds` | 0.35 | Seconds per level of a transition. 0 switches at once. |

- `update(value, dtS)` returns true while the position still moves. The class has no clock: pass the time since the last frame. The first update snaps into place.
- `limit` holds the position at a finer level while a coarser one is not ready.
- `shown(level)` tells whether a level is drawn; `uniforms(level)` gives its `u_fade`. A level may span entries: `shown(0, 1)`, `fade(0, 1)`. Neighbouring spans get complementary patterns.
- The transition is a screen-door fade (`FADE_GLSL`): between two levels both are drawn and every fragment belongs to one of them by a noise pattern. Nothing is blended, so passes, depth and draw order stay as they are.
- `withFade(desc)` adds the fade to every pass that has its own program. Each wrapped fragment source must contain exactly one `void main() {`, or it throws. A `'depth'` pass stays whole: to fade shadows too, write it out as `{ vs: DEPTH_VS, fs: DEPTH_FS }` (`render`) before wrapping. A layer that never sets `u_fade` is drawn whole.

Per frame, in an `onBeforeFrame` hook: call `levels.update(1 / view.metresPerPixel, dtS)`; for each level's layer set `passes` (empty while `!levels.shown(level)`) and merge `levels.uniforms(level)` into its uniforms; call `renderer.invalidateShadows()` when `levels.position` changed; ask for another frame while `update` returns true.

## A dither for streamed content

`core` also has the screen-door pattern of the streamed world's `fade` option ([Things that appear without a jump](streaming.md#things-that-appear-without-a-jump)). It is plain GLSL with TypeScript twins and serves any layer. The pattern is the 8 × 8 ordered (Bayer) matrix on `gl_FragCoord`: at a share k / 64 a form coming in keeps exactly k pixels of every 8 × 8 tile, a form going out the other 64 − k. A pixel kept at one share stays kept at every higher one.

| Part | Gives |
| --- | --- |
| `DITHER_FADE_GLSL` | `uniform vec4 u_whFade` (x the share, y 1 coming in / 0 going out, z 1: the whole tile switches at 0.5), `ditherThreshold(vec2)`, `ditherFadeKept(vec2)`, `ditherFadeCover()` (the share shown, for a material that grows its objects). |
| `DITHER_FADE_FS_GLSL` | The above and `void ditherFade()`, which discards what the fade leaves out. |
| `DITHER_BAND_VS_GLSL` | `uniform vec4 u_whFadeBand` (in start, in slope, out start, out slope; slope 0 = no ramp), `uniform vec3 u_whFadeEye`, `flat out vec2 v_whFadeBand`, `void ditherBandAt(vec3 p)`: call it with one point per object. |
| `DITHER_BAND_FS_GLSL` | The fade and the band: `ditherBandKept(vec2)`, `void ditherFadeBand()`. |
| `DITHER_FADE_DEPTH_FS`, `DITHER_BAND_DEPTH_FS` | Whole depth fragment shaders for a shadow pass. |
| `ditherThreshold`, `ditherKept`, `ditherFadeUniform`, `ditherBandAt`, `ditherBandKept` | The same arithmetic in TypeScript. |

- A uniform that is never set is zero, and zero keeps everything.
- Nothing is blended: depth, shadows and unsorted drawing stay as for opaque things.
- The price is a `discard` (no early depth rejection in those programs) and a visible pattern while a share is between 0 and 1.
- Alpha blending and alpha to coverage do not replace it: blending needs sorting and cannot be held in a shadow map; coverage needs a multisampled target and never reaches the shadow map.

## Point lights, particles and instance sets

Each is plain data you own; the engine selects, packs and draws it. Cut static meshes for such a scene into chunks (`chunkMeshes` in `gen-mesh`) and draw them with a `PieceLayer`.

### Point lights

`PointLightSet(renderer, options)` holds `PointLight` records. Make it before compiling the materials that include `<point-lights>`: the set registers the include, and a material that includes it without a set fails to compile.

| `PointLight` field | Default | Meaning |
| --- | --- | --- |
| `position`, `color` | required | Render-space point; RGB. |
| `radius` | required | Metres at which the light reaches zero. A light with a radius of 0 or less is skipped. |
| `intensity` | required | Factor on the colour. |
| `flicker` | 0 | 0–0.999. |
| `phase` | the light's index | Whole number within ±10,000. The index shifts when an earlier light is removed: give a light that must keep its flicker a phase of its own. |
| `importance` | 0 | Metres taken off its score. |
| `group` | 0 | Gain group. |

| Option | Default | Meaning |
| --- | --- | --- |
| `max` | 32 | Most lights selected per frame. |
| `groups` | 4 | Number of gain groups; `gains[group]` is 1 by default. |
| `threshold` | 0.02 | A light with `intensity × gain` below it is skipped. |
| `edgeFade` | 0 | Metres of score over which a selected light dims to nothing before it leaves the selection. 0: lights pop in and out. Acts only while more lights compete than `max`. |

- Call `lights.update(eyeX, eyeY, eyeZ)` once per frame, before rendering. It selects by the least score (distance − 2 × radius − `importance`), packs the block `PointLights` (binding `POINT_LIGHTS_BINDING`) and uploads it once. `add` only appends.
- `pointLights(world, normal, wrap)` is the summed light at a point; `wrap` > 0 lets it reach round the terminator. Multiply the result into the albedo as you do the sun.
- `pointLightFlicker(timeS, phase, flicker)` (`core`) is the flicker factor on the CPU at the animation time (`engine.env.time.time`), for a glow or a sound that goes with the light.
- **Cost per pixel.** A draw names at most `POINT_LIGHTS_PER_DRAW` (8) selected lights in `u_lightListA` and `u_lightListB` and the shader visits only those. `PieceLayer` with `lights` fills the list per piece from the lights that reach its box (`bindFor(program, box)`). A piece more than 8 lights reach visits the whole selection, up to `max`; `crowdedDraws` counts such draws since the last `update`. A draw that sets no list sees the whole selection (`bindAll`), as `InstanceSetLayer` does; `bindNone` turns the lights off for a draw.

### Particles

`ParticleLayer(renderer, sources, { budget?, burstCapacity?, noiseTile?, name? })` draws looping `ParticleSource`s and fired bursts.

| `ParticleSource` field | Meaning |
| --- | --- |
| `position`, `spread[0]` | The birth disc: centre and radius. |
| `count`, `life` | Particles alive at once, born one after the other over `life` seconds. |
| `size` | From `size[0]` to `size[1]`, metres. |
| `rise`, `spread[1]`, `gravity` | Upward speed, horizontal spread speed, gravity. |
| `wind` | Share of the wind (default 1). |
| `colorStart`, `colorEnd` | Colour and opacity over the life. |
| `blend` | `'blend'` (alpha over the scene) or `'add'` (light added). |
| `shape` | `'soft'` (a lit noise puff) or `'core'` (a bright core with a flicker). |
| `group` | Opacity is multiplied by `gains[group]` (four groups, default 1). |

- **Loops** are computed in the vertex shader from `u_time.x`. Nothing is simulated: scrubbing the clock shows the same picture. The instance buffers are written by the constructor or by `setSources`.
- **Budget.** 4096 particles over all sources, in order; `counts.dropped` tells how many did not fit.
- **Bursts.** `fire(burst)` takes a `ParticleBurst` (`gen-core`): the source's fields plus `time`, an optional `velocity` and a `seed`. Each particle's place, direction, speed and life (80–120 %) come from the seed. It returns the number of records written. Bursts go into a ring per blend mode of `burstCapacity` particles (default 1024); the newest replace the oldest.
- **Two clocks.** A burst particle's age is `burstTime` minus its birth time: set `layer.burstTime` every frame from your simulation's time. The flicker of `'core'` still reads `u_time.x`: hold both clocks for a still frame.
- The shader draws a burst particle for at least 0.05 s; `burstsBusy()` and `burstStats()` use the life as given. `burstsBusy()` tells whether a burst may still be alive (keep frames coming); `clearBursts()` forgets them.
- **Noise from a tile.** The option `noiseTile: true` reads the soft puffs' noise from a texture of 256 KB instead of computing it in every pixel ([For a phone](#for-a-phone)).
- **Draws.** Colour pass only, depth test without depth write: add the layer after the opaque layers. At most two draws for loops (blended, then added) and two more for bursts.

<!-- check: wrap -->
```ts
import { hashInt } from 'wallhammer-web/gen-core';
import { ParticleLayer } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const gameTime: number, step: number;

const particles = new ParticleLayer(renderer, [], { name: 'dust' }); // looping sources go in the list
renderer.add(particles); // after the opaque layers

// Where something lands:
particles.fire({
  position: [3, 0.05, -2], time: gameTime, count: 8, life: 1.4, size: [0.2, 1], rise: 0.7, spread: [0.15, 0.8],
  velocity: [-1, 0, 0], gravity: 0.5, wind: 0.6, colorStart: [0.5, 0.41, 0.3, 0.55], colorEnd: [0.62, 0.55, 0.46, 0],
  seed: hashInt(step, 1),
});
// Every frame, before rendering:
particles.burstTime = gameTime;
```

### Contact trail

Marks left where something touches a surface (prints, tyre streaks, ruts) are records in a `ContactTrail` (`core`): a ring of fixed capacity, the newest mark replacing the oldest.

- **A mark** is a place, the surface's unit normal, a heading (0 toward −z), a width and a length, a `kind` (your number, read by your shader), the time it was laid and a life. It keeps full strength to `CONTACT_TRAIL_FADE_FROM` (0.4) of its life, then fades smoothly (`contactTrailFade`, the same in GLSL). `layRaw(x, y, z, nx, ny, nz, heading, width, length, kind, time, life)` allocates nothing.
- **`ContactStreaks(trail, sources)`** turns continuous contacts into chains: per source (one per wheel) `touch(slot, touching, x, y, z, nx, ny, nz, width, kind, time, life)` lays a mark from the last point once the horizontal distance is at least `minLength` (0.35 m) and below `maxLength` (2 m). At or beyond `maxLength`, or after a sample that does not touch, the chain starts again from the new point.
- **`ContactTrailLayer(renderer, trail, options?)`** draws the ring in one instanced draw: a quad per mark in the plane of its normal, lifted `lift` metres (0.01), faded by its age at `layer.time`, which you set every frame. Blended with a depth offset, no depth write, colour pass only: add it after the ground and before what stands on it.
- **Material.** The default is `contactTrailMaterial()` with `CONTACT_TRAIL_DEFAULT_SHADE` and the includes `['noise', 'lighting']`. For a look of your own pass `material: renderer.material(contactTrailMaterial({ name, shade, includes }))`, where `shade` defines `vec4 trailShade(vec2 uv, float kind, float seed, vec3 world, vec3 n)`: the display colour and the coverage at `uv` (0–1 across and along, v forward); `seed` is a stable number per slot.

What the ground is made of comes from the collision world ([Surface tags](walking.md#surface-tags)). `examples/movement/src/traces.ts` lays prints, ruts and skid marks and fires dust.

### Instance sets

An `InstanceSet` is one mesh in its own coordinates and `capacity` records of `INSTANCE_SET_FLOATS` (16) floats: a 3 × 4 matrix as four columns (the linear part column by column, then the translation) and four free numbers.

| Call | Does |
| --- | --- |
| `instanceSet(mesh, capacity, { name?, castShadow?, visible? })` | Makes a set with `count` 0. `castShadow` and `visible` default to true. |
| `pushInstance(set, m, a = 1, b = 1, c = 1, d = 0)` | Appends a record, raises `count`, sets `dirty`. Returns the index, or −1 when the set is full. |
| `writeInstance(set, i, m, a, b, c, d)` | Writes record `i` only: set `count` and `dirty = true` yourself. |

- `InstanceSetLayer` uploads dirty sets at the start of the next frame (an `onBeforeFrame` hook; `dispose()` removes it) and draws each visible set with one instanced draw, in the shadow pass too when it casts.
- The material's vertex shader adds `INSTANCE_SET_GLSL`: the attributes `i_m0`, `i_m1`, `i_m2`, `i_extra` and `instanceLinear()`, `instancePoint(p)`, `instanceNormal(n)`. `instanceSetAttribs(first)` gives their locations after the mesh's own. `litMaterial({ instanced: true })` does all of it.
- **Shadows.** The layer is a dynamic caster. `shadowDirty()` is true when a casting set was uploaded, added, removed, shown or hidden. The renderer then draws the dynamic layers over the kept static map, in every shadow mode. A layer without a shadow pass or without casting sets never reports dirty, but adding the first dynamic layer or removing the last still refits the map once.
- **Sets that stand.** `new InstanceSetLayer(renderer, { material, shadowCasters: 'static' })` is a layer of static casters (a quay, a cairn, a jetty): its sets are part of the kept map, also in the shadow kind `'static'`, which leaves a dynamic layer out. It never reports dirty, so an upload after a moved render origin draws no shadow. Adding or removing a casting set draws the shadows again; when a casting set is moved, shown, hidden, emptied or filled, call `renderer.invalidateShadows()`. Keep what moves in a dynamic layer of its own.
- **Sharing.** One set may be added to several layers of one renderer (a fill and an outline with `cull: 'front'`). They share the GPU instance buffer: the first layer to upload clears `dirty`. The buffer is deleted when the last layer removes the set.
- The layer does not cull; for thousands that stand see [Copies that stand](#copies-that-stand). `FrameStats.instancesVisible` sums the records of visible sets at the last view cull, once per layer.

<!-- check: wrap -->
```ts
import type { MeshData } from 'wallhammer-web/base';
import { InstanceSetLayer, instanceSet, pushInstance } from 'wallhammer-web/render';
import type { Material, Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const surface: Material, outline: Material;
declare const shape: MeshData;

const set = instanceSet(shape, 64, { name: 'props' });
pushInstance(set, [1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, 5], 0.8, 0.6, 0.4, 0); // identity at (2, 0, 5), a tint
const fill = new InstanceSetLayer(renderer, { material: surface });
const edge = new InstanceSetLayer(renderer, { material: outline, passes: ['color'], state: { color: { cull: 'front' } } });
fill.add(set);
edge.add(set); // the same records, uploaded once
renderer.add(fill);
renderer.add(edge);
```

### Copies that stand

`StandingSetLayer` draws the same instance sets with the same material, for thousands of copies that stay where they are. It sorts the records into chunks of space (`chunkM`, default 32 m) and draws those of the chunks that reach into the view, or into the shadow map.

<!-- check: wrap -->
```ts
import type { MeshData } from 'wallhammer-web/base';
import { StandingSetLayer, instanceSet, pushInstance } from 'wallhammer-web/render';
import type { Material, Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const surface: Material;
declare const stone: MeshData;

const stones = instanceSet(stone, 5000);
for (let i = 0; i < 4000; i++) pushInstance(stones, [1, 0, 0, 0, 1, 0, 0, 0, 1, (i % 80) * 9, 0, Math.floor(i / 80) * 9]);
const layer = new StandingSetLayer(renderer, { material: surface, chunkM: 40 });
layer.add(stones);
renderer.add(layer);
pushInstance(stones, [1, 0, 0, 0, 1, 0, 0, 0, 1, 4, 0, 4]); // later: sorted again and in the shadow map in the next frame
console.log(layer.drawnInstances, layer.instances);
```

- **Changes.** Push, overwrite, set `count` and `dirty`; `visible` and `castShadow` count too. The whole set is sorted again and the shadow map drawn again, so keep what moves in an `InstanceSetLayer`. Do not add one set to two layers.
- **Cost.** One draw per set and pass, as before. With an orthographic view the choice has a margin of half a chunk and holds while the view stays inside it. A quarter of what the view shows across is a good `chunkM`.
- **Bounds** come from `a_pos` (three `f32`). Give `add(set, box)` the box when the positions are packed or the shader moves vertices.
- **Memory.** 64 bytes a record of capacity for the view, the same for the shadow pass, and the sorted copy on the CPU (`bytes` counts the two GPU buffers).

Measured with 8,000 copies in 8 sets over 1 km² under a phone's picture of 98 × 211 m, panning, on the fake device in Node (`pnpm check:render standing`): `InstanceSetLayer` sends all 8,000 through the vertex shader in each pass; `StandingSetLayer` 555, in the same 16 draws, and uploads 14 KiB a frame on average (in 57 of 60 frames nothing). The time of a frame on the CPU is the same within the noise (0.2 to 0.5 ms).

## Instances near the viewer

`NearInstanceLayer` draws the records of `nearScatter` ([Instances near the viewer](generators.md#instances-near-the-viewer)) round the eye.

| Member | Default | Meaning |
| --- | --- | --- |
| `kinds` | required | Per kind: `mesh` (a unit shape on y = 0 that reaches y = 1), `fade: { reachM, band, softM }`, `maxInstances`, `bendM`. |
| `origin` | required | `() => renderer.worldOrigin`. |
| `stepM` | 2 | `view` rebuilds the buffers when the eye has moved farther than this, a set came or went, or a gain changed by more than 0.01. |
| `arrivalFadeS` | 0 | Seconds a new part takes to grow in. Positive values need a unique `i_arrival` attribute location and `WH_NEAR_ARRIVAL` defined before `NEAR_INSTANCE_GLSL` in every drawing pass; a record then has 13 floats (52 bytes) in place of 12 (48). A duration that is not finite throws. |
| `put(key, kind, set)` | – | One kind of one set: `{ anchor, radiusM, data }`, relative to its anchor (a world point in doubles). `null` removes it. The layer drops nothing by itself. |
| `view(eye, gains)` | – | Every frame. A gain below 1 shortens the reach of its kind. |
| `wind` | – | `{ dir, strength, timeS }`. The bend follows two waves fixed to the world (9 m and 3.5 m long); `wind.waves = 0` keeps only the steady lean. |

- A rebuild takes the sets nearest first, moved to one anchor of the layer so the numbers on the GPU stay small. A full buffer leaves the rest out and counts it in `stats.clipped`; near that limit a rebuild can change which records are drawn.
- The distance fade runs per instance in the vertex shader.
- One draw per kind with records, in the colour pass by default (`passes`). A rebuild with every gain 0 draws nothing.
- `NEAR_INSTANCE_GLSL` declares `i_base`, `i_shape`, `i_color` and the layer's uniforms and gives `nearBase()`, `nearScale()`, `nearAxes(base)` (upright along `localFrame`) and `nearPoint(unitPos)`, the vertex in render space.

<!-- check: wrap -->
```ts
import type { MaterialDesc, MeshData, Vec3 } from 'wallhammer-web/base';
import { NearInstanceLayer } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const MY_MATERIAL: MaterialDesc; // its vertex shader includes NEAR_INSTANCE_GLSL
declare const unitShape: MeshData, key: string;
declare const anchor: Vec3, radiusM: number, data: Float32Array;
declare const dir: Vec3, strength: number, timeS: number, eye: Vec3, gain: number;

const layer = new NearInstanceLayer(renderer.device, {
  material: renderer.material(MY_MATERIAL),
  kinds: [{ mesh: unitShape, fade: { reachM: 60, band: 0.6, softM: 9 }, maxInstances: 44_000, bendM: 0.4 }],
  origin: () => renderer.worldOrigin,
});
renderer.add(layer);
layer.put(key, 0, { anchor, radiusM, data });
// Every frame:
layer.wind = { dir, strength, timeS };
layer.view(eye, [gain]);
```

### Details streamed round the eye

`NearDetailStream` (`runtime`) runs such a layer on a sphere: which squares of a `NearSquareGrid` are wanted, the jobs that make their records, the squares dropped behind the eye and the gain. The shapes, the material, the function that makes a square's records and the wind stay with you.

| Option | Default | Meaning |
| --- | --- | --- |
| `groups` | required | `NearDetailGroup`: a `mask`, its `kinds`, a `reachM`. One job per square and group. |
| `wantM`, `dropM` | 25, 60 | Margins beyond a group's reach within which squares are wanted, and beyond which they are dropped. |
| `pool`, `inFlight` | none, 2 | Worker jobs, nearest first, at most `inFlight` at once. Without a pool, `generate` makes one square a frame on the main thread. |
| `idleWorkersOnly`, `refillBetweenFrames` | false | Start jobs only on idle workers; fill free slots of a dedicated pool between frames. |
| `offM` | – | Eye height above the ground from which every square is dropped. |
| `arrivalFadeS`, `now`, `invalidate` | 0, –, none | As on the layer; a clock in monotonic milliseconds; a callback that asks for frames until a fade has finished. |
| `nearM`, `rise` | 10, 0.04 | Without arrival fades a group's gain falls at once and rises by at most `rise` a frame while wanted squares nearer than its reach are missing, so no square appears inside the visible reach. |

- Call `frame({ eye, dir, heightM, timeS, windDir, windStrength, lift? })` every frame, after the render origin has moved.
- `settled()` includes running fades. A failed job also counts as ready: check failures separately.
- Construct it with `{ renderer, material, kinds, before, grid, groups, … }`; it makes and adds its own `NearInstanceLayer` before `before`. The system example streams its meadows this way ([Climate and near detail](system.md#climate-and-near-detail)).

## Noise volumes

`NoiseVolumes` (`render`) makes two tileable noise volumes on the graphics card from a seed, for volumetric media such as the [volumetric clouds](environment.md#volumetric-clouds). Both repeat in all three axes.

| Volume | Texels | Memory | What |
| --- | --- | --- | --- |
| `shape` | 128³, R8 | 2 MB | Perlin-Worley: four octaves of gradient noise dilated by three octaves of cellular noise (4, 8, 16 cells) and eroded by the next three (8, 16, 32). Values are stretched from 0.6…1 to 0…1. |
| `detail` | 32³, R8 | 32 KB | Three octaves of cellular noise (2, 4, 8 cells), weights 0.625, 0.25, 0.125. |

- Add it as a layer. It draws nothing: its `prepare` makes the slices once both programs are compiled, `layersPerStep` per frame (default all 160 at once).
- `step(count = layersPerStep)` makes slices by hand and returns `ready`. Either volume can be `null` where the device cannot make it; `ready` then stays false, so check `shape` and `detail`.
- `new NoiseVolumes(device, { seed })`. `bind(device, shapeUnit, detailUnit)` binds them as `sampler3D` (fix the samplers to those units with `device.fixSampler`). After a context loss they are made again.
- `NOISE_VOLUME_GLSL` gives the noise in GLSL (`worleyTile`, `perlinTile`; after `<noise>`).
- **On the CPU.** `gen-tex` has the same recipe: `shapeNoiseAt`, `detailNoiseAt` and `noiseVolumeData(kind, seed, size?)`. The GPU computes in single precision and the CPU in doubles, so a texel can differ by one 8-bit step at a rounding boundary. The golden check hashes reduced CPU volumes.

## The sky

`createEngine({ sky: true })` or `sky: { … }` adds the sky slot and `SkyLayer` as the first layer; `engine.sky` is `null` otherwise. Perspective views only. Materials end with `aerialPerspective(display, worldPos)` to fade into it. [Sky and atmosphere](environment.md#sky-and-atmosphere) has its params, what the weather does to it and when to take the atmosphere. With `cloudVolume` a requested sky draws no flat cloud deck. `skyTile: true` reads the clouds' noise from a texture ([For a phone](#for-a-phone)); the clouds then have other shapes than the ground's cloud shadows.

**Behind the scene.** `engine.add(engine.sky, { before: layer })` moves the sky to just before `layer` and sets `SkyLayer.behindScene`: it then draws at the far end of the depth range with the depth test on, so only the pixels nothing has covered pay for the sky. The image is the same as long as every layer before the sky is opaque: give it the first layer that blends or does not write depth (water, glass, particles). `{ stage: 'world' }` puts it after every world layer added so far; `{ stage: 'sky' }` puts it back in front.

## The atmosphere

`createEngine({ atmosphere: true })`, or `atmosphere: { … }` with its params, adds air as a shell round a sphere: the atmosphere slot and `AtmosphereLayer` as the first layer. Use it or the sky, not both. Perspective views only. `engine.atmosphere` is `null` without the option. [Sky and atmosphere](environment.md#sky-and-atmosphere) has the weather's effect, the overcast and the painted sky.

- **The sphere** is the renderer's [`radialUp`](#local-up) sphere; its radius must be the slot's `radiusM`. Without `radialUp` the ground is the plane `groundY` and the air curves as on a sphere of `radiusM`.
- **The sun** comes from the environment's frame. For a sphere, select day mode and set `env.observer` every frame in an early `onBeforeFrame` hook ([A world on a sphere](environment.md#a-world-on-a-sphere)).
- **Tables.** Computed on the CPU when the slot is made, from the medium alone: one 160 × 32 RGBA8 texture on unit 14 (`ATMOSPHERE_TABLE_UNIT`, sampler `u_atmTables`).
- **The sky table.** Before the passes the layer fills a 64 × 128 table (three 16-bit float textures) with the sky's light round the eye; every sky pixel reads it. It is filled again only when the environment or the eye changed.
- **Materials** take the air at their vertices: `v_air = atmosphereAir(worldPos, v_airThrough)` in the vertex shader (`airSteps` steps), then `atmosphereApply(display, v_world, v_air, v_airThrough)` at the end of the fragment shader, after `toDisplay` and `applyFog`. A material with very large triangles calls `atmosphereApply(display, worldPos)`, which integrates per fragment. Without the slot the stand-ins return the input.
- **Light on surfaces.** `atmosphereLight(worldPos, n, sun, ao)` stands in the place of `lightOnAt`: the sun through the air above the point, the sky's light there and `nightLight`. It is computed for the point, so the far side of a sphere is dark. `atmosphereSun(worldPos)` is the direct sun's colour alone.
- **Reference quality.** `params.reference = true` makes every pixel integrate its own ray, at many times the cost, to compare the picture against. The layer falls back to it for the sky where the card cannot draw into 16-bit float textures.

A fragment shader's statements (an excerpt):

```glsl
#include <header>
#include <noise>
#include <lighting>
#include <atmosphere>
// … in main():
float sun = sunVisibility(v_world, n, 1.2);
#ifdef WH_ATMOSPHERE
  vec3 lit = albedo * atmosphereLight(v_world, n, sun, 1.0);
#else
  vec3 lit = albedo * u_warmTint.rgb * lightOnAt(v_world, n, sun, 1.0);
#endif
// v_air and v_airThrough come from the vertex shader: v_air = atmosphereAir(v_world, v_airThrough);
o_color = vec4(atmosphereApply(applyFog(toDisplay(lit), v_world), v_world, v_air, v_airThrough), 1.0);
```

| Params (`engine.atmosphere?.slot.params`) | When read |
| --- | --- |
| `exposure` (scattered light to screen colour: `1 − exp(−light × exposure)`), `sunLight`, `skyLightGain`, `nightLight`, `sunDiscRad`, `stars`, `cloudTopM` (4000), `groundY`, `reference`, the values of `paint` | Every frame. |
| The medium (`AtmosphereMedium`; `atmosphereFor(radiusM, heightM)` fits the Earth's air to another sphere), `skySteps`, `airSteps`, whether there is a `paint` | Once, when the slot is made. |

Without `createEngine`: pass `atmosphereSlot(params)` to `assembleFrameBlock` and to the `EnvironmentLink`, then add `new AtmosphereLayer(renderer, slot)` first.

Limits: no clouds and no moon. Across one triangle the air is interpolated, so a triangle that spans a long way of air shows it only roughly. The sky table follows the sun in 64 columns, which bounds the sharpness of the planet's shadow line at dusk.

## Resolution and antialiasing

| Option | Default | Meaning |
| --- | --- | --- |
| `createEngine({ maxPixelRatio })` | none: the device's ratio | Caps the canvas's pixels per CSS pixel; the browser scales the canvas up. The view's `dpr` is the ratio in effect. By hand: pass the cap to `observeCanvasSize` and `syncCanvasSize`; `canvasPixelRatio(max)` gives the ratio. |
| `engine.setMaxPixelRatio(ratio)` | | Changes that cap while running (`undefined`: none). A `PixelBudget` (`core`) picks the ratio from frame times: `if (budget.frame(engine.frameSeconds)) engine.setMaxPixelRatio(budget.ratio);` Pass `false` as its second argument while a menu or a still is on: they cost less than the scene and must not raise the ratio. |
| `renderer: { samples }` | the canvas's own antialiasing in the standard mode; 4 offscreen | Samples per pixel of the main target: 0, 2 or 4. In the standard mode on the canvas, 0 and 4 create the canvas without or with antialiasing, and 2 draws offscreen. Offscreen, the device uses the nearest count it supports and can fall back to 0: read `device.mainSamples()`. |
| `renderer: { readableDepth: true }` | false | The standard mode draws into the offscreen target (32-bit float depth) and copies it to the canvas in `present`, so `device.sceneDepth()` can copy the depth for a layer. |

- The standard mode draws offscreen when `readableDepth`, a grade, bloom, a present pass or 2 samples asks for it. `createEngine` turns `readableDepth` on for the precipitation's landing marks ([Rain and snow](environment.md#rain-and-snow)) and for a grade. The reversed and logarithmic modes always draw offscreen.
- By hand, create the context to match: `createContext(canvas, depth, samples, readableDepth)`.
- Offscreen without samples (`samples: 0`) the scene is drawn straight into the texture that `present` and the bloom read. With samples it is resolved into it first.

### Whole drawn pixels

A picture meant to be seen in its pixels (pixel art) looks even only when each drawn pixel covers the same whole number of the screen's. `bindPixelSize` (`platform`) does it: it sizes the canvas in whole drawn pixels, sets `image-rendering: pixelated` and tells the ratio.

```ts
import { PixelBudget, pixelSizeAt, pixelSizeSteps } from 'wallhammer-web/core';
import { bindPixelSize } from 'wallhammer-web/platform';
import type { Engine } from 'wallhammer-web/runtime';

export function drawInPixels(engine: Engine): () => void {
  const pixels = bindPixelSize(engine.canvas, { pixelSize: 4, onRatio: (ratio) => engine.setMaxPixelRatio(ratio) });
  // A quality ladder that only knows whole sizes: 4, 5 or 6 device pixels.
  const budget = new PixelBudget({ steps: pixelSizeSteps(devicePixelRatio, [4, 5, 6]) });
  engine.onInput(() => {
    if (budget.frame(engine.frameSeconds)) pixels.set(pixelSizeAt(devicePixelRatio, budget.ratio));
  });
  return () => pixels.dispose();
}
```

- The canvas fills its parent and may reach past it on the right and at the bottom by less than one drawn pixel. The parent needs a size of its own and `overflow: hidden`.
- Make the engine with `renderer: { samples: 0 }`: smoothed edges are what the look is without.
- The steps belong to one `devicePixelRatio`. Make the budget again when it changes (the page zoomed, another screen); `bindPixelSize` follows such a change by itself.

### For a phone

A phone has as many pixels as a desktop screen and a much slower graphics card. These settings change the picture a little or not at all. Test for one with `matchMedia('(pointer: coarse)')`.

| Setting | What it saves |
| --- | --- |
| `renderer: { samples: 0 }` | The samples and their resolve: 13 ms of a frame at 1.6 pixels per CSS pixel on a Mali-G52. Small pixels hide most of the stairs. |
| `PixelBudget` with `setMaxPixelRatio` | What is left: the frame time follows the number of pixels. Give it `start: 1` and keep the ratio it found for the next visit. |
| `renderer: { bloom, packedColor: true }` | Half the main target's and the bloom's memory traffic (`'rg11b10f'`); smooth bright gradients show faint steps. Only with `bloom`: without it the picture is drawn in 8 bits a channel already, on the canvas or offscreen, and the option has no effect. |
| `vertexLitMaterial` | The light, the fog and the filter of the shadows in every pixel ([Lit at the vertices](#lit-at-the-vertices)). |
| `StandingSetLayer` | The vertices of standing copies outside the view and the shadow map ([Copies that stand](#copies-that-stand)). |
| `skyTile: true`, `ParticleLayer`'s `noiseTile` | The noise of clouds and smoke, computed in every pixel otherwise ([Noise from a tile](generators.md#noise-from-a-tile)). |
| `weldMesh`, then `chunkMeshes` and a `PieceLayer` | Vertices drawn three times, and everything outside the view. |

- **In a material's shader** compute what may be coarse in `mediump`, keep places in the world and texture coordinates in `highp`, and leave a branch early where a light cannot reach.
- **Smoke near the eye** covers the screen many times over: use fewer puffs there.
- **The page over the canvas** can cost more than the scene. Reading a size (`clientWidth`, `getBoundingClientRect`) in a frame makes the browser lay out the page; move things with `transform`, write text with `liveText`, and leave out blurred shadows on what changes.
- **Measure on the phone**, in the running application, and look at the picture while you do: a layer that draws nothing is fast too.

## A grade of the picture

`createEngine({ grade })` (or `device.grade`, a `DisplayGrade` or `null`) grades the finished picture in the copy of the offscreen main target to the canvas. The engine keeps the object it was given: change its values in any frame.

| Field | Default | Applied in this order |
| --- | --- | --- |
| `exposure` | 1 | Multiplies the colour. |
| `lift` | [0, 0, 0] | Raises the dark end toward a colour. |
| `gain` | [1, 1, 1] | Multiplies the result. |
| `gamma` | [1, 1, 1] | Bends the middle (above 1 brighter). |
| `saturation` | 1 | Moves the colour away from its grey. |
| `contrast` | 1 | Moves it away from the middle grey. |

- The grade works on the values materials write to the main target. It does not undo a material's `toDisplay` curve.
- `core` exports `DisplayGrade`, `DEFAULT_DISPLAY_GRADE` and the CPU twin `applyDisplayGrade(rgb, grade, out?)`, clamped to 0–1. `gpu` exports the type, the default and `GRADE_GLSL`.

Start from `{ ...DEFAULT_DISPLAY_GRADE, saturation: 1.1 }` and call `engine.invalidate()` after a change in a still scene.

## Bloom

`renderer: { bloom }` (`true` or `BloomOptions`; off by default) makes light past the threshold spread into a soft glow. The main target is then drawn offscreen in half floats (`RGBA16F`), so what a material writes above 1 is kept. In `present` the part above the threshold goes through a chain of smaller images and is added back, before the grade and the clamp of each channel to 0–1.

| Option | Default | Range | Meaning |
| --- | --- | --- | --- |
| `strength` | 0.5 | 0–8 | How much of the glow is added. 0 skips the chain; the target stays in half floats and `emission` still adds its light. |
| `threshold` | 1 | 0–64 | Brightness (the largest channel, in the display values materials write) above which a pixel glows. |
| `knee` | 0.5 | | Width of the soft start above the threshold. 0: a hard cut. |
| `radius` | 0.03 | 0.001–0.5 | Reach of the glow as a share of the view's height, approximately: it sets the level count (at most 8). |
| `resolution` | 0.5 | 0.125–1 | Size of the first level as a share of the drawing surface. |

- **What glows.** Lit surfaces stay below 1 after `toDisplay`. Above 1 go `emission`, additive particles that pile up, and layers that add light after `toDisplay`. The `data` mode skips bloom.
- **Changing it.** `renderer.setBloom(o)` and `engine.setBloom(o)` change settings while running and return whether something changed. A new `radius` or `resolution` remakes the chain at the next colour frame. Bloom cannot be switched on after the renderer was made.
- **Emission.** `#include <emission>` gives `vec3 emission(vec3 c)`: `c` (not below 0) when the renderer was made with bloom on a card with half-float targets, else `vec3(0)`. Add it to the display colour after `toDisplay` and the fog: `o_color = vec4(c + emission(vec3(1.6, 0.5, 0.2)), 1.0);`. In `gen-arch`: `structureMaterial(…, { emission: true })`, `massingMaterial(dims, { emission: true })`.
- **Stats.** `renderer.bloom?.stats()`: `active`, `format`, the settings, the level count, `bytes`, and with `measure = true` the pass's GPU time where `EXT_disjoint_timer_query_webgl2` exists.
- **Fallbacks.** A driver that will not complete the half-float target gets it without samples, then an `RGBA8` target and no glow (`stats().format`).
- **Memory.** The main target takes width × height × (max(1, samples) × 12 + 8) bytes, without samples × 12; the chain `bloomBytes(levels)`. With `packedColor: true` beside `bloom` a colour takes 4 bytes instead of 8, here and in the chain (`bloomBytes(levels, 4)`).
- **Limits.** No volumetric light, lens flares or automatic exposure. The sun and moon discs do not call `emission`. Emission is not fogged. Leave `measure` off while a tool times whole frames.
- **A pass of your own** comes after bloom: [A pass that shows the picture](#a-pass-that-shows-the-picture).

## A pass that shows the picture

`renderer: { present }` gives the renderer a full-screen pass that draws the finished picture to the canvas in place of the plain copy. The option is a function from the device to a `PresentPass` (`gpu`), called once when the renderer is made, because a pass needs the device for its programs. Without it nothing changes, not a call to the graphics card.

`PalettePass` is a ready one: it shows the picture in a list of 1 to 64 colours with the 8 × 8 ordered dither.

```ts
import { definePalette } from 'wallhammer-web/core';
import { FollowRig } from 'wallhammer-web/camera';
import { PalettePass } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';

const colors = ['#16283c', '#29699a', '#6fc0cc', '#eaf6ee', '#e6c880', '#6c9a38', '#2c5530', '#e2513a'];
const engine = createEngine({
  canvas: document.querySelector<HTMLCanvasElement>('canvas')!,
  view: new FollowRig(),
  palette: definePalette({ sky: '#6fc0cc' }),
  renderer: { samples: 0, present: (device) => new PalettePass(device, { colors, dither: 0.4 }) },
});
```

### Ink outlines

`InkPass` draws a line on the near side of a depth break. It compares the slopes on either side of the pixel, so a continuous sloping plane gets no lines. Two colours on the same flat surface do not make an outline. Only surfaces that write depth can supply a silhouette. The sky can still receive grain.

```ts
import { FollowRig, definePalette } from 'wallhammer-web';
import { InkPass } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';

const engine = createEngine({
  canvas: document.querySelector<HTMLCanvasElement>('canvas')!,
  view: new FollowRig(),
  palette: definePalette({ sky: '#6fc0cc' }),
  renderer: {
    present: (device) => new InkPass(device, {
      color: '#37283c', strength: 0.55, thickness: 1, grain: 0.2, distanceFade: [120, 280],
    }),
  },
});

const ink = engine.renderer.presentPass;
if (ink instanceof InkPass) {
  ink.set({ grain: 0.1 });
  engine.invalidate();
}
```

- `color` and `strength` default to the values above. Give the colour as `#rrggbb` or three display components in 0–1. Both `strength` and stationary paper `grain` (default 0) range from 0 to 1.
- `thickness` runs from 0.5 to 4 drawing pixels (default 1). A fractional last pixel gets partial coverage. Allow for one depth copy per frame, one central sample and up to four neighbours per radius. Setting `strength: 0` skips the copy and the depth reads while keeping the grain.
- `distanceFade` fades the lines between two increasing distances along the view in metres. It defaults to `false`. Use `true` for the range above. Orthographic views keep a constant strength.
- The pass runs after bloom and the grade. Choose one final pass at a time. To update it, call `ink.set({ grain: 0.1 })` on the instance and `engine.invalidate()` when drawing on demand. Invalid options leave the previous settings in place.

### A custom pass

The renderer calls the optional `setProjection(projection)` before presentation. The projection belongs to the renderer and is reused. It is `null` before the scene has bounds. When calling `Device.present` directly, supply the projection yourself.

`sceneDepthMap(device.depthMode, projection.viewProj, projection.logScale)` from `wallhammer-web/base` gives `[kind, a, b, scale]`. Use the actual mode because reversed depth can fall back to logarithmic. For a sampled depth `d`, kind 1 uses `z = d` and kind 2 uses `z = 2*d - 1`. Both give a view distance of `b * scale / (z - a)`. Kind 3 gives `exp2(d / scale) - 1`. Kind 0 is orthographic. Ignore cleared samples (0 for reversed, 1 otherwise).

A pass of your own has `program(graded)`, `bind(program)` and `done()`, and may have `dispose()`. This one draws dark lines where the depth jumps:

```ts
import { FULLSCREEN_VS } from 'wallhammer-web/gpu';
import type { Device, PresentPass, Program } from 'wallhammer-web/gpu';

const FS = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_src;   // the picture, unit 0
uniform sampler2D u_depth;
out vec4 o_color;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float d = texelFetch(u_depth, p, 0).r;
  float r = texelFetch(u_depth, min(p + ivec2(1, 0), textureSize(u_depth, 0) - 1), 0).r;
  vec3 c = texelFetch(u_src, p, 0).rgb;
  o_color = vec4(clamp(abs(d - r) > 0.002 ? c * 0.3 : c, 0.0, 1.0), 1.0);
}`;

export function outlines(device: Device): PresentPass {
  let program: Program | null = null;
  return {
    // This engine has no grade; a pass for one adds GRADE_UNIFORMS_GLSL and GRADE_GLSL to a second program.
    program: () => (program ??= device.program('outlines', FULLSCREEN_VS, FS)),
    bind(p) {
      device.texture(1, device.sceneDepth());
      p.int('u_depth', 1);
    },
    done: () => device.texture(1, null),
  };
}
```

- **The frame.** The pass draws once per image, whoever asks for it (the loop, `renderNow`, `step`), also before the scene has bounds. The `data` mode shows its values without it.
- **The main target** is drawn offscreen, as with `readableDepth`, so `Device.sceneDepth()` works inside `bind`. It costs a copy of the depth; leave it out where you do not need it.
- **With bloom** the two follow one another: the picture with its glow, graded and clamped, goes into an `RGBA8` target of the same size (4 bytes a pixel, one more full-screen draw), and the pass draws that to the canvas. It is then asked for `program(false)`. Where bloom adds nothing (strength 0, no half floats) the pass draws the main target itself.
- **With a grade** and no glow the pass is asked for `program(true)` and applies the grade itself, before its own work.
- **While running** `engine.setPresentPass(pass)` changes it and `null` takes it out. Give the option from the start where a pass will be used: a canvas made without it keeps antialiasing and depth it no longer needs.
- **Loss of the context.** Programs come back by themselves; textures and targets of the pass follow the rules of [Loss of the graphics context](#loss-of-the-graphics-context). `PalettePass` has none.
- **Dispose.** `engine.dispose()` disposes the pass the option made. One handed to `setPresentPass` is yours.
- **Cost.** `PalettePass` walks the list twice for every pixel, so its time is pixels × colours. It is made for pictures of few, large pixels ([Whole drawn pixels](#whole-drawn-pixels)); at a phone's full resolution use another way.
- **`dither`.** 0 shows the nearest colour alone, low values dither thin seams between flat areas, 1 mixes any two colours whose mean is nearest. The pattern stands on the screen while the scene moves under it. A surface whose colour is in the list is never dithered: pick the scene's colours and the list together.

## Allocation-free frames

The renderer reuses its projection and Frame block storage and hands its own scratch to the view (`View.axes(out)`, `View.cornerRays(out)`, `View.viewProj(…, out)`); a rig may ignore `out` and allocate. A `StreamedWorld` keeps each cell's render-space box (placed again when the render origin moves), the lists of its culls and, per material, the cells that draw with it, its draw order and the uniform values it sets again and again; its cull and draw allocate nothing per cell or draw. `FreeRig` writes into the `out` of `axes`, `cornerRays` and `cullVolume` (a frustum of five planes) and makes its `key()` text again only when one of its numbers changed. The area shadow modes keep each area's light key and depth range in numbers and write the Frame block's tail in place; the atmosphere, the cloud weather map's inputs and the cloud volume's rays reuse their storage. Still allocating per frame: the `FrameStats` object, the rest of the area shadow modes' planning (the view's footprint, the rectangles to draw), the cloud volume's uniform records, the environment (`Environment.frame`, the slots' `pack`), a refit, and in a `StreamedWorld` the blend's ranges once per pass (`morph`) and, with `fade`, the book's iterators and one fade record per drawn cell.

## Statistics and benchmarks

| Call | Gives |
| --- | --- |
| `renderer.render(view)` | `FrameStats`: `triangles`, `drawCalls`, the shadow counters ([Shadows](#shadows)), `cpuMs`, `instancesVisible`. `renderer.lastStats` keeps the last one. |
| `renderer.benchmark(view, n, step?)` | Renders one warm-up frame and `n` timed frames, with `finish()` before and after, and returns milliseconds per frame. `step(index)` runs before each timed frame, 0 to `n − 1`. |
| `profileFrame(renderer, view)` (`tools`) | Synchronised frame time (CPU and GPU work together) and, by leaving layers out, what each layer adds in the colour and shadow passes ([Tools](tools.md#frame-profile)). It uses `Layer.name` and `renderer.probe` (`RenderProbe`: `draws(layer, pass)` may leave a layer out, `drawn(layer, pass, triangles, calls)` reports). |
| `device.memory()` | Bytes allocated and not deleted: `buffers`, `textures` (mipmaps included), `targets` (the shadow map, the offscreen scene, depth copies, colour, volume and cube targets), `total`. The canvas's drawing buffer is not counted. Every `Mesh` carries `bytes` (0 for a mesh from `shareMesh`). |

## Without `createEngine`

The same parts by hand, for a loop of your own. This sample only sets things up: size the canvas and the view (`syncCanvasSize` or `observeCanvasSize` in `platform`) and add a layer before the first frame shows anything.

<!-- check: wrap -->
```ts
import { Device, Environment, SteppedOrthoRig, createContext, definePalette } from 'wallhammer-web';
import { assembleFrameBlock } from 'wallhammer-web/env';
import { Renderer } from 'wallhammer-web/render';
import { EnvironmentLink } from 'wallhammer-web/runtime';

const palette = definePalette({ background: '#6795b1', ground: '#4d4335' });
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const device = new Device(createContext(canvas));
const block = assembleFrameBlock([]); // environment slots go here
const renderer = new Renderer(device, { palette: palette.data(), frameSlots: block });
const env = new Environment({ mode: 'day' });
const link = new EnvironmentLink(renderer, env, { background: palette.color('background'), block });
renderer.bounds = { min: [0, 0, 0], max: [500, 80, 500] };

const view = new SteppedOrthoRig({ yawDeg: 22.5, pitchDegByZoom: [35, 45], pxPerMeterByZoom: [1, 4] });
view.bounds = { minX: 0, maxX: 500, minZ: 0, maxZ: 500 };
renderer.render(view);
console.log(link.background);
```

The link registers an `onBeforeFrame` hook, so each `render` computes the environment first and sets `renderer.background` from `link.background`; `link.dispose()` removes the hook. You run the clocks and own the loop.

## Loss of the graphics context

A browser may take the WebGL context away at any time and hand an empty one back later. By default the engine does nothing about it. With `createEngine({ contextRecovery: true })` it restores the picture without a reload:

- `Device.retainUploads` is set: the device keeps a reference (not a copy) to the array every mesh, instance buffer, texture and bake was made from, for as long as the GPU object lives. Bytes written into mesh vertices with `writeBuffer` are kept as copied patches by offset. An instance buffer is made again from its retained array: keep that array current.
- `watchContextLoss` (`platform`) answers the browser's "lost" event so that a restore happens, and reports it.
- While the context is lost, `Device.lost` is true and `renderer.render` returns without drawing. Uploads made then get handles that are filled in on the restore.
- On the restore, `Device.contextRestored()` makes everything again in place: the same `Program`, `Mesh`, `InstanceBuffer` and `Texture` objects are valid again. Then the `onRestored` listeners run (the renderer draws its shadow maps again) and the engine draws a frame.

- **To test:** `engine.device.loseContext()` takes the context away as a driver reset would; `restoreContext()` asks for it back.
- **By hand:** set `device.retainUploads = true` before the first upload, call `watchContextLoss(canvas, { restored })`, and in `restored` call `device.contextRestored()` and draw a frame.
- **Without `retainUploads`** the device still restores programs, uniform blocks and depth targets. Whoever owns meshes and textures makes them again in an `onRestored` listener, as `StreamedWorld` does (`reupload()`).
- **Not restored:** anything drawn into a texture outside a bake (fill your own targets again), and GPU objects made with the low-level helpers of `gpu` (`createBuffer`, `createTexture`) instead of the device.

## Pitfalls

- **Only the background shows.** The renderer has no scene bounds; it warns once in the console.
- **A material is missing in the data view.** Its layer draws only the passes the material defines.
- **A shadow does not follow a moving object.** The map does not follow animation time: use `shadowCasters: 'dynamic'` with `shadowDirty()`, call `invalidateShadows()`, or give `TransientLayer` its clock.
- **Shadow edges swim.** `setShadows` is called every frame, or `'single'` follows a moving view without `reuse`.
- **The light is wrong after one layer.** The layer left a texture on a held unit; see the console warning and [Texture units](#texture-units).
- **A custom program fails or draws at the wrong depth in a float depth mode.** Its source did not go through `renderer.resolve`.
- **Logarithmic depth:** a multisampled pixel has one depth for all its samples, so the line where two surfaces cut through each other is not antialiased.
- **`lightOn` is lit from +y on a sphere.** No call set the local up before it: use `lightOnAt`.
