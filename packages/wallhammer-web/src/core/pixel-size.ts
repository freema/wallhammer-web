// Drawn pixels that cover a whole number of the device's: a picture meant to be seen in its pixels looks even only
// when each of them is scaled up by the same whole number. The pixel ratio that gives a size (`Engine.setMaxPixelRatio`)
// and the ratios of several sizes, for a `PixelBudget` that may step only between even ones. Pure arithmetic; the
// canvas itself is fitted by `bindPixelSize` of platform.

function checkSize(who: string, size: number): void {
  if (!Number.isInteger(size) || size < 1) throw new Error(`${who}: a pixel size is a whole number of device pixels from 1 up, not ${size}`);
}

/**
 * The pixel ratio (drawn pixels per CSS pixel) at which every drawn pixel covers `size` × `size` device pixels on a
 * screen of `devicePixelRatio`.
 */
export function pixelSizeRatio(devicePixelRatio: number, size: number): number {
  checkSize('pixelSizeRatio', size);
  if (!(devicePixelRatio > 0)) throw new Error(`pixelSizeRatio: the device's pixel ratio must be positive, not ${devicePixelRatio}`);
  return devicePixelRatio / size;
}

/** The pixel size whose ratio lies nearest to `ratio` (at least 1): what a `PixelBudget` over `pixelSizeSteps` chose. */
export function pixelSizeAt(devicePixelRatio: number, ratio: number): number {
  return Math.max(1, Math.round(devicePixelRatio / ratio));
}

/** The ratios of several pixel sizes for `PixelBudgetOptions.steps`: the best (the smallest pixels) first, each once. */
export function pixelSizeSteps(devicePixelRatio: number, sizes: readonly number[]): number[] {
  return [...new Set(sizes)].sort((a, b) => a - b).map((s) => pixelSizeRatio(devicePixelRatio, s));
}
