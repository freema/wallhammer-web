// The town behind the plain: a ring of tall buildings far outside the blasts, made by `buildTowerMesh` of gen-arch
// from a footprint, a height, a colour and a seed each. The mesh has no windows; `FACADE_GLSL` draws them in the
// fragment shader, integrated over the pixel, so the far town does not flicker while the view orbits, and the share of
// rooms with a light on is one number that follows the hour. The land runs out to it and both fade into the page's
// background. Nothing here can be hit: the destruction model knows the five structures alone.

import type { MaterialDesc } from 'wallhammer-web/base';
import { FACADE_GLSL, TOWER_ATTRIBS } from 'wallhammer-web/gen-arch';
import type { TowerSpec } from 'wallhammer-web/gen-arch';
import { HeightField, rand, streamSeed } from 'wallhammer-web/gen-core';
import { GROUND_Y, LAND_AIR_GLSL, SIZE } from './scene.ts';

/** The view turns round the plain's middle at up to 220 m; the first row stands well outside. */
const NEAR_M = 340;
/** How far the land and the town reach from the plain's middle, metres. */
export const SKYLINE_M = 1000;

const WALLS: readonly [number, number, number][] = [
  [0.44, 0.41, 0.4],
  [0.36, 0.38, 0.43],
  [0.5, 0.42, 0.35],
  [0.27, 0.31, 0.38],
  [0.56, 0.53, 0.48],
];

/** The town's recipes: three rings, the tallest in the middle one, with gaps to see through. */
export function skylineSpecs(): TowerSpec[] {
  const seed = streamSeed('destruction', 'skyline');
  const list: TowerSpec[] = [];
  for (let ring = 0; ring < 3; ring++) {
    const n = 46 + ring * 14;
    for (let i = 0; i < n; i++) {
      const id = ring * 100 + i;
      const r = (k: number): number => rand(seed, id, k);
      if (r(0) < 0.12) continue;
      const angle = ((i + 0.6 * r(1)) / n) * Math.PI * 2;
      const away = NEAR_M + ring * 105 + 45 * r(2);
      // Two centres where the town grows tall, low houses between them.
      const centre = Math.max(Math.cos(angle - 0.9), Math.cos(angle - 3.6) * 0.8, 0) ** 3;
      const height = 16 + 30 * r(3) + centre * (50 + 110 * r(4)) * (ring === 1 ? 1.2 : 0.85);
      list.push({
        x: SIZE / 2 + Math.cos(angle) * away,
        z: SIZE / 2 + Math.sin(angle) * away,
        y: GROUND_Y,
        width: 24 + 16 * r(5),
        depth: 20 + 12 * r(6),
        height,
        yaw: -angle + Math.PI / 2 + 0.3 * (r(7) - 0.5),
        seed: id,
        shops: false,
        wall: WALLS[Math.floor(r(8) * WALLS.length)]!,
      });
    }
  }
  return list;
}

/** The land round the plain, a hand under it so the two never share a depth. */
export function outerLand(): HeightField {
  const stepM = 100;
  const n = Math.ceil((2 * SKYLINE_M) / stepM) + 1;
  const origin = SIZE / 2 - SKYLINE_M;
  return HeightField.sample({ stepM, cols: n, rows: n, originX: origin, originZ: origin, heightAt: () => GROUND_Y - 0.08 });
}

const SKYLINE_VS = /* glsl */ `#include <header>
in vec3 a_pos;
in vec4 a_normal;
in vec4 a_wall;
in uvec4 a_code;
in vec4 a_color;
out vec3 v_world;
out vec2 v_uv;
flat out vec2 v_size;
flat out vec3 v_normal;
flat out uvec4 v_code;
flat out vec3 v_color;
void main() {
  v_world = a_pos;
  v_uv = a_wall.xy;
  v_size = a_wall.zw;
  v_normal = normalize(a_normal.xyz);
  v_code = a_code;
  v_color = a_color.rgb;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}`;

const SKYLINE_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
uniform vec4 u_haze;  // the background's display colour, and how much of the town it takes at the far edge
uniform vec3 u_eye;   // the eye in world metres
uniform float u_lit;  // share of rooms with a light on
in vec3 v_world;
in vec2 v_uv;
flat in vec2 v_size;
flat in vec3 v_normal;
flat in uvec4 v_code;
flat in vec3 v_color;
out vec4 o_color;
${LAND_AIR_GLSL}
${FACADE_GLSL}
void main() {
  vec3 n = v_normal;
  vec3 eye = normalize(u_eye - v_world);
  // Along the wall, up, out of it: the frame the façade is drawn in.
  vec3 t = abs(n.y) > 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(n.z, 0.0, -n.x);
  Facade f = facade(v_uv, v_size, v_code, v_color, vec3(dot(eye, t), eye.y, dot(eye, n)), u_lit);
  vec3 c = toDisplay(f.base * u_warmTint.rgb * lightOnAt(v_world, n, 1.0, f.ao));
  // Panes throw back the sky, more of it seen aslant.
  float fresnel = 0.08 + 0.5 * pow(1.0 - max(dot(eye, n), 0.0), 4.0);
  c = mix(c, u_haze.rgb, f.glass * fresnel);
  // The air over the town is thickest at its feet, where it is the land's own: the houses stand in it.
  float away = distance(u_eye.xz, v_world.xz);
  float air = u_haze.a * mix(1.0 - exp(-away * 0.0008), landAir(away), exp(-max(v_world.y, 0.0) / 22.0));
  c = mix(applyFog(c, v_world), u_haze.rgb, clamp(air, 0.0, 1.0));
  o_color = vec4(max(c, c + f.glow * (1.0 - 0.6 * air)), 1.0);
}`;

export const SKYLINE_MATERIAL: MaterialDesc = {
  name: 'skyline',
  attribs: TOWER_ATTRIBS,
  passes: { color: { vs: SKYLINE_VS, fs: SKYLINE_FS } },
};
