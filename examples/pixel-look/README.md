# Pixel look example

A real 3D scene drawn as pixel art, made for an upright phone screen: a hull runs down a winding river between low-poly
banks, under a chase camera, leaving a wake.

- **Pixels.** The scene is drawn at a few hundred pixels across; each covers a whole number of the screen's and is scaled
  up unsmoothed (`bindPixelSize`). `auto=1` lets a `PixelBudget` choose between whole sizes (`pixelSizeSteps`).
- **Colours.** The finished picture is mapped to 23 colours with an ordered dither (`PalettePass`, given to the renderer
  as `present`).
- **Surfaces.** Banks, trees and hull are lit at their vertices by a fixed light (`vertexLitMaterial`), so a face has one
  tone. The trees are culled by chunks (`StandingSetLayer`), banks and water by pieces (`PieceLayer`).
- **Water.** A handful of sines per pixel and hard steps, no noise and no blending. The wake is a strip over the hull's
  last places, handed to the vertex shader as a uniform array (`src/water.ts`).

It imports only `wallhammer-web`, without the content modules.

## Run

```sh
docker compose up -d     # from the repository root: one service serves every example
```

Then open <http://localhost:5281/pixel-look/>, best in a window shaped like a phone.

| Hash | Meaning |
| --- | --- |
| `k=4` | Device pixels a drawn pixel covers. |
| `palette=0` | Without the palette pass: the picture as it was drawn. |
| `dither=0.4` | How readily two colours are mixed, 0 to 1. |
| `pitch=52`, `fov=38` | The camera's pitch and field of view, degrees. A narrow field stands further back and flattens the picture. |
| `speed=16` | Metres per second. |
| `turn=0` | The camera keeps its heading instead of following the hull's. |
| `snap=1`, `yawstep=2` | An experiment against edges that crawl: the camera held on the grid of drawn pixels, its heading turned in steps of so many degrees (0: smooth). It does more harm than good: the picture jerks (`src/snap.ts`). |
| `samples=4` | Smoothed edges before the palette (0, 2 or 4). |
| `bloom=1` | Bloom before the palette pass, to see the two together. |
| `auto=1` | Larger pixels (`k` to `k` + 2) while frames come late. |
| `seed=7` | Other banks. |

`__wh.stats()` gives the draws, the triangles, the canvas size, the pixel size and whether every drawn pixel is whole
(`evenPixels`). `__wh.advance(seconds)` holds the hull and moves it on in even steps; `__wh.run(true)` lets it go;
`__wh.pixelSize(k)` changes the size.
