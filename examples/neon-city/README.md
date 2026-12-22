# neon-city

A whole planet covered by a procedural megacity by night: a `SphereWorld` of 25 km radius, streamed from orbit down to
the street without a loading screen. Engine only, no images, no fonts: every building, sign glyph, window, car and
cloud comes from code and hash streams of one seed.

Run it with the other examples (`docker compose up -d`) at <http://localhost:5281/neon-city/>.

## What each height shows

| Height | What is drawn |
| --- | --- |
| orbit (40–50 km) | the light map of the districts (warm gold centres glittering with hot blocks in clusters, a dim sodium residential fill, dark works with burning stacks, black reservoirs, parks and landing fields), the arterials as sodium lines ranked by importance and bright only through lit districts (the highest ranked carry on through the dim ones), the cloud deck as a darker layer in banks with wide breaks that lets through a share of the light under it, lightning (a thin branching bolt inside the deck while a pulse lasts), ships of light on their orbits, a thin limb, stars |
| 30–10 km | towers of 200 m and more and the masses of the taller blocks, their roofs carrying the light of the walls a view from above no longer sees (points of light, crowns in their hue); the light map fades into the street lines (each avenue segment and each run of eight blocks its own brightness, every line fading into its mean by the pixel's footprint); no lamp or warning light that cannot resolve |
| a few km | the skyline: towers of 500 m and more, the street grid with its lamps, searchlights, trains of light (short, tinted) on the arterials |
| 1.5 km – 200 m | every building with its windows, neon and screens, the flying traffic lanes (running on across the cube's seams; the lanes over a seam end at gates on the corner plazas), drones |
| the street | shopfronts, signs, wet streets with the streaks of the lights, cars on the streets, people on the pavements (walking, standing under shop signs and big screens, umbrellas in the wet) out to 230 m, steam, flames, rain |

One sun goes round the whole planet (the planet turns under it): a turn takes 24 minutes of the animation clock
(`P` stops it with everything else, `T` moves it a quarter turn on). At load it stands 112° from the start's zenith,
where the release's fixed sun stood, so the start and the night presets near it lie in the night as before; `orbit`
(131°) and `high` (180°) take a sun of their own that keeps the disc they see a night planet. The lit side is an
overcast, rainy day in the same city: mid-grey concrete under a soft sky light (faces turned up lightest, the walls a
little darker low in the canyons between the towers), glass mirroring the pale sky, a pale grey sky with darker and
lighter banks of cloud, haze that lightens the far towers, the cloud deck white on top, wet streets; about one zone of
windows in eight of those lit at night keeps its light, signs and shop fronts dimmer but on, street lamps off. The sun
through the cloud is a small share of the light, cut by the shadow map: only a faint contact shadow. Between them a
band of dusk: a warm band low over the horizon toward the sun under a grey-violet sky, the walls turned to the sun
warm on their upper floors, the street lamps coming on one by one (each at its own height of the sun) and the
windows zone by zone. The thin violet glow of the limb is the night city's light: it shows where the limb lies in the
night. The views `day-street`, `day-above`, `dusk-skyline` and `terminator` show it.

## How it is made

- **Layout** (`src/layout.ts`): every face of the planet's cube carries 256 × 256 blocks of 128 plane metres. On the
  sphere a block's edge is about 153 m in the middle of a face and down to about 108 m across the middle of a face's
  edge; the blocks are not square there, and near a corner of the cube the grid lines meet at about 60° and 120°
  (four plaza blocks fill each face's corners). A block's frame takes its first axis from the grid and the second
  square to it, so the city's walls follow the grid only approximately where the blocks are skewed. A block's buildings stand in the block's own frame (its up is the sphere's normal), sunk 1.5 m
  into the ground so no gap opens under a foot.
- **Blocks** (`src/blocks.ts`): every fourth line is an avenue (32 m), the others streets (12 m), with 4 m sidewalks.
  `planBlock(seed, face, bi, bj)` is a pure function of the block alone: its kind (towers, terraces, low houses with
  shops, works, plazas, and open ground: reservoirs, parks and landing fields from the same district noise), its buildings as boxes and cylinders, signs, lamps and the lanes of flying traffic over the
  avenues. A district noise sets how tall and dense a block is.
- **Lanes across the seams** (`src/lanes.ts`): every block line is part of a loop round one world axis, four faces
  long; a lane is keyed by (loop axis, line, height, sense) and indexed round its loop, so the flying lanes and the
  street cars run on across the 12 seams and a car handed over is the same car. Traffic keeps to the left on every
  face. The lanes over a seam itself belong to one of its two faces and end at the corner plazas: there the cars shrink
  into (and grow out of) a gate, a ring of lights round the lane at each lane height.
- **People** (`src/crowds.ts`): per block the walkers on the pavement strips (each walks a stretch to and fro at a
  whole number of round trips per 256 s), standing groups under the shop signs and crowds under big screens, walkers
  across the corner plazas and along the parks' lit paths; denser in bright districts, none on a roadway. Drawn as
  instances of the archetype `walker` (a faceted figure of 184 triangles to 70 m, a quad stood up toward the eye to
  230 m) on the leaf level only; legs, arms and umbrellas move in the vertex shader from the clock.
- **Cells** (`src/cell.ts`, generated in workers by `src/cell-worker.ts`): quadtree cells of levels 0 to 7 (leaf
  about 307 m, 2 × 2 blocks). A cell gathers its blocks and draws what its level shows: levels 0–1 the ground with the
  light map only, level 2 the towers of 500 m and more, level 3 towers of 200 m and the masses of blocks above 24 m
  (a smaller stated error so it splits later), deeper levels more and more of every building, and only the leaf level
  7 every part, sign and drone; warning lights only on levels 5–7. Open ground is drawn on every level with blocks.
  The ground is a `spherePatchMesh` of 32 × 32 quads on every level (so a child morphs exactly into its parent) with
  skirts, declared as grid topology. Its colour is the light map: the linear light of the blocks round a vertex,
  averaged over the span of the coarsest level that has a vertex there (a pure function of the point, so a fully
  morphed child shows its parent's light); the shader decodes the bytes before it blends the two levels.
- **Light across heights**: the far forms carry the light of the near ones, so the mean light of the same ground seen
  straight down stays within about 1.5 times between 200 m, 1.5, 5, 13, 32 km and orbit. A street's far line takes
  the light of its lamps only as their glow points fade (a pool of light while they resolve); roofs seen from above
  at a few metres a pixel carry the light of their walls; the light map is shown through a soft knee with a
  square-root floor (`LIGHT_MAP_GAIN`, `LIGHT_MAP_KNEE`, `LIGHT_MAP_FILL` in `shaders.ts`), hot blocks in clusters
  (one in seven at three times the light, mean kept) until a block is under a pixel.
- **Shaders** (`src/shaders.ts`): windows in four grids, neon bands, screens, shopfronts, wet streets, haze lit from
  below, glow points, flames and steam, searchlights, the flying cars (their motion is analytic, from the slot and the
  clock), the street cars (drawn by the ground shader: lanes of cars at hashed spacing and a whole number of spacings
  per 64 s), drones, the cloud deck with local lightning, the ships in orbit and the sky. Every material works in its
  block's plane metres and with the planet's up. The opaque materials add their emissive part unclamped in one place
  (`cityOut`); the additive ones (lamps, beams, puffs, drones, ships) write their light and its fading themselves.
- **Glyphs** (`src/glyphs.ts`): a 5 × 7 Latin font as data and 128 made-up signs of strokes chosen by hash.
- **Descent** (`src/flight.ts`): the scripted way from orbit to the street, a pure function of the time.
- **Craft** (`src/craft.ts`, `src/solids.ts`): the flyable car. Its mesh is faceted and comes from the seed (four
  variants, key `V`). Its motion runs in fixed steps of 1/120 s and pieces of at most 2 m (no tunnelling; the same
  path at any frame rate as long as a frame is shorter than 0.1 s, longer frames are cut to 0.1 s of motion); level
  flight keeps its height (each piece moves along the sphere and sets the radius from the climb alone); it stops 1.5 m
  over the ground and slides out of the buildings' boxes, which are read from the same block plans the cells draw, and
  a place wedged between two boxes falls back to the last clear one. The chase camera's boom sweeps out from the craft
  and stops before the first wall. Speed is 70 m/s in the canyons up to 260 m/s over
  the roofs, ×2.2 with Shift. A light two-tone hull lit by the city from below with a rim of its glow, a lit canopy,
  thruster mouths and plumes that grow with the thrust (`u_craftThrust`), a landing light that lights the street
  under it (one point light), the nose dipping under thrust.

## Engine features used

`*` marks what is new in 0.9.0.

| Feature | API | Where |
| --- | --- | --- |
| Sphere streaming | `SphereWorld`, `StreamedWorld` (`originAxes: 'all'`, `morph`, `horizon`, `gpuCeilingBytes`) | `main.ts`, `cell.ts` |
| Cells in workers | `WorkerCellProvider`, `serveCellGenerator` | `main.ts`, `cell-worker.ts` |
| Sphere ground | `spherePatchMesh` (skirts, parent shape for the morph) | `cell.ts` |
| * Declared grid topology | `spherePatchMesh({ declareGridTopology: true })` (format 3 of the cell file) | `cell.ts` |
| * Dither fade | `StreamedWorldOptions.fade`, `DITHER_FADE_FS_GLSL` | `main.ts`, `shaders.ts` |
| * Material order | `StreamedWorldOptions.materialOrder` (within this streamed layer: the additive glow after everything opaque) | `main.ts` |
| * Bloom | `RendererOptions.bloom` (materials add their emission themselves, not through the `emission` include); the panel and `__wh.stats().bloom.pass` show the pass's real state from `renderer.bloom.stats()` (a fallback to an rgba8 target reads "off (rgba8)") | `main.ts` |
| Packed colour | `RendererOptions.packedColor` (`packed=1`): the main target and the glow in 32 bits a pixel | `main.ts` |
| Pixels by the clock | `PixelBudget`, `Engine.setMaxPixelRatio` (`pr=auto`) | `examples/shared/src/hand.ts` |
| Pads and presses | `TouchDeck`, `bindPresses`, `Haptics`, `liveText` | `craft-input.ts`, `main.ts` |
| Sound by code | `SoundDesk`: a hum by height, rain, thrusters, and thunder as long after its lightning as sound takes | `sounds.ts` |
| * Kept shadow maps | `shadows: { reuse: true }` | `main.ts` |
| Planet up and depth | `radialUp`, `depth: 'reversed'` | `main.ts`, the materials that need the planet's up |
| Atmosphere | `atmosphereFor`, `env.observer` (a sun that goes round the planet; the engine's light follows the sun of the place under the camera) | `main.ts`, `sun.ts` |
| Instances with LODs | car and walker archetypes, near and far mesh each | `cell.ts`, `traffic.ts` |
| Point lights | `PointLightSet` | `main.ts` |
| Free flight | `FreeRig`, `bindFreeInput`, `viewerTickets` | `main.ts` |
| Weather | precipitation, `fogLayer` | `main.ts` |
| Own layers | `MeshLayer` with uniforms (sky, cloud deck, ships, craft, thruster plumes) | `main.ts` |
| Animation clock | `env.time` (`play`, `pause`, `set`; it also turns the sun) | `main.ts` |

Not used: octahedral normals, patch masks, groups, level sheets, keyed share, `CachedCellProvider`, `gen-arch`.
The same list is on the page (key `I`).

## URL hash

| Key | Meaning |
| --- | --- |
| `seed` | the city |
| `view` | `orbit`, `limb`, `high`, `skyline`, `above`, `between`, `street`, `crossing`, `shops`, `sign`, `up` (by night; `orbit` and `high` with their own sun); `day-street`, `day-above`, `dusk-skyline`, `terminator` (with their own sun) |
| `sun` | the sun's angle from the start's zenith in degrees: 0 noon over the start, 90 sunset, 112 the default night, 180 midnight, 270 sunrise |
| `day` | minutes of one turn of the sun (default 24); `day=0` holds it |
| `x`, `y`, `z`, `yaw`, `pitch` | a view by position (metres from the planet's centre) |
| `fly=1` | the scripted descent from orbit to the street (key `F`) |
| `drive=1` | start in a flying car in a traffic lane (key `Enter`) |
| `w` | `rain` (default), `drizzle`, `fog`, `clear` |
| `glow` | gain of the emissive parts (default 1) |
| `fog` | the city's haze per metre (default 0.00045) |
| `deck=0` | no cloud deck (the bare city from above, as the light measurements take it) |
| `bloom=0` | no bloom; `bs`, `bt`, `bk`, `br` set strength, threshold, knee and radius |
| `fade=0` | no dither fade |
| `reuse=0` | shadow maps drawn anew every frame |
| `lights=0` | no point lights |
| `levels=1` | tint by quadtree level (key `L`) |
| `packed=1` | the bloom's targets in 32 bits a pixel instead of 64 (default on a touch screen) |
| `pr` | cap of the canvas pixel ratio, or `auto`: picked from the frame times (default on a touch screen) |
| `touch` | `1` or `0`: held in a hand or not (default: whether the pointer is a finger). With `1` there are pads, no text panels, and the page starts in a flying car unless the hash asks for a view |
| `sound=0` | start muted (key `B`; silent until the first press in any case) |
| `src=main` | cells generated on the main thread |
| `cells`, `px`, `gpu` | cell budget, tolerance in pixels, GPU ceiling in MB |

Keys: W A S D fly, E / Q up and down, Shift fast, drag looks, wheel speed (the speed also follows the height); `F`
descent, `1` orbit, `2` street, `T` the sun a quarter turn on, `L` levels, `G` glow, `P` pause (the sun too), `B` sound, `I` features, `H` panel. `U` turns the debug tools (the panel, the features list, the levels tint) off and on together; a menu of the keys with
their state stays at the bottom of the page (`M` hides it). While you fly a car, a drag turns the camera round it, the
wheel moves the camera nearer or farther and `C` puts it back behind the car. `Enter` takes a flying car:
W / S thrust, A / D turn, arrows or E / Q climb, Shift boost, `V` another car, `Enter` leaves it. On a touch screen
pads do the same: under the picture when it stands upright, in the lower corners sideways.

`window.__wh` (the engine's `exposeScriptApi`; `__wh.help()` lists every member) has `presets()`, `setView` (a view
may carry `sun`), `setDescent`, `descentSeconds`, `drive`, `setTime`, `setSun(degrees)`, `sun()` (its angle,
direction, height over the camera's horizon and the length of a day), `setWeather(name)`, `tallest()`, `settled`,
`stats` (with `radiusM`, `orbitM` and the engine's `memory`) and `measureFrame`. It has no `setTimeOfDay`: the page
puts the sun itself.

## Check

`node scripts/verify.ts` in this folder (in the container; `pnpm --filter wallhammer-example-neon-city verify` from the
root) checks that cells are deterministic and independent of the order they are made in and of the asking cell, that
the seed changes them, that block corners and streets agree on all 12 edges and 8 corners of the cube, that no ground
gap opens between levels, that a fully morphed child lands on its parent's triangles with its parent's light, that
building feet lie under the ground, that the bounds hold every glow kind's farthest reach by the shader's formulas,
that the flying lanes continue across blocks on both axes with every successor present, that on all 12 edges of the
cube every avenue crossing a seam is one road from both faces (flying lanes equal in count, height, speed, phase and
sense, slots meeting within a millimetre, the car handed over the same car; the street cars' sense the same on the
same side), that the lanes over each edge have one owner and end at gates at all 8 corners, that the craft flown along
a lane across a seam keeps its height and lane without a hit, that the people keep to the pavements, plazas and park
paths (no roadway, no building), walk at a person's pace, are denser in bright districts and lie within their cells'
bounds, that the craft's solids
contain every building vertex, that the craft flown at a tower touches it first and keeps its radius at every step
and is neither trapped nor taken in by a narrow gap or an inside corner, that the placed craft keeps its winding,
that no displayed sign string (960,000 of them) is on the deny list of brands and titles, and that the glyphs differ.

Not done: the street cars do not stop or queue at the crossings (they run through on their own clock); the lanes over
a seam end at the corner plazas instead of turning there.

Numbers (host GPU through ANGLE Metal, 1400 × 800, `benchmark` of 30 frames, a loaded machine; triangles and
instances are the stable numbers, the milliseconds vary by a few tenths): orbit 42 km 24 cells, 0.07 M triangles,
1.4 ms; skyline 5 km 0.72 M, 3.4 ms; above 1.5 km 1.39 M, 2,120 instances, 4.1 ms; street 1.41 M, 6,511 instances,
4.7 ms; crossing 1.54 M, 7,383, 4.4 ms; shops 1.42 M, 4,926, 4.9 ms; craft in the canyon 1.46 M, 6,609, 4.6 ms.
The moving sun costs about 0.4–0.7 ms on the city views at night against the release (`benchmark(60)`, rounds
alternated at the same load) and nothing measurable from orbit; by day: day-street 4.9 ms, day-above 4.4 ms,
dusk-skyline 3.8–4.1 ms, terminator 1.5 ms.
