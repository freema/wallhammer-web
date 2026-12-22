// One noise tile per device and seed (`noiseTileTexture` of gen-tex), shared by whoever draws with it.

import type { Device, Texture } from '../gpu/index.ts';
import { noiseTileTexture } from '../gen-tex/index.ts';

const made = new WeakMap<Device, Map<number, Texture>>();

/**
 * The noise tile of the seeds `seed` … `seed + 3` as a texture of the device, made at the first call. It belongs to the
 * device: do not delete it. Read it with `NOISE_TILE_GLSL`.
 */
export function deviceNoiseTile(device: Device, seed: number): Texture {
  let tiles = made.get(device);
  if (!tiles) made.set(device, (tiles = new Map()));
  let tile = tiles.get(seed);
  if (!tile) tiles.set(seed, (tile = device.createTexture(noiseTileTexture(seed))));
  return tile;
}
