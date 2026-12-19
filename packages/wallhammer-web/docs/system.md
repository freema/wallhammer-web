# The system example

`examples/system` is one scene with a sun and four bodies on their paths. The camera starts at a view of the whole system and flies down to a few metres above the surface of any body in one continuous shot. With a plan enabled, a progress overlay reports the plan's build and the loading of the surface. Settlement structures and their damage use `gen-arch` and `sim/destruction` ([Finishes and frames](generators.md#finishes-and-frames)).

Read [Bodies on rails and nested frames](frames.md) and [The planet example](planet.md) first; this page says what the example adds.

## Run

```sh
docker compose up -d
```

Open <http://127.0.0.1:5281/system/> (the port comes from `EXAMPLES_PORT`).

| Key | Action |
| --- | --- |
| `1` `2` `3` `4`, `0` | Fly to Hearth, Pale, Ember, Rime, or to the view of the whole system. A flight to the body the camera is already low above does not start. |
| `F`, `Escape` | Fly to the next stop of the tour, or stop the flight. |
| `W` `A` `S` `D`, `E` `Q`, `Shift`, drag, wheel | The free camera, down to two metres above a surface. Its speed follows its height. |
| `,` `.`, `P` | Time rate ×0, ×1, ×10, ×100, ×1000; pause. |
| `O`, `N`, `L` | Paths of the bodies; their names; tint cells by quadtree level. |
| `M` | Marks of Hearth's plan: rivers and lake outlines, site crosses from stage 3, roads and decks from stage 4. |
| `R` | Start or stop the flight along Hearth's main river (needs the plan). |
| `C` | Hearth's clouds on and off (stage 2). Off also resets the frame's weather. |
| `G`, `X` | Go to the next site (stage 3); damage a structure in view. |
| `J` | The relief's shade alone, in grey (stage 5). |
| `B` | Mean time of a frame over 30 renders, graphics work finished. |
| `V`, `H` | Movie mode; hide the panel. |
| `K` | Mark mode (dev server, near a body). |

### URL hash

| Key | Default | Meaning |
| --- | --- | --- |
| `seed` | the example's | Seed of the system. |
| `world` | 5 | Stage of Hearth's plan, 0–5; see [The plan of a world](#the-plan-of-a-world). `0`: no plan. |
| `body`, `lat`, `lon`, `alt`, `yaw`, `pitch` | –, 0, 0, 3 m, 0, 3 | Start place: body by name, degrees, metres above the surface. |
| `t`, `rate`, `pace` | 0, 1, 1 | System time in seconds; time rate; multiplier of a flight's duration (0.25–8). |
| `map`, `site` | –, – | `map=1` shows the marks; `site=<n>` starts over site `n` (zero-based, wrapped), `alt` then defaults to 300 m. |
| `clouds`, `cover`, `volume` | 1, –, 1 | `clouds=0`: none; `cover`: one cover everywhere (0–1); `volume=0`: the cloud shell alone. The planet example calls the last one `vol`. |
| `details`, `life` | 1, 1 | `0` leaves out the near details (stage 2) or the creatures (stage 3). |
| `cells`, `gpu`, `px` | 900, 560, the example's | Cell budget, GPU ceiling in MiB (`0`: none), tolerated error in pixels. |
| `depth`, `src` | `reversed`, `workers` | Or `logarithmic`; or `main` (cells generated on the main thread). |

## What the scene is made of

| Part | Engine | In the example |
| --- | --- | --- |
| Paths and turning | `BodySystem`, stepped with `setTick` ([A system of bodies](frames.md#a-system-of-bodies)) | `bodies.ts`: a sun, Hearth with its moon Pale, Ember, Rime |
| The camera's place | `FrameSet.convertPoint`, `convertDirection` ([Nested frames](frames.md#nested-frames)) | kept in the frame of the body the camera is at |
| Up | `UpSource` of `FreeRig`, `radialUp` ([Local up](rendering.md#local-up)) | away from the centre near a body, its axis farther out, the system's up between bodies |
| Surfaces | `SphereWorld`, `spherePatchMesh`, `StreamedWorld` with `morph: true` ([A sphere world](streaming.md#a-sphere-world)) | one generator for all bodies (`world.ts`); a body's seed is the system's seed and its index |
| The body the camera is at | one `StreamedWorld`, made on arrival, disposed on leaving | one worker pool for all bodies when workers are available, else the main thread; each body keeps its six root cells as they arrive |
| Every other body | a `Layer` of the example | `far.ts`: the six root cells, lit by the sun from the body's own place |
| Air | `atmosphereFor(radius, height)` ([The atmosphere](rendering.md#the-atmosphere)) | Hearth and Ember have air; from afar a shell per pixel |
| Precision | `originAxes: 'all'`, `snapRenderOrigin`, `relativeMatrix`, depth `reversed` ([Depth modes](rendering.md#depth-modes)) | everything on the GPU is relative to a render origin near the eye |

## One frame for the camera, handed over without a jump

The camera's position is a 64-bit point in one frame, and the picture is drawn in that frame. `BodySystem.dominantBody` picks the body.

| Distance from the body's centre | What happens |
| --- | --- |
| inside its reach (`influence`); left at 1.1 × the reach | The camera is kept in the body's **carried frame**. Between bodies: the sun's carried frame. |
| below 6 R; left at 6.6 R | The camera is kept in the body's **turning frame** and the surface is streamed. The sun has no turning frame here. |
| 10 R → 7 R | The camera is turned about the axis by a growing share of the body's spin, so it already turns with the body at 6 R. |
| 5.7 R → 4.2 R | The engine's atmosphere takes over from the far shell of air. |
| 5 R → 2 R | Up blends from the body's axis to "away from the centre". |

When the frame changes, convert the position, the heading and the velocity:

<!-- check: wrap -->
```ts
import type { FreeRig } from 'wallhammer-web/camera';
import type { BodySystem } from 'wallhammer-web/core';

declare const system: BodySystem;
declare const rig: FreeRig;
declare const from: number; // the frame the camera is in
declare const to: number; // the frame it goes to

const f = system.frames;
const heading = f.convertDirection(rig.headingDir(), from, to);
const p = f.convertPoint(rig.position, from, to);
const pitch = rig.pitchRad;
rig.velocity = f.convertDirection(rig.velocity, from, to);
rig.position = p;
rig.lookAt([p[0] + heading[0] * 1e4, p[1] + heading[1] * 1e4, p[2] + heading[2] * 1e4]);
rig.pitchRad = pitch;
rig.keepClear(); // after writing the position directly
```

- **Up is a function of the place**, never of the frame, so the horizon does not tip at a handover.
- **The stars are fixed to the system.** The star field reads a direction in the root frame.
- **The render origin follows the camera on all three axes.** Body models and paths are placed by `relativeMatrix(frames.relativePose(itsFrame, pictureFrame), renderOrigin)`; the far shells of air use render-space centres and radii.

## Near and far

Both ways of drawing a body use the same generator and the same look.

- **From afar** the example's layer draws the body's six root cells (32 × 32 quads each), lit from the body's own direction to the sun. A body is never drawn smaller than 0.0026 rad (about three pixels in a view 1080 px high at 50°).
- **Near** (below 6 R) a `StreamedWorld` streams the cells. The root cells are answered from memory; the far layer stops drawing the body in the frame after the streamed surface covers it without a hole.

Bodies with air share one ratio of shell thickness to radius (0.3). On arrival the example replaces the engine's medium with `atmosphereFor(radiusM, airM)`.

## The flights

`flight.ts` holds the flights as pure functions of their time and of where the bodies are. A flight is one or two legs.

- A **surface leg** is kept in a body's turning frame: the low end stands over a place of the surface, the far end is a point that may move. A **line leg** runs between two moving points (from space to the overview).
- Height is exponential in the eased progress, from 3 m to a hundred thousand kilometres.
- The camera stays straight above its place up to a clearance of about 0.12 R, at the latest 85 % into the leg, then turns to the far end.
- Two legs meet in one point at one speed (`matchedSeconds`, at least four seconds).
- The far end is read every frame, so a leg ends where it should at any time rate.
- The landing place and view are predicted for the arrival time when the flight is planned (`landingDirection`, `landingView`): toward a companion 4°–65° above the horizon when there is one, else the sun, else the horizon. A change of the time rate during the flight changes the sky at the landing.

## The plan of a world

Hearth gets a plan of its whole surface, built with `wallhammer-web/gen-plan` from the terrain the cells use ([`gen-plan`](generators.md)). `world=<n>` selects a cumulative stage:

| Stage | Adds | Files | Views (`window.__wh.presets()`) |
| --- | --- | --- | --- |
| 1 water | Heights on a level-9 grid, filled hollows as lakes, rivers whose grade never rises; a river crosses a lake at the lake's level. Cells carve the rivers (`stripNet`, `stripCarve`) and add a `water` mesh where river lines cross them. | `plan-water.ts`, `plan-lines.ts`, `ground.ts`, `planned-cell.ts` | `world-orbit`, `world-mouth-20km` |
| 2 climate | Moisture per node; biomes from temperature and moisture; clouds by place, volumetric clouds, rain and snow; near details. | `plan-climate.ts`, `climate.ts`, `weather.ts`, `details.ts` | `world-climate-…`, `world-detail-…` |
| 3 settlements | One town and up to 127 villages on fitted pads (tilt at most 6 %), lanes, lots, structures; creatures. | `plan-sites.ts`, `settlement.ts`, `life.ts` | `world-sites-…`, `world-town-1km` |
| 4 roads | Least-cost roads between sites, decks over rivers, a grade limit. | `plan-routes.ts` | `world-roads-…`, `world-junction` |
| 5 shade and lights | Skyline codes per vertex (`horizonCodeAt`, reach 20 km) so valleys stay in shade; lights at night. | `shade.ts`, `lights.ts` | `world-shade-…`, `world-night-…` |

- `worldPlan(packed, stage)` takes the packed seed of the body and an integer stage 1–5 and throws otherwise. `planHash(plan, part)` computes a 16-digit hexadecimal fingerprint of a part (`water`, `climate`, `sites`, `routes`); the binary format (`WHP1`) does not store it.
- With workers, one `plan` job builds the plan and the page broadcasts it with its water hash (`WorkerPool.broadcast`); every worker checks seed and hash and throws on a mismatch. Without workers the plan is built on the main thread.
- A view is listed only when the plan has what it needs; query `presets()` after `ready`.

<!-- check: skip -->
```ts
await window.__wh.ready; // also resolves after a failed plan
const hash = window.__wh.planHash(); // string | null
const report = window.__wh.stats().plan; // null with world=0 or without a plan
const routes = window.__wh.routes(); // RouteStats | null before a stage-4 plan with routes
```

### Climate and near detail

The weather is a pure function of plan, place and time: [cloud cover by place](environment.md#cloud-cover-by-place) with a profile by latitude and drifting patches, [volumetric clouds](environment.md#volumetric-clouds) with a `CloudShellLayer` as their far layer, shadows from a texture. Under the eye the frame's weather fades with height:

| Part | Fades out over |
| --- | --- |
| Cover and fog | 3–6 km |
| Falling rain or snow | 1.5–2 km |
| Wet ground and fresh snow | 20–30 km |

Details stand round the camera (`details=0` leaves them out): tufts out to 60 m, stones and flowers out to 120 m, made per square of quadtree level 13 (about 19 m) by `nearScatter` and drawn by `NearInstanceLayer` ([Instances near the viewer](rendering.md#instances-near-the-viewer)). Each arriving square fades in over 0.5 s on its own. At most two detail jobs run on idle workers. The reach shrinks from 200 m up; from 300 m nothing is made or drawn. `stats().details` reports squares, records, jobs and gains.

### Settlements, roads and lights

- **Sites.** `pickSites` scores nodes by water near, climate, slope and height, then fits a pad. The last-resort search for the town can relax the terrain tests but keeps the tilt limit.
- **Ground.** The ground eases onto the pad; a planned cell colours yards, squares and fields and draws lanes as a mesh of material `way`.
- **Structures.** Lots come from `plotsAlong` along the lanes and are cached in memory. Far clusters are massing meshes; up to 60 structures near the eye use full geometry, entering at 250 m and leaving at 280 m, and can be damaged.
- **Roads.** `routeRegions`, `regionLinks` and `routeGrid` join the sites; roads are carved lines of kind `road`, decks are lines of kind `deck`, never carved. The panel counts routes, bridges and sites without a road.
- **Lights.** One point per site from afar. Near sites (within 10 km of their edge, at most 2,000 points) use the lights of their structures, or one per lot. Each is on from about 6° of the sun under its horizon; one additive draw (`LightsLayer`).

### Creatures

From stage 3, four rigs walk round the camera, drawn by one `RigLayer` ([Rigs and actors](rigs.md)), one of them on the free gait ([Free gait and chains](rigs.md#free-gait-and-chains)). Every walker has a fixed path of plan lines that it walks there and back, so its pose is a closed form of the system's time. Candidates come from the eye's tile and eight probes 450 m away, not above 450 m over the ground; poses within 400 m are drawn, at most 300. `stats().life` is nullable and reports `near`, `far`, `hidden`, `made`, `capped`, `sites`, `routes` and `logicMs`.

## The budget

The example is built for a frame under 8 ms and 600 MiB of tracked GPU memory at 1920×1080. The example's README holds the measured results.

- One body is streamed at a time: 900 wanted cells, a ceiling of 560 MiB. Root cells stay resident even over the ceiling.
- A fully loaded far body costs six draws; Hearth and Ember can add one for their shell of air.
- The stars are one screen pass and each path one line draw, when visible.

### Script calls

<!-- check: skip -->
```ts
if (!window.__wh.startFlight('pale')) throw new Error('no flight'); // an unknown name means the overview
window.__wh.setFlight(20); // holds the active flight at 20 s (clamped to its duration)
const report = window.__wh.flightReport(); // null before a flight
```

The report holds mean and worst frame intervals, CPU times, `framesOverBudget` (against 8 ms), peaks of memory and cells, holes and `endFrameMs`. Its timing fields differ from the planet example's.

## Checks

The golden test of the examples (`tools/golden/golden.ts`, [Tools](tools.md#golden-hashes)) holds "system example cells", "system example structures", "system example flights" (Hearth to Pale in two legs, and a descent from the overview to Rime at 60 steps per second without a jump) and four "world plan" recipes: water, climate, sites, routes. They do not see the picture: shaders, the handover, the air and the frame time need a browser with a GPU.
