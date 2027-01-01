# Tools

The checks and dev tools of the repository live in `tools/`. Run the checks in the `dev` container from the repository root:

```sh
docker compose exec -T dev pnpm check:layers
```

| Command | What it checks | Fails (exit code not 0) when |
| --- | --- | --- |
| `pnpm typecheck` | Types of every workspace package, then of `tools/**/*.ts` (`pnpm typecheck:tools`, `tools/tsconfig.json`). The `.mjs` tools and the layer check's fixtures are not covered. | a type error |
| `pnpm check:layers` | Module layers and boundaries ([Architecture](architecture.md#what-pnpm-checklayers-enforces)). | any violation |
| `pnpm check:layers:test` | The layer check against its good and bad fixtures. | the check misbehaves |
| `pnpm test:golden` | Output hashes of generators and deterministic systems: the engine's (`test:golden:engine`), then those that need example code (`test:golden:examples`). | `CHANGED` or `MISSING` |
| `pnpm check:docs` | This documentation: samples, links, entry names, the reference, `entries.json`, the plugin, the version. | any finding |
| `pnpm check:pack` | The package as published, its `CHANGELOG.md` included (an entry for the version, links that lead to files of the tarball). Needs the network. | a step fails |
| `pnpm check:mesh` | The mesh builder, the bare shapes, the cell file's grid topology, octahedral normals, mesh soundness and silhouettes, in plain Node (`tools/mesh/check.ts`). | a case fails; a filter selects no case |
| `pnpm check:motion` | The motion module on made-up bone chains (`tools/motion/check.ts`). | a scenario fails; over 5 s of CPU time; a filter selects none |
| `pnpm check:walk` | The collision world, the walker, water movement, the wheeled, rolling and flying bodies, and the riding, driving, gliding and course scenarios of the movement example (`tools/walk`). | a scenario fails; over 12 s of CPU time; a filter selects none |
| `pnpm check:follow` | `FollowRig` in plain Node (`tools/follow-check`). | a case fails |
| `pnpm check:streaming` | Two level-of-detail suites (`instance-lod.test.ts`, `adaptive-lod.test.ts`), then the streaming's plumbing with real worker threads: failed cell jobs, the keyed share, kept stores, `CachedCellProvider`. | a case fails, is skipped, runs past its deadline (30 s for most) or leaves a worker thread; a filter selects none |
| `pnpm check:render` | Renderer contracts on a fake WebGL context: the cloud volume's grid, held texture units, the shader noise's CPU twin, the shader check, the script interface (`tools/render/check.ts`). | a case fails |
| `pnpm check:post` | Bloom on the fake WebGL context: filter weights, level sizes, energy, and call traces; with bloom off the trace must equal `tools/post/off-trace.json`. | a case fails |
| `pnpm check:runtime` | `createEngine` and `createHeadlessEngine` on the fake WebGL context: hooks and removers, stages of `add`, `dispose`, `step`, `maxStepS`, the background, `setWeather` (`tools/runtime/check.ts`). | a case fails; a filter selects none |
| `pnpm test:marks` | The marks store and the `wallhammer-marks` tool on a scratch folder. | a case fails |
| `pnpm build:examples` | The static build of the examples (`tools/pages/build.ts`). | the build fails |

`check:walk` and `check:motion` limit CPU time of the process (user and system), not wall time, so a loaded machine does not fail them. A timing scenario that misses its own target prints `slow` and does not fail. `node tools/walk/check.ts <text>` (and the same for `mesh`, `motion`, `runtime`) runs only the cases whose name contains the text.

## Layer check

`tools/layers/check.ts`. Each finding is one line: file, line, `[rule]`, message. Output ends with `layers: N violation(s)`. `--root <dir>` checks another tree, `--list` prints every module with its layer. Fix a finding by moving code; there is no exception list.

## Golden hashes

Each suite runs small fixed recipes, hashes the output bytes and compares them with its own `hashes.json`:

| Suite | Recipes | Hashes |
| --- | --- | --- |
| engine | `tools/golden/engine/golden.ts` (the `RECIPES` map; longer scenarios in the `*-scenario.ts` files beside it) | `tools/golden/engine/hashes.json` |
| examples | `tools/golden/golden.ts` (recipes that need the code of an example) | `tools/golden/hashes.json` |

Output: one line per recipe, `ok <name>`, `CHANGED <name>: … (old → new)` or `MISSING <name>`, then `golden: N of M generators unchanged`. A change to the engine is checked against both suites.

### Add an entry

1. Add a recipe to `RECIPES` in `golden.ts`: a name and a function that returns `hash(...)` over the output arrays. Keep inputs small and fixed, and read no file from outside the tool's folder.
2. Run the test. It prints `MISSING <name>` with the new hash and exits 1.
3. Store it: `docker compose exec -T dev node tools/golden/engine/golden.ts --accept`.
4. Run the test again. It must pass.

### When re-accepting is legitimate

`--accept` rewrites **every** hash of its suite, not only the changed one. Before running it:

- Run without `--accept` and read which recipes changed.
- Accept only when every `CHANGED` line is an output change you intended. Look at the result in the browser or in pictures, and commit `hashes.json` with the code change.
- Do not accept when a recipe changed that your change should not touch: that is a regression or hidden nondeterminism (`Math.random` in a generator, the iteration order of a `Map` built from unordered input).
- Do not accept to silence a flaky result, and expect no change at all from a refactor.

## Docs check

`tools/docs/check.ts`. `--keep` keeps the generated sample files and prints their folder.

| Finding | Applies to | Rule |
| --- | --- | --- |
| `[code]` | the package `README.md` and `docs/*.md` | Every `ts` or `typescript` fence type-checks against the package, strict; unused locals are allowed. |
| `[link]` | those, plus the root `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `CLAUDE.md`, each `examples/<name>/README.md`, the repository's skills and `plugins/**` | An inline relative Markdown link points to an existing file; a `#anchor` matches a heading of the target. Raw HTML links and external URLs are not checked. |
| `[subpath]` | the package pages and `plugins/**` | Every `wallhammer-web/<subpath>` in the text is an export of the package. |
| `[reference]` | `docs/reference.md` | See below. |
| `[entries]` | `docs/entries.json` | It equals what `tools/docs/entries.ts` generates from the package exports, `LAYERS` and the imports. `node tools/docs/entries.ts --write` writes it; only the purposes (`PURPOSES` there) are written by hand. |
| `[plugin]` | `.claude-plugin/marketplace.json`, the plugins, every `SKILL.md` | Required fields; a plugin's version equals the package's; a skill's `name` equals its folder, description at most 1536 characters, body at most 200 lines. |
| `[version]` | `src/base/version.ts` | `ENGINE_VERSION` equals the package's `version`. |

A comment on the line before a fence changes how a sample is checked:

- `<!-- check: wrap -->`: the block is a fragment. Its `import` and `declare` lines stay at the top level; the rest becomes the body of an async function. Declare what the fragment uses (`declare const renderer: Renderer;`).
- `<!-- check: skip -->`: the block is not checked. Use `sh` or `text` fences for shell and layouts.

The reference rule compares each entry except the root with its own section of `reference.md`, headed ``## `wallhammer-web/<entry>` ``:

- Every name in the `export { … }` lists of the entry's `index.ts` must appear in a code span of that section.
- Every name in the first column of the section's tables must be exported by that entry. `Owner.member` checks the owner; a lower-case name after it in the same part of the cell (up to a `;`) counts as another member and is not checked. So write an option with its owner (`CollisionWorldOptions.baseTagAt`) and name another entry's exports in the second column.
- An entry without a section is a finding.

A type error in the package source itself is reported as "in the package source, not a sample": fix the package first. The check does not run samples, compile GLSL inside them, or judge prose.

## Walking check

`pnpm check:walk` (`tools/walk/check.ts`) prints one line per scenario (`ok`, `FAIL` or `slow`) and a total with the CPU time used. A package of scenarios is a file `tools/walk/<package>-scenarios.ts` that exports an array of `Scenario` (`tools/walk/scenario.ts`: a unique name, an optional `kind: 'timing'`, and `run()` returning `{ ok, detail }`), imported in `check.ts` and appended to its `PACKAGES`. See [Walking](walking.md).

## Mesh checks

Checks of built geometry in `wallhammer-web/tools`, for a project's own inspection script. They run in plain Node and allocate.

| Function | Returns |
| --- | --- |
| `meshParts(positions, indices, options)` | The connected parts of a triangle mesh (`MeshPart`: world bounds, lowest `gap` over the ground and where, `at`, vertex count, `label`). Vertices that round to the same point of the `weld` grid are one. |
| `floatingParts(parts, options?)` | The parts that neither rest on the ground nor touch, directly or through a chain, a part that does. Pass the parts of every mesh that may hold another up. |
| `routeClearance(world, route, options?)` | The least horizontal distance from a route (x, z pairs) to the side of a solid of a `CollisionWorld` (0 or less: inside), with the point and the solid's id and tag. With nothing to compare: `distance: Infinity`, `solid: -1`, `tag: -1`. |

| Option | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `meshParts.heightAt` | m | required | Height of the ground under (x, z). |
| `meshParts.stride` | numbers per vertex | 3 | The position is the first three. |
| `meshParts.transform` | 12 numbers | none | Mesh space to world: the first 12 floats of an instance record. |
| `meshParts.weld` | m | 0.01 | Grid spacing of the weld. |
| `meshParts.label` | text | `''` | Carried by every part. |
| `floatingParts.groundTolerance` | m | 0.05 | A part this close to the ground rests on it. |
| `floatingParts.touchTolerance` | m | 0.02 | Bounds this close touch. |
| `routeClearance.step` | m | 0.25 | Largest spacing of the samples. |
| `routeClearance.closed` | boolean | false | The route is a loop. |
| `routeClearance.minY`, `maxY` | m | −∞, +∞ | Only solids that overlap this height span count. |
| `routeClearance.ignore` | `(id, tag) => boolean` | none | Solids left out. |

<!-- check: wrap -->
```ts
import { CollisionWorld } from 'wallhammer-web/world';
import { floatingParts, meshParts, routeClearance } from 'wallhammer-web/tools';
declare const positions: Float32Array;
declare const indices: Uint32Array;
declare const heightAt: (x: number, z: number) => number;
declare const world: CollisionWorld;

for (const p of floatingParts(meshParts(positions, indices, { heightAt, label: 'props' }))) console.log(p.label, p.gap, p.at);
const near = routeClearance(world, [0, 0, 10, 0, 10, 10], { minY: 0, maxY: 1.8 });
console.log(near.distance, near.solid);
```

## Mesh soundness

`meshSoundness(positions, indices, options?)` returns `{ ok, findings, triangles, parts, volume }`; `ok` is true without findings. `indices: null` reads the vertices in order, three to a triangle. Positions are welded first, so a flat-shaded mesh that repeats its corners counts as one surface. A `MeshFinding` has `kind`, `label`, `count`, a point to look at (`at`; for `hovering` the vertex with the largest gap) and a `detail` line.

| Kind | Found when |
| --- | --- |
| `empty`, `incomplete` | Fewer than three indices; one or two indices after the last whole triangle. |
| `open-edge` | An edge is used by one triangle only. |
| `non-manifold-edge` | An edge is used by more than two triangles. |
| `flipped-edge` | Two triangles use an edge in the same direction. |
| `inward` | A part has a negative signed volume: it is wound inside out. |
| `degenerate` | A triangle repeats a welded vertex or has no area. |
| `parts`, `budget` | More connected parts than `maxParts`; more triangles than `maxTriangles`. |
| `floating` | With `heightAt`: a part neither near the ground nor touching, through a chain, one that is. |
| `hovering` | With `heightAt`: bottom vertices of a resting part stand more than `hoverToleranceM` over the ground. |

| Option | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `label`, `stride`, `transform` | | `''`, 3, none | As in `meshParts`. |
| `weld` | m | 0.00001 | Positions closer than this are one point. |
| `closed` | boolean | true | `false` skips the `open-edge`, `non-manifold-edge`, `flipped-edge` and `inward` findings. |
| `maxParts`, `maxTriangles` | count | unlimited | |
| `heightAt` | m | none | Without it there are no ground findings. |
| `groundToleranceM`, `baseBandM`, `hoverToleranceM` | m | 0.05 each | What rests on the ground, what counts as the bottom, the largest gap under it. |

<!-- check: wrap -->
```ts
import { meshSoundness } from 'wallhammer-web/tools';
declare const mesh: { positions: Float32Array; indices: Uint32Array | null };
declare const heightAt: (x: number, z: number) => number;

const s = meshSoundness(mesh.positions, mesh.indices, { label: 'rock 7', maxTriangles: 3000, heightAt });
for (const f of s.findings) console.log(`${f.kind}: ${f.detail}`);
if (!s.ok) throw new Error(`${s.findings.length} findings`);
```

Run it over every family of generated meshes for a spread of seeds. For a shape that is open on purpose, compare the count of its `open-edge` finding with the number you expect instead of failing on it.

## Mesh silhouettes

`compareMeshSilhouettes(reference, candidate, options)` compares the opaque outlines of two meshes, for example two levels of detail. Give both the same placement, camera and pixel scale; fitting each on its own would hide a change in size or position.

<!-- check: wrap -->
```ts
import type { MeshData } from 'wallhammer-web/base';
import { compareMeshSilhouettes } from 'wallhammer-web/tools';
declare const fine: MeshData, coarse: MeshData;

// Two centred meshes in a two-unit cube, seen from the front.
const difference = compareMeshSilhouettes(fine, coarse, { width: 64, height: 64, project: (x, y) => [32 + 32 * x, 32 - 32 * y] });
console.log(difference.missing, difference.added, difference.mismatch);
```

- `reference` and `candidate` count covered pixel centres; `missing` those only the reference covers, `added` those only the candidate covers. `mismatch` is their sum divided by the union (0 to 1), or null when neither mesh hit a sample: use a larger projection.
- `width` and `height` are integers from 1 to 4096. Projected vertices must lie in [0, width] × [0, height]; a point outside throws. Coordinates snap to 1/256 pixel, and samples on an edge count.
- Positions are float32 xyz in the attribute `a_pos` (`position` names another). Triangles count as opaque and two-sided; materials, shader deformation and shadows are ignored.
- Repeat at the sizes and angles that matter and set your own tolerance. `node tools/mesh/check.ts silhouette-generated-trees` in the repository is a whole example.

## Pack check

`pnpm check:pack` (`tools/pack/check.sh`) runs `pnpm pack` in `packages/wallhammer-web`. `prepack` builds `dist/` from `tsconfig.build.json` and the Node-only entries from `tsconfig.node.build.json`, and makes the command-line tool executable. The check then installs the tarball into an empty project outside the workspace and, there:

- imports every entry in plain Node;
- runs `wallhammer-marks list` on an empty folder;
- type-checks a small program against the packed declarations (`nodenext`);
- compares the entries with the tarball's `docs/entries.json` and runs the build plugin of `wallhammer-web/vite` on the cases of `tools/pack/worker-urls-cases.mjs` (worker URLs in code, in strings and in comments).

Its last line is `ok: the packed package installs, loads and type-checks`.

In the workspace the package exports its TypeScript sources (`exports` → `src/`); only the packed package points at `dist/`. Publish with `pnpm publish`, not `npm publish`: only pnpm applies `publishConfig.exports`.

## Screenshots

| Tool | Runs | Renderer |
| --- | --- | --- |
| `tools/shot/page-shot.mjs` | In Docker, as the compose service `shot` (profile `tools`). | Software (SwiftShader): independent of the host's graphics card, slow. |
| `tools/shot/shot.mjs` | On the host, with the host's Chrome through `puppeteer-core` (`npm ci` in `tools/shot` once). | The real GPU. |

```sh
docker compose run --rm shot --url http://dev:5281/planet/ --presets strip-orbit   # names of __wh.presets(); files in /out
cd tools/shot && node shot.mjs --url http://127.0.0.1:5281/minimal-3d/ --tod 13,21
```

`page-shot.mjs` needs a page with `window.__wh` (`ready`, `presets()`, `setView`); it awaits `settled()` when the page has it. Options: `--hash`, `--presets` (`@hash` for the view of the hash), `--size` (default `1600x900`), `--name`, `--timeout` (ms, default 600000). `shot.mjs` sets the animation time with `--time` (seconds, default 0), so the same input gives the same picture; always give it `--url`. On an example page it sets the default time first (when `--time` is not given), then the view, then the command line in the order `--tod`, `--time`, `--tick`, so a preset's own hour or time never overrides the command line (`tools/shot/plan.mjs`); a view of `--views` that the page does not have ends the run with exit code 1 and no picture. The script interface is described in [Automation](automation.md).

## Shader check

`tools/shot/shader-check.mjs` compiles and links the shaders of pages in headless Chromium on the software renderer. The engine checks a program only on its first use, so a broken shader of a program that is made but not drawn stays silent in the browser. The tool wraps the WebGL2 calls that make programs before the page's scripts run and afterwards reads the compile and link status of every program made, drawn or not. Inside a page, `engine.checkShaders()` reads the same of the live programs ([The shader check](automation.md#the-shader-check)).

```sh
docker compose run --rm shaders                                # the index page of every example
docker compose run --rm shaders --variants                     # and the pages and hashes of shader-variants.mjs
docker compose run --rm shaders --pages planet,movement        # only these
docker compose run --rm shaders --pages 'planet#strip=0'       # a page with a hash
docker compose run --rm shaders --pages endless/sphere.html    # another page file of an example
docker compose run --rm shaders --url http://host:port/page/   # one page by its whole address
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--base` | `http://dev:5281` | The examples' server. |
| `--pages` | every example the server lists | Names of examples or page files of them, comma separated, each optionally with `#hash`. |
| `--variants` | off | Also the pages of `tools/shot/shader-variants.mjs`: pages and hashes that make programs the default pages do not. |
| `--more` | none | Further pages, checked last. A line with `0 new` means the page adds no program. |
| `--url` | none | One page instead of `--pages`. |
| `--timeout` | 180000 ms | One attempt at a page. |
| `--wait` | 1500 ms | The wait before the programs are read, for a page without `__wh.settled`. |
| `--print-counts` | off | Print the pages' program counts as the JSON of `shader-counts.json`. |

How a page is read:

- **Readiness.** The tool waits for `window.__wh` and its `ready`, then for `__wh.settled()`, so the programs of everything the start view streams in are there. A page error also ends the wait. A healthy page without `window.__wh` therefore runs into `--timeout` and counts as a page error.
- **Retries.** Each page runs in a browser of its own. A page that fails for a reason other than a broken shader (an exception, a console error, no program, not settled, over the time limit) is tried once more and counts only when it fails again.
- **Counts.** `tools/shot/shader-counts.json` holds the number of programs of every page of the usual run. Another number prints `COUNT CHANGED` and fails the run. A whole run (no `--pages`, no `--url`) is also compared with the file page by page: `PAGE MISSING` (in the file, not in the run) and `PAGE NOT COUNTED` (in the run, not in the file) fail it too; the pages of `--more` are exempt. After a change that means to, run with `--print-counts` and write the numbers into the file by hand.
- **Output.** Each page prints its programs, how many are new in the run, its time and phases. A compile fault prints its log with the source lines it names; a link fault prints the link log. The last line is `shaders: N programs on M pages, K failed, E page errors[, C count(s) changed] (T s[, R page(s) retried])`; the exit code is 1 when K, E or C is not 0.

Limits: only the programs a page makes with the options it starts with are seen (a program made later, by a key or a mode, needs a `#hash` that turns it on); contexts made in workers are not seen; the GLSL is validated by Chromium's translator, so a fault of one graphics driver's own compiler cannot show. The tool does not judge the look.

## Marks

Notes a developer pins to points of a dev page: [Marks](marks.md). In this repository `tools/marks/list.mjs` and `set.mjs` run the package's tool with the repository's defaults (records in `internal/marks/`), `shoot.mjs` takes after-pictures on the host GPU, and `pnpm test:marks` checks the store and the tool.

## Benchmarks

`tools/bench/bench.mjs` measures cost per frame, startup, hitches, memory and streaming. It runs on the host and reuses the `puppeteer-core` and Chrome of `tools/shot`. Results go to `tools/bench/out/`, which git ignores.

| Command | Measures |
| --- | --- |
| `frames --page <name>` | Cost per frame by pass and layer. |
| `counts --page <name>` | Draws, triangles, state changes. |
| `startup --page <name>` | Navigation to first frame. |
| `memory --page endless` | GPU bytes by owner, heap growth. |
| `flight` | The endless example: cell arrival during a flight. |
| `profile --page village` | The page's own `__wh.profile()`. |

Pages are `destruction`, `endless` and `village` (the fantasy village); `hitches`, `scale`, `shadow` and `hit` measure an app outside this repository. `run-all.sh [out-dir]` runs `counts`, `frames` and `startup` of `destruction` and `endless`, both `flight` runs and `memory`, one after another. All numbers are milliseconds per frame from synchronous renders, never frames per second. Do not run two browser tools at once; they compete for the GPU.

## Frame profile

`profileFrame(renderer, view, options?)` from `wallhammer-web/tools` measures the current view inside the page, on the graphics card the page runs on. It renders synchronously, waits for the graphics after every frame (`Device.finish`) and keeps the median of the measured frames. It throws while the context is lost.

| Option | Default | Meaning |
| --- | --- | --- |
| `frames` | 20 | Measured frames per measurement, each measurement after two warm-up frames. |
| `layers` | true | Measure every layer: two measurements per layer. `false` keeps the counts and leaves `ms` null. |
| `step` | none | `step(i)` advances the scene before every frame; adds the measurement `running`. |

| Field | Measurement |
| --- | --- |
| `empty` | Only clearing and presenting the main target. |
| `kept` | The current frame, the shadow map kept as the renderer keeps it. `shadowFrames` says in how many frames it was redrawn anyway. |
| `shadow` | The current frame with the shadow map redrawn in every frame. |
| `running` | With `step`: the frame of a moving scene, the step's own time included. Otherwise null. |
| `layers[]` | Per layer in drawing order: `name` (`Layer.name`, else the class and material name), `passes` in which it counted a draw call, and for `color` and `shadow` its `triangles`, `drawCalls` and `ms` (the frame time with the layer minus the time without it). A layer that never calls `DrawContext.count` has counts of 0 and no passes, but is still timed. |
| `gpu`, `width`, `height`, `dpr`, `samples`, `shadowMapEdgePx`, `shadowMapPx` | The device and the targets. |
| `syncMs` | The wait with nothing pending; contained in every time. |
| `stats` | The `FrameStats` of one frame with the shadow map redrawn. |

Every timing has `ms`, `spreadMs` (interquartile range), `minMs`, `maxMs`, `shadowFrames` and `cpuMs`. `formatProfile(profile)` returns a fixed-width text table.

<!-- check: wrap -->
```ts
import type { View } from 'wallhammer-web/base';
import type { Renderer } from 'wallhammer-web/render';
import { formatProfile, profileFrame } from 'wallhammer-web/tools';
declare const renderer: Renderer;
declare const view: View;

console.log(formatProfile(profileFrame(renderer, view, { frames: 20 })));
```

Reading it:

- The page is blocked for `(frames + 2) × (3 + r + 2 × layers) + 1` renders, where `r` is 1 with `step` and `layers` is 0 with `layers: false`.
- Frames are waited for one by one, so a time is the frame's latency, processor and graphics in series. With `cpuMs` small, that is the graphics cost.
- A layer cost below `spreadMs` is noise and may come out negative.
- The colour measurement leaves out the layer's draws outside the shadow pass and its `prepare`; the shadow measurement leaves out its shadow draws. Culling runs as before. The shadow map is marked for a redraw at the end.
- Numbers from a software renderer say nothing about a real graphics card. Profile in a browser on the machine in question.

With the script interface a page has it as `__wh.profile(frames?)` and `__wh.profileText(frames?)`.
