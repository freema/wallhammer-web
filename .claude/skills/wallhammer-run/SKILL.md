---
name: wallhammer-run
description: Start, stop and inspect the Wallhammer Web dev container and the example pages through Docker, build the live demos, and take pictures or measure the frame cost of a page (software renderer in Docker, real GPU on the host). Use when the user wants to run or see an example, check whether the container is up, read its logs, restart it, build or check the live demos, take a picture of a page or measure how much a frame costs. Typical requests "run the examples", "start an example", "how do I run it", "it does not run", "show the logs", "restart it", "where do I open it", "is docker running?", "build the demos", "is the live demo up?", "take a screenshot", "how does it look on the GPU", "how many ms is a frame", "is it faster now?".
---

# Run Wallhammer Web

Everything runs in Docker from the repository root (where `docker-compose.yml` is). Never install Node or packages on the host. Only the real-GPU tools (last sections) run on the host.

## Commands

```sh
docker compose up -d                  # one service, dev: installs dependencies, then serves every example
docker compose ps                     # status; dev should say "(healthy)"
docker compose logs --tail 50 dev     # recent log of the container
docker compose restart dev            # reinstall dependencies and restart the example server
docker compose down                   # stop (the dependency volumes stay)
```

Another host port: `EXAMPLES_PORT=5291 docker compose up -d` (5280 is left to the app of the city repository).

## Pages

- http://localhost:5281/ lists the examples; http://localhost:5281/<name>/ serves `examples/<name>`: `minimal-3d`, `map`, `destruction`, `endless` (second page `/endless/sphere.html`), `planet`, `system`, `fantasy-village`, `movement`, `outpost`, `pixel-look`, `rivers`, `rolling`.
- The live demos, built from `main`: https://freema.github.io/wallhammer-web/ and `/wallhammer-web/<name>/`.

Check that a page answers (prints `200`):

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5281/planet/
```

## What happens on start

The `dev` container runs `scripts/dev-entrypoint.sh`: `pnpm install --frozen-lockfile`, then `node tools/serve/serve.ts`, one HTTP server on port 5281. Each example gets its own Vite dev server (its `vite.config.ts`) in middleware mode with the base `/<name>/`, started on the first request for it. `dev` is healthy once the install is done and the server answers `/__health`. The examples import the engine (`packages/wallhammer-web`) through the pnpm workspace.

Source edits need no restart; the page reloads. Restart only after a change of dependencies, and update `pnpm-lock.yaml` first: `docker compose exec -T dev sh -c 'cd /app && pnpm install --no-frozen-lockfile --store-dir /pnpm-store'`. When the install fails, the container stays up without serving pages and the health check stays red; fix it inside (`docker compose exec dev sh`), then `docker compose restart dev`.

The index comes from `tools/serve/examples.ts`, shared with the static build: every folder in `examples/` with `index.html`, titled by its `<title>`, described by `description` in its `package.json`, with its other `.html` pages linked. A new example shows up by itself, but Docker needs a `node_modules` volume for it in `docker-compose.yml` (one line under `dev`, one under `volumes:`) and its directory in `Dockerfile.dev`, otherwise Docker creates the folder as root and the install fails. The rest of a new example (Vite config, workers): skill `wallhammer-extend`.

## Live demos

```sh
docker compose exec -T dev sh -c 'cd /app && pnpm build:examples'                              # base /
docker compose exec -T dev sh -c 'cd /app && WH_PAGES_BASE=/wallhammer-web/ pnpm build:examples'  # as on GitHub Pages
```

`tools/pages/build.ts` builds each example with its own `vite.config.ts` into `dist-pages/<name>/` (ignored by git, `WH_PAGES_OUT` for another folder) and writes the index. Last line: `[pages] N examples under <base> in dist-pages/, … MB, … s`. Files an example's `.gitignore` keeps out of `public/` (the baked cells of `endless`) are left out.

`.github/workflows/pages.yml` runs the same build on a push to `main` that touches `examples/`, `packages/`, `tools/`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or the workflow, and deploys it. By hand: `gh workflow run pages.yml`; status: `gh run list --workflow pages.yml --limit 3`.

## Pictures in Docker (software renderer)

The one-off `shot` service (profile `tools`, not started by `up`; it starts `dev` when needed) opens a page in headless Chromium on SwiftShader. Use it only to see whether a page starts without a WebGL error and whether the layout is right; it says nothing about colour precision or speed.

```sh
docker compose run --rm shot --url http://dev:5281/planet/ --presets @hash --size 960x540 --timeout 120000
```

Pictures go to `tools/shot/out/` (ignored by git). Last line: `shot: N pictures, M page errors`. One picture per page and a `--timeout` are enough. Options: header of `tools/shot/page-shot.mjs`.

The one-off `shaders` service (same image and profile) compiles and links every program the pages make instead of taking pictures: `docker compose run --rm shaders [--pages planet,movement] [--variants] [--url …]`, last line `shaders: N programs on M pages, K failed, E page errors (T s)`; CI runs it too (skill `wallhammer-verify`).

## Real GPU on the host: pictures and frame cost

The look and the frame times are judged only on the real GPU: the host's headless Chrome with `--enable-gpu --ignore-gpu-blocklist --use-angle=metal`, driven through `puppeteer-core` from `tools/shot/node_modules` (outside git, already installed; if it is missing, ask the user rather than installing on the host). Write the script in the scratchpad (or `internal/`), never in a tracked folder:

```js
// <scratchpad>/gpu.mjs; run with `node <scratchpad>/gpu.mjs` while dev is up
import { createRequire } from 'node:module';
const REPO = '/absolute/path/of/the/repository';
const puppeteer = createRequire(`${REPO}/tools/shot/package.json`)('puppeteer-core');
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--hide-scrollbars'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 }); // fixed size and pixel ratio
await page.goto('http://127.0.0.1:5281/movement/', { waitUntil: 'load' });
await page.waitForFunction(() => window.__wh !== undefined, { timeout: 120000 });
await page.evaluate(async () => {
  const wh = window.__wh;
  await wh.ready;
  wh.setView(wh.presets().find((v) => v.name === 'steps'));
  await wh.settled?.();
});
await page.screenshot({ path: '<scratchpad>/movement-steps.png' });
console.log(await page.evaluate(() => window.__wh.stats().renderer)); // must name the GPU, not SwiftShader
console.log(await page.evaluate(() => window.__wh.profileText(20)));
await browser.close();
```

On the first open of an example the dev server may bundle dependencies and reload the page; retry the wait if the page context is destroyed (as `page-shot.mjs` does).

Every page makes `window.__wh` with one `exposeScriptApi(engine, {…})` call at the end of its setup (`src/main.ts`; `src/sphere-main.ts` for `endless/sphere.html`); `__wh.help()` lists what the page has, each member with `from: 'engine'` or `'page'`. The built-ins (`packages/wallhammer-web/docs/automation.md`):

| Member | Pages |
| --- | --- |
| `contract`, `version`, `kind` (`orbit`, `free`, `follow` or `other`, from the camera drawn through), `ready`, `settled(timeoutMs?)`, `isSettled()`, `setTime(s)` (freezes animation time), `stats()` (frame numbers, `renderer`, `memory`, `compiling`, the page's own fields), `measureFrame(n)` = `benchmark(n)` (ms of a frame, GPU work finished), `profile(n)`, `profileText(n)`, `shaders()` (compile and link faults), `hash()`, `help()`, `dispose()` | all |
| `presets()`, `setView(v or name)`, `getView()` | all |
| `setTimeOfDay(h)` (hour) | all but `system`, `neon-city` (their sun is the page's) and `outpost` (a fixed light); `fantasy-village`'s goes through its mood switch, `outpost` and `system` have their own `setTime` |
| `setTick(n)`, `stats().tick` and `.state` | `minimal-3d`; `outpost` and `system` have their own `setTick` |
| `setWeather(name)` (as `w` in the hash) | `destruction`; `minimal-3d`, `endless` and `neon-city` have their own |
| `marks` (`snapshot()`, …) | the pages with marks, in the dev server only |

A command of the page with a built-in's name replaces it (`settled` in `endless`, `planet`, `system`, `neon-city` also writes the overlay; `profile` in `movement`, `outpost`, `fantasy-village` steps the page's figures). The page's own commands:

| Commands | Page |
| --- | --- |
| `hud()` (the text of the panel) | `destruction`, `endless`, `planet`, `system`, `fantasy-village`, `movement`, `outpost` |
| `overlay()` (the debug overlay's text) | `endless` (both pages), `planet`, `system`, `neon-city` |
| `blast`, `blastAtScreen`, `reset`, `setState`, `debrisAt`, `collapseAt`, `falling`, `structures`, `regenCost`, `showHud(on)`, `measureStepped(n, dt)` (the frame with a stepped world) | `destruction` |
| `rigs()`, `glide(name, seconds)` (an eased move to a view) | `minimal-3d` |
| `holdTime(ms)`, `finishFades()`; `worldTime()` (`endless`) | `endless`, `neon-city` |
| `startFlight()`, `stopFlight()`, `setFlight(t)`, `flightSeconds()`, `flightReport()` | `planet`, `system` |
| `startRiverFlight()`, `setRiverFlight(t)`, `planHash()`, `routes()`, `strike(…)`, `damageHash()` | `system` |
| `setClouds(on)`, `weather()`, `setAirReference(on)`, `deck()`, `setDeck(on)`, `setWalk(on)`, `walkFor`, `walkAct`, `walkState()`, `walkProfile()`, `solidsNear()`; `movieLength()`, `movieShots()`, `startMovie(t)`, `stopMovie()`, `movieFrame(t, warm)` | `planet` |
| `hold(input, s)` (the input also takes `trot` riding and `throttle`, `brake`, `steer`, `handbrake` driving), `freeze(on)`, `walkTo`, `teleport`, `state()`, `setWire(on)`, `stations()`, `moveProfile(name?)`, `figure()`, `traces(clear?)`; `ride(on?, instant?)`, `riding()`; `drive(car?, on?, instant?)`, `driving()`, `roofLoad(on?, car?)`; `glide(on?, instant?)`, `gliding()` (`hold` takes `beat`, `flare`, `use`) | `movement` |
| `movieStart()`, `movieStop()`, `movieActive()`, `movieSeek(t)`; `walkStart()`, `walkStop()`, `walkActive()`, `walkState()`, `walkTo(x, z, s, o?)`, `walkTeleport(x, y, z, yaw?)`, `walkFirstPerson()`, `walkSolids()`; `setEvening(on)`, `setBloom(o)`, `inspect(filter)` | `fantasy-village` |
| `mode()`, `setMode('orbit'\|'free')` (`F` or `#free`), `freeState()`, `progress()`, `checks()` (the water plan's numbers), `brooks()`, `paths()`, `walkers()`, `following()`, `follow(i)` | `rivers` |
| `run(on)`, `advance(seconds, step?)` (holds the hull, moves it on in even steps and draws), `pixelSize(k)` | `pixel-look` |
| `resetCamera()`, `setPaused(on)`, `tick()`, `inspect(filter)` | `outpost` |
| `setSun(deg)`, `sun()`, `setDescent(t)`, `descentSeconds()`, `drive(o)`, `tallest()` | `neon-city` |

Movie modes. Two pages have one, with different members; both hold the movie at a time `t` for a frame-by-frame recording:

- `planet` (7 shots, about 89 s): `await __wh.movieFrame(t, warm)` sets the camera, the hour and the animation time, renders until the streaming has settled and `warm` (32) more frames, and resolves with `{ shot, u, dark, settled }`. Take the picture after it resolves. `startMovie(t)` and `stopMovie()` play by the clock (key `M`, `#movie=1`).
- `fantasy-village` (a tour of 45 s): `__wh.movieSeek(t)` shows the tour at `t`; then `await __wh.settled()`. `movieStart()` and `movieStop()` play it (key `M`, `#movie=1`).
- `system` has no movie members: `#movie=1` (key `V`) is a clean screen over its tour.

Presets of note in `planet` (`presets()` returns only those whose place exists for the seed): `planet-surface`, `planet-low`, `planet-limb`, `planet-whole`; `clouds-8km`, `clouds-below`, `clouds-rain`, `clouds-rain-8km`; `sea-above`, `sea-crossing`, `underwater`, `underwater-up`, `underwater-deep`; `walk`; `split-crest` (a crest close up, where `split=shorter` changes the line against the sky most: shoot it with and without `--hash split=shorter`). `#view=<name>` in the hash opens one.

Presets of `movement`: one per station of the course (`start`, `walls`, `pillars`, `steps`, `ramps`, `platforms`, `passages`, `thin-wall`, `footbridge`), riding scenes (`ride-stand`, `ride-walk`, `ride-trot`, `ride-gallop`, `ride-turn`, `ride-slope`, `ride-steps`) and driving scenes (`car-stand`, `car-accelerate`, `car-brake`, `car-turn`, `car-handbrake`, `car-ramp`, `car-jump`, `car-bump`, `car-get-in`) and gliding scenes (`glide-stand`, `glide-crawl`, `glide-takeoff`, `glide-fly`, `glide-beat`, `glide-turn`, `glide-land`, `glide-mount`, `glide-dismount`); a scene puts the steed, a car or the glider down, freezes the page and holds its inputs. In the hash `ride=1` starts in the saddle, `drive=0` (or `1`) in a car and `glide=1` on the glider. Keys: E gets on or off the steed or the glider and into or out of the nearest car; on the glider W/S crawl (in the air nose down and up), A/D turn or bank, Space leaps and held Space beats, Shift flares; T trot, Space the handbrake while driving, R puts an overturned car back (otherwise back to the start), P the next movement profile; the full list is the header of `examples/movement/src/main.ts`.

Frame cost:

- Headless Chrome caps presentation at 30 fps, so measure cost per frame from synchronous renders (`profileText`, `measureFrame`, or `tools/bench/bench.mjs`), never fps.
- Compare only A/B: same machine, same session, same fixed size and `deviceScaleFactor`, same view and frozen time. Alternate A and B a few times and compare medians; a difference within the spread is noise. One browser at a time.
- Report the GPU name, the size and pixel ratio, the view, and both medians.

Ready-made host tools: `tools/bench/bench.mjs` (pages `destruction`, `endless`, `village`; `profile --page village` calls `__wh.profile()`; results in `tools/bench/out/`, ignored) and `tools/shot/shot.mjs` (fixed views of the city app on port 5280, or the presets of any example page; `--tod`, `--tick` and `--weather` only where the page has the member; the command line is applied after the view, in the order `--tod`, `--time`, `--tick`, and a view of `--views` that the page lacks exits 1 without a picture). Headers of both files list their options.

## When it does not start

- `docker compose ps` shows `dev` not healthy: read `docker compose logs --tail 50 dev`.
- Port 5281 is taken: another checkout may serve on it; stop those containers or use `EXAMPLES_PORT`.
- Other agents may be editing source at the same time. A transient error in files you did not touch is not yours to fix.

## Do not

- Do not run host tools unless the task needs the real GPU's look or timing.
- Do not leave temporary scripts, pictures or measurements in tracked paths: scratchpad, `internal/`, `tools/shot/out/` or `tools/bench/out/` only.
- Do not commit, push or publish unless the user asks (releases: skill `wallhammer-release`).

Docs: `packages/wallhammer-web/docs/getting-started.md`, `packages/wallhammer-web/docs/tools.md` (screenshots, benchmarks, frame profile).
