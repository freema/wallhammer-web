// A screen-door dither for things that come and go: a form that comes in and one that goes out draw the same pixel
// pattern from opposite sides, so at every share each pixel shows exactly one of them. No blending, no sorting: the
// depth buffer, the shadow pass and unsorted drawing work as for opaque things.
//
// The pattern is the 8 × 8 ordered (Bayer) matrix on the pixel grid (`gl_FragCoord`): over every 8 × 8 tile a share
// k / 64 keeps exactly k pixels, and a pixel kept at one share stays kept at every higher one. Two numbers decide a
// fragment:
//
// - The fade of a whole draw (`u_whFade`, set per draw): x the threshold t, y the side (1 = coming in: kept where the
//   pattern lies below t; 0 = going out: kept where it lies at or above t), z 1 to use the fixed threshold 0.5 in
//   place of the pattern (a hard switch half way, for a shadow map that is refitted every frame). A uniform that is
//   never set is zero: everything is kept.
// - A band in distance (`u_whFadeBand`, per draw; `u_whFadeEye`, the eye): a form that comes in over the distances
//   x … x + 1/y and goes out over z … z + 1/w. The share is taken in the vertex shader from one point per object (the
//   instance's place, so every pixel of one copy follows the same share) and handed on flat. A slope of 0 means no
//   ramp on that side. Two forms that meet at one threshold get the same ramp, one as its out side and one as its
//   in side, and so complementary pixels.
//
// Everything here exists as TypeScript and, with the same names and arithmetic, as GLSL. Pure: no clock, no GPU.

/** Side of a fade: a form that comes in keeps the pixels below the threshold, one that goes out those at or above. */
export type DitherSide = 'in' | 'out';

/** The 8 × 8 ordered dither at a pixel: (k + 0.5) / 64 for the matrix entry k (0–63) at (x mod 8, y mod 8). */
export function ditherThreshold(x: number, y: number): number {
  const px = Math.floor(x) & 7;
  const py = Math.floor(y) & 7;
  const d = px ^ py;
  const v = ((d & 1) << 5) | ((py & 1) << 4) | ((d & 2) << 2) | ((py & 2) << 1) | ((d & 4) >> 1) | ((py & 4) >> 2);
  return (v + 0.5) / 64;
}

/** Whether a pixel with dither threshold `h` is kept by a fade at share `t` from `side` (`step`: threshold 0.5). */
export function ditherKept(h: number, t: number, side: DitherSide, step = false): boolean {
  const k = step ? 0.5 : h;
  return (k >= t) !== (side === 'in');
}

/** `u_whFade` of a fade: [t, 1 for 'in', 1 for a step, 0]. [0, 0, 0, 0] keeps everything. */
export function ditherFadeUniform(t: number, side: DitherSide, step = false): [number, number, number, number] {
  return [t, side === 'in' ? 1 : 0, step ? 1 : 0, 0];
}

/**
 * The two ramps of a band at a distance: [share of the in side, share of the out side]. `band` is `u_whFadeBand`
 * ([in start, in slope, out start, out slope]); a slope of 0 gives 1 on the in side and 0 on the out side.
 */
export function ditherBandAt(d: number, band: readonly [number, number, number, number]): [number, number] {
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
  return [band[1] > 0 ? clamp01((d - band[0]) * band[1]) : 1, band[3] > 0 ? clamp01((d - band[2]) * band[3]) : 0];
}

/** Whether a pixel with threshold `h` is kept by a band's ramps (`ditherBandAt`): below the in share, at or above the out share. */
export function ditherBandKept(h: number, ramps: readonly [number, number]): boolean {
  return h < ramps[0] && h >= ramps[1];
}

/** GLSL (any stage): `float ditherThreshold(vec2 frag)`, the 8 × 8 ordered dither at a fragment (`gl_FragCoord.xy`). */
export const DITHER_THRESHOLD_GLSL = /* glsl */ `float ditherThreshold(vec2 frag) {
  uvec2 p = uvec2(frag) & 7u;
  uint d = p.x ^ p.y;
  uint v = ((d & 1u) << 5) | ((p.y & 1u) << 4) | ((d & 2u) << 2) | ((p.y & 2u) << 1) | ((d & 4u) >> 1) | ((p.y & 4u) >> 2);
  return (float(v) + 0.5) / 64.0;
}
`;

/**
 * GLSL (any stage, needs nothing before it): `float ditherThreshold(vec2 frag)`, `uniform vec4 u_whFade` and
 * `bool ditherFadeKept(vec2 frag)`, the fade of the whole draw at a fragment (call with `gl_FragCoord.xy`), and
 * `float ditherFadeCover()`, the share of the draw that is shown (1 when it is not fading; for a material that grows
 * its objects in place of the dither, in its vertex shader). `void ditherFade()` discards what the fade leaves out.
 */
export const DITHER_FADE_GLSL = /* glsl */ `
uniform vec4 u_whFade; // x threshold, y 1 = coming in, z 1 = fixed threshold 0.5 (a step), w unused
${DITHER_THRESHOLD_GLSL}float ditherFadeCover() {
  return u_whFade.y > 0.5 ? u_whFade.x : 1.0 - u_whFade.x;
}
bool ditherFadeKept(vec2 frag) {
  float h = u_whFade.z > 0.5 ? 0.5 : ditherThreshold(frag);
  return (h >= u_whFade.x) != (u_whFade.y > 0.5);
}
`;

/** Fragment shader part with `DITHER_FADE_GLSL`: `void ditherFade()` discards the fragments the draw's fade leaves out. */
export const DITHER_FADE_FS_GLSL = /* glsl */ `${DITHER_FADE_GLSL}
void ditherFade() {
  if (!ditherFadeKept(gl_FragCoord.xy)) discard;
}
`;

/**
 * Vertex shader part of the band in distance: `uniform vec4 u_whFadeBand`, `uniform vec3 u_whFadeEye` (render space),
 * `flat out vec2 v_whFadeBand` and `void ditherBandAt(vec3 p)`, which every vertex shader that includes it must call
 * with one point per object in render space (an instance's base point: every vertex of a copy then hands on the same
 * shares). For a mesh that is not instanced, any point: its draws come with the band switched off.
 */
export const DITHER_BAND_VS_GLSL = /* glsl */ `
uniform vec4 u_whFadeBand; // x in start, y in slope (1/m, 0 = no in ramp), z out start, w out slope (0 = none)
uniform vec3 u_whFadeEye;
flat out vec2 v_whFadeBand;
void ditherBandAt(vec3 p) {
  float d = distance(p, u_whFadeEye);
  v_whFadeBand = vec2(
    u_whFadeBand.y > 0.0 ? clamp((d - u_whFadeBand.x) * u_whFadeBand.y, 0.0, 1.0) : 1.0,
    u_whFadeBand.w > 0.0 ? clamp((d - u_whFadeBand.z) * u_whFadeBand.w, 0.0, 1.0) : 0.0);
}
`;

/**
 * Fragment shader part with `DITHER_FADE_GLSL` and the band (`flat in vec2 v_whFadeBand`, from `DITHER_BAND_VS_GLSL`):
 * `bool ditherBandKept(vec2 frag)` and `void ditherFadeBand()`, which discards what the draw's fade or the band
 * leaves out.
 */
export const DITHER_BAND_FS_GLSL = /* glsl */ `${DITHER_FADE_GLSL}
flat in vec2 v_whFadeBand;
bool ditherBandKept(vec2 frag) {
  float h = u_whFade.z > 0.5 ? 0.5 : ditherThreshold(frag);
  return h < v_whFadeBand.x && h >= v_whFadeBand.y;
}
void ditherFadeBand() {
  if (!ditherFadeKept(gl_FragCoord.xy) || !ditherBandKept(gl_FragCoord.xy)) discard;
}
`;

/** The depth fragment shader of a shadow pass with the draw's fade (a vertex shader of its own, no band). */
export const DITHER_FADE_DEPTH_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${DITHER_FADE_FS_GLSL}
void main() {
  ditherFade();
}`;

/** The depth fragment shader of a shadow pass with the draw's fade and the band (the vertex shader calls `ditherBandAt`). */
export const DITHER_BAND_DEPTH_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${DITHER_BAND_FS_GLSL}
void main() {
  ditherFadeBand();
}`;
