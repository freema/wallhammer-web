// A picture in a given list of colours. Every pixel takes the colour nearest to it, or, where it lies between two of
// the list, one of those two by the 8 × 8 ordered dither of `dither-fade.ts`, so that a stretch of pixels averages to
// the colour asked for. The pattern stands on the pixel grid: it does not move with what is drawn under it.
//
// How the pair is chosen. The nearest colour is one of the two. For every other colour of the list the point of the
// line between the two that lies nearest to the wanted colour is taken (at most half way), and the pair with the
// smallest error wins: the squared distance to that point plus `(1 − dither)` × the pair's own unrest, k (1 − k) × its
// squared length. So a low `dither` mixes only colours that are alike and only near the middle between them (thin
// dithered seams between flat areas), a high one mixes far ones too (smooth ramps, more noise). 0 never mixes; at 1 a
// trace of the unrest still counts, so of two pairs that fit alike the closer one is mixed. The pattern is laid from
// the lower to the higher place in the list, so it does not flip where the nearest of the two changes.
//
// Distances are weighted by how strongly the eye takes a channel (2 : 4 : 3), on display values (sRGB). Everything is
// written twice with the same arithmetic: here for the processor and as GLSL. Pure: no clock, no GPU.

import { DITHER_THRESHOLD_GLSL, ditherThreshold } from './dither-fade.ts';

/** The most colours a list may hold (the size of the shader's array). */
export const PALETTE_DITHER_CAPACITY = 64;

const WR = 2 / 9;
const WG = 4 / 9;
const WB = 3 / 9;

/** `u_paletteColors` for a list: a vec4 a colour (rgb in 0–1, display values), as many as the list holds. */
export function paletteDitherColors(colors: readonly (readonly [number, number, number])[]): Float32Array {
  const n = colors.length;
  if (n < 1 || n > PALETTE_DITHER_CAPACITY) throw new Error(`paletteDitherColors: ${n} colours, the list holds 1 to ${PALETTE_DITHER_CAPACITY}`);
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const c = colors[i]!;
    if (!c.every((v) => v >= 0 && v <= 1)) throw new Error(`paletteDitherColors: colour ${i} is not within 0–1`);
    out.set(c, i * 4);
    out[i * 4 + 3] = 1;
  }
  return out;
}

/**
 * The place in the list of the colour a pixel at (`x`, `y`) shows for the wanted colour `r`, `g`, `b`. `colors` as
 * `paletteDitherColors` lays them out; `dither` 0–1. The twin of `paletteDither` in the shader (which computes in
 * 32-bit floats, so a tie may fall the other way there).
 */
export function paletteDitherIndex(r: number, g: number, b: number, x: number, y: number, colors: Float32Array, dither: number): number {
  const n = colors.length / 4;
  let near = 0;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const dr = colors[i * 4]! - r;
    const dg = colors[i * 4 + 1]! - g;
    const db = colors[i * 4 + 2]! - b;
    const e = dr * dr * WR + dg * dg * WG + db * db * WB;
    if (e < best) {
      best = e;
      near = i;
    }
  }
  if (dither <= 0) return near;
  const nr = colors[near * 4]!;
  const ng = colors[near * 4 + 1]!;
  const nb = colors[near * 4 + 2]!;
  const unrest = Math.max(1 - dither, 0.02);
  let other = near;
  let share = 0;
  for (let i = 0; i < n; i++) {
    const vr = colors[i * 4]! - nr;
    const vg = colors[i * 4 + 1]! - ng;
    const vb = colors[i * 4 + 2]! - nb;
    const vv = vr * vr * WR + vg * vg * WG + vb * vb * WB;
    if (vv <= 0) continue;
    const k = Math.min(0.5, Math.max(0, ((r - nr) * vr * WR + (g - ng) * vg * WG + (b - nb) * vb * WB) / vv));
    const er = r - nr - vr * k;
    const eg = g - ng - vg * k;
    const eb = b - nb - vb * k;
    const e = er * er * WR + eg * eg * WG + eb * eb * WB + unrest * k * (1 - k) * vv;
    if (e < best) {
      best = e;
      other = i;
      share = k;
    }
  }
  if (other === near) return near;
  const lo = Math.min(near, other);
  const hi = Math.max(near, other);
  return ditherThreshold(x, y) < (other === hi ? share : 1 - share) ? hi : lo;
}

/**
 * GLSL (fragment shader, `highp`, needs nothing before it): `uniform vec4 u_paletteColors[64]`, `uniform int
 * u_paletteCount`, `uniform float u_paletteDither` and `vec3 paletteDither(vec3 c, vec2 frag)`, the colour of the list
 * a pixel shows for `c` (call with `gl_FragCoord.xy`). It walks the list twice per pixel, so its cost is pixels ×
 * colours: made for pictures of few pixels.
 */
export const PALETTE_DITHER_GLSL = /* glsl */ `uniform vec4 u_paletteColors[${PALETTE_DITHER_CAPACITY}];
uniform int u_paletteCount;
uniform float u_paletteDither; // 0: the nearest colour alone
${DITHER_THRESHOLD_GLSL}vec3 paletteDither(vec3 c, vec2 frag) {
  const vec3 W = vec3(2.0, 4.0, 3.0) / 9.0;
  int near = 0;
  float best = 1e9;
  for (int i = 0; i < u_paletteCount; i++) {
    vec3 d = u_paletteColors[i].rgb - c;
    float e = dot(d * d, W);
    if (e < best) { best = e; near = i; }
  }
  vec3 a = u_paletteColors[near].rgb;
  if (u_paletteDither <= 0.0) return a;
  float unrest = max(1.0 - u_paletteDither, 0.02);
  int other = near;
  float share = 0.0;
  vec3 w = c - a;
  for (int i = 0; i < u_paletteCount; i++) {
    vec3 v = u_paletteColors[i].rgb - a;
    float vv = dot(v * v, W);
    if (vv <= 0.0) continue;
    float k = clamp(dot(w * v, W) / vv, 0.0, 0.5);
    vec3 r = w - v * k;
    float e = dot(r * r, W) + unrest * k * (1.0 - k) * vv;
    if (e < best) { best = e; other = i; share = k; }
  }
  if (other == near) return a;
  bool up = other > near;
  bool high = ditherThreshold(frag) < (up ? share : 1.0 - share);
  return high == up ? u_paletteColors[other].rgb : a;
}
`;
