# Driving a page from a script or an agent

`exposeScriptApi(engine, options?)` from `wallhammer-web/tools` (also in the root entry) gives a page one typed, self-describing interface for a picture tool, a benchmark, a test in a headless browser or an agent: readiness, views, clocks, weather, numbers, the frame's cost and the shader check. It installs it on the page's global object (`window.__wh` by default). A caller that knows nothing of the page calls `__wh.help()`.

## The one call

Call it last in the page's setup, once the scene is built, before or after `engine.start()`: which built-in members are present is decided then, from the engine as it stands. Work that finishes later (content built in workers) goes in as `options.ready`. Every option is optional.

<!-- check: wrap -->
```ts
import { PerspectiveOrbitRig, definePalette, exposeScriptApi } from 'wallhammer-web';
import { createEngine } from 'wallhammer-web/runtime';
import type { StreamedWorld } from 'wallhammer-web/runtime';

declare const canvas: HTMLCanvasElement;
declare const world: StreamedWorld;
declare function placeFigure(x: number, z: number): void;

const engine = createEngine({
  canvas,
  view: new PerspectiveOrbitRig({}, { state: { yawDeg: 35, pitchDeg: 24, distance: 105 } }),
  palette: definePalette({ sky: '#8fb2c9' }),
  environment: { mode: 'day', hour: 15 },
});
// … layers and content …

const api = exposeScriptApi(engine, {
  presets: [
    { name: 'overview', yawDeg: 35, pitchDeg: 24, distance: 105 },
    { name: 'close', target: [10, 0, -4], yawDeg: 300, pitchDeg: 26, distance: 42 },
  ],
  weathers: true, // setWeather('rain'): the engine's WEATHER_PRESETS; or the page's own table of names
  worlds: [world],
  stats: () => ({ seed: 7 }),
  commands: {
    place: { run: (x: number, z: number) => (placeFigure(x, z), engine.renderNow()), description: 'Puts the figure at (x, z) and draws the frame.', args: 'x, z' },
  },
});
api.place(3, 4); // the page's commands are typed members too
engine.start();
```

From a script in a headless browser (Puppeteer or Playwright; the same calls work in the browser's console):

```js
await page.goto('http://localhost:5173/');
await page.waitForFunction(() => window.__wh !== undefined);
const result = await page.evaluate(async () => {
  const wh = window.__wh;
  await wh.ready;
  wh.setView('close');
  wh.setTime(0);
  wh.setTimeOfDay?.(17.5);
  const settled = await wh.settled();
  return { settled, faults: wh.shaders(), stats: wh.stats(), members: wh.help().map((m) => m.name) };
});
await page.screenshot({ path: 'close.png' });
```

## Members

A member is there only where it applies, so test for it (`typeof __wh.setTick === 'function'`). `help()` lists exactly the members present.

| Member | What it does | Present |
| --- | --- | --- |
| `contract` | The version of this contract (`SCRIPT_API_CONTRACT`, now 1); raised when a member changes its meaning. | always |
| `version` | The engine's version (`ENGINE_VERSION`). | always |
| `kind` | `'orbit'`, `'free'`, `'follow'` or `'other'`: the rig the engine draws through now (`options.kind` fixes it). | always |
| `ready` | A promise: resolves after the first frame drawn once `options.ready` resolved (or at `dispose()`, when that comes first). Await it first. | always |
| `settled(timeoutMs = 60000)` | Renders frames until `isSettled()`; resolves true, or false when the time ran out. Await it before a picture. | always |
| `isSettled()` | No shader program compiling, every world of `options.worlds` idle, `options.settled()` holds. | always |
| `presets()` | The page's named views (copies). | with `options.presets` |
| `setView(view \| name)` | Puts the camera at a view (fields left out keep their values) or a named preset; draws the frame. | with a rig or `options.applyView` |
| `getView()` | The current view: the rig's fields and the page's (`options.viewFields`). | as `setView` |
| `setTime(seconds)` | Pauses the animation clock at `seconds` (`engine.setTime`); draws the frame. | always |
| `setTimeOfDay(hour)` | Pauses the hour of the day at `hour` (`engine.setTimeOfDay`); draws the frame. | in the environment's `'day'` mode (`options.timeOfDay`) |
| `setTick(tick)` | Pauses the simulation and seeks it to `tick`; draws the frame. | with a simulation: one system or more (`options.simulation`) |
| `setWeather(name \| fields)` | A named weather over `DEFAULT_WEATHER`, or fields over the current weather, through `env.setWeather`; draws the frame. An unknown name throws with the names. | with `options.weathers` |
| `stats()` | `Renderer.lastStats`, `renderer` (the graphics device's name), `memory` (`Device.memory()`), `compiling`, with a simulation `tick` and `state` (its hash), then `options.stats()`. | always |
| `measureFrame(frames = 30)`, `benchmark(frames = 30)` | Milliseconds of one frame of the current view with the graphics work finished (`Renderer.benchmark`); the two are the same function. Blocks. | always |
| `profile(frames = 20)`, `profileText(frames = 20)` | The frame's cost and every layer's (`profileFrame`, `formatProfile`); with `options.profileStep` also the running frame. Blocks. | always |
| `shaders()` | The shader check: `ProgramFault[]`, empty when every program compiles and links. | always |
| `hash()` | The URL hash that opens the page in its state: `options.hash()`, else the address bar's. | always |
| `marks` | The page's marks (`MarkingApi` of `installEngineMarking`; [Marks](marks.md)). | with `options.marks` |
| `help()` | Every member: `{ name, args, description, from }`, `from` `'engine'` or `'page'`. | always |
| `dispose()` | Takes the interface off the global object and resolves `ready`. | always |

Every setter draws the frame at once (`Engine.renderNow`), so a picture taken right after it shows the change. Times are frozen, not stepped: `setTime(2)` twice gives the same image.

### Views

A view is the rig's own state, so a view read with `getView()` is a view `setView()` takes:

| Rig | Fields |
| --- | --- |
| `PerspectiveOrbitRig` (`'orbit'`) | `target`, `yawDeg`, `pitchDeg`, `distance` (clamped to the rig's setup) |
| `FreeRig` (`'free'`) | `position`, `yawDeg`, `pitchDeg`, `rollDeg` |
| `FollowRig`, `ChartFollowView` (`'follow'`) | `target`, `pivot`, `yawDeg`, `pitchDeg`, `distance` (the wanted boom), `boom` (the drawn one); a `ChartFollowView` in its chart's coordinates |

`setView` calls `options.applyView` first, for fields of the page's own (a place it streams around, a figure to put down); when it returns true it applied the whole view itself and the rig's fields are left alone. `options.viewFields` adds the page's fields to `getView()`. A preset is a view with a `name`. A wrong field throws with what it expected, a wrong name with the names there are.

## Options

| Option | Meaning |
| --- | --- |
| `name` | The property of the global object; default `'__wh'`. |
| `install` | False: make the interface without putting it on the global object (a test, a second interface). |
| `kind` | A fixed `kind` instead of the rig's. |
| `ready` | The page's own work before its first picture (content built in workers): `ready` and `isSettled` wait for it. |
| `presets` | Named views, or a function returning them for a list that depends on the page's state. |
| `applyView(view)`, `viewFields()` | The page's part of a view (above). |
| `weathers` | Adds `setWeather`: `true` for the engine's `WEATHER_PRESETS` (`clear`, `clouds`, `overcast`, `rain`, `drizzle`, `snow`, `fog`), or the page's own named weathers (each over `DEFAULT_WEATHER`), which then are the only names. |
| `simulation` | Whether the page's state lives in `engine.sim`: adds `setTick` and the tick and state hash to `stats()`. Default whether the simulation has at least one system when the interface is made (`Simulation.systemCount`), paused or not; a page that adds its systems later passes it. |
| `timeOfDay` | Whether the environment's hour sets the page's light: adds `setTimeOfDay`. Default whether the environment is in the `'day'` mode; false for a page that puts the sun where its own clock says. |
| `worlds` | Streamed worlds `settled` waits for (`StreamedWorld.idle`), or a function for a list that changes. |
| `settled()` | A condition of the page's own that `settled` and `isSettled` wait for as well. |
| `stats()` | Further fields of `stats()`; they win over the built-in ones. |
| `hash()` | The page's URL hash that rebuilds its state. |
| `profileStep(index)` | Advances the scene by one frame for the running measurement of `profile` (`ProfileOptions.step`). |
| `marks` | The page's marks, as the member `marks`. |
| `commands` | The page's commands: `{ run(...args), description, args? }` by name. |

## Commands and help()

A command is `{ run(...args), description, args? }`: `description` is one line on what it does and returns, `args` its arguments as a script writes them. It becomes a member of its own name, typed in TypeScript (`ScriptApiWith`), and `help()` lists it with `from: 'page'`. A command named as a built-in member replaces it (a page that keeps its own time gives its own `setTime`); `contract`, `version`, `kind`, `ready`, `help` and `dispose` cannot be replaced: that throws.

## The shader check

TypeScript does not compile GLSL, and the engine checks a program only on its first use, so a broken shader of a program a page makes but does not draw yet stays silent. `__wh.shaders()` (`Engine.checkShaders()`, `Device.checkPrograms()`) checks every live program without throwing: it waits for the driver where it still compiles and returns one `ProgramFault` per failed program, none while the context is lost:

| Field | Meaning |
| --- | --- |
| `label` | The program's label (a material's name and pass). |
| `stage` | `'vertex'` or `'fragment'` for a stage that did not compile, `'link'` when both compiled and the link failed. |
| `log` | The driver's info log. |
| `spots` | Each line the log names: `at` (in the expanded source), `include` (the include it came from, null for the program's own text) and `line` (its line there). |
| `lines` | The source lines around each line the log names, numbered, the named ones marked with `>`, each with its origin (`<lighting>:12`, `own:5`); empty for a link failure. |

A failed program is reported again by every call, and its first use still throws. Programs a page makes later (by a key or a mode) are checked by a later call; deleted programs and those a bake makes and deletes at once are not checked. `tools/shot/shader-check.mjs` in the engine's repository reads the same from outside the page ([Tools](tools.md#shader-check)).

## Readiness

- `ready` resolves at the first frame drawn after the call and after `options.ready`. `exposeScriptApi` asks the engine for that frame; the loop draws it once it is started.
- `settled(timeoutMs = 60000)` renders frames itself (`Engine.settle`: no ticks, no clock movement), lets the page's other work run between them and stops when `isSettled()` holds, with one more frame so the picture shows the last uploads. It resolves false at the timeout; check the result. A failing cell keeps a world from being idle (`StreamedWorld.stalled` tells that case apart).
- `isSettled()` is the same test without rendering: no program compiling (`Device.compiling`), every world of `options.worlds` idle, `options.settled()` true.
- `StreamedWorld.idle` is `settled` (every wanted cell drawn), not `busy` (no job, result, upload, plan or refresh waits) and not `fading`. A page that holds the fades' clock to show a fade halfway leaves the world out of `worlds` and says in `options.settled` when its picture is complete.

Without the script interface the same waits are `Engine.settle(options?)` and `Engine.isSettled(options?)`
(`SettleOptions`: `worlds`, `until`, `timeoutMs`), and the shader check `Engine.checkShaders()`.
