import type { RGB } from '../base/math.ts';
import { hexColor } from '../core/palette.ts';

/** Validate a display-space option before it becomes a uniform or a shader literal. */
export function unitInterval(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be a number in 0–1`);
  return value;
}

export function displayColor(name: string, color: RGB | string): RGB {
  if (typeof color === 'string') return hexColor(color);
  if (color.length !== 3) throw new Error(`${name} needs three components`);
  return [unitInterval(name, color[0]), unitInterval(name, color[1]), unitInterval(name, color[2])];
}
