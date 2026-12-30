# Bellhaven

An island town built in TypeScript on Wallhammer Web. The architecture, vegetation, people, sea, sky and moving parts come from code. The scene uses the engine alone, with no asset downloads.

Run `docker compose up -d --build` at the repository root and open [Bellhaven](http://localhost:5281/bellhaven/).

- Drag to orbit. Zoom with the wheel or pinch with two fingers.
- The arrows beside the view name or the left and right arrow keys move between six viewpoints. Press the name or R to restore its framing. The boat emblem returns to the harbour.
- The sun switches between daylight and sunset. Pause holds the water, clouds, windmill, pennants, boats and birds. The camera stays available.
- The sliders adjust the depth outlines, strength of the stepped lighting, paper grain and sunset. H hides or restores the interface. Escape closes the panel and restores the interface.
- Try [the market at sunset](http://localhost:5281/bellhaven/#view=market%20steps&dusk=1) or [a clean view of the island](http://localhost:5281/bellhaven/#view=island&ui=0).

## How the illustration works

[The mesh builder](src/mesh.ts) writes a palette colour and brush number on each vertex. [The town](src/town.ts), [the market](src/market.ts) and [the island](src/island.ts) share a coordinate system in metres, with Y up. The generator returns three meshes. Only the fixed island casts into the shadow map. The moving parts use the same material with a separate clock in the [vertex shader](src/paint.vert). No geometry is uploaded on each frame.

[The surface shader](src/paint.frag) combines the sun map with [stepped diffuse light](../../packages/wallhammer-web/docs/rendering.md#stepped-lighting) from `TOON_GLSL`, world-space dabs of colour, tiled roofs and warm windows. [The sky](src/sky.frag) builds cloud banks from the camera rays. [The sea](src/sea.frag) blends animated colour and foam over a dimmed, mirrored draw of the island and boats. The reflections are stylised. The waves change their opacity, not the geometry of the sea.

The engine's [InkPass](../../packages/wallhammer-web/docs/rendering.md#ink-outlines) samples the depth buffer to put a line on the near side of a depth break. The second difference is zero on a continuous projected plane, so the water does not acquire a pattern of lines at a grazing angle. The pass also applies a fine paper grain. [The layer setup and defaults](src/render.ts) belong to this example.

The default uses standard depth. Try [reversed depth](http://localhost:5281/bellhaven/#depth=reversed) or [logarithmic depth](http://localhost:5281/bellhaven/#depth=logarithmic). `__wh.stats().depthMode` reports the actual mapping on the device.

## Checks

From the repository root, `docker compose exec -T dev sh -c 'cd /app/examples/bellhaven && pnpm verify'` checks the geometry twice in Node. `docker compose run --rm shaders --pages bellhaven` checks the shader programs. The [script interface](../../packages/wallhammer-web/docs/automation.md) lists the six views. Its `setTime(seconds)` holds all the motion at a reproducible instant for pictures.
