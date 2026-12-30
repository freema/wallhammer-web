// Fragment lighting shared by the ready material and surfaces with their own pigment and animation.
import type { RGB } from '../base/math.ts';
import type { LitMaterialOptions } from './lit-material.ts';
import { displayColor, unitInterval } from './style-options.ts';

export interface ToonMaterialOptions extends Omit<LitMaterialOptions, 'pointLights'> {
  /** Surface colour in display space. Accepts the same attributes, uniform and expressions as litMaterial. */
  albedo?: LitMaterialOptions['albedo'];
  /** Number of light levels including shade and full sun, integer 2–8. Default 3. */
  steps?: number;
  /** Shade multiplier in display space, '#rrggbb' or RGB in 0–1. Default '#98a6c7'. */
  shadowTint?: RGB | string;
  /** Sun multiplier in display space, '#rrggbb' or RGB in 0–1. Default '#fff9ed'. */
  lightTint?: RGB | string;
  /** Minimum half-width of a transition in cosine units, 0–0.5. Zero still filters a pixel. */
  softness?: number;
  /** Mix of continuous diffuse light (0) and stepped light (1). Default 1. */
  strength?: number;
  /** Shadow lookup per pixel. Default 'soft'. Independent of castShadows. */
  receive?: 'sharp' | 'soft' | 'none';
  /** Fragment statements after lighting. They may change vec3 col and read float light. */
  pixel?: string;
}

/** Fragment helper for custom materials. The inputs are a signed cosine, visibility in 0–1,
 * number of levels, minimum transition half-width and strength. No frame or texture dependencies. */
export const TOON_GLSL = /* glsl */ `
float toonLight(float cosine, float visibility, int steps, float softness, float strength) {
  float width = max(max(0.001, fwidth(cosine) * 0.55), softness);
  float bands = 0.0;
  // Lift the first lit band above the halfway tone. With two levels the one transition goes to full light.
  for (int i = 0; i < 7; ++i) {
    if (i >= steps - 1) break;
    float threshold = 0.045 + 0.95 * float(i) / float(steps - 1);
    float weight = (i == 0 ? 2.0 : 1.0) / float(steps);
    bands += weight * smoothstep(threshold - width, threshold + width, cosine);
  }
  float direct = smoothstep(0.33, 0.68, visibility);
  return mix(max(0.0,cosine) * visibility, bands * direct, strength);
}
`;

/** Fragment statements for the same per-pixel inputs as litMaterial. */
export function toonBody(o: ToonMaterialOptions, offset: string): string {
  const name = `toonMaterial ${o.name}`;
  const steps = o.steps ?? 3;
  const softness = unitInterval(name + ' softness', o.softness ?? 0);
  const strength = unitInterval(name + ' strength', o.strength ?? 1);
  if (!Number.isInteger(steps) || steps < 2 || steps > 8) throw new Error(name + ' steps must be an integer in 2–8');
  if (softness > 0.5) throw new Error(name + ' softness must be at most 0.5');
  const shade = displayColor(name + ' shadowTint', o.shadowTint ?? '#98a6c7');
  const sun = displayColor(name + ' lightTint', o.lightTint ?? '#fff9ed');
  const lookup = o.receive === 'sharp' ? 'sunVisibilitySharp' : 'sunVisibility';
  const visible = o.receive === 'none' ? '1.0' : `${lookup}(v_world, n, ${offset})`;
  return /* glsl */ `  float light = toonLight(dot(n, u_sunDir.xyz), ${visible}, ${steps}, float(${softness}), float(${strength}));
  vec3 col = albedo * mix(vec3(${shade.join(', ')}), vec3(${sun.join(', ')}), light);
${o.pixel ? o.pixel + '\n' : ''}  o_color = vec4(col, 1.0);`;
}
