# Map example

A map for a phone: a low-poly island under an orthographic view, moved with fingers. It ties together what a map game
needs from the engine and holds no game.

- **Fingers.** One finger drags, two pan and pinch around the ground between them, a flick runs out, a tap is a tap
  (`bindCameraInput` with `twoFingers`, `zoom: 'smooth'`, `onTap`, `fling`). **Plant** gives one finger to a tool that sets
  trees along its way; two fingers still move the map, and take back a stroke they interrupt.
- **The view.** **Turn** glides by a quarter turn around the ground looked at; a label flies to its place in the middle of
  what the sheet leaves free; **Follow boat** keeps the boat there (`SteppedOrthoRig`: `turnBy`, `cover`, `flyTo`, `follow`).
- **Drawing.** Every surface is lit at its vertices (`vertexLitMaterial`), about 4,000 standing trees and stones are culled
  by chunks (`StandingSetLayer`), the ground by pieces (`PieceLayer`).
- **The page.** Labels pinned to places thin out by priority and keep areas large enough for a finger (`PinnedLabels`);
  what is planted is counted in short texts that rise and fade (`FloatingTexts`).

It imports only `wallhammer-web`, without the content modules.

## Run

```sh
docker compose up -d     # from the repository root: one service serves every example
```

Then open <http://localhost:5281/map/>. With a mouse: drag, wheel or trackpad pinch, `Q`/`E`, `+`/`−`; while planting the
secondary button drags.

| Hash | Meaning |
| --- | --- |
| `seed=7` | Another island. |
| `receive=sharp` | Shadows on the surfaces: `sharp`, `soft`, `vertex`, `none`. |
| `lit=pixel` | `litMaterial` instead, to compare. |
| `lit=fixed` | A drawn look: `vertexLitMaterial` with a `light` of its own, which leaves the environment and its shadows out, and glints on the sea (`pixel`). |
| [`lit=toon`](http://localhost:5281/map/#lit=toon) | `toonMaterial` with `InkPass` on the map. `receive` selects `sharp` (default), `soft` or `none`. `vertex` uses `soft` here. |
| `cull=0` | The copies in an `InstanceSetLayer`, which does not cull. |
| `shadows=cascades` | The shadow mode. |

`__wh.stats()` gives the copies drawn, the uploads of the selection and the labels shown.
