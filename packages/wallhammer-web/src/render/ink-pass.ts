// Outlines from the visible surface, after the display grade. No geometry pass or normal buffer.
import type { RGB } from '../base/math.ts';
import { sceneDepthMap } from '../base/view.ts';
import type { DepthProjection } from '../base/view.ts';
import { FULLSCREEN_VS, GRADE_GLSL, GRADE_UNIFORMS_GLSL } from '../gpu/index.ts';
import type { Device, PresentPass, Program } from '../gpu/index.ts';
import { displayColor, unitInterval } from './style-options.ts';

export interface InkPassOptions {
  /** Share of the outline colour, 0–1. At zero the depth copy is skipped. Default 0.55. */
  strength?: number;
  /** Width on the drawing surface in pixels, 0.5–4. Default 1. */
  thickness?: number;
  /** Ink in display space, '#rrggbb' or three components in 0–1. Default '#37283c'. */
  color?: string | RGB;
  /** Stationary paper grain, 0–1. Default 0. */
  grain?: number;
  /** Fade over [start, end] metres along a perspective view. True means [120, 280]. Default false. */
  distanceFade?: boolean | readonly [number, number];
}

function inkFs(graded: boolean): string {
  return /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_src;
uniform sampler2D u_depth;
uniform vec4 u_map;
uniform bool u_reversed;
uniform vec3 u_ink;
uniform float u_strength;
uniform float u_grain;
uniform float u_width;
uniform vec2 u_fade;
${graded ? GRADE_UNIFORMS_GLSL : ''}out vec4 o_color;

// Return an affine quantity over each projected plane, increasing towards the eye.
// In perspective this is 1 / metres, in orthographic views the linear depth from the far plane.
float proximity(ivec2 p) {
  float d = texelFetch(u_depth, p, 0).r;
  if (u_reversed ? d <= 0.0 : d >= 1.0) return 0.0;
  if (u_map.x == 0.0) return u_reversed ? d : 1.0 - d;
  if (u_map.x == 3.0) return 1.0 / max(exp2(d / u_map.w) - 1.0, 1e-8);
  float z = u_reversed ? d : d * 2.0 - 1.0;
  return max(0.0, (z - u_map.y) / (u_map.z * u_map.w));
}

// The second difference vanishes on a slope. Take only the near side of a break.
// Skip an axis without a full pair of samples so the canvas border never gets a line.
float edgeAt(ivec2 p, ivec2 room, int radius, float q) {
  ivec2 h = ivec2(radius, 0);
  float x = room.x < radius ? 0.0 : 2.0*q - proximity(p+h) - proximity(p-h);
  float y = room.y < radius ? 0.0 : 2.0*q - proximity(p+h.yx) - proximity(p-h.yx);
  float jump = max(x,y);
  return u_map.x == 0.0 ? smoothstep(0.0004,0.003,jump) : smoothstep(0.003,0.022,jump/q);
}

float outline(ivec2 p) {
  float q = proximity(p);
  if (q <= 0.0) return 0.0;
  float fade = 1.0;
  if (u_map.x > 0.0 && u_fade.y > 0.0) {
    fade -= smoothstep(u_fade.x, u_fade.y, 1.0/q);
    if (fade <= 0.0) return 0.0;
  }
  ivec2 room = min(p, textureSize(u_depth,0) - 1 - p);
  float edge = 0.0;
  for (int i = 1; i <= 4; ++i) {
    float weight = clamp(u_width - float(i-1), 0.0, 1.0);
    if (weight <= 0.0) break;
    edge = max(edge, weight * edgeAt(p,room,i,q));
  }
  return edge * fade;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(u_src,p,0).rgb${graded ? ' * u_gradeLift.w' : ''};
${graded ? GRADE_GLSL : ''}  if (u_strength > 0.0) c = mix(c, u_ink, outline(p) * u_strength);
  float grain = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(0.06711,0.005838)))) - 0.5;
  o_color = vec4(clamp(c + grain * u_grain * 0.078, 0.0, 1.0), 1.0);
}`;
}

/** A full-screen pass for depth outlines and optional paper grain. */
export class InkPass implements PresentPass {
  private readonly device: Device;
  private plain: Program | null = null;
  private graded: Program | null = null;
  private readonly map = { vec4: [0, 0, 0, 0] as [number, number, number, number] };
  private ink: RGB = [0, 0, 0];
  private amount = 0.55;
  private width = 1;
  private noise = 0;
  private fade: readonly [number, number] = [0, 0];
  private bound = false;

  constructor(device: Device, options: InkPassOptions = {}) {
    this.device = device;
    this.set({ ...options, color: options.color ?? '#37283c' });
  }

  /** Updates only the supplied settings. An invalid update keeps all the old settings. */
  set(o: InkPassOptions): void {
    const strength = unitInterval('InkPass strength', o.strength ?? this.amount);
    const grain = unitInterval('InkPass grain', o.grain ?? this.noise);
    const color = o.color === undefined ? this.ink : displayColor('InkPass color', o.color);
    const width = o.thickness ?? this.width;
    if (!(Number.isFinite(width) && width >= 0.5 && width <= 4)) throw new Error('InkPass thickness must be 0.5–4 pixels');
    if (o.distanceFade !== undefined) {
      const fade = o.distanceFade === true ? [120, 280] as const : o.distanceFade;
      if (fade && !(Number.isFinite(fade[0]) && Number.isFinite(fade[1]) && fade[0] >= 0 && fade[1] > fade[0])) {
        throw new Error('InkPass distanceFade needs two increasing, non-negative distances');
      }
      this.fade = fade ? [fade[0], fade[1]] : [0, 0];
    }
    this.amount = strength;
    this.noise = grain;
    this.width = width;
    this.ink = color;
  }

  setProjection(p: Readonly<DepthProjection> | null): void {
    if (p) sceneDepthMap(this.device.depthMode, p.viewProj, p.logScale, this.map.vec4);
    else this.map.vec4.fill(0);
  }

  program(graded: boolean): Program {
    if (graded) return (this.graded ??= this.device.program('present (ink, graded)', FULLSCREEN_VS, inkFs(true)));
    return (this.plain ??= this.device.program('present (ink)', FULLSCREEN_VS, inkFs(false)));
  }

  bind(p: Program): void {
    const depth = this.amount > 0 ? this.device.sceneDepth() : null;
    this.bound = !!depth;
    if (depth) this.device.texture(1, depth);
    // Without depth, use the valid source sampler on unit zero and skip all depth reads.
    p.int('u_depth', depth ? 1 : 0);
    p.int('u_reversed', this.device.depthMode === 'reversed' ? 1 : 0);
    p.set('u_map', this.map);
    p.vec3('u_ink', ...this.ink);
    p.float('u_strength', depth ? this.amount : 0);
    p.float('u_width', this.width);
    p.float('u_grain', this.noise);
    p.vec2('u_fade', ...this.fade);
  }

  done(): void {
    if (this.bound) this.device.texture(1, null);
    this.bound = false;
  }

  dispose(): void {
    if (this.plain) this.device.deleteProgram(this.plain);
    if (this.graded) this.device.deleteProgram(this.graded);
    this.plain = this.graded = null;
  }
}
