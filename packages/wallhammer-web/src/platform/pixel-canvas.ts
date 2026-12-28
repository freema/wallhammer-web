// A canvas shown in visible pixels: scaled up without smoothing, each drawn pixel over the same whole number of the
// screen's. The canvas's CSS size is rounded up to whole drawn pixels, so it may reach past its parent on the right and
// at the bottom by less than one of them; the parent cuts that off.

import type { Canvas } from './canvas.ts';

export interface PixelSizeOptions {
  /** Device pixels a drawn pixel covers on each axis: a whole number from 1 up. */
  pixelSize: number;
  /**
   * Called at once and whenever the ratio changes (another size, another screen, a zoomed page) with the drawn pixels
   * per CSS pixel: hand it to `Engine.setMaxPixelRatio`.
   */
  onRatio(ratio: number): void;
}

export interface PixelSizeBinding {
  /** Device pixels a drawn pixel covers now. */
  readonly pixelSize: number;
  /** Drawn pixels per CSS pixel now. */
  readonly ratio: number;
  /** Changes the size (`pixelSizeAt` of core turns a `PixelBudget`'s ratio into one). Returns whether it changed. */
  set(pixelSize: number): boolean;
  /** Stops watching and takes back the styles it set. */
  dispose(): void;
}

/**
 * Fits a canvas to its parent in whole drawn pixels and shows them unsmoothed (`image-rendering: pixelated`). The
 * parent gives the size: it must have one of its own (not from the canvas) and `overflow: hidden`.
 */
export function bindPixelSize(canvas: Canvas, o: PixelSizeOptions): PixelSizeBinding {
  const parent = canvas.parentElement;
  if (!parent) throw new Error('bindPixelSize: the canvas is not in a page');
  const box = parent;
  const { style } = canvas;
  const before = { width: style.width, height: style.height, imageRendering: style.imageRendering };
  let size = checked(o.pixelSize);
  let ratio = 0;
  const fit = (): void => {
    const dpr = window.devicePixelRatio || 1;
    // The parent's edge in device pixels, up to whole drawn ones, back in CSS pixels.
    const css = (edge: number): string => `${(Math.ceil(Math.round(edge * dpr) / size) * size) / dpr}px`;
    const r = box.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      style.width = css(r.width);
      style.height = css(r.height);
    }
    const next = dpr / size;
    if (next === ratio) return;
    ratio = next;
    o.onRatio(next);
  };
  style.imageRendering = 'pixelated';
  const observer = new ResizeObserver(fit);
  observer.observe(box);
  // A change of the device's pixel ratio alone (the page zoomed, moved to another screen) comes as a resize.
  window.addEventListener('resize', fit);
  fit();
  return {
    get pixelSize() {
      return size;
    },
    get ratio() {
      return ratio;
    },
    set(pixelSize) {
      if (checked(pixelSize) === size) return false;
      size = pixelSize;
      fit();
      return true;
    },
    dispose() {
      observer.disconnect();
      window.removeEventListener('resize', fit);
      Object.assign(style, before);
    },
  };
}

function checked(size: number): number {
  if (!Number.isInteger(size) || size < 1) throw new Error(`bindPixelSize: a pixel size is a whole number of device pixels from 1 up, not ${size}`);
  return size;
}
