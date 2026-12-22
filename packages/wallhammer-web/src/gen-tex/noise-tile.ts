// The value noise of the shader include `<noise>` as a small texture. `vnoise` works out four integer hashes per call,
// which a phone's graphics card pays for in every pixel; the tile holds those hashes for a square of lattice points, so
// one bilinear lookup gives the same smooth noise, and four fields at once.

import type { TextureData } from '../base/data.ts';
import { shaderHash2 } from '../gen-core/shader-noise.ts';

/** Lattice points along a side of a noise tile, and so the cells after which it repeats. */
export const NOISE_TILE_CELLS = 256;

/**
 * The tile for the seeds `seed` … `seed + 3` (red to alpha): `NOISE_TILE_CELLS`² texels, 256 KB. Channel c of
 * `noiseTile(tile, p)` (`NOISE_TILE_GLSL`) is `vnoise(p, seed + c)` for p in 0 … 255 cells, to one step of 8 bits;
 * outside that square the tile repeats and `vnoise` does not.
 */
export function noiseTileTexture(seed: number): TextureData {
  const n = NOISE_TILE_CELLS;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0, k = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      for (let c = 0; c < 4; c++) data[k++] = Math.min(255, Math.round(shaderHash2(x, y, seed + c) * 255));
    }
  }
  return { width: n, height: n, format: 'rgba8', data, filter: 'linear', wrap: 'repeat' };
}

/** GLSL of the lookup: `vec4 noiseTile(sampler2D tile, vec2 p)`, p in cells, four smooth fields 0–1. */
export const NOISE_TILE_GLSL = /* glsl */ `
#ifndef WH_NOISE_TILE
#define WH_NOISE_TILE 1
vec4 noiseTile(highp sampler2D tile, vec2 p) {
  vec2 i = floor(p);
  vec2 t = p - i;
  t = t * t * (3.0 - 2.0 * t);
  return textureLod(tile, (i + t + 0.5) * ${(1 / NOISE_TILE_CELLS).toFixed(8)}, 0.0);
}
#endif
`;
