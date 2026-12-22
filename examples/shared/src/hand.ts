// What the example pages do differently on a touch screen, in one place: whether the page is held in a hand, and how
// many pixels it draws there. The pads, the sound and the picture's own savings are each page's.

import { PixelBudget } from 'wallhammer-web/core';

/** What is read of the page's hash (`pageParams`). */
interface HashText {
  given(name: string): boolean;
  text(name: string): string | null;
}

/** Is the pointer a finger? `touch=1` and `touch=0` in the page's hash say so by hand. */
export function onTouch(q: HashText): boolean {
  return q.given('touch') ? q.text('touch') === '1' : matchMedia('(pointer: coarse)').matches;
}

/** What `PagePixels` needs of an engine. */
interface PixelTarget {
  readonly frameSeconds: number;
  setMaxPixelRatio(ratio: number | undefined): boolean;
}

/**
 * The canvas pixels of a page, `pr=` in its hash: a number is a fixed cap of the pixel ratio (0: none), `auto` lets
 * the engine's `PixelBudget` choose it from the frame times. Without `pr` a touch screen has `auto`, every other
 * screen the page's own cap.
 */
export class PagePixels {
  private readonly budget: PixelBudget | null;
  private readonly fixed: number;

  constructor(q: HashText, touch: boolean, cap: number) {
    const text = q.text('pr');
    const asked = Number(text);
    this.fixed = text !== null && text !== '' && Number.isFinite(asked) ? asked : cap;
    this.budget = text === 'auto' || (touch && text === null) ? new PixelBudget({ steps: [2, 1.6, 1.3, 1, 0.8, 0.65], start: 1.3 }) : null;
  }

  /** For `EngineOptions.maxPixelRatio`; undefined: the device's own ratio. */
  get cap(): number | undefined {
    if (this.budget) return this.budget.ratio;
    return this.fixed > 0 ? this.fixed : undefined;
  }

  /** Call once per frame. Only a `moving` picture may ask for more pixels: a still one costs less than what comes next. */
  frame(engine: PixelTarget, moving: boolean): void {
    if (this.budget?.frame(engine.frameSeconds, moving)) engine.setMaxPixelRatio(this.budget.ratio);
  }
}
