// The golden scenario of bloom: the processor twin of the chain run over a fixed picture (a dark ground, a gradient
// that crosses the threshold, a bar just above it and three hot points). The recipe hashes the levels, the glow, the
// composite and the shader strings.

import { BLOOM_DOWN_FS, BLOOM_PREFILTER_FS, BLOOM_UP_FS, DEFAULT_BLOOM, bloomCompositeFs, bloomCpu, bloomLevels, compositeCpu, resolveBloom } from '../../../packages/wallhammer-web/src/render/index.ts';
import type { FloatImage } from '../../../packages/wallhammer-web/src/render/index.ts';

const W = 160;
const H = 90;

/** The fixed input: pure arithmetic of the pixel position. */
export function bloomInput(): FloatImage {
  const rgb = new Float32Array(W * H * 3);
  const hot = [
    [30, 20, 16, 12, 6],
    [110, 60, 4, 3, 1.5],
    [131, 22, 40, 40, 40],
  ];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      let r = 0.18 + 0.05 * ((x * 7 + y * 3) % 5) / 4;
      let g = 0.16;
      let b = 0.22;
      if (y >= 70 && y < 78) {
        const t = x / (W - 1); // 0 … 1.8 across the width: crosses the threshold and the knee
        r = g = b = 1.8 * t;
        g *= 0.9;
        b *= 0.6;
      }
      if (x >= 60 && x < 100 && y >= 40 && y < 43) {
        r = 1.15;
        g = 1.05;
        b = 0.7;
      }
      for (const [hx, hy, hr, hg, hb] of hot) {
        if (x === hx || x === hx! + 1) {
          if (y === hy || y === hy! + 1) {
            r = hr!;
            g = hg!;
            b = hb!;
          }
        }
      }
      rgb[i] = r;
      rgb[i + 1] = g;
      rgb[i + 2] = b;
    }
  }
  return { width: W, height: H, rgb };
}

/** What the recipe hashes, in order. */
export function bloomScript(): unknown[] {
  const s = resolveBloom({ ...DEFAULT_BLOOM, radius: 0.1 });
  const input = bloomInput();
  const levels = bloomLevels(W, H, s);
  const glow = bloomCpu(input, s, levels);
  const out = compositeCpu(input, glow, s.strength);
  return [levels, glow.width, glow.height, glow.rgb, out.rgb, BLOOM_PREFILTER_FS, BLOOM_DOWN_FS, BLOOM_UP_FS, bloomCompositeFs(false), bloomCompositeFs(true)];
}
