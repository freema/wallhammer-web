// Shaders of bloom (bloom.ts), written from the tables of bloom-plan.ts so the graphics card and the processor twin
// use the same taps and weights. Every program runs over a full-screen triangle (`FULLSCREEN_VS` of gpu) and finds
// its texel from `gl_FragCoord`.

import { GRADE_GLSL, GRADE_UNIFORMS_GLSL } from '../gpu/index.ts';
import { BLOOM_INPUT_MAX, DOWN_BOXES, DOWN_TAPS, LUMA, UP_TAPS } from './bloom-plan.ts';

const num = (v: number): string => (Number.isInteger(v) ? v.toFixed(1) : String(v));

const HEAD = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
`;

/** Statements that read the 13 taps of `u_src` round `uv` into `t0` … `t12` (offsets in texels `u_srcTexel`). */
const DOWN_READS = DOWN_TAPS.map((t, i) => `  vec3 t${i} = texture(u_src, uv + vec2(${num(t.x)}, ${num(t.y)}) * u_srcTexel).rgb;`).join('\n');

/**
 * The first level: the 13-tap filter over the picture, every box cut by the soft threshold and weighted by
 * 1 / (1 + its luminance) (Karis), so a single bright pixel moving by one texel does not make the glow flicker.
 * Every tap is taken in as `bloomCpu` does: NaN as 0, then clamped to 0 – `BLOOM_INPUT_MAX` (so +∞ is the maximum
 * and −∞ is 0), so one broken pixel cannot spread through the chain. `u_cut`: threshold, knee, 1 / (2 knee) (0 for a
 * hard cut).
 */
export const BLOOM_PREFILTER_FS = /* glsl */ `${HEAD}uniform sampler2D u_src;
uniform vec2 u_srcTexel;
uniform vec2 u_dstSize;
uniform vec3 u_cut;
out vec4 o_color;
vec3 cut(vec3 c) {
  float b = max(c.r, max(c.g, c.b));
  float d = b - u_cut.x;
  float s = d <= 0.0 ? 0.0 : d < u_cut.y ? d * d * u_cut.z : d - 0.5 * u_cut.y;
  return b > 0.0 ? c * (s / b) : vec3(0.0);
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_dstSize;
${DOWN_READS}
${DOWN_TAPS.map((_, i) => `  t${i} = clamp(mix(t${i}, vec3(0.0), isnan(t${i})), 0.0, ${num(BLOOM_INPUT_MAX)});`).join('\n')}
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
${DOWN_BOXES.map((b, i) => `  vec3 b${i} = cut((t${b.taps[0]} + t${b.taps[1]} + t${b.taps[2]} + t${b.taps[3]}) * 0.25);
  float w${i} = ${num(b.w)} / (1.0 + dot(b${i}, vec3(${LUMA.map(num).join(', ')})));
  sum += b${i} * w${i};
  wsum += w${i};`).join('\n')}
  o_color = vec4(sum / wsum, 1.0);
}`;

/** A level from the one before it, with the 13-tap filter. */
export const BLOOM_DOWN_FS = /* glsl */ `${HEAD}uniform sampler2D u_src;
uniform vec2 u_srcTexel;
uniform vec2 u_dstSize;
out vec4 o_color;
void main() {
  vec2 uv = gl_FragCoord.xy / u_dstSize;
${DOWN_READS}
  vec3 c = ${DOWN_TAPS.map((t, i) => `t${i} * ${num(t.w)}`).join(' + ')};
  o_color = vec4(c, 1.0);
}`;

/** `vec3 tent(sampler2D s, vec2 uv, vec2 texel)`: the 3 × 3 tent of the upsampling filter. */
const TENT_GLSL = /* glsl */ `vec3 tent(sampler2D s, vec2 uv, vec2 texel) {
  vec3 c = vec3(0.0);
${UP_TAPS.map((t) => `  c += texture(s, uv + vec2(${num(t.x)}, ${num(t.y)}) * texel).rgb * ${num(t.w)};`).join('\n')}
  return c;
}
`;

/** A level on the way back up: the level of the same size (`u_add`) plus the tent of the smaller one (`u_src`). */
export const BLOOM_UP_FS = /* glsl */ `${HEAD}uniform sampler2D u_src;
uniform sampler2D u_add;
uniform vec2 u_srcTexel;
uniform vec2 u_dstSize;
out vec4 o_color;
${TENT_GLSL}void main() {
  vec2 uv = gl_FragCoord.xy / u_dstSize;
  o_color = vec4(texture(u_add, uv).rgb + tent(u_src, uv, u_srcTexel), 1.0);
}`;

/**
 * The copy to the canvas with the glow (a `PresentPass` of gpu): the resolved picture (`u_src`, unit 0, one texel per
 * pixel) plus `u_bloomMix.x` × the tent of the first level (`u_bloom`, unit 1), with the grade when `graded`, clamped
 * to 0–1. `u_bloomMix.yz`: 1 / the drawing surface's size; `u_bloomTexel`: 1 / the first level's size.
 */
export function bloomCompositeFs(graded: boolean): string {
  return /* glsl */ `${HEAD}uniform sampler2D u_src;
uniform sampler2D u_bloom;
uniform vec3 u_bloomMix;
uniform vec2 u_bloomTexel;
${graded ? GRADE_UNIFORMS_GLSL : ''}out vec4 o_color;
${TENT_GLSL}void main() {
  vec3 c = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb;
  c += u_bloomMix.x * tent(u_bloom, gl_FragCoord.xy * u_bloomMix.yz, u_bloomTexel);
${graded ? `  c *= u_gradeLift.w;\n${GRADE_GLSL}` : ''}  o_color = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
}

/**
 * The `emission` include of the renderer with bloom on a half-float main target: `vec3 emission(vec3 c)` returns `c`
 * (not below 0). A material adds it to the display colour it writes, after `toDisplay` and the fog, to take a pixel
 * past white so that it glows.
 */
export const EMISSION_GLSL = /* glsl */ `// Light a surface gives off past white (bloom): add emission(c) to the display colour, after toDisplay and the fog.
vec3 emission(vec3 c) { return max(c, vec3(0.0)); }
`;

/** The `emission` include without bloom (or without a half-float main target): nothing is added. */
export const EMISSION_OFF_GLSL = /* glsl */ `// Light a surface gives off past white: nothing without bloom.
vec3 emission(vec3 c) { return vec3(0.0); }
`;
