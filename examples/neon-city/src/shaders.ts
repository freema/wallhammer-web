// Materials of the neon city on its planet. Cell data are relative to the cell origin; programs add `u_cellOffset`
// (cell origin − render origin), so the GPU sees small numbers. The renderer runs with `radialUp`: `localUp`,
// `localHeight` and `localFrame` give the planet's up, and `u_upCenter` its centre in render space. Patterns fixed to
// the city (windows, streets, puddles) are taken from plane metres (`planeOf`): the block metres of the face of the
// cube a point lies on, the same coordinates the block generator wrote (layout.ts). They come from the direction of
// the point from the planet's centre, so they stay put when the render origin moves.
//
// Every fragment keeps its lit part and its emissive part apart: `lit` goes through the engine's output curve
// (`toDisplay`) and the city's fog, `emis` is added after that, unclamped, attenuated only by the fog in front of it
// and scaled by `u_glow.x`. Emissive values are meant to exceed 1 (windows about 1, neon 2–4, lamps and car lights
// 3–6): with a bloom pass over a float target they spill; without it the target clips them. `cityOut` is the one place
// that sums the two parts (see BLOOM in main.ts).

import type { MaterialDesc } from 'wallhammer-web/base';
import { DITHER_BAND_DEPTH_FS, DITHER_BAND_FS_GLSL, DITHER_BAND_VS_GLSL, DITHER_FADE_DEPTH_FS, DITHER_FADE_FS_GLSL } from 'wallhammer-web/core';
import { SPHERE_PATCH_ATTRIBS, SPHERE_PATCH_GLSL } from 'wallhammer-web/gen-core';
import { CRAFT_ATTRIBS, PLUME_ATTRIBS } from './craft.ts';
import { BEAM_TILT, CAR_BLOB_M, CITY_ATTRIBS, GLOW_ATTRIBS, GLOW_GROW_M, SIGN_ATTRIBS } from './geometry.ts';
import { PLANE_FACE_M } from './layout.ts';
import { fontGlsl } from './glyphs.ts';
import { lineKeyGlsl } from './lanes.ts';
import { LAMP_ON_DEG, SUN_GLSL } from './sun.ts';

/**
 * The far light map as the ground shows it: `gain · v / (1 + knee · v)` of the decoded linear light `v` (cell.ts
 * `blockLight`), plus `fill · √v` so the dim districts never go black. Chosen in pass 5 from down views of the same ground from 13 km (the built forms) and from orbit (the
 * map alone), so the mean of a district holds across the levels; the knee keeps the strongest centres over the bloom's
 * threshold without blowing them into white blots.
 */
const LIGHT_MAP_GAIN = 0.3;
const LIGHT_MAP_KNEE = 0.12;
const LIGHT_MAP_FILL = 0.13;

/** Uniforms every city material reads (set on the streamed world and on the sky layer each frame). */
const CITY_UNIFORMS = /* glsl */ `
uniform vec3 u_eye;       // eye in render space
uniform vec4 u_glow;      // x emissive gain, y light pollution 0–1, z rain streaks on glass 0–1, w unused
uniform vec4 u_cityFog;   // rgb fog colour (screen space), w density per metre
uniform float u_showLevels;
uniform float u_cellLevel;
uniform vec4 u_flash;      // x lightning as the eye's air feels it (0–1); yzw the strike's direction from the centre times its flash
uniform vec2 u_carClock;   // x the clock modulo 64 s, y the whole periods (cars of the lanes and of the streets)
uniform vec4 u_anim;      // x the clock modulo 3600 s, y the whole hours: every other animation (bounded float phases)
uniform vec4 u_sun;       // xyz the unit direction to the sun in the world (the true one, also at night), w the day at the eye
`;

/** Shared functions: periodic noise, the neon palette (equal to `neonRgb` of blocks.ts), the city's fog. */
const CITY_COMMON = /* glsl */ `
// The faces of the cube (gen-core CUBE_FACE_AXES): grid axes u, v and the outward axis.
const vec3 FACE_U[6] = vec3[6](vec3(0, 1, 0), vec3(0, 0, 1), vec3(0, 0, 1), vec3(1, 0, 0), vec3(1, 0, 0), vec3(0, 1, 0));
const vec3 FACE_V[6] = vec3[6](vec3(0, 0, 1), vec3(0, 1, 0), vec3(1, 0, 0), vec3(0, 0, 1), vec3(0, 1, 0), vec3(1, 0, 0));
const vec3 FACE_N[6] = vec3[6](vec3(1, 0, 0), vec3(-1, 0, 0), vec3(0, 1, 0), vec3(0, -1, 0), vec3(0, 0, 1), vec3(0, 0, -1));
// The face a direction points at (the first of x, y, z among equals), as cubeFaceOf.
int faceOf(vec3 d) {
  vec3 a = abs(d);
  return a.x >= a.y && a.x >= a.z ? (d.x >= 0.0 ? 0 : 1) : a.y >= a.z ? (d.y >= 0.0 ? 2 : 3) : (d.z >= 0.0 ? 4 : 5);
}
// Plane metres of a render-space point on a given face: x along the face's v (the blocks' x), y the height above the
// sphere, z along u. The equal-angle warp is undone with atan, as cubeFaceCoords does.
vec3 planeOf(vec3 world, int face) {
  vec3 d = world - u_upCenter.xyz;
  float a = dot(d, FACE_N[face]);
  float su = atan(dot(d, FACE_U[face]) / a) * 1.2732395447;
  float sv = atan(dot(d, FACE_V[face]) / a) * 1.2732395447;
  return vec3((sv + 1.0) * ${(PLANE_FACE_M / 2).toFixed(1)}, localHeight(world), (su + 1.0) * ${(PLANE_FACE_M / 2).toFixed(1)});
}
// The render-space point the shading functions measure their footprint at (detailVisibleAt).
vec3 g_world;
${SUN_GLSL}
// The sun of the place being shaded (sunHere, called first in every main): its height in degrees, the day 0–1 and
// the dusk 0–1. At the release's night every preset has the sun 22° or more under its horizon: g_day and g_dusk
// are then exactly 0 and every day term below drops out (mix(a, b, 0) is a).
float g_sunEl;
float g_day;
float g_dusk;
void sunHere(vec3 w) {
  g_sunEl = sunElevation(w);
  g_day = dayShare(g_sunEl);
  g_dusk = duskShare(g_sunEl) * smoothstep(-9.0, -2.0, g_sunEl);
}
// Daylight under the deck: the overcast sky as a soft dome (faces turned up lightest, walls less, faces turned down
// least) and the sun through the cloud as a small soft share, warm when low, that the shadow map cuts (vis: under an
// overcast sky only a faint contact shadow, under a low sun a longer one).
vec3 dayLightOn(vec3 n, vec3 w, float vis) {
  vec3 up = localUp(w);
  float nu = dot(n, up);
  float s = sin(radians(g_sunEl));
  float sky = smoothstep(-0.12, 0.3, s);
  vec3 skyC = mix(vec3(0.62, 0.56, 0.64), vec3(0.9, 0.91, 0.93), smoothstep(0.02, 0.3, s));
  vec3 l = skyC * sky * (0.8 + 0.3 * nu);
  float ndl = max(dot(n, u_sun.xyz), 0.0);
  l += mix(vec3(1.2, 0.72, 0.45), vec3(0.95, 0.9, 0.82), smoothstep(0.05, 0.4, s)) * ndl * 0.3 * mix(0.35, 1.0, vis) * smoothstep(-0.02, 0.1, s);
  return l;
}
// The sky a wall sees by day: less of it low in the canyon between the towers, all of it near the top of its tier
// (a cheap stand-in for occlusion; h the height on the wall, top the tier's top).
float dayCanyon(float h, float top) {
  return mix(0.55, 1.0, smoothstep(0.0, clamp(top * 0.7, 10.0, 180.0), h));
}
// The low sun under the deck's edge: a warm light along the horizon that reaches the upper floors of the walls
// turned toward it (the streets lie in the shade of the blocks between); none once the sun is well under.
vec3 duskLight(vec3 n, vec3 w, float aboveM) {
  if (g_dusk <= 0.0) return vec3(0.0);
  vec3 up = localUp(w);
  vec3 sh = u_sun.xyz - up * dot(u_sun.xyz, up);
  float l = length(sh);
  if (l < 1e-4) return vec3(0.0);
  float face = max(dot(n, sh / l), 0.0);
  return vec3(1.0, 0.56, 0.32) * 1.35 * g_dusk * smoothstep(-3.0, 0.5, g_sunEl) * face * smoothstep(15.0, 260.0, aboveM);
}
float pnoise(vec2 p, int mask, uint seed) {
  vec2 f = floor(p);
  ivec2 i = ivec2(f);
  vec2 t = p - f;
  t = t * t * (3.0 - 2.0 * t);
  float a = hash2(i & mask, seed), b = hash2((i + ivec2(1, 0)) & mask, seed);
  float c = hash2((i + ivec2(0, 1)) & mask, seed), d = hash2((i + ivec2(1, 1)) & mask, seed);
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
vec3 neonColor(float hueByte) {
  float k = mod(floor(hueByte + 0.5), 6.0);
  return k < 0.5 ? vec3(1.0, 0.18, 0.55) : k < 1.5 ? vec3(0.2, 0.85, 1.0) : k < 2.5 ? vec3(1.0, 0.45, 0.1)
       : k < 3.5 ? vec3(0.55, 0.3, 1.0) : k < 4.5 ? vec3(0.25, 1.0, 0.55) : vec3(1.0, 0.85, 0.3);
}
vec3 levelTint(float level) {
  float k = mod(level, 6.0);
  return k < 1.0 ? vec3(1.0, 0.45, 0.4) : k < 2.0 ? vec3(1.0, 0.8, 0.35) : k < 3.0 ? vec3(0.5, 0.95, 0.45)
       : k < 4.0 ? vec3(0.4, 0.85, 1.0) : k < 5.0 ? vec3(0.6, 0.55, 1.0) : vec3(1.0, 0.5, 0.95);
}
// Mean of exp(−h / hs) between two heights (the height taken as linear along a ray).
float meanExp(float y0, float y1, float hs) {
  return (y1 - y0) < 1.0 ? exp(-y0 / hs) : hs * (exp(-y0 / hs) - exp(-y1 / hs)) / (y1 - y0);
}
// Share of light that comes through the city's haze from w to the eye: thick low down (a scale of 300 m, thickened by
// rain), a thin part up to a few kilometres (2 km), nothing far above: from orbit the city shows through a veil.
float fogKeep(vec3 w) {
  float d = distance(w, u_eye);
  float dens = u_cityFog.w;
  float rain = 1.0 + 2.5 * u_weather.z;
  float hw = localHeight(w);
  float he = localHeight(u_eye);
  float y0 = max(min(hw, he), 0.0);
  float y1 = max(max(hw, he), 0.0);
  return exp(-d * dens * (0.94 * rain * meanExp(y0, y1, 300.0) + 0.06 * meanExp(y0, y1, 2000.0)));
}
// Light sources shine through the haze further than lit walls show through it (their halo is the haze lit by them).
float glowKeep(vec3 w) {
  return pow(fogKeep(w), 0.55);
}
// The colour of the haze: lit from below by the streets, warm and bright low down, dark violet over the roofs. y is
// the height the ray mostly runs through (between the point and the eye).
vec3 hazeAt(float y) {
  float low = exp(-max(y, 0.0) / 260.0);
  vec3 street = u_cityFog.rgb * vec3(1.9, 1.55, 1.35) + vec3(0.03, 0.012, 0.0);
  vec3 night = mix(u_cityFog.rgb * 0.8, street, low * (0.55 + 0.45 * u_glow.y));
  // By day the rain haze is lit by the overcast sky: a pale grey-violet, brighter low down; warmer at dusk.
  vec3 day = mix(mix(vec3(0.52, 0.53, 0.56), vec3(0.62, 0.63, 0.65), low), mix(vec3(0.27, 0.25, 0.31), vec3(0.4, 0.34, 0.36), low), g_dusk * (1.0 - 0.5 * g_day));
  // Lightning in the deck lights the haze from above, bluish white.
  return mix(night, day, g_day) + vec3(0.35, 0.38, 0.55) * u_flash.x * (0.35 + 0.65 * (1.0 - low));
}
vec3 hazeFor(vec3 w) {
  return hazeAt(mix(max(localHeight(w), 0.0), min(max(localHeight(u_eye), 0.0), 1500.0), 0.35));
}
// The one place where the two parts meet: the lit part through the fog, the emissive part on top.
vec4 cityOut(vec3 lit, vec3 emis, vec3 w) {
  float k = fogKeep(w);
  vec3 c = mix(hazeFor(w), lit, k) + emis * (u_glow.x * pow(k, 0.55));
  return vec4(c, 1.0);
}
`;

const DEPTH_VS = /* glsl */ `#include <header>
uniform mat4 u_lightRender;
uniform vec3 u_cellOffset;
in vec3 a_pos;
void main() {
  gl_Position = u_lightRender * vec4(a_pos + u_cellOffset, 1.0);
}`;

// --- Buildings -------------------------------------------------------------------------------------------------------

const CITY_VS = /* glsl */ `#include <header>
uniform vec3 u_cellOffset;
in vec3 a_pos;
in vec4 a_normal;
in vec4 a_surf; // kind, lit share, warmth, neon hue (bytes / 255)
in vec4 a_info; // window seed, look (grid | tint << 2 | crown 16 | atrium 32), part top / 4 m, flag
in vec4 a_local; // the face normal in the block's axes (×127), w the face of the cube
out vec3 v_world;
out vec3 v_normal;
out vec3 v_local;
flat out vec4 v_surf;
flat out vec4 v_info;
flat out float v_mech;
flat out int v_face;
void main() {
  v_world = a_pos + u_cellOffset;
  v_normal = a_normal.xyz;
  v_local = a_local.xyz / 127.0;
  v_face = int(a_local.w + 0.5);
  v_mech = floor(a_normal.w * 127.0 + 0.5);
  v_surf = a_surf * 255.0;
  v_info = a_info * 255.0;
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;

const CITY_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
#include <point-lights>
${CITY_UNIFORMS}
${CITY_COMMON}
${DITHER_FADE_FS_GLSL}
in vec3 v_world;
in vec3 v_normal;
in vec3 v_local;
flat in vec4 v_surf;
flat in vec4 v_info;
flat in float v_mech;
flat in int v_face;
out vec4 o_color;

// Window light. Three forms of one pattern, so a facade keeps its structure at every distance and never shimmers:
// near each window its own; in the middle the zones (groups of windows over one or two floors that are lit or dark
// together) floor by floor, then whole zones; far the building's mean. Every form is the mean of the one before it.
// Returns rgb emissive, a the share of glass.
struct Facade { vec3 u; float floorH; int side; };

vec3 tintWarm(int tint) {
  return tint == 1 ? vec3(0.8, 1.0, 0.78) : tint == 2 ? vec3(0.88, 0.94, 1.0) : tint == 3 ? vec3(1.0, 0.6, 0.26) : vec3(1.0, 0.72, 0.42);
}
vec3 tintCool(int tint) {
  return tint == 1 ? vec3(0.7, 1.0, 0.86) : tint == 2 ? vec3(0.6, 0.8, 1.0) : tint == 3 ? vec3(1.0, 0.78, 0.48) : vec3(0.62, 0.82, 1.0);
}

float facadeU(vec3 w, vec3 n) {
  bool alongZ = abs(n.x) > 0.5;
  bool round = abs(n.x) < 0.9 && abs(n.z) < 0.9;
  return round ? (w.x * n.z - w.z * n.x) : alongZ ? w.z : w.x;
}

vec4 windows(int kind, vec3 w, vec3 n, float litShare, float warm, float seed, int look, float mech, float top, float hue) {
  int grid = look & 3;
  int tint = (look >> 2) & 3;
  bool crown = (look & 16) != 0;
  bool atrium = (look & 32) != 0;
  float u = facadeU(w, n);
  float floorH = kind == 3 ? 3.5 : 4.0;
  float winW = grid == 0 ? 2.0 : grid == 1 ? 1.5 : grid == 2 ? 1.6 : 1.5;
  vec2 f = vec2(u / winW, w.y / floorH);
  vec2 cell = floor(f);
  vec2 q = f - cell;
  int side = int(dot(n.xz, vec2(1.0, 2.0)) + 3.0);
  int sd = side + int(seed) * 8;
  float fl = cell.y;
  // The glass inside a window's cell, by grid: punched squares, a continuous band, windows in threes, floor-high glass.
  vec4 box = grid == 0 ? (kind == 3 ? vec4(0.28, 0.72, 0.3, 0.78) : vec4(0.12, 0.88, 0.26, 0.82))
           : grid == 1 ? vec4(-0.01, 1.01, 0.32, 0.8)
           : grid == 2 ? vec4(0.07, 0.93, 0.16, 0.86)
           : vec4(0.035, 0.965, 0.06, 0.97);
  float pier = grid == 2 ? step(2.0, mod(cell.x, 3.0)) : 0.0;
  float inWin = step(box.x, q.x) * step(q.x, box.y) * step(box.z, q.y) * step(q.y, box.w) * (1.0 - pier);
  float area = (box.y - box.x) * (box.w - box.z) * (grid == 2 ? 2.0 / 3.0 : 1.0);
  // Zones: offices and flats lit or dark together. Their share of lit zones is the building's lit share.
  float zoneW = grid == 3 ? 8.0 : grid == 1 ? 7.0 : 5.0;
  float zoneF = grid == 1 ? 1.0 : 2.0;
  ivec2 zc = ivec2(floor(cell.x / zoneW), floor(fl / zoneF));
  ivec3 zid = ivec3(zc.x & 1023, zc.y & 1023, sd);
  // Wings: three zones across, four up. Some tenants keep late hours, some floors are empty: each wing has its own
  // share of lit zones around the building's, so from afar a tower still reads as patches of light, not one tone.
  ivec3 wid = ivec3((zc.x >> 0) / 3 & 1023, zc.y / 4 & 1023, sd);
  float wingShare = clamp(0.8 * litShare + 1.6 * (hash3(wid, 71u) - 0.5), 0.0, 1.0);
  float zh = hash3(zid, 23u);
  float zoneShare = zh < wingShare ? 0.86 : 0.02;
  // By day most zones put their light out, each at its own height of the sun (sun.ts windowDay); the far forms take
  // the mean over all zones.
  float zDay = windowDay(hash3(zid, 101u), hash3(zid, 103u), g_sunEl);
  float mDay = windowDayMean(g_sunEl);
  vec3 warmC = tintWarm(tint);
  vec3 coolC = tintCool(tint);
  // The building's light, a little warmer or cooler by zone; a few zones in another light (screens, a lab, a club).
  vec3 zoneC = mix(coolC, warmC, clamp(warm + 0.5 * (hash3(zid, 19u) - 0.5), 0.0, 1.0));
  if (hash3(zid, 31u) < 0.05) zoneC = neonColor(floor(hash3(zid, 37u) * 6.0)) * 1.1;
  float level = grid == 3 ? 0.8 : 0.9;
  // From afar the lit windows carry the facade: the middle and far forms are brighter than the plain mean.
  float farGain = 1.6;
  // Floors with a role. Mechanical floors: dark louvres every few floors, some with a thin light line.
  float row = 1.0;
  vec3 rowE = vec3(0.0);
  bool mechRow = mech > 0.5 && mod(fl, mech) > mech - 1.5;
  if (mechRow) {
    zoneShare = 0.0;
    float line = step(abs(q.y - 0.5), 0.06) * step(hash3(ivec3(int(fl) & 1023, 3, sd), 47u), 0.6);
    rowE = coolC * 0.9 * line;
    row = 0.0;
  }
  // Crown: the top two floors of a tier lit whole, a little brighter, in the building's hue on some.
  bool crownRow = crown && w.y > top - 2.0 * floorH && w.y < top - 0.6;
  if (crownRow) {
    zoneShare = 1.0;
    zoneC = mix(warmC, neonColor(hue), step(0.35, fract(hue * 0.37))) * 2.0;
  }
  // Atria: some column groups glazed and lit from the floor of the lobby up to a height of their own.
  float colG = floor(cell.x / 4.0);
  float ah = hash3(ivec3(int(colG) & 1023, 5, sd), 53u);
  bool atriumCol = atrium && ah < 0.16 && w.y > 18.0 && w.y < 18.0 + 40.0 + 160.0 * hash3(ivec3(int(colG) & 1023, 6, sd), 59u) && !mechRow;
  if (atriumCol) {
    zoneShare = 1.0;
    zoneC = warmC * 1.1;
    inWin = step(0.02, fract(f.x / 4.0)) * step(fract(f.x / 4.0), 0.98) * step(0.04, q.y);
  }
  // Near: each window.
  ivec3 id = ivec3(int(cell.x) & 511, int(fl) & 1023, sd);
  float on = step(hash3(id, 17u), zoneShare);
  vec3 c = zoneC * (0.6 + 0.65 * hash3(id, 29u));
  // Inside a window: the ceiling's light brighter at the top, blinds half down in some.
  float blind = hash3(id, 43u) < 0.3 ? mix(0.25, 1.0, step(q.y, mix(box.z, box.w, 0.35 + 0.5 * hash3(id, 45u)))) : 1.0;
  c *= mix(1.0, (0.8 + 0.35 * smoothstep(box.z, box.w, q.y)) * blind, detailVisibleAt(0.4, g_world));
  // A few windows flicker (a broken tube, a screen).
  float flick = hash3(id, 41u) < 0.004 ? step(0.3, hash1(uint(floor(u_anim.x * 6.0)) * 977u + uint(id.x + id.y * 512))) : 1.0;
  vec3 nearE = (c * on * inWin * level * flick + rowE) * zDay;
  // Middle: the zone's mean on this floor (roles kept), then the zone's mean over its floors.
  float a = atriumCol ? 0.92 : area;
  vec3 rowMean = (zoneC * zoneShare * a * level * 0.9 + rowE * 0.12) * farGain * zDay;
  float roles = mech > 0.5 ? 1.0 - 1.0 / mech : 1.0;
  float zh2 = hash3(zid, 23u);
  vec3 zoneMean = zoneC * (zh2 < wingShare ? 0.86 : 0.02) * area * level * 0.9 * roles * farGain * zDay;
  vec3 wingMean = mix(coolC, warmC, warm) * (wingShare * 0.86 + (1.0 - wingShare) * 0.02) * area * level * 0.9 * roles * farGain * mDay;
  // Far: the building's mean (with the crowns and the lit share of its zones).
  vec3 farE = mix(coolC, warmC, warm) * (litShare * 0.86 + (1.0 - litShare) * 0.02) * area * level * 0.9 * roles * farGain * mDay;
  float vWin = detailVisibleAt(winW, g_world) * detailVisibleAt(floorH * 0.5, g_world);
  float vRow = detailVisibleAt(floorH, g_world);
  float vZone = detailVisibleAt(winW * zoneW * 0.5, g_world) * detailVisibleAt(floorH * zoneF, g_world);
  float vWing = detailVisibleAt(winW * zoneW * 1.5, g_world) * detailVisibleAt(floorH * zoneF * 2.0, g_world);
  vec3 mid = mix(mix(mix(farE, wingMean, vWing), zoneMean, vZone), rowMean, vRow);
  return vec4(mix(mid, nearE, vWin), mix(area, inWin, vWin));
}

// Shopfronts of a ground floor between h0 and h1: bays of 5 m with a mullion, most lit (warm, some in a neon tint,
// entrances bright white), some shuttered. Inside: a light strip under the ceiling, shelves and posts against it, a
// lit counter or display low down. rgb emissive, a: 1 glass, 2 shutter, 0 wall.
vec4 shopfront(vec3 w, vec3 n, float hue, float seed, float h0, float h1) {
  float u = facadeU(w, n);
  int side = int(dot(n.xz, vec2(1.0, 2.0)) + 3.0);
  int sd = side + int(seed) * 8;
  float b = floor(u / 5.0);
  float q = fract(u / 5.0);
  ivec3 bid = ivec3(int(b) & 1023, 7, sd);
  float hh = hash3(bid, 43u);
  float vis = detailVisibleAt(0.5, g_world);
  float inBay = step(0.05, q) * step(q, 0.95) * step(h0, w.y) * step(w.y, h1);
  float mullion = step(abs(q - 0.5), 0.012) * step(0.3, hash3(bid, 46u));
  if ((inBay < 0.5 || mullion > 0.5) && vis > 0.5) {
    // The fascia over the bays: a thin lit line in the building's hue.
    float fascia = step(h1 + 0.15, w.y) * step(w.y, h1 + 0.35);
    return vec4(neonColor(hue) * 1.4 * fascia, 0.0);
  }
  if (hh < 0.14) return vec4(vec3(0.0), 2.0);
  bool door = hh < 0.24;
  vec3 c = hh < 0.36 ? neonColor(hue + floor(hh * 40.0)) * 0.75
         : vec3(1.0, 0.76, 0.5) * (0.55 + 0.35 * hash3(bid, 44u));
  if (door) c = vec3(1.0, 0.96, 0.9) * 0.9;
  float y = (w.y - h0) / (h1 - h0);
  // Light strip under the ceiling, the counter or display low down.
  float strip = smoothstep(0.86, 0.9, y) * (1.0 - smoothstep(0.94, 0.97, y));
  float display = (1.0 - smoothstep(0.22, 0.28, y)) * step(0.5, hash3(bid, 48u));
  // Shelves (thin dark lines) and posts in front of the light.
  float shelves = 1.0 - 0.55 * step(fract(y * 6.0 + hh * 3.0), 0.12) * step(y, 0.8) * step(0.25, y) * (door ? 0.0 : 1.0);
  float posts = 1.0 - 0.6 * step(fract(u / 1.25 + hh), 0.08) * step(y, 0.85) * (door ? 0.0 : 1.0);
  float inside = (0.6 + 1.6 * strip + 0.7 * display) * shelves * posts;
  float far = 0.6 + 1.6 * 0.07 + 0.7 * 0.12;
  return vec4(c * mix(far * 0.85, inside, vis) * mix(1.0, 0.6, g_day), 1.0);
}

// Small lights on roofs: units, hatches and a lit helipad rim on the largest.
vec3 roofLights(vec3 w, float seed, float litShare, float warm, int look, float hue) {
  vec2 g = w.xz / 6.0;
  ivec2 c = ivec2(floor(g)) & 1023;
  vec2 q = fract(g) - 0.5;
  float h = hash2(c + ivec2(int(seed) * 7, 0), 67u);
  float near = step(h, 0.07) * step(max(abs(q.x), abs(q.y)), 0.07);
  float vis = detailVisibleAt(0.8, g_world);
  vec3 col = h < 0.035 ? vec3(1.0, 0.85, 0.6) : vec3(0.7, 0.85, 1.0);
  // Far: a faint mean, so roofs from above are not dead black. Once a roof is down to a few pixels it also carries
  // the light of the building under it that a view from above no longer sees (lit floors under skylights, the glow
  // of its walls, the crown), as the light map does for the ground: the far city keeps the energy of the near one.
  // Every roof its own share (some dark), the crowned towers a crown lit in their hue seen from above.
  // Seen from the side the walls carry that light themselves: the roof takes it as the view turns toward straight down.
  float far = (1.0 - detailVisibleAt(6.0, g_world)) * pow(max(dot(normalize(u_eye - g_world), localUp(g_world)), 0.0), 1.5);
  float own = hash1(uint(seed) * 2654435761u + uint(floor(w.y)) * 40503u + 77u);
  vec3 body = mix(vec3(0.62, 0.8, 1.0), vec3(1.0, 0.7, 0.4), clamp(warm + own - 0.5, 0.0, 1.0)) * (0.04 + 0.45 * litShare) * (own < 0.35 ? 0.12 : 0.4 + 1.2 * own);
  if ((look & 16) != 0) body = body * 1.6 + mix(vec3(1.0, 0.75, 0.45), neonColor(hue), 0.5) * 0.25;
  // Not a lit plate: points of light 16 m apart (skylights, units, the glow of a lit floor under them) at four times
  // the mean on a quarter of the roof, their mean once they are under a pixel.
  vec2 sq = abs(fract(w.xz / 16.0) - 0.5);
  float spot = step(max(sq.x, sq.y), 0.25) * 4.0;
  body *= mix(1.0, spot, detailVisibleAt(9.0, g_world));
  return (col * mix(0.02, near * 2.2, vis) + body * far * windowDayMean(g_sunEl)) * mix(1.0, 0.3, g_day);
}

void main() {
  ditherFade();
  // n: the normal in the world (light, mirror); nl and w: the normal and the place in the block's own axes (patterns).
  vec3 n = normalize(v_normal);
  vec3 nl = normalize(v_local);
  g_world = v_world;
  sunHere(v_world);
  int kind = int(v_surf.x + 0.5);
  float litShare = v_surf.y / 255.0;
  float warm = v_surf.z / 255.0;
  float hue = v_surf.w;
  int look = int(v_info.y + 0.5);
  float top = v_info.z * 4.0;
  vec3 w = planeOf(v_world, v_face);
  vec3 albedo = kind == 1 ? vec3(0.085, 0.09, 0.105) : kind == 2 ? vec3(0.05, 0.065, 0.085) : kind == 3 ? vec3(0.13, 0.105, 0.095)
              : kind == 4 ? vec3(0.12, 0.12, 0.13) : kind == 8 ? vec3(0.075, 0.075, 0.08) : kind == 9 ? vec3(0.1, 0.095, 0.1) : vec3(0.1, 0.1, 0.11);
  vec3 emis = vec3(0.0);
  float glass = 0.0;
  float wall = 1.0 - step(0.5, abs(nl.y));
  if (kind == 5) {
    // Neon strip: the building's hue, a slow breath on some.
    float breathe = 0.85 + 0.15 * sin(u_anim.x * 1.3 + v_info.x);
    emis = neonColor(hue) * 3.2 * breathe * mix(1.0, 0.5, g_day);
    albedo = vec3(0.02);
  } else if (kind == 7) {
    float fl = 0.75 + 0.25 * sin(u_anim.x * 11.0 + w.x) * sin(u_anim.x * 7.3 + w.z);
    emis = vec3(1.0, 0.45, 0.12) * 5.0 * fl * (1.0 - smoothstep(0.0, 1.0, fract(w.y * 0.25)));
    albedo = vec3(0.0);
  } else if (kind >= 10) {
    // Open ground (blocks.ts openGround): still water, a park, a landing field.
    if (kind == 10) {
      albedo = vec3(0.006, 0.008, 0.012);
      // The water mirrors the lit haze over the city, broken by slow ripples.
      vec3 toEyeW = normalize(u_eye - v_world);
      float fw0 = 0.02 + 0.98 * pow(1.0 - max(dot(toEyeW, n), 0.0), 5.0);
      float rip = 0.75 + 0.5 * pnoise(w.xz / 6.0 + vec2(u_anim.x * 0.05 + mod(u_anim.y * 180.0, 1023.0), 0.0), 1023, 12u);
      emis = hazeAt(0.0) * fw0 * rip * 0.9;
    } else if (kind == 11) {
      // Lawns and clumps of trees, black-green.
      float clump = pnoise(w.xz / 9.0, 1023, 13u);
      albedo = vec3(0.02, 0.034, 0.022) * (0.5 + clump);
    } else {
      // A landing field: dark paving, pad rings every 64 m, dashed guide lines; faint by its own lights.
      albedo = vec3(0.05, 0.05, 0.056);
      vec2 c = mod(w.xz, 64.0) - 32.0;
      float ring = step(abs(length(c) - 18.0), 0.5);
      float guide = step(abs(c.x), 0.25) * step(fract(w.z / 6.0), 0.5);
      float visF = detailVisibleAt(1.0, g_world);
      emis = vec3(0.3, 0.6, 1.0) * mix(0.05, 0.9 * ring + 0.5 * guide, visF);
    }
  } else if (wall > 0.5 && (kind == 9 || (kind == 3 && w.y < 3.5))) {
    // Ground floor: shopfronts; above them on a podium a band of small windows.
    if (w.y < 3.9) {
      vec4 sf = shopfront(w, nl, hue, v_info.x, 0.35, 3.3);
      emis = sf.rgb;
      glass = sf.a > 0.5 && sf.a < 1.5 ? 1.0 : 0.0;
      if (sf.a > 1.5) albedo = vec3(0.16, 0.16, 0.17) * (0.7 + 0.3 * step(0.5, fract(w.y * 6.0)));
      albedo = mix(albedo, vec3(0.02, 0.025, 0.03), glass);
    } else if (kind == 9) {
      vec4 win = windows(3, w, nl, 0.45, 0.7, v_info.x, look & ~3, 0.0, top, hue);
      emis = win.rgb * 0.8;
      glass = win.a;
      albedo = mix(albedo, vec3(0.02, 0.025, 0.03), glass);
    } else {
      vec4 win = windows(kind, w, nl, litShare, warm, v_info.x, look, v_mech, top, hue);
      emis = win.rgb;
    }
  } else if (wall > 0.5 && (kind == 1 || kind == 2 || kind == 3)) {
    vec4 win = windows(kind, w, nl, litShare, warm, v_info.x, look, v_mech, top, hue);
    emis = win.rgb;
    glass = win.a;
    albedo = mix(albedo, vec3(0.02, 0.025, 0.03), glass);
  } else if (wall > 0.5 && kind == 4) {
    // Industrial walls: a lamp over a door now and then.
    vec2 f = vec2((abs(nl.x) > 0.5 ? w.z : w.x) / 16.0, w.y / 6.0);
    ivec2 c = ivec2(floor(f)) & 1023;
    vec2 q = fract(f) - vec2(0.5, 0.75);
    float lamp = step(hash2(c, 41u), 0.15) * step(length(q * vec2(16.0, 6.0)), 0.35) * step(floor(f.y), 0.5);
    emis = vec3(1.0, 0.7, 0.35) * 3.0 * lamp * (1.0 - g_day);
  } else if (wall < 0.5 && nl.y > 0.5 && kind != 4) {
    emis = roofLights(w, v_info.x, litShare, warm, look, hue);
  }
  // Rain wets every surface: darker, and roofs hold puddles (by day the wet grey still reads as concrete).
  float wet = u_weather.y;
  albedo *= 1.0 - mix(0.35, 0.2, g_day) * wet;
  // By day the walls show their own mid grey (the night's albedos are kept dark for the lights to carry the city);
  // the lights left burning by day show less against it.
  albedo *= mix(1.0, 6.0, g_day);
  emis *= mix(1.0, 0.75, g_day);
  if (u_showLevels > 0.5) albedo = mix(albedo, levelTint(u_cellLevel), 0.6);
  float sun = sunVisibility(v_world, n, 1.0);
  float canyon = 1.0;
  vec3 light = lightOn(n, sun, 1.0);
  vec3 dusk = duskLight(n, v_world, w.y) * mix(0.3, 1.0, sun);
  if (g_day > 0.0) {
    canyon = wall > 0.5 ? dayCanyon(w.y, top) : 1.0;
    light = mix(light, dayLightOn(n, v_world, sun) * canyon, g_day);
  }
  light += pointLights(v_world, n, 0.2) + dusk;
  vec3 lit = toDisplay(albedo * u_warmTint.rgb * light);
  // Glass and wet walls mirror the glowing haze a little (a cheap reflection of the sky over the city).
  vec3 toEye = normalize(u_eye - v_world);
  float fres = pow(1.0 - max(dot(n, toEye), 0.0), 4.0);
  // What a wall mirrors is the haze level with it and above it: dark over the roofs, so high and far walls stay dark
  // and the window light carries them.
  float side = 1.0 - step(0.5, nl.y);
  lit += hazeAt(w.y + 250.0) * fres * (0.2 * glass + 0.15 * wet) * side;
  // By day the glass mirrors the pale sky of the deck (lighter than the wall, more at a grazing view, less low in the
  // canyon where it mirrors the walls across), at dusk the low sun on the facades turned toward it.
  if (g_day > 0.0 || g_dusk > 0.0) lit += (vec3(0.66, 0.67, 0.71) * (0.6 + 0.4 * fres) * mix(1.0, canyon, 0.6) * g_day + dusk * 0.22) * glass * side;
  o_color = cityOut(lit, emis, v_world);
}`;

const CITY_DEPTH_VS = DEPTH_VS;

export const CITY_MATERIAL: MaterialDesc = {
  name: 'city',
  attribs: CITY_ATTRIBS,
  passes: { color: { vs: CITY_VS, fs: CITY_FS }, shadow: { vs: CITY_DEPTH_VS, fs: DITHER_FADE_DEPTH_FS } },
};

// --- Ground ----------------------------------------------------------------------------------------------------------
// The ground of every cell is a patch of the sphere (`spherePatchMesh`): it blends into its parent's shape with the
// streamed world's morph, and its vertex colour is the light map of the blocks round the vertex (cell.ts). Near
// levels draw streets, markings and wet mirrors from plane metres; the levels without buildings (0–2) show the light
// map, with the avenues and streets as lines of light filtered over the pixel's footprint, so they never shimmer.

const GROUND_VS = /* glsl */ `#include <header>
uniform vec3 u_cellOffset;
${SPHERE_PATCH_GLSL}
in vec3 a_pos;
in vec4 a_normal;
in vec4 a_color;
in float a_coarseShift;
in vec4 a_coarseColor;
out vec3 v_world;
out vec3 v_light;
out float v_built;
void main() {
  vec3 p = a_pos + u_cellOffset;
  float m = spherePatchMorph(p);
  p += localUp(p) * (a_coarseShift * m);
  // The bytes are square roots of the light: decode both, then blend (blending the roots would dim the middle).
  v_world = p;
  v_light = mix(4.0 * a_color.rgb * a_color.rgb, 4.0 * a_coarseColor.rgb * a_coarseColor.rgb, m);
  v_built = mix(a_color.a, a_coarseColor.a, m);
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;

const GROUND_DEPTH_VS = /* glsl */ `#include <header>
uniform mat4 u_lightRender;
uniform vec3 u_cellOffset;
in vec3 a_pos;
void main() {
  gl_Position = u_lightRender * vec4(a_pos + u_cellOffset, 1.0);
}`;

const GROUND_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
#include <point-lights>
${CITY_UNIFORMS}
${CITY_COMMON}
${DITHER_FADE_FS_GLSL}
in vec3 v_world;
in vec3 v_light;
in float v_built;
out vec4 o_color;

// Distance to the nearest block line along one axis and that line's half width (the rule of blocks.ts).
vec2 street(float p) {
  float b = p / 128.0;
  float line = floor(b + 0.5);
  float d = abs(b - line) * 128.0;
  float hw = mod(line, 4.0) < 0.5 ? 16.0 : 6.0;
  return vec2(d, hw);
}
// Integral of a periodic box of width a (period 1) from 0 to x.
float boxInt(float x, float a) {
  return floor(x) * a + min(fract(x), a);
}
// Share of a footprint fw wide round p that lies on bands of half width hw round every multiple of period.
float bandCover(float p, float period, float hw, float fw) {
  float f = max(fw, 1e-3) / period;
  float x = (p + hw) / period;
  float a = 2.0 * hw / period;
  return clamp((boxInt(x + 0.5 * f, a) - boxInt(x - 0.5 * f, a)) / f, 0.0, 1.0);
}
// Share of a footprint fw wide round p that lies on the one band of half width hw round c.
float bandOne(float p, float c, float hw, float fw) {
  return max(min(p + 0.5 * fw, c + hw) - max(p - 0.5 * fw, c - hw), 0.0) / fw;
}
// Arterials: every eighth block line, three in four of them, always the face's edges (isArterial of blocks.ts).
bool arterial(int i, int axis) {
  if (i % 256 == 0) return true;
  uint h = uint(i + axis * 7919) * 0x2c1b3c6du;
  return ((h >> 16u) & 3u) != 0u;
}
// Share of the footprint on an arterial (half width 16 m), its mean once the footprint spans the spacing.
float arterialCover(float p, int axis, float fw) {
  float i = floor(p / 1024.0 + 0.5);
  float cov = 0.0;
  for (int k = -1; k <= 1; k++) {
    float li = i + float(k);
    if (li >= 0.0 && arterial(int(li) * 8, axis)) cov += bandOne(p, li * 1024.0, 16.0, fw);
  }
  return mix(min(cov, 1.0), 0.75 * 32.0 / 1024.0, smoothstep(300.0, 700.0, fw));
}

// Light of one point light mirrored on wet ground, in the ground's own axes (y up). A wet street is a mirror broken
// by ripples: the ripples tilt the surface toward and away from the eye far more than sideways, so the image of a
// light spreads up and down the view and stays narrow across it, a streak toward the eye. Measured in angles between
// the mirrored view ray r and the direction to the light: across (azimuth) the light's own width, along (elevation)
// the roughness. A puddle is a smooth mirror (short sharp streak), open asphalt a rough one (long faint streak).
vec3 wetStreak(int i, vec3 w, vec3 r, float rough, mat3 toLocal) {
  vec4 a = u_pointLights[i * 2];
  vec4 b = u_pointLights[i * 2 + 1];
  vec3 l = toLocal * (a.xyz - w);
  if (l.y <= 0.2) return vec3(0.0);
  float dl = length(l);
  l /= dl;
  vec2 rh = r.xz;
  vec2 lh = l.xz;
  if (length(rh) < 1e-3 || length(lh) < 1e-3) return vec3(0.0);
  float az = atan(rh.x * lh.y - rh.y * lh.x, dot(rh, lh));
  float el = l.y - r.y;
  float sAz = 0.006 + 0.3 / dl;
  float sEl = mix(0.02, 0.22, rough);
  float g = exp(-az * az / (sAz * sAz) - el * el / (sEl * sEl));
  // The set holds the lights nearest the eye: images fade before the edge of what it holds.
  float far = 1.0 - smoothstep(55.0, 95.0, distance(a.xyz, u_eye));
  return b.rgb * g * far * mix(1.6, 0.5, rough);
}

${lineKeyGlsl()}
// Cars on the streets, drawn by the ground itself: in every lane cars a hashed distance apart drive at a whole number
// of spacings per 64 s, so the street repeats exactly with the clock and long runs keep their precision. A car is a
// dark body with its headlights in front and its tail lights behind; from afar a lane is the mean of its lights.
// A lane belongs to its canonical road (lanes.ts): it is keyed and measured round the road's loop, so it runs on
// across a seam of the cube (a whole number of spacings round the loop), and on the seam avenue both faces draw their
// half of the same road. Traffic keeps to the left on every face.
// along: plane metres along the road on this face; off: metres across from the road's middle line (positive drives
// along +along); face, axis (0 constant v, 1 constant u), line: which road. Returns the light (rgb) and in w how much
// of the pixel a body covers.
vec4 streetCars(float alongLocal, float off, int face, int axis, int line, float hw, float fw) {
  ivec4 key = laneKeyOf(face, axis, line);
  float along = laneAlong(key, alongLocal);
  float lanes = hw > 10.0 ? 2.0 : 1.0;
  float sideL = off >= 0.0 ? 1.0 : -1.0;
  // The sense along the loop.
  float side = key.w == 1 ? -sideL : sideL;
  float a = abs(off) - 1.0;
  float laneW = (hw - 1.5) / lanes;
  float li = clamp(floor(a / laneW), 0.0, lanes - 1.0);
  float lateral = a - (li + 0.5) * laneW;
  uint h = uint(key.y & 4095) * 2654435761u ^ uint(li + 2.0 * (side + 1.0) + 8.0 * float(key.x)) * 40503u;
  // A whole number of spacings round the loop, so the lane closes on itself.
  float spacing = ${(4 * PLANE_FACE_M).toFixed(1)} / floor(${(4 * PLANE_FACE_M).toFixed(1)} / (14.0 + 26.0 * hash1(h)));
  float per = floor(3.0 + 9.0 * hash1(h ^ 0x9e37u) + 0.5);
  float phase = hash1(h ^ 0x51u) * spacing;
  float s = mod(along * side - phase - spacing * per * u_carClock.x / 64.0, spacing);
  float mean = 4.4 / spacing;
  vec3 lights = vec3(0.0);
  float body = 0.0;
  if (fw < 1.5) {
    bool inW = abs(lateral) < 0.9;
    body = inW && s < 4.4 ? 1.0 : 0.0;
    float lamp = step(abs(abs(lateral) - 0.62), 0.22);
    lights += vec3(1.0, 0.95, 0.85) * 3.2 * lamp * step(4.05, s) * step(s, 4.4);
    lights += vec3(1.0, 0.06, 0.03) * 2.2 * lamp * step(s, 0.3);
  }
  // Afar: the lane's mean, white or red by which way it goes seen from the eye.
  vec3 meanC = mix(vec3(1.0, 0.95, 0.85) * 0.55, vec3(1.0, 0.06, 0.03) * 0.45, 0.5) * mean * 0.5;
  lights = mix(lights, meanC, smoothstep(0.6, 1.5, fw));
  return vec4(lights, body);
}

void main() {
  ditherFade();
  g_world = v_world;
  sunHere(v_world);
  vec3 up = localUp(v_world);
  int face = faceOf(v_world - u_upCenter.xyz);
  vec3 w = planeOf(v_world, face);
  vec2 sx = street(w.x);
  vec2 sz = street(w.z);
  bool roadX = sx.x < sx.y;
  bool roadZ = sz.x < sz.y;
  bool road = roadX || roadZ;
  bool walk = !road && (sx.x < sx.y + 4.0 || sz.x < sz.y + 4.0);
  vec3 albedo = road ? vec3(0.045, 0.045, 0.05) : walk ? vec3(0.11, 0.105, 0.1) : vec3(0.08, 0.08, 0.085);
  // By day the paving shows its own grey (asphalt darker than the sidewalks), the markings and kerbs a worn white.
  albedo *= mix(1.0, 5.0, g_day);
  float vis = detailVisibleAt(0.5, v_world);
  // Markings: centre lines and lane dashes on the avenues, crossings at the corners.
  float mark = 0.0;
  if (roadX && !roadZ) {
    float d = sx.x;
    if (sx.y > 10.0) mark = max(step(d, 0.18) , step(abs(d - 5.5), 0.1) * step(fract(w.z / 9.0), 0.5)) + step(abs(d - 11.0), 0.1) * step(fract(w.z / 9.0), 0.5);
    else mark = step(d, 0.1) * step(fract(w.z / 6.0), 0.5);
    float cross = step(sz.x, sz.y + 4.0) * step(sz.y + 0.8, sz.x);
    mark = max(mark, cross * step(fract(w.x / 1.2), 0.5) * step(d, sx.y - 0.5));
  } else if (roadZ && !roadX) {
    float d = sz.x;
    if (sz.y > 10.0) mark = max(step(d, 0.18), step(abs(d - 5.5), 0.1) * step(fract(w.x / 9.0), 0.5)) + step(abs(d - 11.0), 0.1) * step(fract(w.x / 9.0), 0.5);
    else mark = step(d, 0.1) * step(fract(w.x / 6.0), 0.5);
    float cross = step(sx.x, sx.y + 4.0) * step(sx.y + 0.8, sx.x);
    mark = max(mark, cross * step(fract(w.z / 1.2), 0.5) * step(d, sz.y - 0.5));
  }
  albedo = mix(albedo, mix(vec3(0.32, 0.3, 0.26), vec3(0.62, 0.6, 0.56), g_day), clamp(mark, 0.0, 1.0) * vis);
  // Traffic on the streets (not inside the crossings, where the lanes of both roads meet).
  vec3 carLight = vec3(0.0);
  float fwC = max(length(fwidth(w.xz)), 1e-3);
  if (roadX != roadZ) {
    float line = roadX ? floor(w.x / 128.0 + 0.5) : floor(w.z / 128.0 + 0.5);
    float off = roadX ? (w.x - line * 128.0) : -(w.z - line * 128.0);
    vec4 sc = streetCars(roadX ? w.z : w.x, off, face, roadX ? 0 : 1, int(line), roadX ? sx.y : sz.y, fwC);
    albedo = mix(albedo, vec3(0.03, 0.03, 0.035), sc.w);
    carLight = sc.rgb * (1.0 - smoothstep(30.0, 4000.0, distance(v_world, u_eye)) * 0.6);
  }
  // Kerb line between road and sidewalk.
  float kerb = (step(abs(sx.x - sx.y), 0.15) + step(abs(sz.x - sz.y), 0.15)) * vis;
  albedo = mix(albedo, vec3(mix(0.16, 0.5, g_day)), clamp(kerb, 0.0, 1.0));
  // Puddles and wetness, from plane metres.
  float puddle = smoothstep(0.55, 0.72, pnoise(w.xz / 8.0, 127, 5u) * 0.7 + pnoise(w.xz / 2.0, 511, 6u) * 0.3);
  float wet = u_weather.y * (road || walk ? 0.55 + 0.45 * puddle : 0.4);
  albedo *= 1.0 - mix(0.45, 0.3, g_day) * wet;
  // By day seen from far (the levels that draw the ground alone) the built city is a mottled grey, darker where it is
  // dense (the roofs and canyons a pixel then averages).
  float farDay = g_day * smoothstep(80.0, 400.0, distance(v_world, u_eye)) * step(u_cellLevel, 2.5);
  if (farDay > 0.0) albedo = mix(albedo, vec3(0.3, 0.3, 0.32) * (0.75 + 0.5 * pnoise(w.xz / 700.0, 4095, 31u)) * (1.05 - 0.45 * smoothstep(0.2, 0.9, v_built)), farDay);
  if (u_showLevels > 0.5) albedo = mix(albedo, levelTint(u_cellLevel), 0.6);
  float sun = sunVisibility(v_world, up, 1.0);
  vec3 emisCars = carLight;
  vec3 light = lightOn(up, sun, 1.0);
  // By day the street floor sees less of the sky inside the built city than in the open (the canyon).
  if (g_day > 0.0) light = mix(light, dayLightOn(up, v_world, sun) * mix(1.0, 0.7, smoothstep(0.2, 0.8, v_built) * (1.0 - farDay)), g_day);
  vec3 lit = toDisplay(albedo * u_warmTint.rgb * (light + pointLights(v_world, up, 0.0)));
  // Mirror of the haze on wet ground (lit part) and of the lights (emissive part: it is their light).
  vec3 toEye = normalize(u_eye - v_world);
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(toEye, up), 0.0), 5.0);
  lit += hazeAt(0.0) * fres * wet * 0.8;
  vec3 emis = vec3(0.0);
  float dist = distance(v_world, u_eye);
  if (dist < 140.0) {
    mat3 toLocal = transpose(localFrame(v_world));
    vec3 r = toLocal * -toEye;
    r.y = -r.y;
    float rough = 1.0 - puddle;
    vec3 streaks = vec3(0.0);
    int c = int(u_pointLightInfo.x);
    for (int i = 0; i < 32; i++) {
      if (i >= c) break;
      streaks += wetStreak(i, v_world, r, rough, toLocal);
    }
    // Ripples break the long streaks of open asphalt into dashes; puddles stay whole.
    float ripple = mix(1.0, 0.45 + 0.75 * pnoise(w.xz * 2.5, 2047, 9u), rough * vis);
    emis += streaks * wet * ripple;
  }
  // Beyond the reach of the point lights: the light of the street lamps on the streets, as the eye sees it from afar,
  // as a share of the pixel's footprint (widened by half, so the periodic lines never alias), each kind of line
  // fading into its mean before its spacing gets down to a few pixels. Arterials burn a deep sodium through every
  // built district; avenues and streets are as bright as the district round them (the light map), the avenues with
  // a brightness of their own from block to block, so the grid never reads as one even wire mesh.
  float farL = smoothstep(80.0, 240.0, dist);
  if (farL > 0.0) {
    float px = max(length(fwidth(w.xz)), 1e-3);
    float fw = px * 1.5;
    float dens = clamp(dot(v_light, vec3(0.3, 0.5, 0.2)) * 1.4, 0.0, 1.0);
    // While the lamps of a street still resolve (each its own glow point, a footprint under about 2 m) the line is
    // only the pools they throw on the asphalt; it takes their whole light as they fade out (glow points of 1.2–2.5 m
    // go between about 2 and 8 m a pixel), so the energy of a street holds from the street lamps to the line.
    float pool = mix(0.4, 1.0, smoothstep(2.0, 8.0, px));
    float city = smoothstep(0.15, 0.55, v_built);
    float artX = arterialCover(w.x, 0, fw);
    float artZ = arterialCover(w.z, 1, fw);
    float art = max(artX, artZ);
    // Trains of light on the arterials' elevated lines: trains of 96 m (four lit cars with dark gaps) every 3 km at
    // 70 m/s, each line its own direction, phase and tint (teal, violet or amber, never white); their mean once a train
    // is under a few pixels.
    float trainM = smoothstep(40.0, 120.0, px);
    float lineX = floor(w.x / 1024.0 + 0.5);
    float lineZ = floor(w.z / 1024.0 + 0.5);
    float dX = hash2(ivec2(int(lineX) & 1023, 0), 97u) < 0.5 ? -1.0 : 1.0;
    float dZ = hash2(ivec2(int(lineZ) & 1023, 1), 97u) < 0.5 ? -1.0 : 1.0;
    float pX = fract((w.z + dX * u_anim.x * 70.0) / 3000.0 + hash2(ivec2(int(lineX) & 1023, 2), 98u));
    float pZ = fract((w.x + dZ * u_anim.x * 70.0) / 3000.0 + hash2(ivec2(int(lineZ) & 1023, 3), 98u));
    // Cars of 24 m with a 4 m gap, while a car still covers a few pixels.
    float carsX = mix(step(fract(pX * 125.0), 0.83), 0.83, smoothstep(3.0, 8.0, px));
    float carsZ = mix(step(fract(pZ * 125.0), 0.83), 0.83, smoothstep(3.0, 8.0, px));
    float trains = artX * mix(step(pX, 0.032) * carsX, 0.032 * 0.83, trainM) + artZ * mix(step(pZ, 0.032) * carsZ, 0.032 * 0.83, trainM);
    float tintH = hash2(ivec2(int(artX >= artZ ? lineX : lineZ) & 1023, 6), 96u);
    vec3 trainC = tintH < 0.45 ? vec3(0.2, 0.85, 0.9) : tintH < 0.75 ? vec3(0.6, 0.35, 1.0) : vec3(1.0, 0.6, 0.25);
    float av = max(bandCover(w.x, 512.0, 16.0, fw), bandCover(w.z, 512.0, 16.0, fw));
    av = mix(av, 32.0 / 512.0, smoothstep(50.0, 110.0, px)) * (1.0 - art);
    float st = max(bandCover(w.x, 128.0, 6.0, fw), bandCover(w.z, 128.0, 6.0, fw));
    st = mix(st, 12.0 / 128.0, smoothstep(12.0, 28.0, px)) * (1.0 - max(av, art));
    // Each avenue segment (a block long) its own brightness: some lamps out, some brighter crossings.
    vec2 seg = floor(w.xz / 128.0);
    float segX = 0.45 + 1.1 * hash2(ivec2(int(floor(w.x / 512.0 + 0.5)), int(seg.y)) & 1023, 83u);
    float segZ = 0.45 + 1.1 * hash2(ivec2(int(floor(w.z / 512.0 + 0.5)), int(seg.x)) & 1023, 84u);
    // And every avenue its own brightness along runs of eight blocks (some nearly dark for a kilometre, some
    // brighter), kept until the runs blur, so the avenues never close into an even lattice.
    float runX = hash2(ivec2(int(floor(w.x / 512.0 + 0.5)) & 1023, int(floor(w.z / 1024.0)) & 1023), 85u);
    float runZ = hash2(ivec2(int(floor(w.z / 512.0 + 0.5)) & 1023, int(floor(w.x / 1024.0)) & 1023), 86u);
    float segV = mix(sx.x < sz.x ? segX : segZ, 1.0, smoothstep(60.0, 150.0, px));
    segV *= mix(0.1 + 1.6 * (sx.x < sz.x ? runX * runX : runZ * runZ), 0.65, smoothstep(250.0, 600.0, px));
    // Importance: every arterial its own rank, and every line as bright as the district it runs through, so from
    // orbit the lines are webs through the lit districts and fade out across the dark belts (no even lattice); only
    // the highest ranked arterials carry on through the dim districts.
    float hX = hash2(ivec2(int(lineX) & 1023, 4), 99u);
    float hZ = hash2(ivec2(int(lineZ) & 1023, 5), 99u);
    float rank = mix(0.25 + 1.6 * (artX >= artZ ? hX * hX : hZ * hZ), 0.8, smoothstep(300.0, 700.0, fw));
    // Near and in the middle distance every street is lit; from very high only the lit districts keep their lines.
    float hi = smoothstep(30.0, 90.0, px);
    float d2 = mix(0.35 + 0.65 * dens, dens * dens, hi);
    vec3 lines = vec3(1.0, 0.5, 0.18) * art * 1.8 * rank * mix(0.3 + 0.7 * dens, max(smoothstep(0.06, 0.55, dens), 0.45 * smoothstep(1.0, 1.5, rank)), hi) * pool
               + trainC * trains * 3.0 * (0.2 + 0.8 * dens)
               + vec3(1.0, 0.6, 0.3) * av * 0.8 * (0.05 + 0.95 * d2) * segV * pool
               + vec3(0.72, 0.82, 1.0) * st * 0.3 * (0.05 + 0.95 * d2) * pool;
    // By day the street lamps are out (each at its own height of the sun: the mean share still burning), the trains
    // and the cars' lights stay.
    float lampsOn = 1.0 - clamp((g_sunEl - ${LAMP_ON_DEG.from.toFixed(4)}) / ${(LAMP_ON_DEG.to - LAMP_ON_DEG.from).toFixed(4)}, 0.0, 1.0);
    vec3 trainL = trainC * trains * 3.0 * (0.2 + 0.8 * dens);
    // (At night lampsOn is exactly 1 and this is lines as before.)
    emis += ((lines - trainL * (1.0 - lampsOn)) * lampsOn + trainL * (1.0 - lampsOn)) * city * farL * (0.7 + 0.5 * wet);
    // The light map of the blocks between the streets (cell.ts): all of it on the levels without buildings, a share
    // on the coarse levels with buildings (the light of what they leave out), none near. The map is the light of a
    // block's own forms; seen from afar it is taken through a soft knee, so the mean of a district equals what its
    // buildings show from a few kilometres (pass 5: measured down views), while the strongest centres still pass the
    // bloom's threshold.
    float lm = u_cellLevel < 2.5 ? 1.0 : u_cellLevel < 3.5 ? 0.7 : u_cellLevel < 4.5 ? 0.25 : 0.0;
    float lmV = dot(v_light, vec3(0.3, 0.55, 0.15));
    // The residential fill never goes black: a square-root floor lifts the dim districts more than the bright ones.
    float lmY = lmV * ${LIGHT_MAP_GAIN.toFixed(3)} / (1.0 + lmV * ${LIGHT_MAP_KNEE.toFixed(3)}) + ${LIGHT_MAP_FILL.toFixed(3)} * sqrt(max(lmV, 0.0));
    // Colour: the residential fill a deep sodium, the centres gold going white where they burn brightest (the cool
    // hearts of the towers are seen up close; from orbit a city reads warm).

    // Glitter: one block in seven burns three times its district's light and the others a little under it (mean 1),
    // the burning ones gathered in clusters by a noise of a few blocks; so from orbit a district is a web of bright
    // points over a dimmer fill, never a smooth blot. Its mean once a block is under a pixel.
    vec2 bq = floor(w.xz / 128.0);
    float clump = pnoise(w.xz / 420.0, 4095, 94u);
    float pHot = 0.149 * (0.25 + 1.5 * clump);
    float hot = hash2(ivec2(bq) & 4095, 93u) < pHot ? 3.0 : (1.0 - 3.0 * pHot) / (1.0 - pHot);
    lmY *= mix(hot, 1.0, smoothstep(70.0, 170.0, px));
    vec3 lmL = lmY * mix(vec3(1.35, 0.7, 0.3), vec3(1.1, 0.98, 0.85), smoothstep(0.3, 1.4, lmY));
    // Lights in the yards and on the low roofs: one lit point in seven cells of 24 m, the mean once they blur.
    float hs = hash2(ivec2(floor(w.xz / 24.0)) & 4095, 91u);
    float spark = mix(1.0, step(0.857, hs) * 7.0, 1.0 - smoothstep(10.0, 30.0, px));
    emis += lmL * spark * (1.0 - max(max(av, st), art)) * lm * farL * windowDayMean(g_sunEl);
  }
  o_color = cityOut(lit, emis + emisCars, v_world);
}`;

export const GROUND_MATERIAL: MaterialDesc = {
  name: 'ground',
  attribs: SPHERE_PATCH_ATTRIBS,
  passes: { color: { vs: GROUND_VS, fs: GROUND_FS }, shadow: { vs: GROUND_DEPTH_VS, fs: DITHER_FADE_DEPTH_FS } },
};

// --- Signs -----------------------------------------------------------------------------------------------------------

const SIGN_VS = /* glsl */ `#include <header>
uniform vec3 u_cellOffset;
in vec3 a_pos;
in vec4 a_glyph; // code, hue, style, animation (bytes / 255)
in vec2 a_uv;
out vec3 v_world;
out vec2 v_uv;
flat out vec4 v_glyph;
void main() {
  v_world = a_pos + u_cellOffset;
  v_uv = a_uv;
  v_glyph = a_glyph * 255.0;
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;

const SIGN_FS = /* glsl */ `#include <header>
#include <noise>
${CITY_UNIFORMS}
${CITY_COMMON}
${DITHER_FADE_FS_GLSL}
${fontGlsl()}
in vec3 v_world;
in vec2 v_uv;
flat in vec4 v_glyph;
out vec4 o_color;
void main() {
  // The glyph's pixel footprint is taken before any fragment may leave (the fade's discard): derivatives need the
  // whole 2 × 2 quad.
  float glyphPx = max(fwidth(v_uv.x * 7.0), fwidth(v_uv.y * 7.0));
  ditherFade();
  sunHere(v_world);
  int code = int(v_glyph.x + 0.5);
  float hue = v_glyph.y;
  int style = int(v_glyph.z + 0.5);
  float anim = v_glyph.w;
  vec3 neon = neonColor(hue);
  float t = u_anim.x;
  // Some signs flicker, a few are broken and stutter.
  float flick = anim < 24.0 ? step(0.25, fract(sin(floor(t * 9.0 + anim) * 12.9898) * 43758.5)) : anim < 60.0 ? 0.8 + 0.2 * sin(t * 3.0 + anim) : 1.0;
  vec3 lit = vec3(0.012, 0.012, 0.018);
  vec3 emis = vec3(0.0);
  if (style == 0) {
    // A glyph: 7 × 7 pixels with gaps. Near: each pixel; far: the mean, without holes.
    vec2 g = v_uv * 7.0;
    ivec2 cell = ivec2(floor(g.x), 6 - int(floor(g.y)));
    vec2 q = fract(g) - 0.5;
    float on = glyphBit(code, cell) ? step(max(abs(q.x), abs(q.y)), 0.42) : 0.0;
    float px = glyphPx;
    float vis = 1.0 - smoothstep(0.35, 0.8, px);
    if (vis > 0.5 && on < 0.5) discard;
    emis = neon * 3.5 * flick * mix(0.38, on, vis);
    lit = vec3(0.0);
  } else if (style == 1) {
    // A screen: slow colour fields and scan lines.
    vec2 p = v_uv * vec2(3.0, 3.0);
    float k = sin(p.x * 2.1 + t * 0.9 + anim) + sin(p.y * 2.7 - t * 1.3) + sin((p.x + p.y) * 1.7 + t * 0.6 + anim * 0.1);
    vec3 a = neon;
    vec3 b = neonColor(hue + 2.0);
    vec3 c = mix(a, b, 0.5 + 0.5 * sin(k * 1.4));
    float scan = 0.85 + 0.15 * step(0.5, fract(v_uv.y * 60.0));
    float flash = step(0.97, fract(t * 0.13 + anim * 0.01));
    emis = c * (1.6 + 1.5 * flash) * scan;
  } else {
    // A panel: dark with a lit rim at the top and bottom.
    float rim = step(min(v_uv.y, 1.0 - v_uv.y), 0.06);
    emis = neon * 1.4 * flick * rim;
    lit = vec3(0.015, 0.015, 0.02);
  }
  // By day the signs stay on but dimmer (screens less so), and a panel shows its dark grey face in the daylight.
  emis *= mix(1.0, style == 1 ? 0.7 : 0.45, g_day);
  lit = mix(lit, vec3(0.07, 0.07, 0.08), g_day * (style == 0 ? 0.0 : 1.0));
  o_color = cityOut(lit, emis, v_world);
}`;

export const SIGN_MATERIAL: MaterialDesc = {
  name: 'sign',
  attribs: SIGN_ATTRIBS,
  passes: { color: { vs: SIGN_VS, fs: SIGN_FS } },
  state: { color: { cullBack: false, polygonOffset: [-1, -2] } },
};

// --- Glow points -----------------------------------------------------------------------------------------------------
// Lamps, warning lights and flames: one quad each, spread across the view, never smaller than a few pixels, added to
// what is behind. Puffs (fire tongues over the stacks, steam from the street vents) are quads that rise on a loop of
// the clock, each at its own phase: particles without any work on the CPU. Searchlights are long quads turned about
// their axis toward the eye, sweeping slowly. Drawn after everything opaque (`materialOrder` in main.ts).

const GLOW_VS = /* glsl */ `#include <header>
uniform vec4 u_anim;
uniform vec3 u_cellOffset;
uniform vec3 u_eye;
uniform vec4 u_glow;
uniform vec4 u_sun;
${SUN_GLSL}
in vec3 a_pos;
in vec4 a_corner; // x, y the corner (±1), z the phase (0–1)
in vec4 a_color;  // rgb, a kind (GLOW_KIND) / 255
in float a_size;
out vec2 v_corner;
out vec3 v_world;
flat out vec4 v_color;
flat out float v_gain;
flat out float v_life;
void main() {
  vec3 c = a_pos + u_cellOffset;
  float kind = floor(a_color.a * 255.0 + 0.5);
  float phase = a_corner.z;
  float t = u_anim.x;
  v_life = 0.0;
  v_color = vec4(a_color.rgb, kind);
  if (kind > 5.5) {
    // A drone: a light flying a round over its block, bobbing, at its own speed.
    float a = t * (0.18 + 0.2 * phase) + phase * 6.2832;
    c += localFrame(c) * vec3(cos(a) * a_size, 4.0 * sin(a * 2.3 + phase * 9.0), sin(a) * a_size);
    float mppD = metresPerPixelAt(c);
    // At least two pixels, but never more than 2 m over its size: the cell's bounds hold the largest (GLOW_GROW_M).
    float sizeD = min(max(${(0.7).toFixed(2)}, mppD * 2.0), ${(0.7 + GLOW_GROW_M).toFixed(2)});
    v_gain = max(pow(${(0.7).toFixed(2)} / sizeD, 2.0), 0.25);
    v_life = phase;
    vec3 pD = c + (u_camRight.xyz * a_corner.x + u_camUp.xyz * a_corner.y) * sizeD * 3.0;
    v_corner = a_corner.xy * 3.0;
    v_world = c;
    gl_Position = u_viewProj * vec4(pD, 1.0);
    return;
  }
  if (kind > 4.5) {
    // A searchlight: from its base toward the cloud deck, leaning and sweeping on its own phase.
    float s = t * 0.09 + phase * 6.2832;
    vec3 dir = localFrame(c) * normalize(vec3(${BEAM_TILT.toFixed(3)} * sin(s), 1.0, ${BEAM_TILT.toFixed(3)} * sin(s * 1.37 + 1.3)));
    float along = a_corner.y * 0.5 + 0.5;
    vec3 p = c + dir * a_size * along;
    vec3 side = cross(dir, normalize(u_eye - p));
    side = length(side) < 1e-4 ? vec3(1.0, 0.0, 0.0) : normalize(side);
    p += side * a_corner.x * mix(0.8, 22.0, along);
    v_corner = vec2(a_corner.x, along);
    v_world = p;
    v_gain = 1.0;
    gl_Position = u_viewProj * vec4(p, 1.0);
    return;
  }
  float base = a_size;
  if (kind > 2.5) {
    // A puff: rises on a loop, grows (steam) or shrinks (fire), drifts with the wind.
    bool fire = kind < 3.5;
    float life = fract(t * (fire ? 0.85 : 0.2) + phase);
    float rise = fire ? a_size * 6.0 : 7.0;
    // Up along the planet's up, the drift in the local horizon.
    c += localFrame(c) * vec3(0.7 * life * life * rise * (fire ? 0.35 : 0.5), life * rise, 0.35 * life * life * rise * (fire ? 0.35 : 0.5));
    base = a_size * (fire ? 1.0 - 0.45 * life : 0.5 + 1.6 * life);
    v_life = life;
  }
  float mpp = metresPerPixelAt(c);
  // Rain widens the halo a little.
  // At least 2.2 pixels, but never more than 1.6 times its size and 2 m: the cell's bounds hold the largest.
  float size = min(max(base * (1.0 + 0.6 * u_weather.w), mpp * 2.2), base * 1.6 + ${GLOW_GROW_M.toFixed(2)});
  // A point drawn larger than it is spreads the same light: dimmer per pixel, but never fainter than a third.
  v_gain = max(pow(base / size, 2.0), 0.33);
  // Street lamps and warning lights fade out where they no longer resolve (drawn several times their size): further
  // out their light is the streets' glow drawn by the ground, and a field of blown-up points would be speckle.
  if (kind < 1.5) {
    float q = base / (mpp * 2.2);
    float keep = kind < 0.5 ? smoothstep(0.08, 0.25, q) : smoothstep(0.15, 0.4, q);
    // Street lamps (over 0.4 m; the shops' lights are 0.35 m) burn only under their own height of the sun (the phase byte, sun.ts lampOn); the
    // small lights of the shops stay on by day, dimmer. Warning lights burn day and night.
    if (kind < 0.5) {
      float e = sunElevation(c);
      keep *= base > 0.4 ? lampOn(floor(a_corner.z * 127.0 + 0.5), e) : mix(1.0, 0.4, dayShare(e));
    }
    v_gain *= keep;
    if (keep <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
  }
  vec3 p = c + (u_camRight.xyz * a_corner.x + u_camUp.xyz * a_corner.y) * size * 3.0;
  v_corner = a_corner.xy * 3.0;
  v_world = c;
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;

const GLOW_FS = /* glsl */ `#include <header>
#include <noise>
${CITY_UNIFORMS}
${CITY_COMMON}
${DITHER_FADE_FS_GLSL}
in vec2 v_corner;
in vec3 v_world;
flat in vec4 v_color;
flat in float v_gain;
flat in float v_life;
out vec4 o_color;
void main() {
  ditherFade();
  sunHere(v_world);
  int kind = int(v_color.a + 0.5);
  float t = u_anim.x;
  if (kind == 5) {
    // Searchlight: a soft core across, fading along; the haze it passes through is what shows it.
    float x = v_corner.x;
    float along = v_corner.y;
    float k = exp(-x * x * 4.0) * pow(1.0 - along, 1.6) * smoothstep(0.0, 0.015, along);
    // By day a searchlight is lost in the daylight.
    vec3 e = v_color.rgb * k * 0.16 * (0.6 + 0.8 * u_weather.z) * (1.0 - g_day);
    o_color = vec4(e * u_glow.x * fogKeep(v_world), 1.0);
    return;
  }
  float r2 = dot(v_corner, v_corner);
  if (r2 > 9.0) discard;
  vec3 e;
  if (kind == 3) {
    // Fire: white-yellow at the mouth, orange, then deep red as it dies away.
    float l = v_life;
    vec3 c = mix(vec3(1.0, 0.85, 0.45) * 3.2, vec3(1.0, 0.28, 0.04) * 1.6, smoothstep(0.0, 0.6, l));
    e = c * exp(-r2 * 1.1) * pow(1.0 - l, 1.6) * v_gain;
  } else if (kind == 4) {
    // Steam: the haze's own colour brightened by the street lights, thin, fading in and out.
    float l = v_life;
    vec3 c = hazeAt(0.0) * 1.4 + vec3(0.04, 0.03, 0.03);
    e = c * exp(-r2 * 0.55) * smoothstep(0.0, 0.15, l) * (1.0 - l) * 0.55;
  } else {
    float core = exp(-r2 * 2.5) * 2.2;
    float halo = exp(-r2 * 0.45) * 0.35 * (0.6 + 0.8 * u_weather.z);
    float k = 1.0;
    if (kind == 1) {
      // Warning lights blink once a second or so, each at its own phase.
      // The phase from the place on the planet (not in render space: it keeps when the render origin moves).
      float ph = hash3(ivec3(floor((v_world - u_upCenter.xyz) * 0.5)) & 1023, 61u);
      k = fract(t * 0.75 + ph) < 0.18 ? 1.8 : 0.06;
    } else if (kind == 6) {
      // A drone's strobe over its steady light.
      k = (0.5 + (fract(t * 1.1 + v_life * 7.0) < 0.08 ? 3.0 : 0.0)) * mix(1.0, 0.5, g_day);
    } else if (kind == 2) {
      vec3 q = v_world - u_upCenter.xyz;
      k = 1.0 + 0.35 * sin(t * 9.0 + mod(q.x, 6.2832)) * sin(t * 6.1 + mod(q.z, 6.2832));
    }
    e = v_color.rgb * (core + halo) * k * v_gain * 2.4;
  }
  o_color = vec4(e * u_glow.x * glowKeep(v_world), 1.0);
}`;

export const GLOW_MATERIAL: MaterialDesc = {
  name: 'glow',
  attribs: GLOW_ATTRIBS,
  passes: { color: { vs: GLOW_VS, fs: GLOW_FS } },
  state: { color: { depthWrite: false, cullBack: false, blend: { src: 'one', dst: 'one' } } },
};

// --- Flying cars (archetype `car`) -----------------------------------------------------------------------------------
// The streamed world draws the cars as instances of one archetype: near a small faceted body with its lights, far a
// light blob that keeps a few pixels. The instance holds a lane slot (start, direction, length, speed, phase, look);
// the vertex shader moves the car along its slot from the clock: no work on the CPU, and the cars of neighbouring
// slots hand over exactly at the slot ends. The near and far forms meet in the engine's dither band.

export const CAR_MESH_ATTRIBS = { a_pos: 0, a_normal: 1, i_slot: 2, i_axis: 3, i_lane: 4, i_ring: 5 } as const;

const CAR_TRANSFORM = /* glsl */ `
uniform vec3 u_cellOffset;
uniform vec3 u_eye;
uniform vec2 u_carClock; // x the clock modulo CAR_PERIOD_S (64 s), y the whole periods modulo 2,048
in vec3 a_pos;
in vec4 a_normal; // xyz normal, w part (0 body, 1 head light, 2 tail light, 3 far blob, 4 side strip) / 127
in vec4 i_slot;   // xyz where the slot's car starts (cell metres), w its whole number of slots per period
in vec4 i_axis;   // xyz the world vector of one block metre along the slot, w the slot's length in block metres
in vec4 i_lane;   // x phase (block metres), y the slot's index round the lane's loop, z the sense along it (±1), w the lane's hash
in vec4 i_ring;   // x the slots round the loop, y the gate (0 none, 1 the car leaves through a gate at the end, 2 it comes out at the start)
// The car that runs through the slot now (carIdentity of blocks.ts), and its look (carLook): equal for the car that
// leaves a slot and the one that enters the next, so a car keeps its colours and its bob across a block and across a
// seam of the cube (the index counts round the lane's loop, the same from either face).
float carId() {
  float per = i_lane.x / i_axis.w + u_carClock.x * i_slot.w / 64.0;
  float wraps = floor(per) + mod(u_carClock.y * i_slot.w, i_ring.x);
  // Whole numbers below 2^17 throughout, so the division in mod is exact enough to land on the right whole number.
  return mod(i_lane.y - i_lane.z * wraps, i_ring.x);
}
// How much of the car is out of its gate (seam lanes end at the corner plazas): it shrinks into the ring over the last
// GATE_M of its slot, or grows out of it over the first.
float carGate() {
  float s = i_axis.w * fract(i_lane.x / i_axis.w + u_carClock.x * i_slot.w / 64.0);
  return i_ring.y < 0.5 ? 1.0 : i_ring.y < 1.5 ? clamp((i_axis.w - s) / 24.0, 0.0, 1.0) : clamp(s / 24.0, 0.0, 1.0);
}
float carLook(float id) {
  uint h = (uint(i_lane.w) * 0x9e3779b1u) ^ (uint(int(id)) * 0x85ebca6bu);
  h = (h ^ (h >> 16)) * 0x7feb352du;
  h = (h ^ (h >> 15)) * 0x846ca68bu;
  return float((h ^ (h >> 16)) & 255u);
}
vec3 carFwd() {
  return normalize(i_axis.xyz);
}
vec3 carBase(float look) {
  float len = i_axis.w;
  // The clock is taken modulo the period first (on the CPU, in double): no precision lost after long runs.
  float s = len * fract(i_lane.x / len + u_carClock.x * i_slot.w / 64.0);
  vec3 b = i_slot.xyz + i_axis.xyz * s + u_cellOffset;
  return b + localUp(b) * (0.6 * sin(u_carClock.x * ${((2 * Math.PI * 7) / 64).toFixed(6)} + look));
}
`;

const CAR_VS = /* glsl */ `#include <header>
${CAR_TRANSFORM}
out vec3 v_world;
out vec3 v_normal;
out vec2 v_blob;
flat out float v_part;
flat out float v_look;
flat out float v_tail;
void main() {
  float look = carLook(carId());
  vec3 c = carBase(look);
  ditherBandAt(c);
  float gate = carGate();
  vec3 f = carFwd();
  vec3 up = localUp(c);
  vec3 side = normalize(cross(f, up));
  float part = floor(a_normal.w * 127.0 + 0.5);
  vec3 p;
  if (part > 2.5 && part < 3.5) {
    float mpp = metresPerPixelAt(c);
    // At least 0.9 pixel, at most CAR_BLOB_M: the cell's bounds hold the largest blob.
    float size = min(max(0.9, mpp * 0.9), ${CAR_BLOB_M.toFixed(2)}) * gate;
    p = c + (u_camRight.xyz * a_pos.x + u_camUp.xyz * a_pos.y) * size * 3.0;
    v_blob = a_pos.xy * 3.0;
    // The blob shows the tail light when the car moves away from the eye, the head light when toward it.
    v_tail = step(0.0, dot(f, c - u_eye));
  } else {
    p = c + (f * a_pos.x + up * a_pos.y + side * a_pos.z) * gate;
    v_blob = vec2(0.0);
    v_tail = 0.0;
  }
  v_world = p;
  v_normal = f * a_normal.x + up * a_normal.y + side * a_normal.z;
  v_part = part;
  v_look = look;
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;

const CAR_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
#include <point-lights>
${CITY_UNIFORMS}
${CITY_COMMON}
in vec3 v_world;
in vec3 v_normal;
in vec2 v_blob;
flat in float v_part;
flat in float v_look;
flat in float v_tail;
out vec4 o_color;
void main() {
  ditherFadeBand();
  sunHere(v_world);
  vec3 emis = vec3(0.0);
  vec3 lit = vec3(0.0);
  vec3 neon = neonColor(v_look);
  if (v_part > 2.5 && v_part < 3.5) {
    float r2 = dot(v_blob, v_blob);
    if (r2 > 9.0) discard;
    float g = exp(-r2 * 3.0) * 2.0 + exp(-r2 * 0.8) * 0.2;
    vec3 c = mix(vec3(1.0, 0.95, 0.85), vec3(1.0, 0.15, 0.1), v_tail);
    emis = mix(c, neon, 0.25) * g * 2.0;
  } else if (v_part > 0.5 && v_part < 1.5) {
    emis = vec3(1.0, 0.97, 0.9) * 5.0;
  } else if (v_part > 1.5 && v_part < 2.5) {
    emis = vec3(1.0, 0.08, 0.05) * 3.5;
  } else if (v_part > 3.5) {
    emis = neon * 2.5;
  } else {
    vec3 n = normalize(v_normal);
    vec3 albedo = mix(vec3(0.05, 0.055, 0.065), vec3(0.18, 0.18, 0.2), step(0.7, fract(v_look * 0.61))) * mix(1.0, 3.0, g_day);
    lit = toDisplay(albedo * (mix(lightOn(n, 1.0, 1.0), dayLightOn(n, v_world, 1.0), g_day) + pointLights(v_world, n, 0.3)));
    vec3 toEye = normalize(u_eye - v_world);
    lit += u_cityFog.rgb * pow(1.0 - max(dot(n, toEye), 0.0), 3.0) * 0.6;
  }
  o_color = cityOut(lit, emis, v_world);
}`;

const once = (src: string, at: string, put: string): string => {
  if (src.split(at).length !== 2) throw new Error(`car material: "${at}" must occur once`);
  return src.replace(at, put);
};

export const CAR_MATERIAL: MaterialDesc = {
  name: 'car',
  attribs: CAR_MESH_ATTRIBS,
  passes: {
    color: {
      vs: once(CAR_VS, 'void main() {', `${DITHER_BAND_VS_GLSL}\nvoid main() {`),
      fs: once(CAR_FS, 'out vec4 o_color;\nvoid main() {', `out vec4 o_color;\n${DITHER_BAND_FS_GLSL}\nvoid main() {`),
    },
  },
  state: { color: { cullBack: false } },
};
/** The car material's shadow pass is left out: at night the cars throw no shadow worth a pass. */
export const CAR_DEPTH_FS = DITHER_BAND_DEPTH_FS;

// --- People on the pavements (archetype `walker`) --------------------------------------------------------------------
// A walker walks its stretch of pavement to and fro at a whole number of round trips per WALK_PERIOD_S (crowds.ts),
// placed by the vertex shader from the bounded clock: no work on the CPU. Near (to WALKER_NEAR_M) a faceted figure whose
// legs and arms swing with its steps, with an umbrella in the wet (half of them, some with a lit rim); far (to
// WALKER_FAR_M) one quad stood up toward the eye with the same silhouette, colours and lights. The engine's dither band
// fades the two forms into each other and out at the end of their reach.

export const WALKER_MESH_ATTRIBS = { a_pos: 0, a_normal: 1, i_walk0: 2, i_walk1: 3, i_walk2: 4 } as const;

const WALKER_VS = /* glsl */ `#include <header>
uniform vec3 u_cellOffset;
uniform vec3 u_eye;
uniform vec2 u_carClock; // x the clock modulo 64 s, y the whole periods modulo 2,048
in vec3 a_pos;
in vec4 a_normal; // xyz normal, w part / 127 (traffic.ts, walkerMeshNear)
in vec4 i_walk0;  // xyz the start of the stretch (cell metres), w its length (0 standing)
in vec4 i_walk1;  // xyz the world vector of one metre along the stretch (standing: the way the figure faces), w round trips per 256 s
in vec4 i_walk2;  // x phase 0–1, y the figure's 16-bit look
out vec3 v_world;
out vec3 v_normal;
out vec2 v_quad;
flat out vec4 v_info; // x part, y look, z umbrella (0/1), w moving (0/1)
vec3 swing(vec3 p, float pivotY, float a) {
  float c = cos(a), s = sin(a);
  float y = p.y - pivotY;
  return vec3(p.x * c - y * s, pivotY + p.x * s + y * c, p.z);
}
void main() {
  uint h = uint(i_walk2.y);
  // The clock in 256 s periods: four car periods (the whole periods are taken modulo 2,048, a multiple of four).
  float t = mod(u_carClock.y, 4.0) * 64.0 + u_carClock.x;
  float len = i_walk0.w;
  float moving = len > 0.0 ? 1.0 : 0.0;
  float u = fract(i_walk2.x + t * i_walk1.w / 256.0);
  // To and fro: out along the stretch in the first half of the round trip, back in the second.
  float s = len * (1.0 - abs(1.0 - 2.0 * u));
  float back = u < 0.5 ? 1.0 : -1.0;
  vec3 c = i_walk0.xyz + i_walk1.xyz * s + u_cellOffset;
  ditherBandAt(c);
  vec3 up = localUp(c);
  vec3 dir = i_walk1.xyz - up * dot(i_walk1.xyz, up);
  vec3 f = normalize(dir) * (moving > 0.5 ? back : 1.0);
  vec3 side = normalize(cross(f, up));
  // Steps: a whole number of strides of about 1.5 m per round trip, so the stride does not jump.
  float strides = max(1.0, floor(2.0 * len / 1.5 + 0.5));
  float stepA = 6.2831853 * fract(u * strides);
  float scale = 0.9 + 0.18 * float((h >> 8) & 15u) / 15.0;
  float umbrella = ((h & 3u) < 2u && u_weather.y > 0.5) ? 1.0 : 0.0;
  float part = floor(a_normal.w * 127.0 + 0.5);
  vec3 q = a_pos;
  vec3 n = a_normal.xyz;
  float legA = moving * 0.42 * sin(stepA);
  float armA = moving * 0.3 * sin(stepA);
  if (part > 0.5 && part < 1.5) q = swing(q, 0.86, legA);
  else if (part > 1.5 && part < 2.5) q = swing(q, 0.86, -legA);
  else if (part > 7.5 && part < 8.5) q = umbrella > 0.5 ? swing(q, 1.44, 0.9) : swing(q, 1.44, -armA);
  else if (part > 8.5 && part < 9.5) q = swing(q, 1.44, armA);
  else if (part > 3.5 && part < 5.5 && umbrella < 0.5) q = vec3(0.0, 1.0, 0.0);
  // A bob with the steps; standing, a slow sway.
  float sway = (1.0 - moving) * 0.03 * sin(t * 0.7 + i_walk2.x * 40.0);
  q.y += moving * 0.025 * abs(sin(stepA));
  q.x += sway * q.y;
  vec3 p;
  if (part > 5.5 && part < 6.5) {
    // The far figure: a quad of its height stood up toward the eye, at least about a pixel wide.
    float mpp = metresPerPixelAt(c);
    float w = min(max(0.3, mpp * 0.8), 1.2);
    float hgt = min(max(1.75 * scale + umbrella * 0.35, mpp * 2.0), 3.0);
    vec3 r = normalize(cross(up, normalize(u_eye - c)));
    p = c + r * a_pos.x * w + up * a_pos.y * hgt;
    v_quad = vec2(a_pos.x, a_pos.y * hgt / (1.75 * scale));
    n = vec3(0.0);
  } else {
    q *= part > 3.5 && part < 5.5 ? 1.0 : scale;
    if (part > 3.5 && part < 5.5) q.y *= scale;
    p = c + f * q.x + up * q.y + side * q.z;
    v_quad = vec2(0.0);
  }
  v_world = p;
  v_normal = f * n.x + up * n.y + side * n.z;
  v_info = vec4(part, float(h), umbrella, moving);
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;

const WALKER_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
#include <point-lights>
${CITY_UNIFORMS}
${CITY_COMMON}
in vec3 v_world;
in vec3 v_normal;
in vec2 v_quad;
flat in vec4 v_info;
out vec4 o_color;
// Clothes: mostly dark coats, some grey and brown, a few bright rain coats.
vec3 coat(uint h) {
  uint k = (h >> 4) & 15u;
  return k < 5u ? vec3(0.035, 0.04, 0.05) : k < 8u ? vec3(0.09, 0.09, 0.1) : k < 10u ? vec3(0.12, 0.07, 0.045)
       : k < 12u ? vec3(0.05, 0.065, 0.12) : k < 13u ? vec3(0.06, 0.09, 0.05) : k < 14u ? vec3(0.55, 0.06, 0.05)
       : k < 15u ? vec3(0.6, 0.5, 0.06) : vec3(0.45, 0.47, 0.5);
}
vec3 skin(uint h) {
  uint k = (h >> 12) & 3u;
  return k == 0u ? vec3(0.55, 0.38, 0.28) : k == 1u ? vec3(0.32, 0.2, 0.13) : k == 2u ? vec3(0.62, 0.47, 0.37) : vec3(0.18, 0.11, 0.07);
}
void main() {
  ditherFadeBand();
  sunHere(v_world);
  uint h = uint(v_info.y);
  float part = v_info.x;
  vec3 neon = neonColor(float((h >> 2) & 255u));
  bool rimLit = ((h >> 6) & 3u) == 0u;
  bool accent = ((h >> 9) & 7u) < 2u;
  vec3 emis = vec3(0.0);
  vec3 albedo = coat(h);
  vec3 n = normalize(v_normal + vec3(1e-6));
  if (part > 5.5 && part < 6.5) {
    // The far silhouette: legs, a coat, a head, an umbrella over it; shaded flat, lit as a figure facing the eye.
    vec2 q = v_quad;
    float y = q.y;
    float halfW = y < 0.49 ? 0.26 : y < 0.84 ? 0.42 : y < 1.0 ? 0.2 : (v_info.z > 0.5 && y < 1.22 ? 1.0 - (y - 1.0) * 2.5 : 0.0);
    if (abs(q.x) > halfW || y > 1.22) discard;
    if (y > 0.86 && y < 1.0) albedo = skin(h);
    if (y >= 1.0) {
      albedo = mix(vec3(0.08), neon * 0.25, 0.5);
      if (rimLit) emis = neon * 1.6;
    }
    if (accent && y > 0.62 && y < 0.74) emis = neon * 2.0;
    n = normalize(u_eye - v_world);
  } else if (part > 2.5 && part < 3.5) {
    albedo = skin(h);
  } else if (part > 3.5 && part < 4.5) {
    albedo = mix(vec3(0.06, 0.06, 0.07), neon * 0.3, step(0.5, fract(float(h) * 0.37)));
    if (rimLit) emis = neon * 0.25;
  } else if (part > 4.5 && part < 5.5) {
    albedo = vec3(0.05);
    if (rimLit) emis = neon * 3.0;
  } else if (part > 6.5 && part < 7.5) {
    if (accent) emis = neon * 2.5;
  } else if (part > 0.5 && part < 2.5) {
    albedo *= 0.6;
  } else if (part > 9.5) {
    // Hair or a cap: dark, now and then the coat's colour.
    albedo = ((h >> 14) & 3u) == 0u ? albedo : vec3(0.03, 0.025, 0.02) + 0.06 * float((h >> 14) & 1u);
  }
  vec3 lit = toDisplay(albedo * (mix(lightOn(n, 1.0, 1.0), dayLightOn(n, v_world, 1.0), g_day) + pointLights(v_world, n, 0.3) + 0.25));
  vec3 toEye = normalize(u_eye - v_world);
  lit += u_cityFog.rgb * pow(1.0 - max(dot(n, toEye), 0.0), 3.0) * 0.5;
  o_color = cityOut(lit, emis, v_world);
}`;

export const WALKER_MATERIAL: MaterialDesc = {
  name: 'walker',
  attribs: WALKER_MESH_ATTRIBS,
  passes: {
    color: {
      vs: once(WALKER_VS, 'void main() {', `${DITHER_BAND_VS_GLSL}\nvoid main() {`),
      fs: once(WALKER_FS, 'void main() {', `${DITHER_BAND_FS_GLSL}\nvoid main() {`),
    },
  },
  state: { color: { cullBack: false } },
};

// --- Sky -------------------------------------------------------------------------------------------------------------
// A box round the eye, drawn first without depth: the night sky over a lit city. At the horizon it is exactly the
// city's fog colour (the haze meets it without a seam); higher up a low cloud deck lit orange and magenta from below,
// thinning toward a dark zenith.

export const SKY_ATTRIBS = { a_pos: 0 } as const;

const SKY_VS = /* glsl */ `#include <header>
uniform vec3 u_eye;
in vec3 a_pos;
out vec3 v_dir;
void main() {
  v_dir = a_pos;
  vec4 p = u_viewProj * vec4(u_eye + a_pos * 50.0, 1.0);
  gl_Position = p;
}`;

const SKY_FS = /* glsl */ `#include <header>
#include <noise>
${CITY_UNIFORMS}
${CITY_COMMON}
in vec3 v_dir;
out vec4 o_color;
// Under the deck the box hides the engine's air behind it; above the deck it fades out, so from high up the stars
// and the rim of the air show, and only a glow of the city's haze stays along the planet's limb.
void main() {
  vec3 d = normalize(v_dir);
  sunHere(u_eye);
  vec3 up = localUp(u_eye);
  float he = max(localHeight(u_eye), 0.0);
  float y = max(dot(d, up), 0.0);
  // The haze a ray along the ground would run through, as the city's materials see it (hazeFor).
  vec3 horizon = hazeAt(0.35 * min(he, 1500.0));
  // By day the deck's underside: a pale grey, a little darker overhead where the cloud is thickest; at dusk a
  // grey-violet over the warm band.
  vec3 zenith = mix(vec3(0.012, 0.012, 0.03), vec3(0.44, 0.44, 0.49), g_day) + vec3(0.1, 0.07, 0.14) * g_dusk * (1.0 - g_day);
  vec3 c = mix(horizon, zenith, smoothstep(0.0, 0.55, y));
  // A cloud deck at 1,500 m lit from below by the city: brighter where it is near (low over the horizon it merges).
  float t = max(1500.0 - he, 50.0) / max(y, 0.02);
  vec3 dl = transpose(localFrame(u_eye)) * d;
  vec2 q = dl.xz * t / 900.0 + vec2(u_anim.x * 0.004 + u_anim.y * 14.4, u_anim.x * 0.002 + u_anim.y * 7.2);
  float cl = vnoise(q, 71u) * 0.6 + vnoise(q * 2.3, 72u) * 0.3 + vnoise(q * 5.1, 73u) * 0.1;
  float cover = smoothstep(0.35, 0.75, cl + 0.25 * u_snow.w);
  vec3 under = horizon * (1.2 + 0.6 * u_glow.y * (1.0 - g_day)) * (0.65 + 0.35 * cl);
  // By day the deck's banks show as darker and lighter billows of grey (thick cloud darker), not one flat sheet.
  if (g_day > 0.0) under = mix(under, mix(vec3(0.36, 0.36, 0.41), vec3(0.7, 0.7, 0.74), smoothstep(0.25, 0.85, 1.0 - cl + 0.15 * vnoise(q * 9.0, 74u))), g_day);
  c = mix(c, under, cover * smoothstep(0.02, 0.12, y) * (1.0 - smoothstep(0.6, 1.0, y) * 0.5));
  // Dusk and dawn: the low sun under the deck's edge lights a band along the horizon toward it, and the underside of
  // the clouds over that band from below, warm.
  if (g_dusk > 0.0) {
    vec3 sl = transpose(localFrame(u_eye)) * u_sun.xyz;
    vec2 sh = sl.xz / max(length(sl.xz), 1e-4);
    vec2 dh = dl.xz / max(length(dl.xz), 1e-4);
    float toward = pow(max(dot(sh, dh), 0.0), 2.5);
    // A narrow warm band at the horizon, a wider rose-grey skirt over it, the cloud undersides just over the band
    // warm where they are thin; higher up the sky stays the grey-violet of the dusk.
    // The band glows behind the far skyline: a little under the eye's level (on this small planet the true horizon
    // lies 14° under it from 800 m, hidden by the city), fading out above and below, so the sky box under it stays the
    // haze and not a flat warm backdrop.
    float rr = u_upCenter.w / (u_upCenter.w + he);
    float yb = dot(d, up) + 0.3 * sqrt(max(1.0 - rr * rr, 0.0));
    float band = exp(-yb * yb / 0.006) + 0.22 * exp(-yb * yb / 0.04);
    float glowK = g_dusk * smoothstep(-7.0, -1.0, g_sunEl) * toward;
    c += vec3(1.0, 0.5, 0.24) * 0.85 * glowK * band;
    c += vec3(0.75, 0.42, 0.34) * 0.3 * glowK * cover * smoothstep(0.02, 0.08, yb) * (1.0 - smoothstep(0.08, 0.3, yb)) * (1.2 - cl);
  }
  // Above the deck: the box goes, the limb glow stays.
  float keep = 1.0 - smoothstep(1400.0, 2600.0, he);
  vec3 e = u_eye - u_upCenter.xyz;
  float b = dot(e, d);
  float rmin = sqrt(max(dot(e, e) - b * b, 0.0));
  float over = rmin - u_upCenter.w;
  // A thin limb: the city's light scattered in the lowest air, a bright line hugging the disc and a faint violet
  // shell above it.
  // It is the night city's light: it shows where the limb itself lies in the night, wherever the eye is.
  float limb = b < 0.0 && over > 0.0 ? (1.0 - keep) : 0.0;
  float limbDay = limb > 0.0 ? dayShare(degrees(asin(clamp(dot(normalize(e - d * b), u_sun.xyz), -1.0, 1.0)))) : 1.0;
  // (The haze of that night: the day terms set aside while it is taken.)
  float dayEye = g_day;
  float duskEye = g_dusk;
  g_day = 0.0;
  g_dusk = 0.0;
  vec3 glowC = (vec3(0.5, 0.55, 1.0) * 0.35 * exp(-over / 450.0) + hazeAt(0.0) * 0.9 * exp(-over / 1800.0)) * limb * (1.0 - limbDay);
  g_day = dayEye;
  g_dusk = duskEye;
  o_color = vec4(c * keep + glowC, keep);
}`;

export const SKY_MATERIAL: MaterialDesc = {
  name: 'neon-sky',
  attribs: SKY_ATTRIBS,
  passes: { color: { vs: SKY_VS, fs: SKY_FS } },
  // Premultiplied: the box over the engine's air, fading out above the deck.
  state: { color: { depthTest: false, depthWrite: false, cullBack: false, blend: { src: 'one', dst: 'one-minus-src-alpha' } } },
};

// --- Cloud deck ------------------------------------------------------------------------------------------------------
// The deck seen from above: a sphere 1,500 m over the city (a unit cube sphere placed by `u_upCenter`), its breaks from
// noise on the direction (three crossed projections, so it has no seam on the cube's edges), lit from below by the
// city's haze. Under the deck the sky box draws it; the shell fades in as the eye climbs through it.

/** Height of the cloud deck above the sphere, metres (the sky box draws its underside at the same height). */
export const DECK_M = 1500;

const CLOUD_VS = /* glsl */ `#include <header>
in vec3 a_pos;
out vec3 v_dir;
out vec3 v_world;
void main() {
  v_dir = a_pos;
  vec3 p = u_upCenter.xyz + a_pos * (u_upCenter.w + ${DECK_M.toFixed(1)});
  v_world = p;
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;

const CLOUD_FS = /* glsl */ `#include <header>
#include <noise>
${CITY_UNIFORMS}
${CITY_COMMON}
in vec3 v_dir;
in vec3 v_world;
out vec4 o_color;
float deckNoise(vec3 d, float k, uint s) {
  return (vnoise(d.xy * k, s) + vnoise(d.yz * k + 5.3, s + 1u) + vnoise(d.zx * k + 9.1, s + 2u)) / 3.0;
}
void main() {
  vec3 d = normalize(v_dir);
  sunHere(v_world);
  float k = u_upCenter.w / 2200.0;
  vec2 drift = vec2(u_anim.x * 0.0003 + u_anim.y * 1.08, 0.0);
  // Weather systems of some ten kilometres with their own banks of a few: from orbit a separate layer with breaks.
  float cl = deckNoise(d + vec3(drift, 0.0), k * 0.45, 70u) * 0.45 + deckNoise(d + vec3(drift, 0.0), k, 71u) * 0.35 + deckNoise(d, k * 2.7, 74u) * 0.2;
  // Banks and wide breaks: even in rain the deck covers well under half of the disc (pass 5).
  float cover = smoothstep(0.56, 0.7, cl + 0.08 * u_snow.w);
  float he = localHeight(u_eye);
  float fadeIn = smoothstep(${(DECK_M - 150).toFixed(1)}, ${(DECK_M + 600).toFixed(1)}, he);
  // Seen from above the cloud is darker than the city under it: a dim blue-grey top, lit by the city along the thin
  // edges of its breaks, where the light from below comes through.
  float edge = smoothstep(0.0, 0.35, cover) * (1.0 - smoothstep(0.35, 0.9, cover));
  vec3 c = vec3(0.018, 0.018, 0.03) + hazeAt(0.0) * (0.08 + 0.6 * edge) * (0.7 + 0.3 * u_glow.y);
  // The sun's side: the tops lit from above, white-grey, thicker banks brighter, the thin edges of the breaks a
  // little darker; across the terminator a soft band, warm where the sun grazes the tops (its light reaches the deck
  // a few degrees after it has set on the ground under it). Kept under the bloom's threshold.
  float mu = dot(d, u_sun.xyz);
  float topLit = smoothstep(-0.1, 0.3, mu);
  if (topLit > 0.0) {
    vec3 top = mix(vec3(0.78, 0.44, 0.3), vec3(0.63, 0.64, 0.69), smoothstep(0.03, 0.35, mu)) * (0.3 + 0.7 * smoothstep(-0.06, 0.55, mu));
    top *= 0.72 + 0.35 * smoothstep(0.3, 1.0, cover) - 0.15 * edge;
    c = mix(c, top, topLit);
  }
  // Lightning lights some of the clouds from inside.
  // A strike lights the clouds within a few kilometres of its point (u_flash.yzw), patchy.
  float fl = length(u_flash.yzw);
  float near = fl > 0.0 ? 1.0 - smoothstep(700.0, 5000.0, length(d - u_flash.yzw / fl) * u_upCenter.w) : 0.0;
  float strike = fl * near * (0.35 + 0.65 * smoothstep(0.4, 0.7, deckNoise(d, k * 1.5, 90u)));
  c += vec3(0.6, 0.65, 0.95) * strike * 2.5 * cover;
  // The bolt: a thin jagged channel of about 5 km through the deck at the strike, with two branches, lit while the
  // pulse lasts (u_flash is zero between the pulses). Its course from the strike's place (a new strike, a new bolt).
  vec3 bolt = vec3(0.0);
  if (fl > 0.0) {
    vec3 sd = u_flash.yzw / fl;
    vec3 e1 = normalize(cross(sd, abs(sd.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 e2 = cross(sd, e1);
    vec2 q = vec2(dot(d - sd, e1), dot(d - sd, e2)) * u_upCenter.w;
    uint bs = uint(floor(abs(sd.x) * 9973.0 + abs(sd.z) * 7919.0)) & 1023u;
    float px = max(length(fwidth(q)), 1.0);
    float wdt = max(9.0, px * 1.2);
    // The main channel along e1, wandering sideways at two scales.
    float y0 = 420.0 * (vnoise(vec2(q.x / 900.0, 0.5), 120u + bs) - 0.5) + 110.0 * (vnoise(vec2(q.x / 160.0, 1.5), 121u + bs) - 0.5);
    float main = (1.0 - smoothstep(0.0, wdt, abs(q.y - y0))) * (1.0 - smoothstep(1800.0, 2600.0, abs(q.x)));
    // Two branches leaving it at a slant, thinner and shorter.
    float br = 0.0;
    for (int b = 0; b < 2; b++) {
      float x0 = (hash2(ivec2(int(bs), b), 122u) - 0.5) * 2600.0;
      float sgn = b == 0 ? 1.0 : -1.0;
      vec2 r = q - vec2(x0, 420.0 * (vnoise(vec2(x0 / 900.0, 0.5), 120u + bs) - 0.5));
      // Along the branch (55° off the channel) and across it.
      vec2 dirB = vec2(0.57, 0.82 * sgn);
      float al = dot(r, dirB);
      float ac = dot(r, vec2(-dirB.y, dirB.x)) - 90.0 * (vnoise(vec2(al / 140.0, 2.5 + float(b)), 123u + bs) - 0.5);
      br += (1.0 - smoothstep(0.0, wdt * 0.7, abs(ac))) * step(0.0, al) * (1.0 - smoothstep(600.0, 1100.0, al)) * 0.6;
    }
    // Sub-pixel channels keep their light over the pixel instead of growing.
    bolt = vec3(0.85, 0.85, 1.0) * clamp(fl, 0.0, 1.0) * max(main, br) * min(1.0, 12.0 / wdt) * 10.0 * (0.35 + 0.65 * cover) * fadeIn;
  }
  float a = cover * mix(0.85, 0.95, topLit) * fadeIn;
  // Lit from below: the cloud lets through a share of the city's light under it, scattered (thick banks less than
  // thin ones), so over a bright centre the deck glows with it and over the dark belts it stays dark. With the
  // premultiplied blend the alpha is what the cloud takes away from what is behind it. A lit top hides more.
  float through = mix(0.42, 0.22, smoothstep(0.5, 1.0, cover)) * mix(1.0, 0.4, topLit);
  o_color = vec4(c * a + bolt, a * (1.0 - through));
}`;

export const CLOUD_MATERIAL: MaterialDesc = {
  name: 'neon-deck',
  attribs: SKY_ATTRIBS,
  passes: { color: { vs: CLOUD_VS, fs: CLOUD_FS } },
  state: { color: { depthTest: true, depthWrite: false, cullBack: false, blend: { src: 'one', dst: 'one-minus-src-alpha' } } },
};

// --- The player's craft ------------------------------------------------------------------------------------------------
// One mesh placed by uniforms each frame (render-space position and its three axes): faceted, lit by the lamps near it
// and the haze around it, its lights, thrusters and neon emissive for the bloom.

const CRAFT_VS = /* glsl */ `#include <header>
uniform vec3 u_craftPos;
uniform float u_craftThrust;
uniform vec3 u_craftRight;
uniform vec3 u_craftUp;
uniform vec3 u_craftFwd;
in vec3 a_pos;
in vec4 a_normal;
in vec4 a_color;
out vec3 v_world;
out vec3 v_normal;
out vec4 v_color;
void main() {
  mat3 m = mat3(u_craftRight, u_craftUp, u_craftFwd);
  v_world = u_craftPos + m * a_pos;
  v_normal = m * a_normal.xyz;
  v_color = a_color;
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;

const CRAFT_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
#include <point-lights>
${CITY_UNIFORMS}
${CITY_COMMON}
uniform float u_craftThrust;
uniform vec3 u_craftRight;
uniform vec3 u_craftFwd;
in vec3 v_world;
in vec3 v_normal;
in vec4 v_color;
out vec4 o_color;
void main() {
  vec3 n = normalize(v_normal);
  sunHere(v_world);
  vec3 albedo = v_color.rgb;
  float e = v_color.a;
  // A thruster's mouth (alpha 254/255) burns with the thrust: a dim idle glow, bright at full thrust and boost.
  bool mouth = e > 0.993 && e < 0.998;
  if (mouth) e = 1.0;
  vec3 up = localUp(v_world);
  float sky = dot(n, up);
  // The city lights the hull from below and the sides (warm haze), the sky a little from above; each facet keeps
  // its own shade, so the faceted silhouette reads.
  vec3 haze = hazeAt(localHeight(v_world) + 100.0);
  vec3 amb = haze * (0.45 + 0.55 * clamp(-sky, 0.0, 1.0)) * 0.9 + vec3(0.05, 0.06, 0.1) * clamp(sky, 0.0, 1.0);
  // Facets in their own shades: the craft's own axes against the facet's normal.
  albedo *= 0.72 + 0.28 * abs(dot(n, normalize(u_craftRight * 0.6 + u_craftFwd * 0.8)));
  vec3 lit = toDisplay(albedo * u_warmTint.rgb * (mix(lightOn(n, 1.0, 1.0), dayLightOn(n, v_world, 1.0), g_day) + pointLights(v_world, n, 0.3))) + albedo * amb * (1.0 - 0.6 * g_day);
  // The rim: the glow of the city round it on the edges facing away from the eye.
  vec3 toEye = normalize(u_eye - v_world);
  float fres = pow(1.0 - max(dot(toEye, n), 0.0), 3.0);
  lit += (haze * 1.4 + vec3(0.1, 0.12, 0.2)) * fres * (1.0 - e);
  // A gloss: the brightest light of the street mirrored on the upper facets.
  lit += haze * 0.6 * pow(max(dot(reflect(-toEye, n), up), 0.0), 8.0) * (1.0 - e);
  float gain = mouth ? 0.25 + 1.6 * u_craftThrust : 1.0;
  vec3 emis = albedo * e * 4.0 * gain;
  o_color = cityOut(lit * (1.0 - e), emis, v_world);
}`;

// The thruster plumes: crossed quads behind each mouth, stretched backward with the thrust, additive.
const PLUME_VS = /* glsl */ `#include <header>
uniform vec3 u_craftPos;
uniform vec3 u_craftRight;
uniform vec3 u_craftUp;
uniform vec3 u_craftFwd;
uniform float u_craftThrust;
in vec3 a_pos;
in vec2 a_plume;
in vec4 a_color;
out vec2 v_plume;
out vec4 v_color;
out vec3 v_world;
void main() {
  mat3 m = mat3(u_craftRight, u_craftUp, u_craftFwd);
  float len = 0.5 + 3.2 * u_craftThrust;
  vec3 p = a_pos - vec3(0.0, 0.0, a_plume.y * len);
  v_world = u_craftPos + m * p;
  v_plume = a_plume;
  v_color = a_color;
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;

const PLUME_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
${CITY_UNIFORMS}
${CITY_COMMON}
uniform float u_craftThrust;
in vec2 v_plume;
in vec4 v_color;
in vec3 v_world;
out vec4 o_color;
void main() {
  sunHere(v_world);
  float across = 1.0 - smoothstep(0.0, 1.0, abs(v_plume.x));
  float along = pow(1.0 - v_plume.y, 1.6);
  // A white-hot core near the mouth, the neon colour further back, flickering a little.
  float flick = 0.85 + 0.15 * sin(u_anim.x * 61.0 + v_plume.y * 9.0);
  vec3 c = mix(v_color.rgb, vec3(1.0), across * (1.0 - v_plume.y) * 0.6);
  float k = across * along * flick * (0.15 + 0.85 * u_craftThrust) * 1.1;
  o_color = vec4(c * k * u_glow.x, 0.0);
}`;

export const PLUME_MATERIAL: MaterialDesc = {
  name: 'neon-plume',
  attribs: PLUME_ATTRIBS,
  passes: { color: { vs: PLUME_VS, fs: PLUME_FS } },
  state: { color: { depthWrite: false, cullBack: false, blend: { src: 'one', dst: 'one' } } },
};

export const CRAFT_MATERIAL: MaterialDesc = {
  name: 'neon-craft',
  attribs: CRAFT_ATTRIBS,
  passes: { color: { vs: CRAFT_VS, fs: CRAFT_FS } },
};

// --- Ships in orbit -----------------------------------------------------------------------------------------------------
// Lights circling the planet a few kilometres over the deck, each on its own great circle at its own speed: seen from
// above the clouds and from orbit, not from the street (the deck hides them).

export const SHIP_ATTRIBS = { a_e1: 0, a_e2: 1, a_orbit: 2, a_corner: 3 } as const;

const SHIP_VS = /* glsl */ `#include <header>
uniform vec4 u_anim;
uniform vec3 u_eye;
in vec3 a_e1;
in vec3 a_e2;
in vec4 a_orbit;  // height over the sphere (m), angular speed (rad/s), phase (rad), hue 0–1
in vec2 a_corner;
out vec2 v_corner;
flat out vec3 v_color;
flat out float v_keep;
void main() {
  float a = a_orbit.z + mod(u_anim.x * a_orbit.y, 6.2831853) + mod(mod(a_orbit.y * 3600.0, 6.2831853) * u_anim.y, 6.2831853);
  vec3 c = u_upCenter.xyz + (u_upCenter.w + a_orbit.x) * (cos(a) * a_e1 + sin(a) * a_e2);
  float size = max(14.0, metresPerPixelAt(c) * 2.5);
  vec3 p = c + (u_camRight.xyz * a_corner.x + u_camUp.xyz * a_corner.y) * size * 3.0;
  v_corner = a_corner * 3.0;
  float h = a_orbit.w;
  v_color = h < 0.33 ? vec3(1.0, 0.85, 0.6) : h < 0.66 ? vec3(0.6, 0.85, 1.0) : vec3(1.0, 0.3, 0.7);
  v_keep = smoothstep(${(DECK_M + 200).toFixed(1)}, ${(DECK_M + 1500).toFixed(1)}, localHeight(u_eye));
  gl_Position = u_viewProj * vec4(p, 1.0);
}`;

const SHIP_FS = /* glsl */ `#include <header>
in vec2 v_corner;
flat in vec3 v_color;
flat in float v_keep;
out vec4 o_color;
void main() {
  float r2 = dot(v_corner, v_corner);
  if (r2 > 9.0 || v_keep <= 0.0) discard;
  vec3 e = v_color * (exp(-r2 * 2.5) * 3.0 + exp(-r2 * 0.5) * 0.25) * v_keep;
  o_color = vec4(e, 1.0);
}`;

export const SHIP_MATERIAL: MaterialDesc = {
  name: 'neon-ships',
  attribs: SHIP_ATTRIBS,
  passes: { color: { vs: SHIP_VS, fs: SHIP_FS } },
  state: { color: { depthWrite: false, cullBack: false, blend: { src: 'one', dst: 'one' } } },
};
