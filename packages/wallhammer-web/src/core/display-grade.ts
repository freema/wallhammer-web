// The grade of the finished picture on the CPU: the type, the grade that changes nothing, and the arithmetic the
// device's copy to the canvas applies to every pixel (`GRADE_GLSL` of gpu after the exposure, then a clamp), so code
// below the GPU (a game's rules, a check of colours, a picture made on the CPU) can grade a colour as the screen will.

import type { Vec3, Vec3Out } from '../base/index.ts';

/**
 * A grade of the finished picture, applied to every pixel when the offscreen main target is copied to the canvas
 * (`Device.grade`). In this order: `exposure` multiplies the colour; `lift` raises the dark end toward a colour
 * (`c + lift × (1 − c)`) and `gain` multiplies the result; `gamma` bends the middle (`c ^ (1 / gamma)`, above 1
 * brighter); `saturation` moves the colour away from its grey (0 grey, 1 unchanged); `contrast` moves it away from the
 * middle grey 0.5. The result is clamped to 0–1.
 */
export interface DisplayGrade {
  exposure: number;
  contrast: number;
  saturation: number;
  lift: readonly [number, number, number];
  gamma: readonly [number, number, number];
  gain: readonly [number, number, number];
}

/** The grade that changes nothing. */
export const DEFAULT_DISPLAY_GRADE: DisplayGrade = { exposure: 1, contrast: 1, saturation: 1, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1] };

/** Weights of the grey a colour is saturated away from (Rec. 709 luma, as the shader). */
const LUMA = [0.2126, 0.7152, 0.0722] as const;

/**
 * `rgb` (linear 0–1 per channel, as the main target holds it) graded by `grade` as the device's copy to the canvas
 * grades it: exposure, lift and gain, gamma (`1 / max(gamma, 0.001)` per channel, as the device hands it over),
 * saturation, contrast, then clamped to 0–1. Written into `out` (which may be `rgb`) or a new array. The GPU computes
 * in 32-bit floats; the twin in doubles.
 */
export function applyDisplayGrade<O extends Vec3Out = Vec3>(rgb: ArrayLike<number>, grade: DisplayGrade, out?: O): O {
  const o = out ?? ([0, 0, 0] as unknown as O);
  let r = rgb[0]! * grade.exposure;
  let g = rgb[1]! * grade.exposure;
  let b = rgb[2]! * grade.exposure;
  // Lift toward a colour, then gain.
  r = (r + grade.lift[0] * (1 - r)) * grade.gain[0];
  g = (g + grade.lift[1] * (1 - g)) * grade.gain[1];
  b = (b + grade.lift[2] * (1 - b)) * grade.gain[2];
  // Gamma on what is not negative.
  r = Math.pow(Math.max(r, 0), 1 / Math.max(grade.gamma[0], 1e-3));
  g = Math.pow(Math.max(g, 0), 1 / Math.max(grade.gamma[1], 1e-3));
  b = Math.pow(Math.max(b, 0), 1 / Math.max(grade.gamma[2], 1e-3));
  // Saturation away from the grey: GLSL's mix(grey, c, s) = grey · (1 − s) + c · s.
  const grey = r * LUMA[0] + g * LUMA[1] + b * LUMA[2];
  const s = grade.saturation;
  r = grey * (1 - s) + r * s;
  g = grey * (1 - s) + g * s;
  b = grey * (1 - s) + b * s;
  // Contrast about the middle grey.
  const k = grade.contrast;
  o[0] = Math.min(Math.max((r - 0.5) * k + 0.5, 0), 1);
  o[1] = Math.min(Math.max((g - 0.5) * k + 0.5, 0), 1);
  o[2] = Math.min(Math.max((b - 0.5) * k + 0.5, 0), 1);
  return o;
}
