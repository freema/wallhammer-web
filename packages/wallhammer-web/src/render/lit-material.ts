// Ready lit materials: a material description built from a vertex layout and a surface colour, lit in the canonical
// order of the include `<surface>` (registered by the environment link): the surface colour × the hour's tint × the
// sun and the sky's light, then the display curve, the fog and the haze. `slopeShadedMaterial` colours a surface by
// its slope: one pair of colours where it lies flat, another where it is steep, varied by two scales of noise.
// `vertexLitMaterial` works the same light out at the vertices, for low-poly scenes on phones.

import type { VertexAttrib, VertexLayout } from '../base/data.ts';
import type { DrawState, MaterialDesc } from '../base/material.ts';
import { normalize } from '../base/math.ts';
import type { RGB } from '../base/math.ts';
import { INSTANCE_SET_GLSL, instanceSetAttribs } from './instance-sets.ts';
import { TOON_GLSL, toonBody } from './toon.ts';
import type { ToonMaterialOptions } from './toon.ts';
import { DEPTH_FS } from './shadow-glsl.ts';

/** Options of `litMaterial`. */
export interface LitMaterialOptions {
  /** Name of the material and of its programs. */
  name: string;
  /**
   * The mesh's vertex layout. It holds `a_pos` (3 components) and `a_normal` (3 or 4; the normal is xyz, of any
   * length); `a_color` (3 or 4 components) reaches the fragment shader as `vec4 v_color` (alpha 1 with three). Other
   * attributes are bound and not read. Locations follow the layout's order (`attribs` of the result).
   */
  layout: VertexLayout;
  /**
   * The surface colour, linear 0–1: a constant, `'uniform'` for `uniform vec3 u_albedo` set by the layer, or a GLSL
   * expression of type `vec3` that may read `n` (unit normal), `v_world`, `v_color` and, with `instanced`, `v_extra`.
   * Default `v_color.rgb` when the layout has `a_color`, otherwise grey 0.6.
   */
  albedo?: RGB | 'uniform' | string;
  /**
   * GLSL after the fragment shader's inputs and before `main`: uniforms and functions `albedo` calls (with
   * `slopeShadedMaterial`, before its colour function, so `after` may call them). Default none.
   */
  declarations?: string;
  /** Further includes of the fragment shader, written before `<surface>` (a slot's, say). Default none. */
  includes?: readonly string[];
  /**
   * Copies drawn by an instance set (`InstanceSetLayer`): every vertex is placed by its record (`INSTANCE_SET_GLSL`),
   * whose four free numbers reach the fragment shader as `vec4 v_extra`; the record's locations follow the layout's.
   * Default false.
   */
  instanced?: boolean;
  /** Draws a shadow pass, so the surface casts shadows. It receives them either way. Default true. */
  castShadows?: boolean;
  /** How far the shadow lookup moves along the normal, in shadow map texels (`sunVisibility`). Default 1. */
  shadowOffsetTexels?: number;
  /**
   * Point lights of a `PointLightSet`: includes `<point-lights>` and adds `pointLights(v_world, n, wrap)` to the light
   * (`wrap` 0–1: how far round the terminator they reach). Default none.
   */
  pointLights?: { wrap: number };
  /** Draw state of the colour pass, on top of the pass's base state. Default none. */
  state?: DrawState;
}

const num = (x: number): string => {
  if (!Number.isFinite(x)) throw new Error(`litMaterial: ${x} is not a finite number`);
  const s = String(x);
  return /[.eE]/.test(s) ? s : `${s}.0`;
};
const vec3 = (c: RGB): string => `vec3(${num(c[0])}, ${num(c[1])}, ${num(c[2])})`;

/** The GLSL type of an attribute of `size` components. */
const glslType = (size: number): string => (size === 1 ? 'float' : `vec${size}`);

/**
 * A lit material: the vertex shader passes the world position, the normal and the vertex colour on; the fragment
 * shader evaluates `albedo` and lights it with `shadeSurface` of `<surface>` (the sun's share from `sunVisibility`).
 * Draw it with a `MeshLayer` (or an `InstanceSetLayer` with `instanced`); the environment link must be in place
 * (`createEngine` does that).
 */
export function litMaterial(o: LitMaterialOptions): MaterialDesc {
  const lights = o.pointLights ? `, pointLights(v_world, n, ${num(o.pointLights.wrap)})` : '';
  const lighting = [...(o.pointLights ? ['point-lights'] : []), 'surface'];
  const body = `  float sun = sunVisibility(v_world, n, ${num(o.shadowOffsetTexels ?? 1)});
  o_color = vec4(shadeSurface(albedo, n, v_world, sun, 1.0${lights}), 1.0);`;
  return pixelMaterial('litMaterial', o, lighting, body);
}

/** A palette colour multiplied by stepped sun and shadow tints, in display space. */
export function toonMaterial(o: ToonMaterialOptions): MaterialDesc {
  const lighting = o.receive === 'none' ? [] : ['shadow'];
  return pixelMaterial('toonMaterial', o, lighting, toonBody(o, num(o.shadowOffsetTexels ?? 1)), TOON_GLSL);
}

// The two per-pixel looks share the vertex and shadow programs, attribute bindings and albedo contract.
function pixelMaterial(who: string, o: LitMaterialOptions, lighting: string[], body: string, functions = ''): MaterialDesc {
  const { attribs, normal, color, instanced } = readLayout(who, o);
  const inputs = o.layout.attribs.map((a) => `in ${glslType(a.size)} ${a.name};`).join('\n');
  const n = normal.size === 3 ? 'a_normal' : 'a_normal.xyz';
  const vColor = color ? (color.size === 3 ? 'vec4(a_color, 1.0)' : 'a_color') : '';
  const vs = /* glsl */ `#include <header>
${instanced ? INSTANCE_SET_GLSL : ''}${inputs}
out vec3 v_world;
out vec3 v_normal;
${color ? 'out vec4 v_color;\n' : ''}${instanced ? 'out vec4 v_extra;\n' : ''}void main() {
  v_world = ${instanced ? 'instancePoint(a_pos)' : 'a_pos'};
  v_normal = ${instanced ? `instanceNormal(${n})` : n};
${color ? `  v_color = ${vColor};\n` : ''}${instanced ? '  v_extra = i_extra;\n' : ''}  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;

  const albedo = o.albedo === undefined ? (color ? 'v_color.rgb' : 'vec3(0.6)') : o.albedo === 'uniform' ? 'u_albedo' : typeof o.albedo === 'string' ? o.albedo : vec3(o.albedo);
  const includes = [...(o.includes ?? []), ...lighting].map((i) => `#include <${i}>\n`).join('');
  const fs = /* glsl */ `#include <header>
${includes}${functions}${o.albedo === 'uniform' ? 'uniform vec3 u_albedo;\n' : ''}in vec3 v_world;
in vec3 v_normal;
${color ? 'in vec4 v_color;\n' : ''}${instanced ? 'in vec4 v_extra;\n' : ''}out vec4 o_color;
${o.declarations ? `${o.declarations}\n` : ''}void main() {
  vec3 n = normalize(v_normal);
  vec3 albedo = ${albedo};
${body}
}`;

  const shadow = o.castShadows === false ? {} : { shadow: instanced ? { vs: instancedDepthVs(o.layout), fs: DEPTH_FS } : ('depth' as const) };
  return { name: o.name, attribs, passes: { ...shadow, color: { vs, fs } }, ...(o.state ? { state: { color: o.state } } : {}) };
}

/** The shadow pass of an instanced lit material: the vertex placed by its record, into the light's clip space. */
function instancedDepthVs(layout: VertexLayout): string {
  const pos = layout.attribs.find((a) => a.name === 'a_pos')!;
  return /* glsl */ `#include <header>
${INSTANCE_SET_GLSL}uniform mat4 u_lightRender;
in vec${pos.size} a_pos;
void main() {
  gl_Position = u_lightRender * vec4(instancePoint(a_pos), 1.0);
}`;
}

/** The parts of the layout the lit materials read, checked, and the attribute locations. */
function readLayout(who: string, o: Pick<LitMaterialOptions, 'name' | 'layout' | 'instanced'>): { attribs: Record<string, number>; normal: VertexAttrib; color: VertexAttrib | undefined; instanced: boolean } {
  const attribs: Record<string, number> = {};
  o.layout.attribs.forEach((a, i) => {
    if (a.integer) throw new Error(`${who} ${o.name}: attribute ${a.name} is read as an integer`);
    attribs[a.name] = i;
  });
  const pos = o.layout.attribs.find((a) => a.name === 'a_pos');
  const normal = o.layout.attribs.find((a) => a.name === 'a_normal');
  const color = o.layout.attribs.find((a) => a.name === 'a_color');
  if (!pos || pos.size !== 3) throw new Error(`${who} ${o.name}: the layout needs a_pos of 3 components`);
  if (!normal || normal.size < 3) throw new Error(`${who} ${o.name}: the layout needs a_normal of 3 or 4 components`);
  if (color && color.size < 3) throw new Error(`${who} ${o.name}: a_color needs 3 or 4 components`);
  const instanced = o.instanced === true;
  if (instanced) Object.assign(attribs, instanceSetAttribs(o.layout.attribs.length));
  return { attribs, normal, color, instanced };
}

/** Options of `vertexLitMaterial`. */
export interface VertexLitMaterialOptions extends LitMaterialOptions {
  /**
   * The shadows on the surface. `'sharp'` (default): one lookup per pixel, a hard edge. `'soft'`: the filter of
   * `litMaterial`, 16 lookups per pixel. `'vertex'`: the soft lookup once per vertex; the pixels cost nothing, and a
   * shadow is only as fine as the mesh. `'none'`: no scene shadows and no cloud shadows; for an engine made without
   * shadows, or a surface that needs none.
   */
  receive?: 'sharp' | 'soft' | 'vertex' | 'none';
  /**
   * A light of the material's own instead of the environment's: it stays as it is at every hour, and the colours reach
   * the canvas as written (`albedo` × light, no tint, display curve, fog or haze). For a board or a map with a drawn
   * look, whose shadows are part of the picture. `receive` is then `'none'`; point lights are refused.
   */
  light?: FixedLight;
  /** How solid the surface is, 0–1: a number or a GLSL `float` expression of what `albedo` may read. Blending is set in `state`. Default 1. */
  alpha?: number | string;
  /**
   * GLSL statements at the end of the fragment shader, for the little that has to be finer than the mesh (glints on
   * water): they may change `vec3 col` and read `v_world` and the frame block (`u_time`). Default none.
   */
  pixel?: string;
}

/**
 * A sun and a half-sphere of sky that never change (`VertexLitMaterialOptions.light`). A face gets `ground` from below
 * to `sky` from above, by how far its normal points up, plus `sun` × the cosine to `toSun`. `{ sun: [0, 0, 0],
 * sky: [1, 1, 1], ground: [1, 1, 1] }` draws the colours as they are.
 */
export interface FixedLight {
  /** Direction towards the sun, of any length. Default straight up. */
  toSun?: readonly [number, number, number];
  sun: RGB;
  sky: RGB;
  ground: RGB;
}

/**
 * A lit material that works its light out at the vertices: the surface colour, the light, the display curve, the fog
 * and the haze are those of `litMaterial` (`<surface>`), evaluated once in the sun and once in the shade per vertex. The
 * fragment shader only mixes the two by the sun that reaches the pixel (`receive`). For low-poly meshes with a normal
 * per face, whose light is even over a face anyway, on devices short of pixel speed. `albedo`, `declarations` and
 * `includes` belong to the vertex shader here, so a pattern finer than the mesh does not show; there is no derivative.
 */
export function vertexLitMaterial(o: VertexLitMaterialOptions): MaterialDesc {
  const { attribs, normal, color, instanced } = readLayout('vertexLitMaterial', o);
  const receive = o.receive ?? (o.light ? 'none' : 'sharp');
  if (o.light && receive !== 'none') throw new Error(`vertexLitMaterial ${o.name}: a fixed light receives no shadows (receive '${receive}')`);
  if (o.light && o.pointLights) throw new Error(`vertexLitMaterial ${o.name}: a fixed light takes no point lights`);
  const byPixel = receive === 'sharp' || receive === 'soft';
  const offset = num(o.shadowOffsetTexels ?? 1);
  const inputs = o.layout.attribs.map((a) => `in ${glslType(a.size)} ${a.name};`).join('\n');
  const n = normal.size === 3 ? 'a_normal' : 'a_normal.xyz';
  const albedo = o.albedo === undefined ? (color ? 'v_color.rgb' : 'vec3(0.6)') : o.albedo === 'uniform' ? 'u_albedo' : typeof o.albedo === 'string' ? o.albedo : vec3(o.albedo);
  const lights = o.pointLights ? `, pointLights(v_world, n, ${num(o.pointLights.wrap)})` : '';
  const includes = [...(o.includes ?? []), ...(o.pointLights ? ['point-lights'] : []), ...(o.light ? [] : ['surface'])].map((i) => `#include <${i}>\n`).join('');
  const alpha = typeof o.alpha === 'number' ? num(o.alpha) : (o.alpha ?? '');
  const passWorld = byPixel || o.pixel !== undefined;
  const lit = (sun: string): string => (o.light ? `(albedo) * ${fixedLight(o.light)}` : `shadeSurface(albedo, n, v_world, ${sun}, 1.0${lights})`);
  // `v_world`, `v_color` and `v_extra` keep the names they have in litMaterial's fragment shader, so the same `albedo`
  // fits both; only what the pixels need is passed on.
  const vs = /* glsl */ `#include <header>
${includes}${o.albedo === 'uniform' ? 'uniform vec3 u_albedo;\n' : ''}${instanced ? INSTANCE_SET_GLSL : ''}${inputs}
${passWorld ? 'out ' : ''}vec3 v_world;
${byPixel ? 'out vec3 v_normal;\nout vec3 v_shade;\n' : ''}${alpha ? 'out float v_alpha;\n' : ''}out vec3 v_lit;
${color ? 'vec4 v_color;\n' : ''}${instanced ? 'vec4 v_extra;\n' : ''}${o.declarations ? `${o.declarations}\n` : ''}void main() {
  v_world = ${instanced ? 'instancePoint(a_pos)' : 'a_pos'};
  vec3 n = ${instanced ? `instanceNormal(${n})` : `normalize(${n})`};
${color ? `  v_color = ${color.size === 3 ? 'vec4(a_color, 1.0)' : 'a_color'};\n` : ''}${instanced ? '  v_extra = i_extra;\n' : ''}  vec3 albedo = ${albedo};
${
  byPixel
    ? `  v_normal = n;
  v_lit = ${lit('1.0')};
  v_shade = ${lit('0.0')};`
    : `  v_lit = ${lit(receive === 'vertex' ? `sunVisibility(v_world, n, ${offset})` : '1.0')};`
}
${alpha ? `  v_alpha = ${alpha};\n` : ''}  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;
  const fs = /* glsl */ `#include <header>
${byPixel ? '#include <shadow>\n' : ''}${passWorld ? 'in vec3 v_world;\n' : ''}${byPixel ? 'in vec3 v_normal;\nin vec3 v_shade;\n' : ''}${alpha ? 'in float v_alpha;\n' : ''}in vec3 v_lit;
out vec4 o_color;
void main() {
${byPixel ? `  float sun = ${receive === 'soft' ? 'sunVisibility' : 'sunVisibilitySharp'}(v_world, normalize(v_normal), ${offset});\n  vec3 col = mix(v_shade, v_lit, sun);` : '  vec3 col = v_lit;'}
${o.pixel ? `${o.pixel}\n` : ''}  o_color = vec4(col, ${alpha ? 'v_alpha' : '1.0'});
}`;
  const shadow = o.castShadows === false ? {} : { shadow: instanced ? { vs: instancedDepthVs(o.layout), fs: DEPTH_FS } : ('depth' as const) };
  return { name: o.name, attribs, passes: { ...shadow, color: { vs, fs } }, ...(o.state ? { state: { color: o.state } } : {}) };
}

/** The light a face with the unit normal `n` gets from a fixed light, a GLSL expression of type `vec3`. */
function fixedLight(l: FixedLight): string {
  const lift: RGB = [l.sky[0] - l.ground[0], l.sky[1] - l.ground[1], l.sky[2] - l.ground[2]];
  const to = normalize(l.toSun ?? [0, 1, 0]);
  return `(${vec3(l.ground)} + ${vec3(lift)} * (0.5 + 0.5 * n.y) + ${vec3(l.sun)} * max(dot(n, ${vec3(to)}), 0.0))`;
}

/** Options of `slopeShadedMaterial`. */
export interface SlopeShadedOptions extends Omit<LitMaterialOptions, 'albedo'> {
  /** The colour where the surface lies flat: two colours, mixed by the noise (0 the first, 1 the second), linear 0–1. */
  flat: readonly [RGB, RGB];
  /** The colour where it is steep, the same way. */
  steep: readonly [RGB, RGB];
  /**
   * The slope as the up component of the unit normal (1 level, 0 a wall): at or below `slope[0]` the steep colour, at
   * or above `slope[1]` the flat one, a smooth step between. Default [0.7, 0.85].
   */
  slope?: readonly [number, number];
  /**
   * The noise that mixes each pair: two cell sizes in metres over the horizontal plane (weights 0.6 and 0.4); the
   * smaller fades out where its cells shrink below two pixels (`detailVisibleAt`). Default [7, 1.9].
   */
  noiseM?: readonly [number, number];
  /** Seeds of the two noise scales. Default [11, 12]. */
  seeds?: readonly [number, number];
  /**
   * GLSL statements run after the colour is made, before the light: they may change `vec3 col` and read `n`,
   * `v_world`, `patchN` (the noise, 0–1). Default none.
   */
  after?: string;
}

/**
 * A lit surface coloured by its slope (`litMaterial` with a ready `albedo`): meadow and earth, grass and rock or any
 * pair of looks, the flat pair where the normal points up, the steep pair on slopes, each pair mixed by two scales of
 * value noise. Height field meshes (`HEIGHT_FIELD_LAYOUT`) and any layout with `a_pos` and `a_normal` fit.
 */
export function slopeShadedMaterial(o: SlopeShadedOptions): MaterialDesc {
  const [s0, s1] = o.slope ?? [0.7, 0.85];
  const [m0, m1] = o.noiseM ?? [7, 1.9];
  const [k0, k1] = o.seeds ?? [11, 12];
  for (const k of [k0, k1]) if (!Number.isInteger(k) || k < 0) throw new Error(`slopeShadedMaterial ${o.name}: seed ${k} is not a whole number ≥ 0`);
  const declarations = /* glsl */ `${o.declarations ? `${o.declarations}\n` : ''}vec3 slopeShade(vec3 n) {
  float patchN = vnoise(v_world.xz / ${num(m0)}, ${k0}u) * 0.6 + vnoise(v_world.xz / ${num(m1)}, ${k1}u) * 0.4 * detailVisibleAt(${num(m1)}, v_world);
  vec3 flatC = mix(${vec3(o.flat[0])}, ${vec3(o.flat[1])}, patchN);
  vec3 steepC = mix(${vec3(o.steep[0])}, ${vec3(o.steep[1])}, patchN);
  vec3 col = mix(steepC, flatC, smoothstep(${num(s0)}, ${num(s1)}, n.y));
${o.after ? `${o.after}\n` : ''}  return col;
}`;
  const lit: LitMaterialOptions = { name: o.name, layout: o.layout, albedo: 'slopeShade(n)', declarations };
  if (o.includes) lit.includes = o.includes;
  if (o.instanced !== undefined) lit.instanced = o.instanced;
  if (o.castShadows !== undefined) lit.castShadows = o.castShadows;
  if (o.shadowOffsetTexels !== undefined) lit.shadowOffsetTexels = o.shadowOffsetTexels;
  if (o.pointLights) lit.pointLights = o.pointLights;
  if (o.state) lit.state = o.state;
  return litMaterial(lit);
}
