// Easing curves and tweens: values that go from one number to another over set seconds. Pure: the caller passes the
// time, so a tween runs on whichever clock it belongs to (the frame's seconds, the simulation, a paused menu).

/** A curve from 0 to 1 over a share of time 0–1. */
export type Ease = (t: number) => number;

const outBounce: Ease = (t) => {
  const n = 7.5625, d = 2.75;
  if (t < 1 / d) return n * t * t;
  if (t < 2 / d) return n * (t - 1.5 / d) * (t - 1.5 / d) + 0.75;
  if (t < 2.5 / d) return n * (t - 2.25 / d) * (t - 2.25 / d) + 0.9375;
  return n * (t - 2.625 / d) * (t - 2.625 / d) + 0.984375;
};

/** The usual curves. Every one returns 0 at 0 and 1 at 1; `outBack` and `outElastic` pass 1 on the way. */
export const EASES = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => t * (2 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
  inCubic: (t) => t * t * t,
  outCubic: (t) => 1 - (1 - t) ** 3,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - 4 * (1 - t) ** 3),
  outBack: (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  outElastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 2 ** (-10 * t) * Math.sin(((t * 10 - 0.75) * 2 * Math.PI) / 3) + 1),
  outBounce,
} as const satisfies Record<string, Ease>;
export type EaseName = keyof typeof EASES;

export interface TweenOptions {
  /** Start and end value; default 0 and 1. */
  from?: number;
  to?: number;
  /** Length in seconds; 0 or less ends at the next `advance`. */
  seconds: number;
  /** Seconds before it starts (nothing is reported until then); default 0. */
  delay?: number;
  /** A curve or the name of one of `EASES`; default `outQuad`. */
  ease?: Ease | EaseName;
  /** Called on every `advance` while it runs, the last time with exactly `to`. */
  update: (value: number) => void;
  /** Called once after the last update; not for a cancelled tween. */
  done?: () => void;
}

/** A running tween. */
export interface Tween {
  readonly running: boolean;
  /** Stops it where it is. */
  cancel(): void;
}

interface Running extends Tween {
  t: number;
  running: boolean;
  readonly o: TweenOptions;
  readonly curve: Ease;
}

/** A set of tweens advanced together. `advance` calls them in the order they were added. */
export class Tweens {
  private list: Running[] = [];

  /** Any tween waiting or running? (For `Engine.animateWhile`.) */
  get busy(): boolean {
    return this.list.length > 0;
  }

  add(o: TweenOptions): Tween {
    if (!Number.isFinite(o.seconds)) throw new Error('Tweens.add: seconds must be a finite number');
    const curve = typeof o.ease === 'function' ? o.ease : EASES[o.ease ?? 'outQuad'];
    const tween: Running = {
      t: -(o.delay ?? 0),
      running: true,
      o,
      curve,
      cancel: () => {
        tween.running = false;
      },
    };
    this.list.push(tween);
    return tween;
  }

  /** Moves every tween on by `dt` seconds. A tween added inside a callback starts with the next call. */
  advance(dt: number): void {
    const now = this.list;
    if (now.length === 0) return;
    this.list = [];
    for (const w of now) {
      if (!w.running) continue;
      w.t += dt;
      if (w.t < 0) {
        this.list.push(w);
        continue;
      }
      const { from = 0, to = 1, seconds } = w.o;
      const over = w.t >= seconds;
      w.o.update(over ? to : from + (to - from) * w.curve(w.t / seconds));
      if (!w.running) continue;
      if (over) {
        w.running = false;
        w.o.done?.();
      } else this.list.push(w);
    }
  }

  /** Cancels every tween. */
  clear(): void {
    for (const w of this.list) w.running = false;
    this.list = [];
  }
}
