---
name: wallhammer-verify
description: Run the Wallhammer Web checks (TypeScript typecheck, layer check and its fixtures, golden hashes of the engine and of the examples, documentation check, mesh, motion, walking and follow-camera checks, the marks store test, check of the published package, build of the live demos) in Docker and interpret the results. Use after any change in this repository, before saying a change is done, or when the user asks whether things still work. Typical requests "verify it", "check the types", "do the tests pass?", "run the checks", "did I break something?", "golden test", "golden", "layer check", "check the docs", "can it be published?", "does the demo build?".
---

# Verify Wallhammer Web

All checks run inside the `dev` container, workspace root `/app` (= the repository root on the host). Start the container first if `docker compose ps` shows nothing (skill `wallhammer-run`). Nothing runs them on a push or a pull request: they are run locally. `.github/workflows/checks.yml` holds the same list, in the same order, and has no trigger of its own; only `publish.yml` calls it, before it publishes.

## The checks

Run from the repository root, in this order:

```sh
docker compose exec -T dev sh -c 'cd /app && pnpm typecheck'
docker compose exec -T dev sh -c 'cd /app && pnpm check:layers'
docker compose exec -T dev sh -c 'cd /app && pnpm check:layers:test'
docker compose exec -T dev sh -c 'cd /app && pnpm test:golden'
docker compose exec -T dev sh -c 'cd /app && pnpm check:docs'
docker compose exec -T dev sh -c 'cd /app && pnpm check:mesh'
docker compose exec -T dev sh -c 'cd /app && pnpm check:motion'
docker compose exec -T dev sh -c 'cd /app && pnpm check:walk'
docker compose exec -T dev sh -c 'cd /app && pnpm check:follow'
docker compose exec -T dev sh -c 'cd /app && pnpm check:streaming'
docker compose exec -T dev sh -c 'cd /app && pnpm check:post'
docker compose exec -T dev sh -c 'cd /app && pnpm check:render'
docker compose exec -T dev sh -c 'cd /app && pnpm check:runtime'
docker compose exec -T dev sh -c 'cd /app && pnpm test:marks'
docker compose exec -T dev sh -c 'cd /app && pnpm check:pack'     # needs the network
docker compose exec -T dev sh -c 'cd /app/examples/planet && pnpm verify'
docker compose exec -T dev sh -c 'cd /app/examples/neon-city && pnpm verify'
```

## Reading a pass

A check passes when it exits 0 and its last line counts every case as passed: both numbers of `N of N` or `N/N` are equal, and no line says `FAIL`, `CHANGED`, `MISSING` or `NOT COUNTED`. The counts grow as cases are added, so never compare them with a remembered number; report "all scenarios ok", not a count.

| Check | Last line when it passes |
| --- | --- |
| typecheck | every package (engine and examples) prints `typecheck: Done`, then `typecheck:tools` (`tools/**/*.ts`, `tools/tsconfig.json`) prints no error |
| `check:layers` | `layers: 0 violation(s)` |
| `check:layers:test` | `ok: known-bad fixture fails with all … expected findings` (after `ok: valid fixture passes`) |
| `test:golden` | `golden: N of N generators unchanged` twice: the engine set, then the examples set (which runs only when the first passes) |
| `check:docs` | `docs: … files (and … more for links), … code blocks type-checked, 0 finding(s)` |
| `check:mesh` | `check:mesh: N/N ok in … ms` |
| `check:motion` | `motion: N of N scenarios ok, … ms` |
| `check:walk` | `walk: N of N scenarios ok, … ms` |
| `check:follow` | `N/N follow cases passed in … ms` |
| `check:streaming` | `streaming: N of N cases ok, … ms` |
| `check:post` | `post: all N passed` |
| `check:render` | `render: N of N cases ok` |
| `check:runtime` | `runtime: N of N cases ok` |
| `test:marks` | `marks: N of N cases ok` |
| `check:pack` | `ok: the packed package installs, loads and type-checks` |
| planet `pnpm verify` | `planet: all checks passed` |
| neon-city `pnpm verify` | `neon-city: all generator checks passed` |

Parts: `pnpm test:golden:engine`, `pnpm test:golden:examples`; `node tools/walk/check.ts <text>` (also `tools/streaming/check.ts`, which takes `--numbers` for a measurement of the keyed share) (also `tools/motion/check.ts`, `tools/mesh/check.ts`, `tools/runtime/check.ts`) in `/app` runs only the cases whose name contains the text.

## Reading failures

- **Layer check**: each finding has a rule id (`upward`, `webgl`, `use-case-word`, `example-imports`, `subfolder-order`, …). Fix by moving code. There is no exception list. Rules: `packages/wallhammer-web/docs/architecture.md`.
- **Golden `CHANGED <name>`**: a generator's output changed. Not intended: a regression. Intended: tell the user which recipes changed and why, and wait for approval before accepting. Each set has its own accept command and `hashes.json`:
  - engine recipes: `node tools/golden/engine/golden.ts --accept` in `/app`, rewrites `tools/golden/engine/hashes.json`;
  - recipes that need example code: `node tools/golden/golden.ts --accept` in `/app`, rewrites `tools/golden/hashes.json`.

  Each accept rewrites **all** hashes of its set, so never run it while other recipes of that set fail for other reasons. Rules: `packages/wallhammer-web/docs/tools.md`, section "When re-accepting is legitimate".
- **Golden `MISSING <name>`**: a new recipe without a stored hash. Same accept step, with the user's approval.
- **`check:docs`**: `[code]` is a sample that does not type-check, `[link]` a broken relative link or anchor, `[subpath]` an unknown `wallhammer-web/<x>` entry, `[reference]` an export of an entry that its own section of `docs/reference.md` does not name, or a name in the first column of a section's table that the section's entry does not export (write options and stats as `Owner.member`; name another entry's exports in the second column), `[plugin]` a malformed Claude Code marketplace or plugin (`.claude-plugin/marketplace.json`, `plugins/wallhammer/`: required fields, a `./` source that exists, the plugin's version equal to the package's) or a `SKILL.md` front matter (`name` equal to its folder, `description`, at most 1,536 characters, a body of at most 200 lines; the plugin's skills and `.claude/skills/`), `[entries]` a stale `docs/entries.json` (write it with `node tools/docs/entries.ts --write` in `/app`). The link rule also covers the root README, CHANGELOG, CONTRIBUTING, CLAUDE.md, the examples' READMEs and the skills; the plugin's Markdown gets the link and subpath rules. No network. `node tools/docs/check.ts --keep` in `/app` keeps the generated files and prints their folder.
- **`check:motion`, `check:walk`**: one line per scenario, `ok`, `FAIL` or `slow`. `slow` is a missed CPU-time target and does not fail; the run fails also when it uses too much CPU time (`check:motion` over 5 s, `check:walk` over 12 s; CPU time of the process, not wall time, so a loaded machine does not fail it; the last line prints both). `check:walk` has groups `# collision world` (including the camera boom's clearance), `# walker`, `# test course (examples/movement)`, `# riding (examples/movement)` (hooves that do not slide, hands and feet on their holds, getting on and off, determinism), `# driving (examples/movement)` (getting in and out, the walker at a parked car, no entry through a wall, cars pushed together, determinism), `# gliding (examples/movement)` (paws that do not slide, getting on and off, a take-off, turn and landing that is bit-equal twice) and the engine's own groups (`# wheeled body`, `# flying body` and others). The follow camera itself (`FollowRig`) is `check:follow`: one line per case, `ok` or `FAIL follow: <name> — <detail>`.
- **`check:runtime`**: one line per case, `ok` or `FAIL <case>: <detail>`. A whole engine (`createEngine`, `createHeadlessEngine`) runs on the fake WebGL context of `tools/post` with a stand-in `requestAnimationFrame`: `animateWhile` while paused, `dispose` of the engine's own layers, the removers, refused options, the stages of `engine.add`, the background, `setTime`, `setTimeOfDay` and `step`, the frame hooks, `Environment.setWeather` and the one frame it asks for (with the cloud weather map and the cloud shadows of that frame), the simulation behind the engine (commands queued inside ticks kept by a snapshot, a seek after the systems changed, the first system waking a loop at rest), an engine whose making fails, and the script interface's `ready` after `dispose`. A filter that selects no case fails.
- **`test:marks`**: one `FAIL marks: <case> — <detail>` line per failed case of the marks store (save, list, patch, after-pictures, delete, refused input) or of `wallhammer-marks`; it works on a scratch folder in the system's temp folder, never on `internal/marks/`.
- **`check:pack`**: `pack: FAIL …` names a file the tarball lacks or must not have (`files` in the package's `package.json`); an import error in `smoke` usually means an entry of `exports` without its twin in `publishConfig.exports`; `workerUrls: …` names the failed cases of `tools/pack/worker-urls-cases.mjs`, which run the build plugin of `wallhammer-web/vite` from the tarball; a `tsc` error means the declarations in `dist/` do not resolve for a consumer. Without network it cannot run; say so.
- A failure in files you did not touch may come from another agent editing at the same time. Report it, do not fix it, retry later.

## The examples' own checks

Three examples have a headless check of their own (`scripts/verify.ts`, plain Node):

```sh
docker compose exec -T dev sh -c 'cd /app/examples/planet && pnpm verify'            # in CI; about 10 s
docker compose exec -T dev sh -c 'cd /app/examples/neon-city && pnpm verify'         # in CI; about 5 s
docker compose exec -T dev sh -c 'cd /app/examples/endless && pnpm verify --seed 7'  # not in CI: needs the baked cells
```

- `planet`: the generator (cells independent of the order, the cell format, one owner per object), the opt-in cell forms (`grid=1` in format 3, `normals=oct16`: the bytes they save), the flight, the streaming along the flight within its budgets, and the movie (every shot above the ground and without a jump). Passes with `planet: all checks passed`; a failure prints `FAILED: …` lines and exits 1. Run it after a change in `examples/planet` or in what it uses (`world`, `gen-core`, the streaming).
- `neon-city`: the city's generator on its planet: determinism and the seed, a cell alone against the same cell among its neighbours, the cell format, block plans independent of the asking cell, the cube-face seams (block corners, street widths, shared ground edges), no ground gap between levels (the coarse sag against the skirt), buildings standing on the ground, the meshes every level must have, bounds that hold what the shaders draw, and lanes that hand the same car on. Passes with `neon-city: all generator checks passed`; a failure prints `FAIL: …` lines and exits 1.
- `endless`: first the affine placements of `#affine=1` on the CPU (a `FAIL placements:` line per failure), then every baked cell file equals the generator's bytes (`N of N baked cells equal the generator's bytes`). The baked cells (`examples/endless/public/cells/`) are not in git, so it runs only where `pnpm bake` has run; with `--smooth` it checks the smooth levels. Run it after a change of the endless generator or of the cell format.

## Build of the live demos

Not part of `checks.yml`; the Pages workflow runs it only after a push to `main`. Run it when an example's `vite.config.ts`, `.html` pages, workers or `public/` changed, or `tools/pages/`, `tools/serve/examples.ts`, `tools/vite/`:

```sh
docker compose exec -T dev sh -c 'cd /app && pnpm build:examples'
```

Passes with `[pages] N examples under / in dist-pages/, … MB, … s`. A worker handed to the engine must appear as its own `<worker-name>-<hash>.js` in `dist-pages/<example>/assets/`; without `workerUrls()` the build still passes but the worker never starts (skill `wallhammer-extend`).

## Shader check (after a shader change)

Not in any workflow: it is run locally, in full (`docker compose run --rm shaders --variants`: every example page and the variants of `tools/shot/shader-variants.mjs`) before every release. Run it after any change to GLSL (engine shader parts, an example's materials), on the pages that use it, once, in the foreground:

```sh
docker compose run --rm shaders --pages planet,system          # the pages that use the shader; no --pages = every example, about 2 min
docker compose run --rm shaders --pages 'planet#extra=lift'    # a program made only in a mode needs the hash that turns it on
docker compose run --rm shaders --variants                     # every example and the listed variants, 3 to 4 min (before a release)
```

Passes with `shaders: N programs on M pages, 0 failed, 0 page errors (T s)` (exit 0). A failure prints the program's info log and the source lines it names. A page is read when its `__wh.settled()` resolves, and its number of programs is compared with `tools/shot/shader-counts.json`: `COUNT CHANGED` fails the run. A whole run (no `--pages`, no `--url`) is also compared with the file page by page, both ways: `PAGE MISSING` (a page of the file that the run did not have) and `PAGE NOT COUNTED` (a page of the run without a count) fail it too. When the change is meant (a new material, a dropped program, a new or removed page), say which pages changed and by how much, run with `--print-counts` and write the numbers into the file. Each page prints its programs, how many no earlier page of the run made (`N new`), its time and phases; a page that failed once for another reason than a shader is retried in a fresh browser (`first attempt failed … trying once more`), and only a second failure counts. Limits: a program a page makes only in a mode (a key, a later view) is seen only with a `#hash` that turns that mode on; contexts made in workers are not seen; and the GLSL is validated by Chromium's translator, so a fault of one graphics driver's own compiler cannot show. Most pages take seconds; `neon-city` streams a whole district before it settles and takes about 50 s, longer on a loaded machine. A new hash option that builds other programs (shadows, depth, atmosphere, clouds) is added to `tools/shot/shader-variants.mjs` when its line under `--more '<page>#<hash>'` shows new programs; `0 new` means it adds nothing. Options: header of `tools/shot/shader-check.mjs`.

## Not covered here

- **Shader faults of one driver.** The `shaders` check validates GLSL with Chromium's translator on the software renderer; a fault of one graphics driver's compiler shows only on that GPU (skill `wallhammer-run`, "Real GPU on the host").
- **Look and frame cost.** There is no committed visual regression. Pictures and timings on the real GPU: skill `wallhammer-run`, section "Real GPU on the host".

## Report

Name every check you ran with its result, what failed, and what was not run (and why).

Docs: `packages/wallhammer-web/docs/tools.md`.
