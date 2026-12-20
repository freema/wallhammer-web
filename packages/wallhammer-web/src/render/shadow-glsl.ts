// Shadow map pass: depth only, seen from the directional light.

import { TEXTURE_UNITS } from '../base/texture-units.ts';
import { shaderHeader } from './glsl.ts';

export const DEPTH_VS = /* glsl */ `${shaderHeader()}
uniform mat4 u_lightRender;
in vec3 a_pos;
void main() {
  gl_Position = u_lightRender * vec4(a_pos, 1.0);
}`;

export const DEPTH_FS = /* glsl */ `#version 300 es
precision highp float;
void main() {}`;

// --- Shadow areas -----------------------------------------------------------------------------------------------------
// The shadow modes other than the default one (`RendererOptions.shadows`) keep one or several square areas of the
// light's plane in the shadow map, each fixed to the world's texel grid and redrawn only when it moves. What follows is
// their part of the program header: `#define WH_SHADOW_AREAS n`, the members at the end of the Frame block and the
// lookup functions. `sunVisibility` of `<lighting>` calls `whShadow` when the define is there.

/** The most areas one shadow map holds (a 2 × 2 grid of parts). */
export const SHADOW_AREAS_MAX = 4;

/**
 * Texture unit of the light horizon texture (`Renderer.shadowHorizon`), far above the units layers bind
 * (`TEXTURE_UNITS.shadowHorizon` of base).
 */
export const SHADOW_HORIZON_UNIT = TEXTURE_UNITS.shadowHorizon;

/**
 * Texture unit of the shadow map of the light direction before the last step, read while an area fades from it
 * (`ShadowOptions.lightFadeS`; `TEXTURE_UNITS.shadowMapPrev` of base).
 */
export const SHADOW_PREV_UNIT = TEXTURE_UNITS.shadowMapPrev;

/** Floats the shadow areas add to the end of the Frame block; `fade`: with the members of the light fade. */
export function shadowAreaFloats(areas: number, fade = false): number {
  return areas * 24 + 20 + (fade ? areas * 20 : 0);
}

/** Members the light fade adds after those of the shadow areas (`ShadowOptions.lightFadeS`). */
function shadowFadeMembers(areas: number): string {
  return /* glsl */ `  mat4 u_shadowPrevArea[${areas}];  // u_shadowArea of the light direction before the area's last step
  vec4 u_shadowPrevPart[${areas}];  // u_shadowPart of that direction's map; u_shadowReach[i].w is its share in the blend (0: no fade)
`;
}

/**
 * Members the shadow areas add to the end of the Frame block, in upload order; `fade`: with those of the light fade,
 * whose weight is `u_shadowReach[i].w`.
 */
export function shadowAreaMembers(areas: number, fade = false): string {
  return shadowAreaMembersBase(areas) + (fade ? shadowFadeMembers(areas) : '');
}

function shadowAreaMembersBase(areas: number): string {
  return /* glsl */ `  mat4 u_shadowArea[${areas}];   // render space to an area: xy 0–1 across the area, z depth 0–1 from the light
  vec4 u_shadowPart[${areas}];   // xy where the area starts in the map (uv), z its share of the map edge, w filter radius (uv)
  vec4 u_shadowReach[${areas}];  // x reach from the focus (m), y 1 / width of the blend band (1/m), z metres per texel
  vec4 u_shadowFocus;       // xy the focus in the light's plane (along u_shadowRight and u_shadowUp)
  vec4 u_shadowRight;       // xyz the light plane's first axis
  vec4 u_shadowUp;          // xyz the light plane's second axis
  vec4 u_shadowHorizon;     // light horizon texture: uv = xz * zw + xy
  vec4 u_shadowHorizonY;    // x height of code 0, y height span of the codes, z 1 / blend height, w 1 when a texture is set
`;
}

const AREAS_HEAD = /* glsl */ `
uniform highp sampler2D u_shadowHorizonMap;
`;

const AREA_SOFT = /* glsl */ `
// Share of the light that reaches a point according to area i of the map: 0 shadow, 1 lit.
float whShadowArea(sampler2DShadow map, int i, vec3 worldPos, vec3 n, float normalOffsetTexels) {
  vec4 part = u_shadowPart[i];
  vec3 p = worldPos + n * (u_shadowReach[i].z * normalOffsetTexels);
  vec3 s = (u_shadowArea[i] * vec4(p, 1.0)).xyz;
  if (s.z >= 1.0) return 1.0;
#if WH_SHADOW_AREAS == 1
  // A single area fills the map and wraps around in it; the map repeats, so the filter may cross the seam.
  vec2 uv = s.xy + part.xy;
#else
  // Keep the filter inside this area's part of the map.
  float edge = (1.5 * part.w + u_view.w) / part.z;
  vec2 uv = part.xy + clamp(s.xy, vec2(edge), vec2(1.0 - edge)) * part.z;
#endif
  float sum = 0.0;
  // 4 × 4 queries, each bilinearly compares four texels by itself.
  for (int j = 0; j < 4; j++) {
    for (int k = 0; k < 4; k++) {
      vec2 o = (vec2(float(k), float(j)) - 1.5) * part.w;
      sum += texture(map, vec3(uv + o, s.z));
    }
  }
  return sum * (1.0 / 16.0);
}
`;

const AREAS_FAR = /* glsl */ `
// Beyond the reach of the map: what the material knows itself (baked, 1 = lit) times the scene's light horizon, a
// coarse texture of the height below which a point is hidden from the light. Without that texture just baked.
float whShadowFar(vec3 worldPos, float baked) {
  vec4 y = u_shadowHorizonY;
  if (y.w <= 0.0) return baked;
  vec2 uv = worldPos.xz * u_shadowHorizon.zw + u_shadowHorizon.xy;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) return baked;
  vec2 e = textureLod(u_shadowHorizonMap, uv, 0.0).rg;
  // Code 0: nothing stands between this place and the light, whatever the height of the point (it may lie a little
  // below the lowest height the texture can state).
  if (e.r + e.g <= 0.0) return baked;
  float top =y.x + (e.r * 65280.0 + e.g * 255.0) * (1.0 / 65535.0) * y.y;
  // Lit from the horizon up, fully hidden one blend height below it.
  float t = clamp((worldPos.y - top) * y.z + 1.0, 0.0, 1.0);
  return baked * t * t * (3.0 - 2.0 * t);
}
`;

const AREA_SHARP = /* glsl */ `
// whShadowArea with a hard edge: one depth comparison at the centre of the map texel under the point, no softening.
float whShadowAreaSharp(sampler2DShadow map, int i, vec3 worldPos, vec3 n, float normalOffsetTexels) {
  vec4 part = u_shadowPart[i];
  vec3 p = worldPos + n * (u_shadowReach[i].z * normalOffsetTexels);
  vec3 s = (u_shadowArea[i] * vec4(p, 1.0)).xyz;
  if (s.z >= 1.0) return 1.0;
#if WH_SHADOW_AREAS == 1
  vec2 uv = s.xy + part.xy;
#else
  float edge = u_view.w / part.z;
  vec2 uv = part.xy + clamp(s.xy, vec2(edge), vec2(1.0 - edge)) * part.z;
#endif
  uv = (floor(uv / u_view.w) + 0.5) * u_view.w;
  return texture(map, vec3(uv, s.z));
}
`;

const AREAS_CHOICE = /* glsl */ `
// Share of the light that reaches a point, 0–1. The finest area whose reach around the focus holds the point answers;
// in the outer band of its reach it blends into the next area, the last one into the far term. The reach is measured
// from the focus of the frame, not from where the area happens to lie, so nothing jumps when an area moves.
float whShadow(sampler2DShadow map, vec3 worldPos, vec3 n, float normalOffsetTexels, float baked) {
  vec2 lp = vec2(dot(u_shadowRight.xyz, worldPos), dot(u_shadowUp.xyz, worldPos)) - u_shadowFocus.xy;
  float d = max(abs(lp.x), abs(lp.y));
  for (int i = 0; i < WH_SHADOW_AREAS; i++) {
    vec4 reach = u_shadowReach[i];
    if (d >= reach.x) continue;
    float lit = whShadowArea(map, i, worldPos, n, normalOffsetTexels);
    // 0 well inside the reach, 1 at its end.
    float t = clamp(1.0 - (reach.x - d) * reach.y, 0.0, 1.0);
    if (t <= 0.0) return lit;
    t = t * t * (3.0 - 2.0 * t);
    float next;
#if WH_SHADOW_AREAS > 1
    // The index stays inside the arrays also in the branch that is never taken (a compiler may unroll the loop).
    if (i + 1 < WH_SHADOW_AREAS) next = whShadowArea(map, min(i + 1, WH_SHADOW_AREAS - 1), worldPos, n, normalOffsetTexels);
    else
#endif
    next = whShadowFar(worldPos, baked);
    return mix(lit, next, t);
  }
  return whShadowFar(worldPos, baked);
}

// whShadow with a hard edge: the same choice and blending of areas, each area asked by whShadowAreaSharp.
float whShadowSharp(sampler2DShadow map, vec3 worldPos, vec3 n, float normalOffsetTexels, float baked) {
  vec2 lp = vec2(dot(u_shadowRight.xyz, worldPos), dot(u_shadowUp.xyz, worldPos)) - u_shadowFocus.xy;
  float d = max(abs(lp.x), abs(lp.y));
  for (int i = 0; i < WH_SHADOW_AREAS; i++) {
    vec4 reach = u_shadowReach[i];
    if (d >= reach.x) continue;
    float lit = whShadowAreaSharp(map, i, worldPos, n, normalOffsetTexels);
    float t = clamp(1.0 - (reach.x - d) * reach.y, 0.0, 1.0);
    if (t <= 0.0) return lit;
    t = t * t * (3.0 - 2.0 * t);
    float next;
#if WH_SHADOW_AREAS > 1
    if (i + 1 < WH_SHADOW_AREAS) next = whShadowAreaSharp(map, min(i + 1, WH_SHADOW_AREAS - 1), worldPos, n, normalOffsetTexels);
    else
#endif
    next = whShadowFar(worldPos, baked);
    return mix(lit, next, t);
  }
  return whShadowFar(worldPos, baked);
}
`;

/** Lookup functions of the shadow areas; follows the header (the Frame block) in every program of such a mode. */
export const SHADOW_AREAS_GLSL = AREAS_HEAD + AREA_SOFT + AREAS_FAR + AREA_SHARP + AREAS_CHOICE;

// --- Light fade -------------------------------------------------------------------------------------------------------
// With `ShadowOptions.lightFadeS` an area that takes a new light direction keeps the map of the direction before in a
// second depth texture and blends from it to the new one. The two area lookups below replace those above: outside a
// fade (`u_shadowReach[i].w` is 0) they make the same one lookup, in a fade a second one in the map before, with that
// map's own matrix and part. A point the map before does not hold (the area moved on since) takes the new map alone.

const FADE_HEAD = /* glsl */ `
uniform highp sampler2DShadow u_shadowPrevMap;

// The 4 × 4 filtered lookup of an area at s (xy 0–1 across the area, z depth from the light) in its part of a map.
float whShadowTaps(sampler2DShadow map, vec4 part, vec3 s) {
  if (s.z >= 1.0) return 1.0;
#if WH_SHADOW_AREAS == 1
  vec2 uv = s.xy + part.xy;
#else
  float edge = (1.5 * part.w + u_view.w) / part.z;
  vec2 uv = part.xy + clamp(s.xy, vec2(edge), vec2(1.0 - edge)) * part.z;
#endif
  float sum = 0.0;
  for (int j = 0; j < 4; j++) {
    for (int k = 0; k < 4; k++) {
      vec2 o = (vec2(float(k), float(j)) - 1.5) * part.w;
      sum += texture(map, vec3(uv + o, s.z));
    }
  }
  return sum * (1.0 / 16.0);
}

// One comparison at the centre of the map texel under s.
float whShadowTap(sampler2DShadow map, vec4 part, vec3 s) {
  if (s.z >= 1.0) return 1.0;
#if WH_SHADOW_AREAS == 1
  vec2 uv = s.xy + part.xy;
#else
  float edge = u_view.w / part.z;
  vec2 uv = part.xy + clamp(s.xy, vec2(edge), vec2(1.0 - edge)) * part.z;
#endif
  uv = (floor(uv / u_view.w) + 0.5) * u_view.w;
  return texture(map, vec3(uv, s.z));
}

// Share of the light that reaches a point according to area i: its map, and in a fade the map of the light direction
// before, by the weight of that one.
float whShadowArea(sampler2DShadow map, int i, vec3 worldPos, vec3 n, float normalOffsetTexels) {
  vec4 p = vec4(worldPos + n * (u_shadowReach[i].z * normalOffsetTexels), 1.0);
  float lit = whShadowTaps(map, u_shadowPart[i], (u_shadowArea[i] * p).xyz);
  float before = u_shadowReach[i].w;
  if (before > 0.0) {
    vec3 q = (u_shadowPrevArea[i] * p).xyz;
    if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) lit = mix(lit, whShadowTaps(u_shadowPrevMap, u_shadowPrevPart[i], q), before);
  }
  return lit;
}
`;

const FADE_SHARP = /* glsl */ `
// whShadowArea with a hard edge: one depth comparison per map, no softening.
float whShadowAreaSharp(sampler2DShadow map, int i, vec3 worldPos, vec3 n, float normalOffsetTexels) {
  vec4 p = vec4(worldPos + n * (u_shadowReach[i].z * normalOffsetTexels), 1.0);
  float lit = whShadowTap(map, u_shadowPart[i], (u_shadowArea[i] * p).xyz);
  float before = u_shadowReach[i].w;
  if (before > 0.0) {
    vec3 q = (u_shadowPrevArea[i] * p).xyz;
    if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) lit = mix(lit, whShadowTap(u_shadowPrevMap, u_shadowPrevPart[i], q), before);
  }
  return lit;
}
`;

/** `SHADOW_AREAS_GLSL` with the light fade: the lookup functions of a renderer made with `ShadowOptions.lightFadeS`. */
export const SHADOW_AREAS_FADE_GLSL = AREAS_HEAD + FADE_HEAD + AREAS_FAR + FADE_SHARP + AREAS_CHOICE;
