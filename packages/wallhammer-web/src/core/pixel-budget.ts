// How many pixels a device can draw in time: a pixel ratio stepped down while frames come late and up again while
// there is room. Pure arithmetic over frame times; `Engine.setMaxPixelRatio` applies the result.

export interface PixelBudgetOptions {
  /** Ratios to choose from, the best first. */
  steps: readonly number[];
  /** The ratio to begin with, for a device measured before; the largest step that is not above it. Default: the best. */
  start?: number;
  /** Frame time to hold, seconds; default 1/60. */
  frameS?: number;
  /** Frames measured per decision; default 45. A slow device decides after a second, with fewer. */
  window?: number;
  /** Frame time over `frameS` × this steps down; default 1.25. */
  late?: number;
  /** Decisions in time, one after the other, before it steps up; default 8. */
  calm?: number;
}

/** Longer than this is a stall (a hidden page, a compiling shader) unless the frame before was as long. */
const STALL_S = 0.25;
/** A decision needs no more time than this once it has `FEW` frames. */
const WINDOW_S = 1;
const FEW = 6;

/**
 * Picks a pixel ratio from frame times: the mean of a run of them without its slowest tenth. Late frames step down as far as
 * the pixels must shrink for the time to fit, so a slow device gets there in one decision. A step up that had to be
 * taken back is not tried again, so the picture does not swing between two sizes.
 */
export class PixelBudget {
  private readonly steps: readonly number[];
  private readonly frameS: number;
  private readonly window: number;
  private readonly late: number;
  private readonly calm: number;
  private readonly times: number[] = [];
  private index = 0;
  private best = 0;
  private sum = 0;
  private inTime = 0;
  private climbed = false;
  private stalled = false;

  constructor(o: PixelBudgetOptions) {
    if (o.steps.length === 0 || o.steps.some((s) => !(s > 0))) throw new Error('PixelBudget: steps must be positive numbers');
    this.steps = o.steps;
    this.frameS = o.frameS ?? 1 / 60;
    this.window = Math.max(1, o.window ?? 45);
    this.late = o.late ?? 1.25;
    this.calm = o.calm ?? 8;
    const { start } = o;
    if (start !== undefined) {
      const at = o.steps.findIndex((s) => s <= start + 1e-6);
      this.index = at < 0 ? o.steps.length - 1 : at;
    }
  }

  /** The ratio to draw with now. */
  get ratio(): number {
    return this.steps[this.index]!;
  }

  /**
   * Takes one frame's seconds; returns whether `ratio` changed. A single frame over a quarter of a second is left out.
   * With `mayClimb` false the ratio only steps down: for pictures that cost less than the ones that count (a menu, a
   * still), which would say there is room when there is none.
   */
  frame(seconds: number, mayClimb = true): boolean {
    if (!(seconds > 0)) return false;
    const stall = seconds > STALL_S;
    const again = this.stalled;
    this.stalled = stall;
    if (stall && !again) return false;
    const { times } = this;
    times.push(seconds);
    this.sum += seconds;
    if (times.length < this.window && !(this.sum >= WINDOW_S && times.length >= FEW)) return false;
    times.sort((a, b) => a - b);
    const kept = Math.max(1, Math.floor(times.length * 0.9));
    let mean = 0;
    for (let i = 0; i < kept; i++) mean += times[i]! / kept;
    times.length = 0;
    this.sum = 0;
    return this.decide(mean, mayClimb);
  }

  private decide(mean: number, mayClimb: boolean): boolean {
    const limit = this.frameS * this.late;
    if (mean > limit) {
      this.inTime = 0;
      if (this.index + 1 >= this.steps.length) return false;
      const from = this.ratio;
      do this.index++;
      while (this.index + 1 < this.steps.length && mean * (this.ratio / from) ** 2 > limit);
      if (this.climbed) this.best = this.index;
      this.climbed = false;
      return true;
    }
    this.climbed = false;
    if (!mayClimb) return false;
    if (++this.inTime < this.calm || this.index <= this.best) return false;
    this.inTime = 0;
    this.index--;
    this.climbed = true;
    return true;
  }
}
