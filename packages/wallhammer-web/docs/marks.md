# Marks

Marks are notes a developer pins to points of a scene: press a key, click a fault, type a note. A mark records the note, the clicked pixel, the view (a URL hash) and what the page can say about the place; the picked point in world metres and a picture of the canvas when there are any. Marks show in the page as numbered pins coloured by status. Agents read and update them from the command line.

## Quick start: use marks to debug your procedurally generated worlds

For a project on Vite whose engine draws through a `FreeRig`, a `FollowRig` or a `PerspectiveOrbitRig`.

1. The store, a dev-server plugin (Node only, active in the dev server only):

<!-- check: skip -->
```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { marksStore } from 'wallhammer-web/marks-store';

export default defineConfig({ plugins: [marksStore()] }); // the marks go to .marks/ in Vite's root
```

2. One call in the page, after the engine is made. Wrap it in `if (import.meta.env.DEV) { … }` so a build has none of it.

<!-- check: wrap -->
```ts
import type { FollowRig } from 'wallhammer-web/camera';
import { collisionPick, installEngineMarking } from 'wallhammer-web/runtime';
import type { Engine } from 'wallhammer-web/runtime';
import type { CollisionWorld, Walker } from 'wallhammer-web/world';

declare const engine: Engine<FollowRig>;
declare const world: CollisionWorld;
declare const walker: Walker;

const marks = installEngineMarking(engine, {
  pick: collisionPick(world), // or heightPick(heightAt) over a height function
  placeTarget: (t) => walker.teleport(t[0], t[1], t[2]), // a FollowRig only: put the followed thing back
});
if (marks) console.log(await marks.reload()); // the number of marks, once loaded
```

3. Open the page from the dev server and press **N**: a crosshair and a panel appear, a click picks a point, Enter saves the note. Outside a text field N toggles the mode. Escape first drops an edit or closes a comparison, then leaves the mode.

4. Follow the marks up from a shell, with the dev server running:

```sh
npx wallhammer-marks list --open
npx wallhammer-marks set m0001 --status seen --by me
```

### Options of `installEngineMarking`

It returns the `MarkingApi`, or null in a page driven by a script (`navigator.webdriver`) unless the hash says `marks=1`.

| Option | Default | Meaning |
| --- | --- | --- |
| `pick` | required | The point under a click: `heightPick`, `collisionPick`, `gapPick` or your own `MarkPick`. |
| `key` | `'KeyN'` | The `KeyboardEvent.code` that switches the mode. |
| `endpoint` | `__marks` in the folder of the page's path | The store's URL path. |
| `pins` | true, false when the hash says `marks=0` | Whether the pins are drawn. |
| `hash` | the address bar's hash | The page's own hash that rebuilds its scene (seed, place, settings). |
| `placeTarget` | none | Puts the point a `FollowRig` follows back before a view is restored. |
| `allowed` | none | Whether marking is possible now. |
| `facts`, `view` | the camera and the eye; none | What a mark says about the place; further fields of its view. |
| `clocks` | true | Record and restore the hour and the animation time. |
| `hidden` | none | True where a world point is hidden from the eye: no pin. |

### What a view restores

A mark's hash is the page's own hash plus `mkview=` (the rig's state, `rigViewText`) and `mkclock=`. `MarkingApi.goto(id)` applies the rig and the clocks; it does not apply the page's own hash. `installEngineMarking` restores a view found in the address when the page opens; under `navigator.webdriver` only with `marks=1` in the hash. Clocks are set, not paused. What the page owns (seed, place, a figure's pose) the page restores from its hash.

| Rig | Restored | Not restored |
| --- | --- | --- |
| `FreeRig` | Position, heading, pitch (through `setState`: the pitch limits and the ground clearance apply, the velocity is reset), then roll. | |
| `FollowRig` | The followed point, pivot, yaw, pitch, zoom distance and drawn boom. | What the game sets every frame (`extraBoomM`, `extraPivotM`, the figure). Without `placeTarget` the view holds only until the game's next `follow`. |
| `PerspectiveOrbitRig` | Target, yaw, pitch and distance as they were, past the clamps of `setState`. | The field of view. |
| Others (`SteppedOrthoRig`, your own camera) | Marking is off; write your own `MarkHost`. | |

While the mode is on, the layer over the canvas takes the pointer: orbit drag and wheel wait, and the page's own click handlers do not run.

## The parts

The record types are plain data in `wallhammer-web/base`; the pick (`marchRay`) is in `world`; the panel (`installMarking`, the only part with the DOM) in `platform`; the ready host (`installEngineMarking`) in `runtime`; the store in the Node-only `wallhammer-web/marks-store`; the command line is the package's `bin` `wallhammer-marks`. [Reference](reference.md) lists the names.

## The pick: `marchRay`

A pick sees only what its function describes:

| Pick | Sees | `maxDistanceM` |
| --- | --- | --- |
| `heightPick(heightAt, options?)` | A height function over a flat world (+y up). `topM`: above it a ray that does not descend stops. | 20 000 |
| `collisionPick(world, options?)` | The base surface of a `CollisionWorld` and its solids that block sight. | 1000 |
| `gapPick(gap, options)` | Any signed gap function, through `marchRay`, with a least step of half a pixel. | required |

A click on something the pick does not describe gives the surface behind it, or a mark without a point when the ray meets nothing (its view and picture are kept).

`marchRay(ray, gap, options)` of `wallhammer-web/world` walks a ray (`dir` a unit vector) against a function that says how far a point is from a surface, positive on the eye's side. Each step is `max(minStepM, stepPerM × t, gapShare × gap)`, cut to the distance left; the first step that ends at or behind the surface is halved down to `toleranceM`. It returns `{ point, distanceM, steps, lastStepM }`, or null when it finds nothing within `maxDistanceM`, when `escaped` says so or when the steps run out. A ray that starts at or behind the surface hits at 0 m. A part of the surface thinner than one step can be missed.

| Option | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `maxDistanceM` | m | required | Farthest distance looked at. |
| `gapShare` | share | 0.35 | Share of the gap one step takes. |
| `minStepM` | m | 0.05 | Least step. |
| `stepPerM` | m per m | 0.0002 | Least step per metre of distance. |
| `toleranceM` | m | 0.005 | The halving stops below this. |
| `maxSteps` | evaluations | 50 000 | Evaluations of `gap` before giving up (the halving may add 64). |
| `escaped(p, t)` | | none | True when the ray can no longer meet the surface. |

<!-- check: wrap -->
```ts
import { dot } from 'wallhammer-web/base';
import type { Ray, Vec3 } from 'wallhammer-web/base';
import { SphereWorld, marchRay } from 'wallhammer-web/world';

declare const ray: Ray; // world metres
declare function heightAt(direction: Vec3): number; // metres above the base sphere, at most 8000

const shape = new SphereWorld(100_000);
const hit = marchRay(ray, (p) => shape.altitude(p) - heightAt(shape.directionOf(p)), {
  maxDistanceM: 50_000,
  // Above the highest ground and climbing: nothing more to meet.
  escaped: (p) => shape.altitude(p) > 8000 && dot(ray.dir, shape.directionOf(p)) > 0,
});
if (hit) console.log(hit.point, hit.distanceM, hit.steps, hit.lastStepM);
```

Give `escaped` only with a true upper bound of the surface, and test the direction too: a descending ray above the bound still meets the ground.

## In a page

`installMarking(host, options)` of `wallhammer-web/platform` installs the marks for any camera and returns the `MarkingApi`. `options`: `endpoint` (`${import.meta.env.BASE_URL}__marks` in a Vite page), `key` and `pins`.

| `MarkingApi` | Does |
| --- | --- |
| `list()` | The marks of this page loaded so far (copies). The first load is asynchronous: await `reload()` first. |
| `reload()` | Loads the list from the store; resolves to the number of marks. The panel also reloads every 4 s while the mode is on. |
| `add(note, px?, py?)` | Picks at a canvas point (physical pixels; the middle by default) and saves a mark. |
| `update(id, patch)` | Changes note, category or status and appends a log entry. `fixed` needs `png`. |
| `remove(id)` | Deletes a mark and its pictures. |
| `goto(id)`, `compare(id)` | Puts the camera at the mark's view (false when the mark is not loaded); `compare` also shows its picture beside the newest after-picture. |
| `mode(on?)` | Switches the mark mode; returns whether it is on. |
| `snapshot()` | Renders a frame and returns the canvas as `{ png, note }`; `png` is null when no picture could be made. |
| `dispose()` | Takes the panel, the pins, the key and the frame hook away. The saved marks stay. |

A `MarkHost` implements `canvas`, `allowed()`, `size()`, `ray(px, py)`, `toScreen(world)`, `pick(ray)`, `view()`, `facts(hit, ray)`, `renderNow()`, `invalidate()`, `onFrame(f)` (returns a `Disposer`) and `goto(view)`. `examples/planet/src/marks.ts` in the repository is a whole host of its own (a free camera over a sphere); `examples/system/src/marks.ts` builds on `engineMarkHost`.

The picture is the canvas alone: the page renders a frame and reads the canvas in the same task. The store circles the clicked pixel in a PNG it can decode; a picture that decodes blank is saved as `picture: null` with a `pictureNote`.

## Records

The store keeps one JSON line per mark in `marks.jsonl` of its folder, the picture as `<id>.png` and after-pictures as `<id>-after-<n>.png`.

| Field | Meaning |
| --- | --- |
| `id`, `seq` | `m0007` and 7; the sequence never repeats. |
| `savedAt` | When the store wrote it (ISO). |
| `note`, `category?` | The developer's text; `bug`, `look` or `idea`. |
| `page` | The page's path (`/planet/`). A page lists and pins only its own marks. |
| `point` | `world` (metres), `distanceM`, `surface`, `place` (the host's coordinates), `accuracy` (how it was picked); null when the ray met nothing. |
| `pixel`, `canvas` | The click in physical canvas pixels; the canvas in physical and CSS pixels. |
| `view` | `hash` and what else the host records. |
| `facts` | What the host can say about the place. |
| `picture`, `pictureNote?` | The picture's path, or null and why. |
| `status?` | `new`, `seen`, `working`, `fixed`, `accepted`, `reopened`, `wontfix`. Missing until the first change: read it with `statusOf` (`new`). |
| `log?` | Entries `{ seq, status, by, text, picture?, at?, was? }`; created by the first change, it only grows. |

## The store and the command line

`marksStore({ dir? })` is a Vite plugin (`apply: 'serve'`); the package does not depend on Vite. Its folder is `WH_MARKS_DIR` when set, else `dir` (relative to Vite's root), else `.marks/` in Vite's root (`marksFolder`). Add the folder to `.gitignore`. Pages served from one store folder share the records.

The store answers wherever the path contains `/__marks`:

| Request | Does |
| --- | --- |
| `GET …/__marks` | Lists the marks. |
| `POST …/__marks` | Saves a mark. |
| `PATCH …/__marks/<id>` | Changes a mark and appends to its log; `fixed` needs an after-picture in the same request. |
| `DELETE …/__marks/<id>` | Removes a mark and its pictures. |

It accepts requests whose host is `localhost`, `127.0.0.1` or `[::1]`; an `Origin` header must be `http:` with the same host and port, and `Sec-Fetch-Site` absent, `same-origin` or `none`. A change needs the header `x-marks: 1`. A request body is at most 48 MiB.

```sh
npx wallhammer-marks list --open       # all but accepted and wontfix (fixed ones stay listed)
npx wallhammer-marks list --md         # also writes marks.md with links, facts and logs
npx wallhammer-marks list --json       # one JSON array
npx wallhammer-marks set m0007 --status working --by agent:clouds --text "the shadow edge of the deck"
npx wallhammer-marks set m0007 --status fixed --by agent:clouds --text "the edge fades over 200 m" --after after.png
```

- **Folder and server.** `--dir`, else `WH_MARKS_DIR`, else `.marks` in the working folder. `--url` (for `set` and the links of `list`), else `WH_MARKS_URL`, else `http://localhost:5173`.
- **`set`** needs `--by` and one of `--status` (`seen`, `working`, `fixed`, `wontfix`), `--text`, `--after`, `--category` (`bug`, `look`, `idea`, `none`). The id may be `m0007`, `7` or `#7`. `accepted` and `reopened` are the developer's, in the panel.
- **`fixed`** needs `--after`, a picture of the mark's view after the repair. A file `<id>-after-<n>.png` already in the store's folder is referred to; any other PNG is sent and saved there.
- **Open.** `list --open` keeps `fixed` marks; the panel's Open filter does not.
- **Limit.** `set` sends to `<server><mark.page>__marks/<id>`: it works for marks of a page whose path ends in `/` and that uses the default endpoint. For another page use `MarkingApi.update` in the page.

To verify a repair: `await reload()`, check that `goto(id)` returned true, restore what the page owns, wait until the view has settled, take `snapshot()`, look at the picture, and only then `update(id, { by, status: 'fixed', png })`.

## In this repository

`node tools/marks/list.mjs` and `set.mjs` run the same tool from the package's source with the repository's defaults (`internal/marks/`, the example server on port 5281); `shoot.mjs` takes an after-picture of a mark's view on the host GPU. `pnpm test:marks` checks the store and the tool on a scratch folder. The examples load the marks only under `import.meta.env.DEV`: key `N`, in `system` key `K`.
